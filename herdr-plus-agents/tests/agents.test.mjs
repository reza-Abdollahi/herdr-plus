// Run with: node --experimental-vm-modules --test mods/herdr-plus-agents/agents.test.mjs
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

async function loadAgents(options = {}) {
  const storage = options.storage ?? new Map();
  const runs = [];
  const agentOrders = [];

  globalThis.localStorage = {
    getItem(k) { return storage.has(k) ? storage.get(k) : null; },
    setItem(k, v) { storage.set(k, String(v)); },
    removeItem(k) { storage.delete(k); },
  };

  const gpuiKit = new SyntheticModule(["View", "div", "image", "svg"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeMockElement("div"));
    this.setExport("image", (src) => { const el = makeMockElement("image"); el.props.src = src; return el; });
    this.setExport("svg", (src) => { const el = makeMockElement("svg"); el.props.src = src; return el; });
  });
  const gpuiBase = new SyntheticModule(["v_flex", "h_flex"], function () {
    this.setExport("v_flex", () => makeMockElement("v_flex"));
    this.setExport("h_flex", () => makeMockElement("h_flex"));
  });

  const herdrExports = {
    agents: () => options.agents ?? [],
    terminals: () => options.terminals ?? [],
    panes: () => options.panes ?? [],
    focused: () => options.focused ?? null,
    spaces: () => options.spaces ?? [{ id: "sp1", name: "api", tabs: [{ id: "tb1", name: "1", named: false }] }],
    run: (name, args) => runs.push({ name, args }),
    theme: () => ({
      chrome: "#111111", foreground: "#ffffff", muted: "#aaaaaa", dim: "#777777",
      hover: "#333333", selected: "#444444", raised: "#333333", input: "#555555", border: "#222222",
      accent: "#5b8def", blocked: "#ff5555", done: "#50fa7b", working: "#f1fa8c", idle: "#888888",
    }),
    shared: (k) => options.shared?.[k],
    setAgentOrder: (list) => agentOrders.push(list),
    openOverlay: () => {},
    closeOverlay: () => {},
    props: () => ({}),
    window: () => ({ platform: "macos", visible: true }),
    layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: options.sidebarWidth ?? 268 } }] }),
    layoutOptions: () => (typeof options.layoutOptions === "function" ? options.layoutOptions() : (options.layoutOptions ?? {})),
    nextCommand: () => new Promise(() => {}),
    checking: () => options.checking ?? false,
    hc: async () => ({ code: 0, stdout: "", stderr: "" }),
    notify: () => {},
  };
  const herdrMod = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [k, v] of Object.entries(herdrExports)) this.setExport(k, v);
  });

  const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-agents/main.js", import.meta.url), "utf8"));
  await mod.link((specifier) => {
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-agents/_kit/ui-tokens.js", import.meta.url), "utf8"));
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await mod.evaluate();

  const Agents = mod.namespace.default;
  const createView = () => {
    const view = new Agents();
    view.init({}, { spawn: () => {}, timer: { every: () => {} }, notify: () => {} });
    return view;
  };
  return { createView, ns: mod.namespace, storage, runs, agentOrders };
}

test("helpers option show/folded respects persistent per-agent overrides, group fold separation, and blocked attention", async () => {
  const storage = new Map();
  let helpersOpt = "show";
  let helper1Status = "working";
  const agentList = [
    { address: "t1", pane: "p1", space: "sp1", space_name: "api", tab: "tb1", status: "working", seq: 2, pinned: false, focused: false, program: { name: "opencode", icon: "icons/opencode.svg", tint: true } },
    { address: "t2", pane: "p2", space: "sp1", space_name: "api", tab: "tb2", status: "idle", seq: 1, pinned: true, focused: false, program: { name: "claude", icon: "icons/claude.svg", tint: false } },
  ];
  const termList = () => [
    { address: "t1", state: "live" },
    { address: "t1w1", state: "live", parent: "t1", status: helper1Status, name: "helper-1", program: { name: "opencode" } },
    { address: "t2", state: "live" },
    { address: "t2w1", state: "live", parent: "t2", status: "idle", name: "helper-2", program: { name: "claude" } },
  ];

  const ctx = await loadAgents({
    storage,
    agents: agentList,
    terminals: termList(),
    spaces: [{ id: "sp1", name: "api", tabs: [{ id: "tb1", name: "1", named: false }, { id: "tb2", name: "2", named: false }] }],
    layoutOptions: () => ({ helpers: helpersOpt }),
  });
  // Patch terminals dynamically via getter-backed loader for status change:
  const dynamicCtx = await loadAgents({
    storage,
    agents: agentList,
    get terminals() { return termList(); },
    spaces: [{ id: "sp1", name: "api", tabs: [{ id: "tb1", name: "1", named: false }, { id: "tb2", name: "2", named: false }] }],
    layoutOptions: () => ({ helpers: helpersOpt }),
  });
  void ctx;

  const cx = { notify() {}, stop_propagation() {} };
  let view = dynamicCtx.createView();
  let tree = view.render(cx);

  // Default show: pinned t2 + helper t2w1, then t1 + helper t1w1
  assert.ok(findById(tree, "sub-t1w1"));
  assert.ok(findById(tree, "sub-t2w1"));
  assert.deepEqual(dynamicCtx.agentOrders.at(-1), ["t2", "t2w1", "t1", "t1w1"]);

  // User clicks fold on t1 -> persists in localStorage("helpers.folded"), excluded from visibleOrder
  findById(tree, "fold-t1").handlers.on_click({}, cx);
  tree = view.render(cx);
  assert.equal(findById(tree, "sub-t1w1"), null);
  assert.ok(findById(tree, "sub-t2w1"));
  assert.deepEqual(dynamicCtx.agentOrders.at(-1), ["t2", "t2w1", "t1"]);
  assert.equal(JSON.parse(storage.get("helpers.folded")).t1, true);

  // Switching helpers option to "folded" folds t2 (no manual override), while t1 stays folded
  helpersOpt = "folded";
  tree = view.render(cx);
  assert.equal(findById(tree, "sub-t1w1"), null);
  assert.equal(findById(tree, "sub-t2w1"), null);
  assert.deepEqual(dynamicCtx.agentOrders.at(-1), ["t2", "t1"]);

  // Manual expand of t2 while option is "folded" overrides option and persists across restart (new view instance)
  findById(tree, "fold-t2").handlers.on_click({}, cx);
  view = dynamicCtx.createView();
  tree = view.render(cx);
  assert.ok(findById(tree, "sub-t2w1"));
  assert.equal(findById(tree, "sub-t1w1"), null);
  assert.deepEqual(dynamicCtx.agentOrders.at(-1), ["t2", "t2w1", "t1"]);

  // Group fold on "pinned" hides t2 & t2w1 for session without erasing t2's per-agent helper override
  findById(tree, "pinned").handlers.on_click({}, cx);
  tree = view.render(cx);
  assert.equal(findById(tree, "ag-t2"), null);
  assert.deepEqual(dynamicCtx.agentOrders.at(-1), ["t1"]);
  assert.equal(JSON.parse(storage.get("helpers.folded")).t2, false);
  // New session starts with group unfolded and per-agent override still intact
  view = dynamicCtx.createView();
  tree = view.render(cx);
  assert.ok(findById(tree, "sub-t2w1"));

  // Blocked helper forces visibility even when t1 is manually folded and option is "folded"
  helper1Status = "blocked";
  tree = view.render(cx);
  assert.ok(findById(tree, "sub-t1w1"));
  assert.deepEqual(dynamicCtx.agentOrders.at(-1), ["t2", "t2w1", "t1", "t1w1"]);
  // Clicking fold on forced agent cannot collapse the blocked helper
  assert.equal(findById(tree, "fold-t1").handlers.on_click, undefined);
});

test("pinned-pane agents are top-level and row/keyboard focus the dock terminal", async () => {
  let helpersOption = "show";
  const agents = [
    { address: "t-parent", pane: "p-parent", space: "sp1", space_name: "api", tab: "tb1", status: "working", seq: 2, pinned: false, focused: false, program: { name: "opencode" } },
  ];
  const terminals = [
    { address: "t-parent", state: "live" },
    { address: "t-child", state: "live", parent: "t-parent", status: "working", name: "parked-review", program: { name: "opencode", agent: true } },
  ];
  const { createView, agentOrders, runs } = await loadAgents({
    agents,
    terminals,
    focused: { terminal: "t-parent", agent: "t-parent", pane: "p-parent" },
    shared: {
      "herdr.pinnedPane": { terminal: "t-child", pane: "p-child", tab: "tb1", space: "sp1", phase: "pinned" },
    },
    layoutOptions: () => ({ helpers: helpersOption }),
  });
  const cx = { notify() {}, stop_propagation() {} };
  const view = createView();
  const tree = view.render(cx);

  assert.ok(findById(tree, "ag-t-child"), "the parked agent should be promoted to a top-level entry");
  assert.equal(findById(tree, "sub-t-child"), null, "the pinned entry should not also appear under its parent");
  assert.deepEqual(agentOrders.at(-1), ["t-child", "t-parent"]);

  findById(tree, "ag-t-child").handlers.on_click();
  assert.deepEqual(runs.at(-1), { name: "pane.focus", args: { terminal: "t-child" } });

  runs.length = 0;
  view.step(1);
  assert.deepEqual(runs, [{ name: "pane.focus", args: { terminal: "t-child" } }]);

  helpersOption = "folded";
  const foldedTree = view.render(cx);
  assert.ok(findById(foldedTree, "ag-t-child"), "the dock entry should remain visible when helpers are folded");
  assert.equal(findById(foldedTree, "sub-t-child"), null);
  assert.deepEqual(agentOrders.at(-1), ["t-child", "t-parent"]);
});

test("Idle memory persists across instances and controls visibleOrder, while rail collapse routes to herdr-tabs-plus", async () => {
  const storage = new Map();
  const agents = [
    { address: "t1", pane: "p1", space: "sp1", space_name: "api", tab: "tb1", status: "working", seq: 2, pinned: false, focused: false, program: { name: "opencode" } },
    { address: "t2", pane: "p2", space: "sp1", space_name: "api", tab: "tb2", status: "idle", seq: 1, pinned: false, focused: false, program: { name: "claude" } },
  ];
  const { createView, agentOrders, runs } = await loadAgents({
    storage,
    agents,
    terminals: [{ address: "t1", state: "live" }, { address: "t2", state: "live" }],
    spaces: [{ id: "sp1", name: "api", tabs: [{ id: "tb1", name: "1", named: false }, { id: "tb2", name: "2", named: false }] }],
  });
  const cx = { notify() {}, stop_propagation() {} };
  let view = createView();
  let tree = view.render(cx);
  assert.ok(findById(tree, "ag-t2"));
  assert.deepEqual(agentOrders.at(-1), ["t1", "t2"]);

  // Collapse Idle section -> persists "idle.open" = "false" and omits t2 from visibleOrder
  findById(tree, "sec-1").handlers.on_click({}, cx);
  assert.equal(storage.get("idle.open"), "false");
  tree = view.render(cx);
  assert.equal(findById(tree, "ag-t2"), null);
  assert.deepEqual(agentOrders.at(-1), ["t1"]);

  // Recreate view (simulating restart) -> remembers Idle folded
  view = createView();
  tree = view.render(cx);
  assert.equal(findById(tree, "ag-t2"), null);
  assert.deepEqual(agentOrders.at(-1), ["t1"]);

  // Rail expand button routes to herdr-tabs-plus.toggle-sidebar
  const railCtx = await loadAgents({ agents, sidebarWidth: 76 });
  const railTree = railCtx.createView().render(cx);
  findById(railTree, "collapse").handlers.on_click({}, cx);
  assert.deepEqual(railCtx.runs, [{ name: "herdr-plus-tabs.toggle-sidebar", args: undefined }]);
  void runs;
});
