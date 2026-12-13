import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

test("default sessions renders with empty props and no layout panel", async () => {
  const modules = new Map();
  const node = () => {
    const el = new Proxy({}, { get: (_target, key) => key === "when"
      ? (condition, fn) => condition ? fn(el) : el : () => el });
    return el;
  };
  const noop = () => {};
  function mock(name, values) {
    modules.set(name, new SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }));
  }
  mock("gpui-kit", { View: class {}, div: node, svg: node, image: node });
  mock("gpui-base", { v_flex: node, h_flex: node, InputState: { new: () => ({ on: noop }) }, Input: { new: node }, Scrollbar: { new: node, vertical: node } });
  mock("herdr", {
    appHome: noop, checking: () => true, closeOverlay: noop, exec: noop, focused: () => ({}),
    home: () => "/home", layout: () => ({}), machines: () => [], nextCommand: noop, notify: noop,
    openOverlay: noop, panes: () => [], props: () => ({}), readTextFile: noop, run: noop,
    setShared: noop, settings: () => ({}), shared: noop, spaces: () => [], terminals: () => [],
    theme: () => ({}), window: () => ({ visible: true, active: true }),
  });
  const load = (name) => {
    if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, new URL("../mods/herdr-plus-sessions/", import.meta.url)), "utf8")));
    return modules.get(name);
  };
  const main = load("./main.js");
  await main.link(load);
  await main.evaluate();
  const view = new main.namespace.default();
  const cx = { focus_handle: () => ({ focus: noop }) };
  view.init({}, cx);
  assert.ok(view.render(cx));
});
