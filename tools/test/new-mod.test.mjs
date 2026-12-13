import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyLayout } from "../build-layout.mjs";
import { parseManifest } from "../../herdr-plus-tabs/mods/herdr-plus-tabs/registry.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.resolve(here, "../new-mod.mjs");
const repo = path.resolve(here, "../..");

function miniRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hp-newmod-"));
  fs.mkdirSync(path.join(root, "licenses"), { recursive: true });
  fs.copyFileSync(path.join(repo, "licenses/Apache-2.0.txt"), path.join(root, "licenses/Apache-2.0.txt"));
  fs.cpSync(path.join(repo, "herdr-plus"), path.join(root, "herdr-plus"), { recursive: true });
  fs.copyFileSync(path.join(repo, "provenance.json"), path.join(root, "provenance.json"));
  return root;
}
const run = (root, ...a) => spawnSync(process.execPath, [script, ...a, "--root", root], { encoding: "utf8", env: { ...process.env, HOME: fs.mkdtempSync(path.join(os.tmpdir(), "hp-home-")) } });

test("scaffolds a mod with a valid manifest, docs, licence, provenance entry and a layout block", () => {
  const root = miniRepo();
  const r = run(root, "notes", "--title", "Notes", "--shortcut", "n", "--group", "agent", "--add-to-layout");
  assert.equal(r.status, 0, r.stderr);
  const id = "herdr-plus-notes";
  for (const f of ["README.md", "RECIPE.md", "LICENSE", "NOTICE", "preview.todo", `mods/${id}/main.js`, `mods/${id}/mod.json`, `mods/${id}/icons/notes.svg`, "tests/notes.test.mjs"]) assert.ok(fs.existsSync(path.join(root, id, f)), f);
  const manifest = parseManifest(fs.readFileSync(path.join(root, id, "mods", id, "mod.json"), "utf8"), "mod.json");
  assert.deepEqual(manifest.problems, []);
  assert.equal(manifest.toolbar.group, "agent");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "provenance.json"), "utf8")).mods[id].class, "D");
  const layout = JSON.parse(fs.readFileSync(path.join(root, "herdr-plus/layouts/herdr-plus.json"), "utf8"));
  assert.ok(JSON.stringify(layout).includes('{"id":"notes","type":"block","content":{"mod":"herdr-plus-notes"}}'));
  const overlay = JSON.parse(fs.readFileSync(path.join(root, "herdr-plus/overlay.json"), "utf8"));
  const base = JSON.parse(fs.readFileSync(path.join(root, "herdr-plus/baseline/main-0.1.21.json"), "utf8"));
  assert.deepEqual(applyLayout(base, overlay), layout);
});

test("refuses to overwrite an existing mod and rejects bad names", () => {
  const root = miniRepo();
  assert.equal(run(root, "notes").status, 0);
  assert.equal(run(root, "notes").status, 1);
  assert.equal(run(root, "Bad Name").status, 1);
});
