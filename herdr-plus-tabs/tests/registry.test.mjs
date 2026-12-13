import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_BUTTONS, buildRegistry, collectBlocks, enabledPanelIds, groupItems, manifestPaths, parseManifest, registrySignature,
} from "../mods/herdr-plus-tabs/registry.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const manifest = (toolbar, extra = {}) => parseManifest(JSON.stringify({ plus: { toolbar, ...extra } }));
const tb = (over) => ({ id: "x", label: "X", icon: "icons/x.svg", panel: "x", ...over });

test("a mod with a manifest and a layout block gets a button without any toolbar code change", () => {
  const blocks = [{ id: "notes", mod: "herdr-plus-notes", props: {} }];
  const reg = buildRegistry(blocks, { "herdr-plus-notes": manifest(tb({ id: "notes", label: "Notes", shortcut: "n", panel: "notes", order: 15 })) });
  const btn = reg.buttons.find((b) => b.id === "notes");
  assert.equal(btn.label, "Notes");
  assert.equal(btn.icon, "mods/herdr-plus-notes/icons/x.svg");
  assert.equal(btn.panelId, "notes");
  assert.equal(btn.command, "herdr-plus-tabs.panel:notes");
  assert.deepEqual(reg.panelIds, ["notes"]);
  assert.deepEqual(reg.problems, []);
});

test("buttons sort by order then id and built-in back/forward stay first", () => {
  const blocks = ["b", "a", "c"].map((id) => ({ id, mod: `m-${id}`, props: {} }));
  const manifests = Object.fromEntries(blocks.map((b, i) => [b.mod, manifest(tb({ id: b.id, label: b.id, panel: b.id, order: b.id === "c" ? 5 : 50 }))]));
  const reg = buildRegistry(blocks, manifests);
  assert.deepEqual(reg.buttons.map((b) => b.id), ["back", "forward", "c", "a", "b"]);
});

test("grouped panels form one group button whose items are ordered and carry menu shortcuts", () => {
  const blocks = [{ id: "p2", mod: "m2", props: {} }, { id: "p1", mod: "m1", props: {} }];
  const manifests = {
    m1: manifest(tb({ id: "one", label: "One", panel: "p1", group: "agent", shortcut: "o", order: 10 })),
    m2: manifest(tb({ id: "two", label: "Two", panel: "p2", group: "agent", shortcut: "t", order: 20 })),
  };
  const reg = buildRegistry(blocks, manifests, { groups: { agent: { label: "Agent", icon: "mods/herdr-plus-tabs/icons/layers.svg", shortcut: "a", order: 70 } } });
  const group = reg.buttons.find((b) => b.id === "group-agent");
  assert.equal(group.label, "Agent");
  assert.equal(group.shortcut, "a");
  assert.equal(group.command, "herdr-plus-tabs.group:group-agent");
  assert.deepEqual(group.items.map((i) => [i.id, i.menuShortcut]), [["one", "o"], ["two", "t"]]);
  assert.deepEqual(groupItems(group, ["p2"]).map((i) => i.id), ["two"]);
});

test("an undefined group is created from its id", () => {
  const reg = buildRegistry([{ id: "p", mod: "m", props: {} }], { m: manifest(tb({ panel: "p", group: "tools" })) });
  assert.equal(reg.buttons.find((b) => b.id === "group-tools").label, "Tools");
});

test("command buttons come only from mods listed in the tab block's include", () => {
  const manifests = { "herdr-plus-kanban": manifest({ id: "kanban", label: "Kanban", icon: "board.svg", command: "mod.open:herdr-plus-kanban", activeKey: "k.open" }) };
  assert.equal(buildRegistry([], manifests).buttons.some((b) => b.id === "kanban"), false);
  const btn = buildRegistry([], manifests, { include: ["herdr-plus-kanban"] }).buttons.find((b) => b.id === "kanban");
  assert.equal(btn.command, "mod.open:herdr-plus-kanban");
  assert.equal(btn.activeKey, "k.open");
  assert.equal(btn.panelId, undefined);
});

test("a block override gives a shipped mod without a manifest a button; block id is the panel id", () => {
  const blocks = [{ id: "changes", mod: "changes", props: { plus: { toolbar: { id: "changes", label: "Changes", icon: "mods/herdr-plus-tabs/icons/changes.svg", shortcut: "g", order: 60, enabledByDefault: true } } } }];
  const reg = buildRegistry(blocks, {});
  const btn = reg.buttons.find((b) => b.id === "changes");
  assert.equal(btn.icon, "mods/herdr-plus-tabs/icons/changes.svg");
  assert.equal(btn.panelId, "changes");
  assert.deepEqual(reg.defaultPanelIds, ["changes"]);
});

test("malformed manifests are reported and skipped, never thrown", () => {
  assert.match(parseManifest("{nope", "mod.json").problems[0], /invalid JSON/);
  for (const bad of [{ id: "A!", label: "x", icon: "i", panel: "p" }, { id: "x", icon: "i", panel: "p" }, { id: "x", label: "x", icon: "i" }, { id: "x", label: "x", icon: "i", panel: "p", command: "c" }, { id: "x", label: "x", icon: "i", panel: "p", shortcut: "ab" }]) {
    const m = manifest(bad);
    assert.equal(m.toolbar, null);
    assert.equal(m.problems.length, 1);
  }
  const reg = buildRegistry([{ id: "p", mod: "m", props: {} }], { m: manifest({ id: "x", icon: "i", panel: "p" }) });
  assert.deepEqual(reg.buttons.map((b) => b.id), BUILTIN_BUTTONS.map((b) => b.id));
  assert.ok(reg.problems.length > 0);
});

test("duplicate ids and duplicate shortcuts are reported; the later one loses", () => {
  const blocks = [{ id: "a", mod: "ma", props: {} }, { id: "b", mod: "mb", props: {} }, { id: "c", mod: "mc", props: {} }];
  const manifests = {
    ma: manifest(tb({ id: "same", panel: "a", shortcut: "s", order: 10 })),
    mb: manifest(tb({ id: "same", panel: "b", shortcut: "t", order: 20 })),
    mc: manifest(tb({ id: "third", panel: "c", shortcut: "s", order: 30 })),
  };
  const reg = buildRegistry(blocks, manifests);
  assert.deepEqual(reg.buttons.filter((b) => b.panelId).map((b) => b.id), ["same", "third"]);
  assert.equal(reg.buttons.find((b) => b.id === "third").shortcut, undefined);
  assert.equal(reg.problems.filter((p) => /duplicate/.test(p)).length, 2);
});

test("enabled panels: saved choice or defaults, plus every non-default panel in the layout", () => {
  const blocks = [{ id: "files", mod: "mf", props: {} }, { id: "notes", mod: "mn", props: {} }];
  const reg = buildRegistry(blocks, { mf: manifest(tb({ id: "files", panel: "files", enabledByDefault: true })), mn: manifest(tb({ id: "notes", panel: "notes", shortcut: "n" })) });
  assert.deepEqual(enabledPanelIds(reg, undefined), ["files", "notes"]);
  assert.deepEqual(enabledPanelIds(reg, []), ["notes"]);
  assert.deepEqual(enabledPanelIds(reg, ["files"]), ["files", "notes"]);
});

test("signature changes when the panel blocks, include list or plus props change", () => {
  const a = registrySignature([{ id: "p", mod: "m", props: {} }], [], {});
  assert.notEqual(a, registrySignature([{ id: "p", mod: "m2", props: {} }], [], {}));
  assert.notEqual(a, registrySignature([{ id: "p", mod: "m", props: {} }], ["k"], {}));
  assert.notEqual(a, registrySignature([{ id: "p", mod: "m", props: { plus: { toolbar: { label: "x" } } } }], [], {}));
  assert.deepEqual(manifestPaths([{ mod: "a" }, { mod: "a" }, { mod: null }], ["b", "a"]), ["a", "b"]);
});

test("real manifests plus the golden layout reproduce the legacy button set (parity)", () => {
  const layout = JSON.parse(fs.readFileSync(path.join(repo, "herdr-plus/layouts/herdr-plus.json"), "utf8"));
  const find = (n, id) => n && typeof n === "object" ? (n.id === id && n.type ? n : (Object.values(n).map((v) => Array.isArray(v) ? v.map((x) => find(x, id)).find(Boolean) : find(v, id)).find(Boolean) ?? null)) : null;
  const body = find(layout, "panel-body");
  const tabsBlock = find(layout, "tabs");
  const plus = tabsBlock.content.props.plus;
  const blocks = collectBlocks(body);
  const manifests = {};
  for (const id of manifestPaths(blocks, plus.include)) {
    const file = path.join(repo, id, "mods", id, "mod.json");
    if (fs.existsSync(file)) manifests[id] = parseManifest(fs.readFileSync(file, "utf8"), "mod.json");
  }
  const reg = buildRegistry(blocks, manifests, { include: plus.include, groups: plus.groups });
  assert.deepEqual(reg.problems, []);
  const slim = (b) => ({ id: b.id, label: b.label, ...(b.shortcut ? { shortcut: b.shortcut } : {}), align: b.align ?? "start", ...(b.panelId ? { panelId: b.panelId } : {}), ...(b.command?.startsWith("mod.open:") ? { command: b.command } : {}),
    ...(b.items ? { items: b.items.map((i) => ({ id: i.id, label: i.label, menuShortcut: i.menuShortcut, panelId: i.panelId })) } : {}) });
  const expected = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "legacy-buttons.fixture.json"), "utf8")).buttons;
  assert.deepEqual(reg.buttons.map(slim), expected);
});

test("a layout override is validated like a manifest", () => {
  const bad = (toolbar) => buildRegistry([{ id: "c", mod: "changes", props: { plus: { toolbar } } }], {});
  for (const toolbar of [{ id: "Bad Id", label: "x", icon: "i" }, { id: "c", label: "x", icon: "i", shortcut: "ab" }, { id: "c", icon: "i" }]) {
    const reg = bad(toolbar);
    assert.equal(reg.buttons.some((b) => b.id === "c" || b.id === "Bad Id"), false);
    assert.ok(reg.problems.length > 0);
  }
});

test("a command-only item inside a group stays in the group menu", () => {
  const manifests = { m: manifest({ id: "run", label: "Run", icon: "i", command: "mod.open:m", group: "agent", shortcut: "r" }) };
  const reg = buildRegistry([], manifests, { include: ["m"] });
  const group = reg.buttons.find((b) => b.id === "group-agent");
  assert.deepEqual(groupItems(group, []).map((i) => i.id), ["run"]);
});

test("a toolbar icon must stay inside the mods folder", () => {
  for (const icon of ["../../secret.svg", "/etc/icon.svg", "icons/../../x.svg"]) {
    const m = manifest(tb({ icon }));
    assert.ok(!m.toolbar, icon);
    assert.match(m.problems[0], /inside the mods folder/);
  }
  assert.equal(manifest(tb({ icon: "icons/ok.svg" })).problems.length, 0);
});
