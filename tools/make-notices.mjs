#!/usr/bin/env node
// Writes LICENSE, NOTICE and (for derived mods) UPSTREAM.md into every installable folder from provenance.json.
import fs from "node:fs";
import path from "node:path";
import { guardedPath } from "./lib/guard.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const prov = JSON.parse(fs.readFileSync(path.join(root, "provenance.json"), "utf8"));
const apache = fs.readFileSync(path.join(root, "licenses/Apache-2.0.txt"), "utf8");
const OWN = prov.original.copyright;

const mit = (holder, extra) => `MIT License

${holder}${extra ? `\n${extra}` : ""}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

const write = (rel, text) => {
  const file = guardedPath(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

function changesFor(id, entry) {
  return entry.changes ?? "See the git history of this folder for the exact changes against the pinned upstream.";
}

function derivedNotice(id, entry) {
  const u = entry.upstream;
  const lines = [`Herdr Plus — ${id}`, OWN, "", `This folder contains software derived from ${u.repo}${u.path && u.path !== "." ? ` (${u.path})` : ""}.`, `Upstream copyright: ${u.copyright}.`, `Upstream licence: ${u.license}. The original licence text is kept in LICENSE.`, "", "The files were modified by Reza Abdollahi; every modified file carries a change notice and UPSTREAM.md lists the changes."];
  if (u.license === "Apache-2.0" && u.notice) lines.push("", `Upstream NOTICE file (${u.repo}): "${u.copyright}". It adapts behaviour and code from Herdr Desktop (https://github.com/herdrdev/herdr-app, Apache-2.0).`);
  return `${lines.join("\n")}\n`;
}

function upstreamMd(id, entry) {
  const u = entry.upstream;
  return `# Upstream of ${id}

| | |
|---|---|
| Source | https://github.com/${u.repo}${u.path && u.path !== "." ? `/tree/HEAD/${u.path}` : ""} |
| Pinned to | ${u.ref} |
| Upstream licence | ${u.license} |
| Upstream copyright | ${u.copyright} |
| Verified against the upstream tree | ${u.verified === true ? `yes — ${u.verifiedNote ?? "baseline snapshot compared with upstream"}` : u.verified === false ? "no — recorded from the author's install log and a local baseline snapshot" : "baseline snapshot of the installed Herdr 0.1.21"} |
${u.clonedFrom ? `| Cloned from | ${u.clonedFrom} |\n` : ""}${u.alsoClonedFrom ? `| Also cloned from | ${u.alsoClonedFrom} |\n` : ""}
## Changes made here

${changesFor(id, entry)}

The author's own modifications are licensed under ${u.license === "MIT" ? "the MIT licence (see LICENSE), like the upstream" : "the Apache License 2.0 (see LICENSE)"}.
`;
}

for (const [id, entry] of Object.entries(prov.mods)) {
  const bundled = (entry.bundled ?? []).map((b) => `- ${b.name}: ${b.license}${b.licenseFile ? ` (${b.licenseFile})` : ""}`).join("\n");
  const bundledBlock = bundled ? `\nBundled components:\n${bundled}\n` : "";
  if (entry.class === "C" && entry.upstream.license === "MIT") {
    write(`${id}/LICENSE`, mit(entry.upstream.copyright, `Copyright (c) 2026 Reza Abdollahi (modifications)`));
    write(`${id}/NOTICE`, derivedNotice(id, entry) + bundledBlock);
    write(`${id}/UPSTREAM.md`, upstreamMd(id, entry));
  } else if (entry.class === "B" || entry.class === "C") {
    write(`${id}/LICENSE`, apache);
    write(`${id}/NOTICE`, derivedNotice(id, entry) + bundledBlock);
    write(`${id}/UPSTREAM.md`, upstreamMd(id, entry));
  } else {
    write(`${id}/LICENSE`, apache);
    write(`${id}/NOTICE`, `Herdr Plus — ${id}\n${OWN}\n\nLicensed under the Apache License, Version 2.0 (see LICENSE).\nIt runs on the Herdr desktop app (https://github.com/herdrdev/herdr-app, Apache-2.0) and uses its mod API; no Herdr source code is included.\n${bundledBlock}`);
  }
}
const lay = prov.layout;
write("herdr-plus/UPSTREAM.md", upstreamMd("herdr-plus (layout)", { upstream: { ...lay.upstream, verified: true }, changes: "`overlay.json` is the structured difference between the shipped `main` layout (kept unmodified as `baseline/main-0.1.21.json`) and `layouts/herdr-plus.json`: mod blocks replaced by Herdr Plus mods, an extra panel stack with agent panels, a status block, tab-bar toolbar props and Look option defaults." }));
write("herdr-plus/LICENSE", apache);
write("herdr-plus/NOTICE", `Herdr Plus — layout\n${OWN}\n\nThe layout is derived from Herdr's shipped \`main\` layout (${lay.upstream.repo}, ${lay.upstream.ref}, ${lay.upstream.license}). baseline/main-0.1.21.json is an unmodified copy of that file; overlay.json and layouts/herdr-plus.json record this project's changes to it.\n`);
write("NOTICE", `Herdr Plus\n${OWN}\n\nThis repository is licensed under the Apache License, Version 2.0 (LICENSE). Each installable folder carries its own LICENSE and NOTICE.\n\nDerived components (see PROVENANCE.md and each folder's UPSTREAM.md):\n${Object.entries(prov.mods).filter(([, e]) => e.upstream).map(([id, e]) => `- ${id}: ${e.upstream.repo} (${e.upstream.license}; ${e.upstream.copyright})`).join("\n")}\n- herdr-plus (layout): ${lay.upstream.repo} (${lay.upstream.license})\n\nHerdr Plus is an independent project and is not affiliated with or endorsed by the Herdr project.\n`);
console.log(`notices written for ${Object.keys(prov.mods).length} mods and the layout`);
