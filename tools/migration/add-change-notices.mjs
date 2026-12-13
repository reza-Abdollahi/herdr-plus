#!/usr/bin/env node
// Adds the Apache-2.0 section 4(b) "modified files carry a notice" header to source files of derived folders.
import fs from "node:fs";
import path from "node:path";
import { guardedPath } from "../lib/guard.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const prov = JSON.parse(fs.readFileSync(path.join(root, "provenance.json"), "utf8"));
const MARK = "Modified by Reza Abdollahi";
let touched = 0;

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return e.name === "_kit" || e.name === "node_modules" ? [] : walk(path.join(dir, e.name));
    return /\.(js|mjs|py)$/.test(e.name) ? [path.join(dir, e.name)] : [];
  });
}

for (const [id, entry] of Object.entries(prov.mods)) {
  if (!entry.upstream) continue;
  const u = entry.upstream;
  const text = `Derived from ${u.repo}${u.path && u.path !== "." ? ` (${u.path})` : ""}, ${u.license}. ${MARK}, 2026. See UPSTREAM.md.`;
  for (const file of walk(path.join(root, id, "mods", id))) {
    const src = fs.readFileSync(file, "utf8");
    if (src.slice(0, 400).includes(MARK)) continue;
    const py = file.endsWith(".py");
    const header = py ? `# ${text}\n` : `// ${text}\n`;
    const shebang = src.startsWith("#!") ? src.slice(0, src.indexOf("\n") + 1) : "";
    fs.writeFileSync(guardedPath(root, path.relative(root, file)), `${shebang}${header}${src.slice(shebang.length)}`);
    touched++;
  }
}
console.log(`change notices added to ${touched} files`);
