import assert from "node:assert/strict";
import { test } from "node:test";
import { bindingFor, densityLabel, isButtonHidden, isCompactDensity, LABELS_WIDE, nextDensity, normalizeDensity, parseBarButtons, shortcutFor, toggleBarButton } from "../mods/herdr-plus-tabs/button-settings.js";
import { realRegistry } from "./_registry.mjs";

test("shortcutFor prefers the active layout binding and falls back to the registry shortcut", () => {
  const files = realRegistry().buttons.find(btn => btn.id === "files");
  const sessions = realRegistry().buttons.find(btn => btn.id === "sessions");
  const bindings = [
    { section: "global", action: files.command, keys: "cmd-shift-e" },
    { section: "layout:herdr-plus", action: files.command, keys: "cmd-shift-f" },
    { section: "layout:herdr-plus", action: sessions.command, keys: "cmd-shift-1" },
  ];
  assert.equal(shortcutFor(files, bindings, "herdr-plus"), "f");
  assert.equal(shortcutFor(files, bindings, "other-layout"), "e");
  assert.equal(shortcutFor(sessions, bindings, "herdr-plus"), sessions.shortcut);
  assert.equal(shortcutFor(sessions, [], "herdr-plus"), sessions.shortcut);
});

test("bindingFor and shortcutFor match aliases and prefer a layout alias over a global command", () => {
  const button = { command: "mod.primary", aliases: ["mod.legacy", "mod.other"], shortcut: "x" };
  const global = { section: "global", action: "mod.primary", keys: "cmd-shift-g" };
  const alias = { section: "layout:plus", action: "mod.other", keys: "cmd-shift-z" };
  assert.equal(bindingFor(button, [global, alias], "plus"), alias);
  assert.equal(shortcutFor(button, [global, alias], "plus"), "z");
  assert.equal(bindingFor(button, [global, alias], "other"), global);
  assert.equal(bindingFor(button, [], "plus"), undefined);
  assert.equal(shortcutFor(button, [{ ...alias, keys: "cmd-shift-1" }], "plus"), "x");
});

test("normalizeDensity and nextDensity handle valid, missing, and malformed values", () => {
  for (const value of [undefined, null, "dense", 42, {}]) assert.equal(normalizeDensity(value), "auto");
  for (const value of ["auto", "compact", "normal"]) assert.equal(normalizeDensity(value), value);
  assert.equal(nextDensity("auto"), "compact");
  assert.equal(nextDensity("compact"), "normal");
  assert.equal(nextDensity("normal"), "auto");
  assert.equal(nextDensity("unexpected"), "compact");
  assert.equal(densityLabel("auto"), "Auto");
  assert.equal(densityLabel("compact"), "Compact");
  assert.equal(densityLabel("normal"), "Normal");
  assert.equal(densityLabel(null), "Auto");
});

test("isCompactDensity enforces compact, normal, and auto 2250 threshold boundaries", () => {
  assert.equal(LABELS_WIDE, 2250);
  assert.equal(isCompactDensity("compact", undefined), true);
  assert.equal(isCompactDensity("compact", 3000), true);
  assert.equal(isCompactDensity("normal", undefined), false);
  assert.equal(isCompactDensity("normal", 1000), false);
  for (const width of [undefined, null, Number.NaN, 2249]) assert.equal(isCompactDensity("auto", width), true);
  assert.equal(isCompactDensity("auto", 2250), false);
  assert.equal(isCompactDensity("auto", 2251), false);
  assert.equal(isCompactDensity("malformed", 2249), true);
  assert.equal(isCompactDensity("malformed", 2250), false);
});

test("parseBarButtons falls back safely and preserves unknown IDs and order", () => {
  for (const input of [undefined, null, "invalid", ["kanban"]]) assert.deepEqual(parseBarButtons(input), { order: [], hidden: [] });
  assert.deepEqual(parseBarButtons({ order: ["files", 42, "custom-mod"], hidden: [null, "ci", "group-git"] }), { order: ["files", "custom-mod"], hidden: ["ci", "group-git"] });
});

test("toggleBarButton toggles visibility while preserving order and unknown hidden IDs", () => {
  const initial = { order: ["files", "custom-mod", "kanban"], hidden: ["ci", "files"] };
  const afterHideKanban = toggleBarButton(initial, "kanban");
  assert.deepEqual(afterHideKanban, { order: ["files", "custom-mod", "kanban"], hidden: ["ci", "files", "kanban"] });
  assert.equal(isButtonHidden(afterHideKanban, "kanban"), true);
  assert.equal(isButtonHidden(afterHideKanban, "ci"), true);
  const afterShowFiles = toggleBarButton(afterHideKanban, "files");
  assert.deepEqual(afterShowFiles, { order: ["files", "custom-mod", "kanban"], hidden: ["ci", "kanban"] });
  assert.equal(isButtonHidden(afterShowFiles, "files"), false);
  assert.deepEqual(toggleBarButton(null, "sessions"), { order: [], hidden: ["sessions"] });
  assert.deepEqual(toggleBarButton({ order: "bad", hidden: "bad" }, "edits"), { order: [], hidden: ["edits"] });
});
