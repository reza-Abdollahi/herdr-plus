#!/usr/bin/env node
// Scaffolds a new Herdr Plus mod folder that already passes tools/verify.mjs.
//   node tools/new-mod.mjs <name> [--title "Notes"] [--shortcut n] [--group agent] [--order 100] [--command mod.open:<id>] [--add-to-layout] [--root <repo>]
// <name> is the feature word (kebab case); the mod id becomes herdr-plus-<name>.
import fs from "node:fs";
import path from "node:path";
import { guardedPath } from "./lib/guard.mjs";
import { diffLayout } from "./layout-diff.mjs";

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const name = args[0];
if (!name || name.startsWith("--") || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) { console.error("usage: new-mod.mjs <feature-name> [--title T] [--shortcut k] [--group g] [--order n] [--command c] [--add-to-layout] [--root dir]"); process.exit(1); }
const root = path.resolve(flag("--root", path.join(path.dirname(new URL(import.meta.url).pathname), "..")));
const id = `herdr-plus-${name}`;
const title = flag("--title", name.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" "));
const shortcut = flag("--shortcut", undefined);
const group = flag("--group", undefined);
const order = Number(flag("--order", 100));
const command = flag("--command", undefined);
if (fs.existsSync(path.join(root, id))) { console.error(`${id} already exists; refusing to overwrite.`); process.exit(1); }

const put = (rel, text) => { const f = guardedPath(root, path.join(id, rel)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const toolbar = { id: name, label: title, icon: `icons/${name}.svg`, ...(shortcut ? { shortcut } : {}), ...(group ? { group } : {}), order, ...(command ? { command } : { panel: name }) };
const modJson = { place: "none", title, version: "0.1.0", plus: { toolbar } };

put(`mods/${id}/mod.json`, `${JSON.stringify(modJson, null, 2)}\n`);
put(`mods/${id}/icons/${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 6.5h5M5.5 9.5h3"/></svg>\n`);
put(`mods/${id}/main.js`, `import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { theme } from "herdr";

export default class ${title.replace(/[^A-Za-z0-9]/g, "")} extends View {
  render() {
    const t = theme();
    return v_flex().id("${id}").size_full().p(16).gap(8).bg(t.background).text_color(t.foreground)
      .child(div().font_semibold().child("${title}"))
      .child(div().text_color(t.muted).text_size(12).child("Edit mods/${id}/main.js"));
  }
}
`);
put(`tests/${name}.test.mjs`, `import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseManifest } from "../../herdr-plus-tabs/mods/herdr-plus-tabs/registry.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../mods/${id}");

test("${id} has a valid toolbar manifest and its icon exists", () => {
  const manifest = parseManifest(fs.readFileSync(path.join(dir, "mod.json"), "utf8"), "mod.json");
  assert.deepEqual(manifest.problems, []);
  assert.ok(manifest.toolbar);
  assert.ok(fs.existsSync(path.join(dir, manifest.toolbar.icon)));
});
`);
put("README.md", `# ${title}

${title} for the Herdr desktop app. Part of [Herdr Plus](../README.md).

## What it does

- Describe the behaviours here.

## Install

\`\`\`text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/${id}
\`\`\`

## Use

${command ? `Toolbar button "${title}"${shortcut ? ` (shortcut letter ${shortcut})` : ""}, or \`${command}\`.` : `Toolbar button "${title}"${shortcut ? ` (shortcut letter ${shortcut})` : ""}; it toggles the \`${name}\` panel of the layout.`}

## Settings

None.

## What it runs and reads

Nothing outside its own folder.

## Extend

Code: \`mods/${id}/\`. Tests: \`node tools/run-tests.mjs ${id}\`. Conventions: [docs/contracts.md](../docs/contracts.md).

## Credits and licence

Apache-2.0, see LICENSE.
`);
put("RECIPE.md", `# ${title}

${title} adds a panel to Herdr Plus.

## What you see

Describe the regions, sizes and colours.

## How it behaves

Describe clicks, keys and states.

## Built from

- \`mods/${id}/main.js\`: the view. \`mod.json\`: the \`plus.toolbar\` manifest (id \`${name}\`).
- Layout: a block with id \`${name}\` in \`panel-body\` whose content mod is \`${id}\`.

## Watch out

State what a fresh build would get wrong.

## Done when

- \`herdr-app check ~/.config/herdr-app/mods/${id}\` passes.
- The toolbar shows "${title}" and it toggles the panel.
`);
put("preview.todo", "Screenshot pending.\nCapture from a scratch HERDR_APP_HOME demo workspace (fictional names), 1600x1000,\nthen save as preview.png and delete this file.\n");
put("LICENSE", fs.readFileSync(path.join(root, "licenses/Apache-2.0.txt"), "utf8"));
put("NOTICE", `Herdr Plus — ${id}\nCopyright 2026 Reza Abdollahi\n\nLicensed under the Apache License, Version 2.0 (see LICENSE).\nIt runs on the Herdr desktop app (https://github.com/herdrdev/herdr-app, Apache-2.0) and uses its mod API; no Herdr source code is included.\n`);

const provFile = path.join(root, "provenance.json");
if (fs.existsSync(provFile)) {
  const prov = JSON.parse(fs.readFileSync(provFile, "utf8"));
  prov.mods[id] = { class: "D" };
  fs.writeFileSync(guardedPath(root, "provenance.json"), `${JSON.stringify(prov, null, 2)}\n`);
}

if (args.includes("--add-to-layout") && !command) {
  const baseFile = path.join(root, "herdr-plus/baseline/main-0.1.21.json");
  const layoutFile = path.join(root, "herdr-plus/layouts/herdr-plus.json");
  const layout = JSON.parse(fs.readFileSync(layoutFile, "utf8"));
  const find = (n, wanted) => (n && typeof n === "object" ? (n.id === wanted && n.type === "stack" ? n : Object.values(n).map((v) => (Array.isArray(v) ? v.map((x) => find(x, wanted)).find(Boolean) : find(v, wanted))).find(Boolean)) : null);
  const body = find(layout, "panel-body");
  if (!body) throw new Error("layout has no panel-body stack");
  body.children.push({ id: name, type: "block", content: { mod: id } });
  const text = `${JSON.stringify(layout, null, 2)}\n`;
  for (const rel of ["herdr-plus/layouts/herdr-plus.json", "herdr-plus/fixtures/layout-0.1.21.golden.json"]) fs.writeFileSync(guardedPath(root, rel), text);
  fs.writeFileSync(guardedPath(root, "herdr-plus/overlay.json"), `${JSON.stringify(diffLayout(JSON.parse(fs.readFileSync(baseFile, "utf8")), layout), null, 2)}\n`);
}
console.log(`created ${id}${args.includes("--add-to-layout") ? " and added it to the layout" : ""}`);
