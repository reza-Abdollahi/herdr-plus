// Run with: node --experimental-vm-modules --test escape.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

test("Escape closes the current tab's diff from the list or diff pane", async () => {
  const noop = () => {};
  const commands = [];
  let paneList = [
    { tab: "other-tab", mod: "herdr-plus-edits", pane: "other-pane" },
    { tab: "tab-1", mod: "herdr-plus-edits", pane: "diff-pane" },
  ];
  const modules = new Map();
  function mock(name, exports) {
    modules.set(name, new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }));
  }
  mock("gpui-kit", { View: class {}, div: noop, image: noop, svg: noop });
  mock("gpui-base", { v_flex: noop, h_flex: noop, InputState: {}, Input: {}, TextView: {} });
  mock("herdr", {
    appHome: noop, checking: noop, closeOverlay: noop, exec: noop,
    focused: () => ({ tab: "tab-1" }), home: noop, layout: noop, nextCommand: noop,
    openOverlay: noop, panes: () => paneList, props: noop, readTextFile: noop,
    run: (name, args) => commands.push({ name, args }), setShared: noop,
    settings: noop, shared: noop, spaces: noop, terminals: noop, theme: noop,
  });
  const load = (name) => {
    if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, new URL("../mods/herdr-plus-edits/", import.meta.url)), "utf8")));
    return modules.get(name);
  };
  const main = load("./main.js");
  await main.link(load);
  await main.evaluate();
  const state = new main.namespace.default();
  const escape = { key: "escape", modifiers: {} };
  state.tabId = "tab-1";
  state.view = { path: "test.md" };
  assert.equal(state.handleDiffKey(escape, {}), true);
  assert.deepEqual(commands.pop(), { name: "pane.close", args: { pane: "diff-pane" } });
  assert.equal(state.handleDiffKey({ key: "escape", modifiers: { control: true } }, {}), false);

  state.typing = false;
  state.opening = { tab: "tab-1", seq: 1 };
  assert.equal(state.handleSidebarKey(escape, {}), true);
  assert.equal(state.opening, null);
  assert.deepEqual(commands.pop(), { name: "pane.close", args: { pane: "diff-pane" } });
  paneList = [paneList[0]];
  assert.equal(state.handleSidebarKey(escape, {}), false);
  let focused = false;
  state.typing = true;
  state.handle = { focus: () => { focused = true; } };
  assert.equal(state.handleSidebarKey(escape, {}), true);
  assert.equal(focused, true);
  assert.equal(state.typing, false);
  assert.deepEqual(commands, []);
  assert.equal(state.panelShown(), false);
  state.overlay = "dialog";
  assert.equal(state.panelShown(), true, "standalone overlay does not require the layout stack");
});

test("default view initializes and renders with empty props", async () => {
  const modules = new Map();
  const element = () => {
    const node = new Proxy({}, { get: (_target, key) => key === "when"
      ? (condition, fn) => condition ? fn(node) : node
      : () => node });
    return node;
  };
  const noop = () => {};
  function mock(name, values) {
    modules.set(name, new SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }));
  }
  mock("gpui-kit", { View: class {}, div: element, image: element, svg: element });
  mock("gpui-base", { v_flex: element, h_flex: element, InputState: { new: () => ({ on: noop }) }, Input: { new: element }, TextView: {} });
  mock("herdr", {
    appHome: noop, checking: () => true, closeOverlay: noop, exec: noop,
    focused: () => ({}), home: () => "/home", layout: () => ({}), nextCommand: noop,
    openOverlay: noop, panes: () => [], props: () => ({}), readTextFile: noop,
    run: noop, setShared: noop, settings: () => ({}), shared: noop, spaces: () => [],
    terminals: () => [], theme: () => ({}),
  });
  const load = (name) => {
    if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, new URL("../mods/herdr-plus-edits/", import.meta.url)), "utf8")));
    return modules.get(name);
  };
  const main = load("./main.js");
  await main.link(load);
  await main.evaluate();
  const view = new main.namespace.default();
  const cx = { focus_handle: () => ({ focus: noop, is_focused: () => false }) };
  view.init({}, cx);
  assert.ok(view.render(cx));
});
