import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RADIUS, stroke, strokeColor } from "../mods/herdr-plus-quick-open/_kit/ui-tokens.js";

test("Tab and Enter navigate folders; Enter on a file opens the viewer", async () => {
  let handler;
  const element = () => {
    let proxy;
    proxy = new Proxy({}, { get: (_target, key) => {
      if (key === "on_key_down") return (fn) => { handler = fn; return proxy; };
      if (key === "when") return (condition, fn) => { if (condition) fn(proxy); return proxy; };
      return () => proxy;
    }});
    return proxy;
  };
  const input = {
    text: "", handlers: {}, value() { return this.text; }, set_value(value) { this.text = value; },
    set_selected_range(value) { this.selection = value; }, focus() {}, release() {},
    on(name, fn) { this.handlers[name] = fn; },
  };
  const commands = [];
  const calls = [];
  let spaceId = "space";
  let isChecking = false;
  globalThis.quickOpenTest = {
    View: class {}, div: element, svg: element, v_flex: element, h_flex: element,
    InputState: { new: () => input }, Input: { new: element }, ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
    checking: () => isChecking, closeOverlay: (id) => calls.push(id), exec: async () => {},
    props: () => ({ overlay: "overlay" }), run: (...args) => commands.push(args),
    spaces: () => [{ id: spaceId, machine: null, folder: "/workspace", active: true }],
    theme: () => new Proxy({}, { get: () => "color" }), SEARCH: "", RADIUS, stroke, strokeColor,
  };
  const source = readFileSync(new URL("../mods/herdr-plus-quick-open/main.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "")
    .replace('const basename', 'const { View, div, svg, v_flex, h_flex, InputState, Input, ScrollHandle, checking, closeOverlay, exec, props, run, spaces, theme, SEARCH, RADIUS, stroke, strokeColor } = globalThis.quickOpenTest;\nconst basename');
  const { default: QuickOpen, filenameParts, QueryMemory } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  assert.deepEqual(filenameParts("support.agent.md", [[0, 7], [13, 16]]), [
    { text: "support", matched: true }, { text: ".agent", matched: false }, { text: ".md", matched: true },
  ]);
  assert.deepEqual(filenameParts("😀support.agent.md", [[2, 9], [15, 18]]), [
    { text: "😀", matched: false }, { text: "support", matched: true },
    { text: ".agent", matched: false }, { text: ".md", matched: true },
  ]);
  assert.deepEqual(filenameParts("folder/"), [{ text: "folder/", matched: false }]);
  const cx = { timer: { after() {} }, focus_handle: () => ({}), notify() {}, stop_propagation() { this.stopped = true; } };
  const view = new QuickOpen();
  view.init({}, cx);
  view.items = [{ path: "/workspace/only folders", folder: true }];
  view.render();
  handler({ key: "tab", modifiers: {} }, cx);
  assert.equal(input.value(), "/workspace/only folders/");
  assert.equal(input.selection.start, input.value().length);
  assert.equal(cx.stopped, true);
  assert.equal(view.loading, true);
  view.items = [{ path: "/workspace/only folders/child", folder: true }];
  input.handlers.submit({}, cx);
  assert.equal(input.value(), "/workspace/only folders/child/");
  view.items = [{ path: "/workspace/only folders/child/file.md", folder: false }];
  input.handlers.submit({}, cx);
  assert.deepEqual(calls, ["overlay"]);
  assert.equal(commands[0][0], "tab.new");
  assert.equal(commands[0][1].props.file.path, "/workspace/only folders/child/file.md");

  // Pure memory: inactivity TTL, explicit clearing, space isolation, and a fresh session.
  const memory = new QueryMemory();
  const ttl = 15 * 60 * 1000;
  memory.remember("space", "  automation  ", 100);
  memory.remember("remote/space", "remote query", 100);
  assert.equal(memory.recall("space", 100 + ttl - 1), "  automation  ");
  assert.equal(memory.recall("remote/space", 100), "remote query");
  assert.equal(memory.recall("other", 100), "");
  assert.equal(new QueryMemory().recall("space", 100), "");
  assert.equal(memory.recall("space", 100 + ttl), "");
  memory.remember("space", "new phrase", 200);
  memory.remember("space", "   ", 201);
  assert.equal(memory.recall("space", 202), "");
  memory.remember("space", "clock changed", 300);
  assert.equal(memory.recall("space", 299), "");

  // Closing/recreating the actual view restores, selects, and schedules the phrase.
  input.set_value("automation management");
  input.handlers.change({}, cx);
  view.close();
  input.set_value("");
  const reopened = new QuickOpen();
  reopened.init({}, cx);
  assert.equal(input.value(), "automation management");
  assert.deepEqual(input.selection, { start: 0, end: 21 });
  assert.equal(reopened.loading, true);

  spaceId = "other-space";
  input.set_value("");
  const other = new QuickOpen();
  other.init({}, cx);
  assert.equal(input.value(), "");
  spaceId = "space";
  isChecking = true;
  input.set_value("");
  const checked = new QuickOpen();
  checked.init({}, cx);
  assert.equal(input.value(), "");
  checked.close();
  isChecking = false;
  input.set_value("");
  const afterCheck = new QuickOpen();
  afterCheck.init({}, cx);
  assert.equal(input.value(), "automation management");
  input.set_value("");
  input.handlers.change({}, cx);
  afterCheck.close();
  const cleared = new QuickOpen();
  cleared.init({}, cx);
  assert.equal(input.value(), "");
  delete globalThis.quickOpenTest;
});
