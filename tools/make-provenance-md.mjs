#!/usr/bin/env node
// Generates PROVENANCE.md from provenance.json.
import fs from "node:fs";
import path from "node:path";
import { guardedPath } from "./lib/guard.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const prov = JSON.parse(fs.readFileSync(path.join(root, "provenance.json"), "utf8"));
const CLASS = { B: "clone of a shipped Herdr mod", C: "patched third-party mod", D: "original work" };
const rows = Object.entries(prov.mods).map(([id, e]) => {
  const u = e.upstream;
  return `| [\`${id}\`](${id}) | ${CLASS[e.class]} | ${u ? `[${u.repo}](https://github.com/${u.repo})${u.path && u.path !== "." ? ` \`${u.path}\`` : ""}` : "—"} | ${u ? u.ref : "—"} | ${u ? u.license : "Apache-2.0"} | ${u ? `[UPSTREAM.md](${id}/UPSTREAM.md)` : "—"} |`;
});
const excluded = Object.entries(prov.excluded).map(([id, why]) => `| \`${id}\` | ${why} |`);
const text = `# Provenance

Where every folder in this repository comes from. Generated from [provenance.json](provenance.json) by \`tools/make-provenance-md.mjs\`; do not edit by hand.

Herdr itself is Apache-2.0 ([herdrdev/herdr-app](https://github.com/herdrdev/herdr-app)). Tested against Herdr app ${prov.herdr.tested.app} / core ${prov.herdr.tested.core}.

## Classes

- **Clone of a shipped Herdr mod** — started as a copy of a mod that ships with Herdr; kept under Apache-2.0 with the changes listed in the folder's \`UPSTREAM.md\` and a change notice in each file.
- **Patched third-party mod** — started as another author's mod, used under its licence (named below); pinned and changed as listed in \`UPSTREAM.md\`. A folder derived from an MIT project is MIT.
- **Original work** — written for this project, ${prov.original.copyright}, Apache-2.0.

## Folders

| Folder | Class | Upstream | Pinned to | Licence | Record |
|---|---|---|---|---|---|
${rows.join("\n")}
| [\`herdr-plus\`](herdr-plus) (layout) | clone of a shipped Herdr layout | [${prov.layout.upstream.repo}](https://github.com/${prov.layout.upstream.repo}) \`${prov.layout.upstream.path}\` | ${prov.layout.upstream.ref} | Apache-2.0 | [NOTICE](herdr-plus/NOTICE) |

"Pinned to" is what the author's install log records. Entries whose upstream commit is not recorded say so; their \`UPSTREAM.md\` states that the snapshot was not verified against the upstream tree.

## Not included

| Item | Reason |
|---|---|
${excluded.join("\n")}

## Bundled third-party files

${Object.entries(prov.mods).flatMap(([id, e]) => (e.bundled ?? []).map((b) => `- \`${id}\`: ${b.name} — ${b.license}${b.licenseFile ? ` (\`${b.licenseFile}\`)` : ""}`)).join("\n")}
`;
fs.writeFileSync(guardedPath(root, "PROVENANCE.md"), text);
console.log("PROVENANCE.md written");
