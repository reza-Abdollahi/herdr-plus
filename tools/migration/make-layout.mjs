#!/usr/bin/env node
// One-shot migration: derive the public layout files from the author's live layout (read-only).
// Writes herdr-plus/{layouts/herdr-plus.json, fixtures/layout-0.1.21.golden.json, baseline/main-0.1.21.json, overlay.json}.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LIVE_HOME, guardedPath } from "../lib/guard.mjs";
import { diffLayout } from "../layout-diff.mjs";
import { applyLayout } from "../build-layout.mjs";
import { transformMigrationLayout } from "../lib/layout-migration.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--drop' || !args[1])) throw new Error('Usage: make-layout.mjs [--drop id,id]');
const drop = args.length ? args[1].split(',').filter(Boolean) : [];
const map = JSON.parse(fs.readFileSync(path.join(root, "tools/rename-map.json"), "utf8"));
const live = JSON.parse(fs.readFileSync(path.join(LIVE_HOME, "layouts/herdr-plus.json"), "utf8"));
const shipped = JSON.parse(fs.readFileSync(path.join(LIVE_HOME, "customizations/baselines/shipped-0.1.21/layouts/main.json"), "utf8"));

const layout = transformMigrationLayout(live, map.mods, drop);
layout.cloned_from = { name: "main", version: "0.1.21" };
layout.link_handlers = ["herdr-plus-md-links"];

function patch(node, fn) {
  if (Array.isArray(node)) return node.forEach((n) => patch(n, fn));
  if (!node || typeof node !== "object") return;
  fn(node);
  for (const v of Object.values(node)) patch(v, fn);
}
patch(layout, (n) => {
  if (n.id === "changes" && n.type === "block") {
    n.content = { mod: "changes", props: { plus: { toolbar: { id: "changes", label: "Changes", icon: "mods/herdr-plus-tabs/icons/changes.svg", shortcut: "g", order: 60, enabledByDefault: true } } } };
  }
  if (n.id === "tabs" && n.type === "block") {
    n.content = { mod: "herdr-plus-tabs", props: { plus: { include: ["herdr-plus-kanban"], groups: { agent: { label: "Agent", icon: "mods/herdr-plus-tabs/icons/layers.svg", shortcut: "a", order: 70 } } } } };
  }
});

const out = (rel, data) => {
  const file = guardedPath(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
};
const overlay = diffLayout(shipped, layout);
const rebuilt = applyLayout(shipped, overlay);
assert.deepStrictEqual(rebuilt, layout, "overlay round trip differs from the golden layout");
out("herdr-plus/baseline/main-0.1.21.json", shipped);
out("herdr-plus/fixtures/layout-0.1.21.golden.json", layout);
out("herdr-plus/layouts/herdr-plus.json", layout);
out("herdr-plus/overlay.json", overlay);
console.log("layout written; overlay ops:", JSON.stringify(overlay).length, "bytes");
