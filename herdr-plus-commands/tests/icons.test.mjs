import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

test("chrome icon paths resolve to bundled SVGs", () => {
  const root = new URL("../mods/herdr-plus-commands/", import.meta.url);
  const source = readFileSync(new URL("chrome.js", root), "utf8");
  assert.match(source, /const GV_ICONS = "mods\/herdr-plus-commands\/icons"/);
  const names = [...source.matchAll(/\$\{GV_ICONS\}\/([\w-]+)\.svg/g)].map((match) => match[1]);
  assert.ok(names.length);
  names.push(...[...source.matchAll(/mods\/herdr-plus-commands\/icons\/([\w-]+)\.svg/g)].map((match) => match[1]));
  for (const name of names) assert.ok(existsSync(new URL(`icons/${name}.svg`, root)), name);
});
