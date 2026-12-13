// Run with: node --experimental-vm-modules --test mods/herdr-plus-spaces/spaces.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

function makeMockElement(kind) {
  const el = { kind, idValue: null, props: {}, handlers: {}, _children: [] };
  const proxy = new Proxy(el, {
    get(target, prop) {
      if (prop === "id") return (v) => { target.idValue = v; return proxy; };
      if (prop === "child") return (c) => { if (c !== undefined && c !== null && c !== false) target._children.push(c); return proxy; };
      if (prop === "children") return (arr) => { for (const c of arr ?? []) if (c !== undefined && c !== null && c !== false) target._children.push(c); return proxy; };
      if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (prop === "on_click") return (fn) => { target.handlers.on_click = fn; return proxy; };
      if (prop === "on_mouse_down") return (btn, fn) => { target.handlers[`on_mouse_down:${btn}`] = fn; return proxy; };
      if (prop === "on_mouse_up") return (btn, fn) => { target.handlers[`on_mouse_up:${btn}`] = fn; return proxy; };
      if (prop === "on_mouse_move") return (fn) => { target.handlers.on_mouse_move = fn; return proxy; };
      if (prop === "on_window_mouse_move") return (fn) => { target.handlers.on_window_mouse_move = fn; return proxy; };
      if (prop === "on_size_change") return (fn) => { target.handlers.on_size_change = fn; return proxy; };
      if (prop === "tooltip") return (text) => { target.props.tooltip = text; return proxy; };
      if (prop in target) return target[prop];
      return (...args) => {
        target.props[String(prop)] = args.length <= 1 ? args[0] : args;
        return proxy;
      };
    },
  });
  return proxy;
}

function findById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.idValue === id) return node;
  for (const child of node._children ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function collectText(node, out = []) {
  if (typeof node === "string") { out.push(node); return out; }
  if (!node || typeof node !== "object") return out;
  for (const child of node._children ?? []) collectText(child, out);
  return out;
}

async function loadSpaces(options = {}) {
  const sharedState = new Map(Object.entries(options.shared ?? {}));
  const runs = [];
  const hcCalls = [];
  let timerCount = 0;

  globalThis.localStorage = {
    _map: new Map(),
    getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
    setItem(k, v) { this._map.set(k, String(v)); },
  };

  const gpuiKit = new SyntheticModule(["View", "div", "svg", "image"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeMockElement("div"));
    this.setExport("svg", (src) => { const el = makeMockElement("svg"); el.props.src = src; return el; });
    this.setExport("image", () => makeMockElement("image"));
  });
  const gpuiBase = new SyntheticModule(["v_flex", "h_flex", "ScrollHandle"], function () {
    this.setExport("v_flex", () => makeMockElement("v_flex"));
    this.setExport("h_flex", () => makeMockElement("h_flex"));
    this.setExport("ScrollHandle", { new: () => ({ scroll_to_item: () => {} }) });
  });
  const herdrExports = {
    spaces: () => options.spaces ?? [
      { id: "sp1", name: "api", active: true, status: "blocked", folder: "/tmp/api", machine: null, tabs: [{ id: "t1" }] },
      { id: "sp2", name: "🚀 web", active: false, status: "idle", folder: "/tmp/web", machine: null, tabs: [{ id: "t2" }] },
    ],
    machines: () => [{ name: null, layout: "ready" }],
    panes: () => [],
    run: (name, args) => runs.push({ name, args }),
    openOverlay: () => {},
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    hc: async (args) => { hcCalls.push(args); return { code: 0, stdout: '{"machines":[]}', stderr: "" }; },
    theme: () => ({
      chrome: "#111111", foreground: "#ffffff", muted: "#aaaaaa", dim: "#777777",
      hover: "#333333", selected: "#444444", accent: "#5b8def",
      ansi1: "#e06c75", ansi2: "#98c379", ansi3: "#e5c07b", ansi4: "#61afef", ansi5: "#c678dd", ansi6: "#56b6c2",
      blocked: "#ff5555", done: "#50fa7b", working: "#f1fa8c", idle: "#888888", unknown: "#666666",
    }),
    shared: (k) => sharedState.get(k),
    setShared: (k, v) => sharedState.set(k, v),
    watchFolder: () => ({ cancel() {} }),
    window: () => options.window ?? { platform: "macos", visible: true, active: true },
    layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: options.sidebarWidth ?? 268 } }] }),
    checking: () => options.checking ?? true,
    layoutOptions: () => (typeof options.layoutOptions === "function" ? options.layoutOptions() : (options.layoutOptions ?? {})),
    keys: () => [{ section: "global", action: "app.palette", keys: "cmd-shift-p" }],
  };
  const herdrMod = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [k, v] of Object.entries(herdrExports)) this.setExport(k, v);
  });

  const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-spaces/main.js", import.meta.url), "utf8"));
  await mod.link((specifier) => {
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-spaces/_kit/ui-tokens.js", import.meta.url), "utf8"));
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await mod.evaluate();

  const Spaces = mod.namespace.default;
  const view = new Spaces();
  view.init({}, {
    spawn: () => {},
    timer: { every: () => { timerCount++; } },
    notify: () => {},
  });
  return { view, ns: mod.namespace, hcCalls, getTimerCount: () => timerCount, runs };
}

test("checking() avoids calling hc or registering timers in init", async () => {
  const { hcCalls, getTimerCount } = await loadSpaces({ checking: true });
  assert.equal(hcCalls.length, 0);
  assert.equal(getTimerCount(), 0);
});

test("space_marks defaults to letter/leading-emoji and switches to color dots in expanded and rail", async () => {
  let spaceMarks = "letter";
  const { view, ns } = await loadSpaces({
    sidebarWidth: 268,
    layoutOptions: () => ({ space_marks: spaceMarks }),
  });
  assert.equal(ns.spaceAvatar("api"), "A");
  assert.equal(ns.spaceAvatar("🚀 web"), "🚀");
  assert.equal(ns.lettersOn({}), true);
  assert.equal(ns.lettersOn({ space_marks: "color" }), false);

  // Expanded letter mode (default): shows letter/emoji square + full name + [1]/[2]
  let tree = view.render();
  let sp1 = findById(tree, "space-sp1");
  let sp2 = findById(tree, "space-sp2");
  assert.deepEqual(collectText(sp1), ["A", "api", "[1]"]);
  assert.deepEqual(collectText(sp2), ["🚀", "🚀 web", "[2]"]);

  // Expanded color mode: dot for plain name (no letter), emoji mark for emoji name (no duplicate emoji in label)
  spaceMarks = "color";
  tree = view.render();
  sp1 = findById(tree, "space-sp1");
  sp2 = findById(tree, "space-sp2");
  assert.deepEqual(collectText(sp1), ["api", "[1]"]);
  assert.deepEqual(collectText(sp2), ["🚀", "web", "[2]"]);
});

test("rail mode retains space index and switches space marks between letter/emoji and color dot", async () => {
  let spaceMarks = "letter";
  const { view } = await loadSpaces({
    sidebarWidth: 76,
    layoutOptions: () => ({ space_marks: spaceMarks }),
  });

  // Rail + letter mode: retains rail index ("1", "2") AND letter/emoji mark AND status glyph
  let tree = view.render();
  let sp1 = findById(tree, "space-sp1");
  let sp2 = findById(tree, "space-sp2");
  assert.deepEqual(collectText(sp1), ["A", "1", "●"]);
  assert.deepEqual(collectText(sp2), ["🚀", "2", "·"]);

  // Rail + color mode: retains rail index ("1", "2") AND shows color dot (no letter) / emoji + status glyph
  spaceMarks = "color";
  tree = view.render();
  sp1 = findById(tree, "space-sp1");
  sp2 = findById(tree, "space-sp2");
  assert.deepEqual(collectText(sp1), ["1", "●"]);
  assert.deepEqual(collectText(sp2), ["🚀", "2", "·"]);
});

test("joined macOS window reserves the title bar and puts Search or run above Spaces", async () => {
  const window = { platform: "macos", titlebar: "none", fullscreen: false };
  const { view, runs } = await loadSpaces({ window, layoutOptions: { joined_panes: true } });
  const tree = view.render();
  const search = findById(tree._children[0], "sheet-search");
  assert.deepEqual(collectText(search), ["Search or run", "⇧⌘P"]);
  search.handlers.on_click();
  assert.equal(runs.at(-1).name, "app.palette");
  window.fullscreen = true;
  assert.equal(findById(view.render(), "sheet-search"), null);
});
