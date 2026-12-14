import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { modPath } from "../../_home.mjs";

// A mod folder with no node_modules at all: the state after an upgrade that did not run npm ci.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "diagrams-no-deps-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const mod = path.join(root, "mods", "herdr-plus-diagrams");
fs.cpSync(modPath("herdr-plus-diagrams"), mod, { recursive: true, dereference: true, filter: (p) => path.basename(p) !== "node_modules" });
const { run, resolveModel } = await import(pathToFileURL(path.join(mod, "helper/diagram.mjs")).href);

test("commands that do not draw load without puppeteer or mermaid-cli", () => {
  assert.equal(typeof resolveModel(), "string");
});

test("drawing without the packages fails before any model call and says how to fix it", async () => {
  let calls = 0;
  const cacheDir = path.join(root, "cache");
  const result = await run(
    { scope: "answer", answer: "text", prompt: "p", context: [], theme: "dark", model: "provider/model", force: true },
    { gen: async () => { calls++; return { text: "{}" }; }, cacheDir },
  );
  assert.equal(result.ok, false);
  assert.equal(result.stage, "render");
  assert.match(result.error, /npm ci/);
  assert.match(result.error, /helper/);
  assert.equal(calls, 0);
});
