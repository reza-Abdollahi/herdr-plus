#!/usr/bin/env node
// One-shot: compares each derived folder with its local baseline snapshot of the upstream and records the change list in provenance.json.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LIVE_HOME, guardedPath } from "../lib/guard.mjs";
import { rewrite } from "../lib/rename.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const map = JSON.parse(fs.readFileSync(path.join(root, "tools/rename-map.json"), "utf8"));
const provFile = path.join(root, "provenance.json");
const prov = JSON.parse(fs.readFileSync(provFile, "utf8"));
const B = path.join(LIVE_HOME, "customizations/baselines");
const baselines = {
  "herdr-plus-pane": "shipped-0.1.21/mods/pane",
  "herdr-plus-spaces": "shipped-0.1.21/mods/spaces",
  "herdr-plus-agents": "shipped-0.1.21/mods/agents",
  "herdr-plus-tabs": "shipped-0.1.21/mods/tabs",
  "herdr-plus-chrome": "shipped-0.1.21/mods/workspace-chrome",
  "herdr-plus-files": "better-files",
  "herdr-plus-scheduler": "herdr-scheduler",
  "herdr-plus-usage": "usage-status",
};
const SKIP = /^(gpui-kit\.d\.ts|jsconfig\.json)$|\.DS_Store$/;
function walk(dir, rel = "") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name), path.join(rel, e.name)) : SKIP.test(e.name) ? [] : [path.join(rel, e.name)]);
}
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const TEXT = /\.(js|mjs|json|md|py|txt|svg)$/;

for (const [id, rel] of Object.entries(baselines)) {
  const base = path.join(B, rel);
  const here = path.join(root, id, "mods", id);
  const baseFiles = new Set(walk(base));
  const hereFiles = new Set(walk(here).filter((f) => !f.startsWith("_kit") && !f.startsWith("icons/")));
  const modified = [], added = [], removed = [];
  for (const f of hereFiles) {
    if (!baseFiles.has(f)) { added.push(f); continue; }
    let b = fs.readFileSync(path.join(base, f));
    if (TEXT.test(f)) b = Buffer.from(rewrite(b.toString("utf8"), map, { kind: f.endsWith(".json") ? "json" : "js" }).replaceAll(`mods/${rel.split("/").pop()}/`, `mods/${id}/`));
    if (sha(b) !== sha(fs.readFileSync(path.join(here, f)))) modified.push(f);
  }
  for (const f of baseFiles) if (!hereFiles.has(f) && !f.startsWith("icons/")) removed.push(f);
  const list = (title, files) => files.length ? `- ${title} (${files.length}): ${files.sort().map((f) => `\`${f}\``).join(", ")}\n` : "";
  prov.mods[id].changes = `Compared with the local snapshot \`${rel}\` (renamed ids normalised):\n\n${list("Modified", modified)}${list("Added", added)}${list("Removed", removed)}${!modified.length && !added.length && !removed.length ? "- No file differences against the snapshot.\n" : ""}\nFeature-level history of the changes is in the repository's git log and docs/changelog entries.`;
  console.log(id, { modified: modified.length, added: added.length, removed: removed.length });
}
fs.writeFileSync(guardedPath(root, "provenance.json"), `${JSON.stringify(prov, null, 2)}\n`);
