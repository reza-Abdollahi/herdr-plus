// Run with: node --experimental-vm-modules --test mods/herdr-plus-pane/pane.test.mjs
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
      if (prop === "on_key_down") return (fn) => { target.handlers.on_key_down = fn; return proxy; };
      if (prop === "on_hover") return (fn) => { target.handlers.on_hover = fn; return proxy; };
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

async function loadPane(options = {}) {
  const runs = [];
  const overlays = [];
  const sharedState = options.sharedState ?? {};
  const herdrExports = {
    appHome: () => "/tmp/herdr",
    panes: () => options.panes ?? [],
    props: () => options.props ?? { pane: options.paneId ?? "p1" },
    run: (name, args) => {
      runs.push({ name, args });
      const allSpaces = typeof options.spaces === "function" ? options.spaces() : options.spaces ?? [];
      if (name === "space.select") {
        for (const space of allSpaces) space.active = space.id === args.id;
      } else if (name === "tab.select") {
        for (const space of allSpaces) {
          if (!space.active) continue;
          for (const tab of space.tabs) tab.active = tab.id === args.id;
        }
      }
    },
    spaces: () => typeof options.spaces === "function" ? options.spaces() : options.spaces ?? [],
    terminals: () => options.terminals ?? [],
    openOverlay: (spec) => { overlays.push(spec); return "ov1"; },
    closeOverlay: (id) => { overlays.push({ close: id }); },
    theme: () => options.theme ?? {
      background: "#181a1f", border: "#2a2d36", hover: "#333742",
      foreground: "#f0f2f5", muted: "#a0a6b2", dim: "#707682", accent: "#61afef",
      working: "#e5c07b", blocked: "#e06c75", done: "#98c379",
    },
    home: () => "/Users/test",
    layout: () => (typeof options.layout === "function" ? options.layout() : (options.layout ?? { id: "root", children: [] })),
    layoutOptions: () => (typeof options.layoutOptions === "function" ? options.layoutOptions() : (options.layoutOptions ?? {})),
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    hc: async () => ({ code: 1, stdout: "", stderr: "" }),
    notify: () => {},
    nextCommand: () => new Promise(() => {}),
    readTextFile: async () => null,
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = v; },
    checking: () => true,
    window: () => ({ platform: "macos" }),
  };

  const gpuiKit = new SyntheticModule(["View", "div", "svg", "image"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeMockElement("div"));
    this.setExport("svg", (src) => { const el = makeMockElement("svg"); el.props.src = src; return el; });
    this.setExport("image", (src) => { const el = makeMockElement("image"); el.props.src = src; return el; });
  });
  const gpuiBase = new SyntheticModule(["h_flex", "v_flex"], function () {
    this.setExport("h_flex", () => makeMockElement("h_flex"));
    this.setExport("v_flex", () => makeMockElement("v_flex"));
  });
  const herdrMod = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [k, v] of Object.entries(herdrExports)) this.setExport(k, v);
  });

  const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-pane/main.js", import.meta.url), "utf8"));
  await mod.link((specifier) => {
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-pane/_kit/ui-tokens.js", import.meta.url), "utf8"));
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await mod.evaluate();

  const Pane = mod.namespace.default;
  const view = new Pane();
  view.init({}, { spawn: () => {}, focus_handle: () => ({ focus() {} }) });
  return { view, ns: mod.namespace, runs, overlays, sharedState };
}

test("herdr-pane renders branch, clickable zoom indicator, terminal ID, and program_background contrast with fallback", async () => {
  let joined = false;
  let programBg = null;
  const paneList = [
    {
      pane: "p1", terminal: "t4", tab: "tb1", title: "Session X", name: null,
      cwd: "/Users/test/repo", branch: "feat/look-options", status: "working",
      app: "opencode", program: { key: "opencode", name: "OpenCode", icon: "icons/opencode.svg", tint: true, agent: true },
      focused: true, zoomed: true, get program_background() { return programBg; },
    },
    { pane: "p2", terminal: "t5", tab: "tb1", title: "zsh", program: { key: "shell", name: "zsh", shell: true } },
  ];

  const { view, ns, runs } = await loadPane({
    panes: paneList,
    layoutOptions: () => ({ joined_panes: joined }),
  });

  const cx = { notify() {}, stop_propagation() {} };
  // Custom mode: shows terminal id, title, zoom pill, folder · branch, and header background/border
  let tree = view.render(cx);
  const text = collectText(tree);
  assert.ok(text.includes("t4"));
  assert.ok(text.includes("Session X"));
  assert.ok(text.includes("Zoomed · 2 panes"));
  assert.ok(text.includes("~/repo · feat/look-options"));
  assert.equal(tree.props.bg, "#181a1f");
  assert.equal(tree.props.border_b, 1);

  // Clicking zoom pill restores all panes via pane.zoom
  findById(tree, "ph-zoomed-p1").handlers.on_click({}, cx);
  assert.deepEqual(runs, [{ name: "pane.zoom", args: { pane: "p1" } }]);

  // Joined mode with dark program_background: drops own bg/border and uses light contrasting ink
  joined = true;
  programBg = "#0b1024";
  tree = view.render(cx);
  assert.equal(tree.props.bg, undefined);
  assert.equal(tree.props.border_b, undefined);
  assert.equal(findById(tree, "ph-zoomed-p1").props.text_color, "#ffffff");

  // Joined mode with light program_background: uses dark contrasting ink
  programBg = "#f1f5f9";
  tree = view.render(cx);
  assert.equal(tree.props.bg, undefined);
  assert.equal(findById(tree, "ph-zoomed-p1").props.text_color, "#000000");

  // Joined mode fallback when program_background is null: uses theme background & accent
  programBg = null;
  tree = view.render(cx);
  assert.equal(tree.props.bg, "#181a1f");
  assert.equal(findById(tree, "ph-zoomed-p1").props.text_color, "#61afef");
  assert.equal(ns.programInk({ a: 1 }, "not-hex").a, 1);
});

test("side-chat button appears and disappears with the hover-only pane controls", async () => {  const { view } = await loadPane({
    panes: [{
      pane: "p1", terminal: "t4", tab: "tb1", title: "Session X", status: "working",
      app: "opencode", program: { key: "opencode", name: "OpenCode", agent: true },
    }],
  });
  const cx = { notify() {}, stop_propagation() {} };

  let tree = view.render(cx);
  assert.equal(findById(tree, "ph-side-p1"), null);

  const header = findById(tree, "pane-head-p1");
  header.handlers.on_hover(true, cx);
  tree = view.render(cx);
  assert.ok(findById(tree, "ph-side-p1"));
  assert.ok(findById(tree, "ph-r-p1"));

  header.handlers.on_hover(false, cx);
  tree = view.render(cx);
  assert.equal(findById(tree, "ph-side-p1"), null);
});

const MOVE_PANES = [
  {
    pane: "p1", terminal: "t4", tab: "tb1", title: "Session X", name: null,
    cwd: "/Users/test/repo", status: null,
    program: { key: "shell", name: "zsh", icon: "icons/shell.svg", tint: true, shell: true },
    focused: true, zoomed: false,
  },
];
const MOVE_SPACES = [{
  id: "sp1", active: true, machine: null, name: "repo",
  tabs: [
    { id: "tb1", index: 1, name: "One", named: true, panes: 1, active: true },
    { id: "tb2", index: 2, name: "Two", named: true, panes: 2, active: false },
  ],
}];

test("picker lists tabs by the same live name the tab bar shows", async () => {
  const panes = [{
    pane: "p1", terminal: "t4", tab: "tb1", title: "Session X", name: null,
    cwd: "/Users/test/repo", status: null,
    program: { key: "shell", name: "zsh", icon: "icons/shell.svg", tint: true, shell: true },
    focused: true, zoomed: false,
  }, {
    pane: "p2", terminal: "t5", tab: "tb3", title: "fix login bug", name: null,
    cwd: "/Users/test/repo", status: "idle",
    program: { key: "opencode", name: "OpenCode", icon: "icons/opencode.svg", tint: true, agent: true },
    focused: false, zoomed: false,
  }];
  const spaces = [{
    id: "sp1", active: true, machine: null, name: "repo",
    tabs: [
      { id: "tb1", index: 1, name: "1", named: false, panes: 1, active: true },
      { id: "tb3", index: 3, name: "3", named: false, panes: 1, active: false },
    ],
  }];
  const props = { part: "move-menu", pane: "p1", terminal: "t4", tab: "tb1", space: "sp1", overlay: "ov1" };
  const { ns } = await loadPane({ panes, spaces, props });
  const view = new ns.default();
  const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }) };
  view.init(props, cx);
  const text = collectText(view.render({ notify() {}, stop_propagation() {} }));
  assert.ok(text.includes("fix login bug"), `expected live agent title, got: ${text}`);
  assert.ok(!text.includes("3"), `expected no bare tab number, got: ${text}`);
});

test("move-to-tab button opens the picker for this pane's space", async () => {
  const { view, overlays } = await loadPane({ panes: MOVE_PANES, spaces: MOVE_SPACES });
  const cx = { notify() {}, stop_propagation() {} };
  let tree = view.render(cx);
  assert.equal(findById(tree, "ph-move-p1"), null);

  findById(tree, "pane-head-p1").handlers.on_hover(true, cx);
  tree = view.render(cx);
  assert.ok(findById(tree, "ph-move-p1"));
  findById(tree, "ph-move-p1").handlers.on_click({}, cx);

  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, "herdr-plus-pane");
  assert.equal(overlays[0].kind, "popup");
  assert.equal(overlays[0].width, 236);
  assert.deepEqual(overlays[0].props,
    { part: "move-menu", pane: "p1", terminal: "t4", tab: "tb1", space: "sp1" });
});

test("move-to-tab picker lists other tabs and moves the pane there after it detaches", async () => {
  const panes = [...MOVE_PANES];
  const props = { part: "move-menu", pane: "p1", terminal: "t4", tab: "tb1", space: "sp1", overlay: "ov1" };
  const { ns, runs, overlays } = await loadPane({ panes, spaces: MOVE_SPACES, props });
  const view = new ns.default();
  const timers = [];
  // Rendering must not hand out work: its context is stale by click time.
  const renderCx = { notify() {}, stop_propagation() {} };
  const cx = {
    notify() {}, stop_propagation() {},
    focus_handle: () => ({ focus() {} }),
    timer: { every(_ms, fn) { const task = { cancel() { task.cancelled = true; } }; timers.push({ fn, task }); return task; } },
  };
  view.init(props, cx);
  const tree = view.render(renderCx);
  assert.ok(findById(tree, "pane-move-0"));
  assert.ok(collectText(tree).includes("Two"));
  assert.ok(collectText(tree).includes("New tab"));

  findById(tree, "pane-move-0").handlers.on_click({}, cx);
  assert.deepEqual(runs, [{ name: "terminal.park", args: { terminal: "t4" } }]);

  // Still attached: nothing happens yet.
  timers[0].fn(cx);
  assert.equal(runs.length, 1);

  // Parked: show the target tab, then keep the terminal as a split there.
  panes.length = 0;
  timers[0].fn(cx);
  assert.deepEqual(runs.slice(1), [
    { name: "tab.select", args: { id: "tb2" } },
    { name: "terminal.keep", args: { terminal: "t4", place: "right" } },
  ]);

  // Attached in the target tab: close the popup and the now-empty source tab.
  panes.push({ pane: "p9", terminal: "t4", tab: "tb2" });
  timers[0].fn(cx);
  assert.ok(timers[0].task.cancelled);
  assert.deepEqual(runs.at(-1), { name: "tab.close", args: { id: "tb1", confirmed: true } });
  assert.deepEqual(overlays.at(-1), { close: "ov1" });
});

test("new-tab choice keeps the terminal as its own tab", async () => {
  const panes = [...MOVE_PANES];
  const props = { part: "move-menu", pane: "p1", terminal: "t4", tab: "tb1", space: "sp1", overlay: "ov1" };
  const { ns, runs } = await loadPane({ panes, spaces: MOVE_SPACES, props });
  const view = new ns.default();
  const timers = [];
  const renderCx = { notify() {}, stop_propagation() {} };
  const cx = {
    notify() {}, stop_propagation() {},
    focus_handle: () => ({ focus() {} }),
    timer: { every(_ms, fn) { const task = { cancel() {} }; timers.push({ fn, task }); return task; } },
  };
  view.init(props, cx);
  const tree = view.render(renderCx);
  findById(tree, "pane-move-1").handlers.on_click({}, cx);
  panes.length = 0;
  timers[0].fn(cx);
  assert.deepEqual(runs.at(-1), { name: "terminal.keep", args: { terminal: "t4", place: "tab" } });
});

test("pin button docks terminal on right side and unpin removes dock", async () => {
  let layoutTree = {
    id: "root",
    type: "row",
    children: [
      { id: "sidebar", type: "column", children: [] },
      {
        id: "work", type: "column", children: [
          { id: "tabs", type: "block", content: { mod: "herdr-plus-tabs" } },
          { id: "work-body", type: "row", children: [
            { id: "main", type: "block", content: { tab: "active" } },
            { id: "panel", type: "column", children: [] },
          ] },
        ],
      },
    ],
  };
  const pane = {
    pane: "p1", terminal: "t1", tab: "tb1", title: "zsh", name: null,
    cwd: "/Users/test/repo", branch: "main", status: "idle",
    program: { key: "shell", name: "zsh", shell: true, agent: false },
    focused: true, zoomed: false,
  };
  const { view, runs, sharedState } = await loadPane({
    panes: [pane],
    spaces: [{ id: "sp1", active: true, tabs: [{ id: "tb1", active: true }] }],
    terminals: [{ address: "t1", state: "live", cwd: "/Users/test/repo" }],
    layout: () => layoutTree,
  });
  view.hovered = true;
  const timers = [];
  const cx = {
    notify() {}, stop_propagation() {},
    timer: { every(_ms, fn) { const task = { cancel() {} }; timers.push({ fn, task }); return task; } },
  };
  const tree = view.render(cx);
  const pin = findById(tree, "ph-pin-p1");
  assert.ok(pin, "pin button should render");
  pin.handlers.on_click({}, cx);
  assert.equal(sharedState["herdr.pinnedPane"].terminal, "t1");
  const set = runs.find((r) => r.name === "layout.set");
  assert.ok(set, "pin should update layout");
  layoutTree = set.args.layout;
  const findLayout = (n, id) => { if (!n || typeof n !== "object") return null; if (n.id === id) return n; for (const c of n.children ?? []) { const f = findLayout(c, id); if (f) return f; } return null; };
  const dock = findLayout(layoutTree, "pinned-dock");
  assert.ok(dock, "docked pane should exist");
  assert.equal(dock.children[1].content.terminal, "t1");
  assert.equal(dock.background, "background");
  assert.deepEqual(dock.border, { width: 1, color: "border" });
  assert.deepEqual(dock.focus, { border: { width: 1, color: "accent" } });
  assert.equal(dock.radius, 10);
  assert.deepEqual(dock.children[1].border, { width: 1, color: "border" });
  assert.deepEqual(dock.children[1].focus, { border: { width: 1, color: "accent" } });
  assert.equal(dock.children[1].border.width, dock.children[1].focus.border.width);

  // When pinned, pin button remains visible even when not hovered.
  view.hovered = false;
  const tree2 = view.render(cx);
  assert.ok(findById(tree2, "ph-pin-p1"), "pin/unpin button should stay visible while pinned");

  // Unpin from docked header.
  const { view: dockView, runs: dockRuns, sharedState: dockState } = await loadPane({
    panes: [{ pane: "ph1", terminal: null, mod: "pin-pane-placeholder", tab: "tb1" }],
    spaces: [{ id: "sp1", active: true, tabs: [{ id: "tb1", active: true }] }],
    terminals: [{ address: "t1", state: "live", cwd: "/Users/test/repo" }],
    layout: () => layoutTree,
    props: { pane: "p1", pinned: true, terminal: "t1" },
    sharedState: { "herdr.pinnedPane": {
      ...sharedState["herdr.pinnedPane"], phase: "pinned", placeholderPane: "ph1", pendingUnpin: false,
    } },
  });
  dockView.hovered = true;
  const dockTree = dockView.render(cx);
  const unpin = findById(dockTree, "ph-pin-p1");
  assert.ok(unpin, "unpin button should render");
  unpin.handlers.on_click({}, cx);
  assert.equal(dockState["herdr.pinnedPane"].terminal, "t1");
  assert.ok(dockRuns.some((r) => r.name === "pin-pane-placeholder.unpin"),
    "unpin should be handed to the persistent placeholder coordinator");
  assert.equal(dockRuns.some((r) => r.name === "pane.close"), false,
    "the dock header must not close a pane before the coordinator restores the terminal");
});

test("unpin routes to the pinned tab when another tab in the same space is shown", async () => {
  const spaces = [{
    id: "sp1", active: true, tabs: [
      { id: "tb1", active: false },
      { id: "tb2", active: true },
    ],
  }];
  const sharedState = { "herdr.pinnedPane": {
    terminal: "t1", pane: "source", tab: "tb1", space: "sp1", placeholderPane: "ph1",
    phase: "pinned", pinId: "pin-same-space",
  } };
  const { view, runs } = await loadPane({
    panes: [{ pane: "ph1", terminal: null, mod: "pin-pane-placeholder", tab: "tb1" }],
    spaces,
    sharedState,
  });
  const timers = [];
  const cx = {
    notify() {},
    timer: { every(_ms, fn) { const task = { cancelled: false, cancel() { this.cancelled = true; } }; timers.push({ fn, task }); return task; } },
  };

  view.unpinPane(cx);

  assert.deepEqual(runs, [{ name: "tab.select", args: { id: "tb1" } }]);
  assert.equal(timers.length, 1);
  assert.equal(runs.some((run) => run.name === "pin-pane-placeholder.unpin"), false,
    "do not message the placeholder until its tab is the shown tab");

  timers[0].fn(cx);
  assert.deepEqual(runs, [
    { name: "tab.select", args: { id: "tb1" } },
    { name: "pin-pane-placeholder.unpin", args: undefined },
  ]);
  assert.ok(timers[0].task.cancelled);
});

test("unpin switches to the pinned space and tab before messaging its placeholder", async () => {
  const spaces = [
    { id: "sp1", active: false, tabs: [
      { id: "tb1", active: false },
      { id: "tb2", active: true },
    ] },
    { id: "sp2", active: true, tabs: [{ id: "tb3", active: true }] },
  ];
  const sharedState = { "herdr.pinnedPane": {
    terminal: "t1", pane: "source", tab: "tb1", space: "sp1", placeholderPane: "ph1",
    phase: "pinned", pinId: "pin-other-space",
  } };
  const { view, runs } = await loadPane({
    panes: [{ pane: "ph1", terminal: null, mod: "pin-pane-placeholder", tab: "tb1" }],
    spaces,
    sharedState,
  });
  const timers = [];
  const cx = {
    notify() {},
    timer: { every(_ms, fn) { const task = { cancelled: false, cancel() { this.cancelled = true; } }; timers.push({ fn, task }); return task; } },
  };

  view.unpinPane(cx);
  assert.deepEqual(runs, [{ name: "space.select", args: { id: "sp1" } }]);

  timers[0].fn(cx);
  assert.deepEqual(runs.slice(0, 2), [
    { name: "space.select", args: { id: "sp1" } },
    { name: "tab.select", args: { id: "tb1" } },
  ]);
  assert.equal(runs.some((run) => run.name === "pin-pane-placeholder.unpin"), false);

  timers[0].fn(cx);
  assert.deepEqual(runs.at(-1), { name: "pin-pane-placeholder.unpin", args: undefined });
  assert.ok(timers[0].task.cancelled);
});

test("pin waits for the split placeholder instead of parking the source immediately", async () => {
  const pane = {
    pane: "p1", terminal: "t1", tab: "tb1", title: "zsh", name: null,
    cwd: "/Users/test/repo", branch: null, status: null,
    program: { key: "shell", name: "zsh", shell: true, agent: false },
    focused: true, zoomed: false,
  };
  const sibling = { pane: "p2", terminal: "t2", tab: "tb1", title: "zsh", program: { key: "shell", name: "zsh", shell: true } };
  const panes = [pane, sibling];
  const { view, runs, sharedState } = await loadPane({ panes });
  const timers = [];
  const cx = {
    notify() {},
    timer: { every(_ms, fn) { const task = { cancelled: false, cancel() { this.cancelled = true; } }; timers.push({ fn, task }); return task; } },
  };

  view.pinPane(pane, cx);

  const split = runs.find((r) => r.name === "pane.split");
  assert.ok(split, "pin should create the placeholder pane");
  assert.equal(split.args.pane, "p2",
    "split a sibling first so swapping the placeholder preserves the source pane's slot");
  assert.equal(sharedState["herdr.pinnedPane"].restorePane, "p2");
  assert.equal(runs.some((r) => r.name === "terminal.park"), false,
    "the source terminal must not be parked before the split has produced a placeholder");

  panes.push({ pane: "ph1", terminal: null, mod: "pin-pane-placeholder", tab: "tb1" });
  timers[0].fn(cx);
  assert.equal(timers[0].task.cancelled, true, "the source header should hand off after the placeholder appears");
  assert.equal(runs.some((r) => r.name === "pane.close"), false,
    "pinning one terminal must never close its sibling panes");
});
