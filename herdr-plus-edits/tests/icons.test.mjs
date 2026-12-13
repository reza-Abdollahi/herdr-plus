import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("chrome icon paths resolve to bundled SVGs", () => {
  const root = new URL("../mods/herdr-plus-edits/", import.meta.url);
  const source = readFileSync(new URL("chrome.js", root), "utf8");
  assert.match(source, /const GV_ICONS = "mods\/herdr-plus-edits\/icons"/);
  const templates = [...source.matchAll(/\$\{GV_ICONS\}\/([^`]+)\.svg/g)];
  assert.ok(templates.length);
  const direct = [...source.matchAll(/mods\/herdr-plus-edits\/icons\/([\w-]+)\.svg/g)].map((match) => match[1]);
  assert.ok(direct.length);
  for (const name of direct) assert.ok(existsSync(new URL(`icons/${name}.svg`, root)), name);
  for (const [, template] of templates) {
    const dynamic = template.match(/^(.*?)\$\{[^?]+\?\s*"([^"]+)"\s*:\s*"([^"]+)"\}$/);
    const names = dynamic ? [dynamic[1] + dynamic[2], dynamic[1] + dynamic[3]] : [template];
    for (const name of names) assert.ok(existsSync(new URL(`icons/${name}.svg`, root)), name);
  }
});
