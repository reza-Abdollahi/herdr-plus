// Run with: node --experimental-vm-modules --test tests/pin.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

function makeElement(kind) {
  const element = { kind, idValue: null, props: {}, handlers: {}, _children: [] };
  const proxy = new Proxy(element, {
    get(target, prop) {
      if (prop === "id") return (value) => { target.idValue = value; return proxy; };
      if (prop === "child") return (child) => { if (child !== undefined && child !== null && child !== false) target._children.push(child); return proxy; };
      if (prop === "children") return (children) => { for (const child of children ?? []) if (child !== undefined && child !== null && child !== false) target._children.push(child); return proxy; };
      if (prop === "when") return (condition, fn) => (condition ? fn(proxy) : proxy);
      if (prop === "on_click") return (fn) => { target.handlers.on_click = fn; return proxy; };
      if (prop === "tooltip") return (value) => { target.props.tooltip = value; return proxy; };
      if (prop in target) return target[prop];
      return (...args) => { target.props[String(prop)] = args.length <= 1 ? args[0] : args; return proxy; };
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

async function loadPlaceholder({ panes, sharedState, layout: initialLayout, props }) {
  const runs = [];
  const timers = [];
  let layoutTree = initialLayout;
  const herdrExports = {
    checking: () => false,
    layout: () => layoutTree,
    nextCommand: () => new Promise(() => {}),
    notify: (...args) => runs.push({ name: "notify", args }),
    panes: () => panes,
    props: () => props,
    run: (name, args) => {
      runs.push({ name, args });
      if (name === "layout.set") layoutTree = args.layout;
      if (name === "pane.close") {
        const index = panes.findIndex((pane) => pane.pane === args.pane);
        if (index >= 0) panes.splice(index, 1);
      }
    },
    setShared: (key, value) => { sharedState[key] = value; },
    shared: (key) => sharedState[key],
    theme: () => ({
      background: "#181a1f", border: "#2a2d36", muted: "#a0a6b2", accent: "#61afef",
      accent_foreground: "#101820", solid: "#e5e7eb", solid_foreground: "#181a1f",
    }),
  };
  const gpuiKit = new SyntheticModule(["View", "div", "image"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeElement("div"));
    this.setExport("image", (path) => {
      const element = makeElement("image");
      element.props.path = path;
      return element;
    });
  });
  const gpuiBase = new SyntheticModule(["h_flex", "v_flex"], function () {
    this.setExport("h_flex", () => makeElement("h_flex"));
    this.setExport("v_flex", () => makeElement("v_flex"));
  });
  const herdr = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [key, value] of Object.entries(herdrExports)) this.setExport(key, value);
  });
  const module = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-pin/main.js", import.meta.url), "utf8"));
  await module.link((specifier) => {
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdr;
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-pin/_kit/ui-tokens.js", import.meta.url), "utf8"));
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await module.evaluate();
  const View = module.namespace.default;
  const view = new View();
  const initCx = {
    spawn() {},
    timer: {
      every(_ms, fn) {
        const task = { cancelled: false, cancel() { this.cancelled = true; } };
        timers.push({ fn, task });
        return task;
      },
    },
  };
  view.init(props, initCx);
  const cx = { notify() {}, stop_propagation() {}, timer: initCx.timer };
  return { view, runs, timers, cx, sharedState, getLayout: () => layoutTree };
}

function makeLayout() {
  return {
    id: "root",
    type: "row",
    children: [{
      id: "work-body",
      type: "row",
      children: [
        { id: "main", type: "block", content: { tab: "active" } },
        { id: "pinned-dock", type: "column", children: [] },
        { id: "panel", type: "column", children: [] },
      ],
    }],
  };
}

test("placeholder tiles transparent stripes across the full theme background", async () => {
  const { view, cx } = await loadPlaceholder({
    panes: [],
    sharedState: {},
    layout: makeLayout(),
    props: {},
  });
  const root = view.render();
  const background = root._children[0];
  const grid = background._children[0];
  const pattern = readFileSync(new URL("../mods/herdr-plus-pin/stripes.svg", import.meta.url), "utf8");

  assert.equal(root.props.bg, "#181a1f");
  assert.ok(Object.hasOwn(background.props, "absolute"));
  assert.ok(Object.hasOwn(background.props, "size_full"));
  assert.ok(Object.hasOwn(background.props, "overflow_hidden"));
  assert.equal(grid.props.w, 224);
  assert.equal(grid.props.h, 224);
  assert.equal(grid._children[0]._children[0].props.path, "mods/herdr-plus-pin/stripes.svg");
  assert.equal(grid._children[0]._children[0].props.size, 224);
  assert.match(pattern, /fill="#9ca3af" fill-opacity="0\.24"/);
  assert.doesNotMatch(pattern, /fill="#ffffff"/);
  assert.equal(root._children[1].props.text_color, "#a0a6b2");

  root.props.on_size_change({ width: 500, height: 300 }, cx);
  const resizedGrid = view.render()._children[0]._children[0];
  assert.equal(resizedGrid._children.length, 2);
  assert.equal(resizedGrid._children[0]._children.length, 3);

  const button = findById(root, "pin-placeholder-unpin");
  assert.equal(button?.props.bg, "#e5e7eb");
  assert.equal(button?.props.text_color, "#181a1f");
  const hoverStyle = makeElement("hover");
  button?.props.hover(hoverStyle);
  assert.equal(hoverStyle.props.bg, "#61afef");
  assert.equal(hoverStyle.props.text_color, "#101820");
  assert.ok(button?.handlers.on_click);
});

test("placeholder waits for the split, parks once, then marks the pin complete", async () => {
  const panes = [
    { pane: "source", terminal: "t1", tab: "tb1" },
    { pane: "anchor", terminal: "t2", tab: "tb1" },
    { pane: "placeholder", terminal: null, mod: "herdr-plus-pin", tab: "tb1" },
  ];
  const state = {
    terminal: "t1", pane: "source", tab: "tb1", restorePane: "anchor", placeholderPane: null,
    phase: "pinning", swapRequested: false, parkRequested: false, pendingUnpin: false, pinId: "pin-1",
  };
  const { view, runs, timers, cx, sharedState } = await loadPlaceholder({
    panes,
    sharedState: { "herdr.pinnedPane": state },
    layout: makeLayout(),
    props: { terminal: "t1", pinId: "pin-1" },
  });

  timers[0].fn(cx);
  assert.equal(sharedState["herdr.pinnedPane"].placeholderPane, "placeholder");
  assert.equal(sharedState["herdr.pinnedPane"].swapRequested, true);
  assert.deepEqual(runs.filter((run) => run.name === "pane.swap"), [
    { name: "pane.swap", args: { pane: "source", target: "placeholder" } },
  ]);
  assert.equal(runs.some((run) => run.name === "terminal.park"), false,
    "the source moves to the anchor's temporary split before it is parked");

  timers[0].fn(cx);
  assert.equal(runs.filter((run) => run.name === "terminal.park").length, 1);
  assert.equal(runs.findIndex((run) => run.name === "pane.swap") < runs.findIndex((run) => run.name === "terminal.park"), true);

  timers[0].fn(cx);
  assert.equal(runs.filter((run) => run.name === "terminal.park").length, 1,
    "repeated polling must not issue a second park");

  panes.splice(0, 1);
  timers[0].fn(cx);
  assert.equal(sharedState["herdr.pinnedPane"].phase, "pinned");
  assert.equal(timers[0].task.cancelled, true);
  assert.equal(typeof view.unpin, "function");
});

test("unpin keeps the placeholder until keep restores the terminal, then closes it once", async () => {
  const panes = [
    { pane: "anchor", terminal: "t2", tab: "tb1" },
    { pane: "placeholder", terminal: null, mod: "herdr-plus-pin", tab: "tb1" },
  ];
  const layout = makeLayout();
  const state = {
    terminal: "t1", pane: "source", tab: "tb1", restorePane: "anchor", placeholderPane: "placeholder",
    phase: "pinned", swapRequested: true, parkRequested: false, pendingUnpin: false, pinId: "pin-2",
  };
  const { view, runs, timers, cx, sharedState, getLayout } = await loadPlaceholder({
    panes,
    sharedState: { "herdr.pinnedPane": state },
    layout,
    props: { terminal: "t1", pinId: "pin-2" },
  });

  const button = findById(view.render(), "pin-placeholder-unpin");
  assert.ok(button);
  button.handlers.on_click({}, cx);
  assert.equal(sharedState["herdr.pinnedPane"].phase, "unpinning");
  assert.equal(runs.some((run) => run.name === "pane.close"), false,
    "unpin must not close the placeholder before the terminal is restored");
  const timerCount = timers.length;
  view.unpin(cx);
  assert.equal(timers.length, timerCount, "duplicate unpin commands must not start a second restore");

  // Focus the source placeholder, then request the asynchronous keep.
  const unpinTimer = timers[1];
  unpinTimer.fn(cx);
  assert.ok(runs.some((run) => run.name === "pane.focus" && run.args.pane === "anchor"));
  assert.equal(runs.some((run) => run.name === "terminal.keep"), false);
  unpinTimer.fn(cx);
  assert.deepEqual(runs.filter((run) => run.name === "terminal.keep"), [
    { name: "terminal.keep", args: { terminal: "t1", place: "right" } },
  ]);
  assert.equal(runs.some((run) => run.name === "pane.close"), false);

  // Herdr acknowledges the keep by adding the terminal back to its source tab.
  panes.push({ pane: "restored", terminal: "t1", tab: "tb1" });
  unpinTimer.fn(cx);

  assert.deepEqual(runs.filter((run) => run.name === "pane.swap"), [
    { name: "pane.swap", args: { pane: "restored", target: "placeholder" } },
  ]);
  assert.equal(runs.some((run) => run.name === "pane.close"), false,
    "the restored terminal must take the placeholder's original slot before it is removed");
  unpinTimer.fn(cx);

  assert.equal(sharedState["herdr.pinnedPane"], null);
  assert.deepEqual(runs.filter((run) => run.name === "pane.close"), [
    { name: "pane.close", args: { pane: "placeholder" } },
  ]);
  assert.equal(JSON.stringify(getLayout()).includes("pinned-dock"), false);
  assert.ok(runs.findIndex((run) => run.name === "terminal.keep") < runs.findIndex((run) => run.name === "pane.close"));
});

test("single-pane unpin swaps the restored terminal into the placeholder slot", async () => {
  const panes = [
    { pane: "placeholder", terminal: null, mod: "herdr-plus-pin", tab: "tb1" },
  ];
  const { view, runs, timers, cx, sharedState } = await loadPlaceholder({
    panes,
    sharedState: { "herdr.pinnedPane": {
      terminal: "t1", pane: "source", tab: "tb1", restorePane: null, placeholderPane: "placeholder",
      phase: "pinned", swapRequested: false, parkRequested: false, pendingUnpin: false, pinId: "pin-single",
    } },
    layout: makeLayout(),
    props: { terminal: "t1", pinId: "pin-single" },
  });

  view.unpin(cx);
  const unpinTimer = timers[1];
  unpinTimer.fn(cx);
  assert.ok(runs.some((run) => run.name === "pane.focus" && run.args.pane === "placeholder"));
  unpinTimer.fn(cx);
  panes.push({ pane: "restored", terminal: "t1", tab: "tb1" });
  unpinTimer.fn(cx);
  assert.deepEqual(runs.filter((run) => run.name === "pane.swap"), [
    { name: "pane.swap", args: { pane: "restored", target: "placeholder" } },
  ]);
  unpinTimer.fn(cx);

  assert.equal(sharedState["herdr.pinnedPane"], null);
  assert.deepEqual(runs.filter((run) => run.name === "pane.close"), [
    { name: "pane.close", args: { pane: "placeholder" } },
  ]);
});
