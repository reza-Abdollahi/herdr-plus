// Run with: node tools/run-tests.mjs herdr-plus-tabs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";
import {
  KEY_BUTTONS,
  KEY_DENSITY,
} from "../mods/herdr-plus-tabs/button-settings.js";
import { realRegistry, realSignature, findNode, realLayout } from "./_registry.mjs";
import { collectBlocks, registrySignature } from "../mods/herdr-plus-tabs/registry.js";
import { RADIUS } from "../mods/herdr-plus-tabs/_kit/ui-tokens.js";

const registryButtons = realRegistry().buttons;
const agent = registryButtons.find((btn) => btn.id === "group-agent");

test("File Diagrams optional right panel matches herdr-plus.json and Agent group", () => {
  const layout = JSON.parse(readFileSync(new URL("../../herdr-plus/layouts/herdr-plus.json", import.meta.url), "utf8"));
  const findNode = (node, id) => {
    if (!node || typeof node !== "object") return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
    return null;
  };
  const panelBody = findNode(layout, "panel-body");
  assert.ok(panelBody);
  assert.ok(panelBody.children.some(child => child.id === panelBody.active), "saved panel choice must remain a valid child");
  const fdChild = panelBody.children.find((c) => c.id === "file-diagrams");
  assert.deepEqual(fdChild, {
    id: "file-diagrams",
    type: "block",
    content: { mod: "herdr-plus-file-diagrams", props: { mode: "focused-file" } },
  });
  const fdItem = agent.items.find((i) => i.id === "file-diagrams");
  assert.deepEqual(Object.fromEntries(["id", "panelId", "label", "icon", "menuShortcut", "command", "enableFromLayout"].map(key => [key, fdItem[key]])), {
    id: "file-diagrams",
    panelId: "file-diagrams",
    label: "File Diagrams",
    icon: "mods/herdr-plus-file-diagrams/diagram.svg",
    menuShortcut: "g",
    command: "herdr-plus-tabs.panel:file-diagrams",
    enableFromLayout: true,
  });
  const diagramsItem = agent.items.find((i) => i.id === "diagrams");
  assert.equal(diagramsItem.command, "herdr-plus-tabs.panel:diagrams");
  assert.equal(diagramsItem.panelId, "diagrams");
});

test("the public registry groups the Agent panels", () => {
  const expected = JSON.parse(readFileSync(new URL("./legacy-buttons.fixture.json", import.meta.url), "utf8")).buttons;
  assert.deepEqual(registryButtons.map(b => [b.id, b.label]), expected.map(b => [b.id, b.label]));
  assert.deepEqual(
    registryButtons.map((b) => [b.id, b.label]),
    [
      ["back", "Back"],
      ["forward", "Forward"],
      ["kanban", "Kanban"],
      ["sessions", "Sessions"],
      ["files", "Files"],
      ["changes", "Changes"],
      ["git-panel", "Git"],
      ["group-agent", "Agent"],
      ["scheduler", "Scheduler"],
    ],
  );
  assert.deepEqual(agent.items.map((btn) => [btn.panelId, btn.label]), [
    ["agent-prompts", "Prompts"],
    ["diagrams", "Session Diagrams"],
    ["session-changes", "Edits"],
    ["session-file-activity", "File Activity"],
    ["session-commands", "Commands"],
    ["agent-tasks", "Tasks"],
    ["file-diagrams", "File Diagrams"],
    ["change-diagrams", "Change Diagrams"],
  ]);
  assert.equal(agent.shortcut, "a");
});

test("Agent actions match their layout slots and have shortcuts only inside the menu", () => {
  const app = new URL("../../herdr-plus/", import.meta.url);
  const liveKeys = new URL("keys.json", app);
  const bindings = JSON.parse(readFileSync(existsSync(liveKeys) ? liveKeys : new URL("keys.herdr-plus.json", app), "utf8"));
  const layout = JSON.parse(readFileSync(new URL("layouts/herdr-plus.json", app), "utf8"));
  const keys = bindings["layout:herdr-plus"];
  const boundCommands = Object.values(bindings).flatMap(section => Object.values(section))
    .map(binding => typeof binding === "string" ? binding : binding.command);
  const find = (node, id) => node.id === id ? node : node.children?.map(child => find(child, id)).find(Boolean);
  assert.ok(agent.command);
  assert.equal(keys[`cmd-shift-${agent.shortcut}`], agent.command);
  const expectedMods = {
    "agent-prompts": "herdr-plus-prompts", diagrams: "herdr-plus-diagrams",
    "session-changes": "herdr-plus-edits", "session-file-activity": "herdr-plus-activity",
    "session-commands": "herdr-plus-commands", "agent-tasks": "herdr-plus-tasks",
    "file-diagrams": "herdr-plus-file-diagrams", "change-diagrams": "herdr-plus-change-diagrams",
  };
  for (const action of agent.items) {
    assert.equal(find(layout, action.panelId)?.content?.mod, expectedMods[action.panelId]);
    assert.equal(action.modId, expectedMods[action.panelId]);
    assert.equal(action.shortcut, action.menuShortcut);
    assert.ok(!boundCommands.includes(action.command), `${action.label} has a direct keybinding`);
  }
});

test("Scheduler button matches its layout slot and shortcut", () => {
  const app = new URL("../../herdr-plus/", import.meta.url);
  const liveKeys = new URL("keys.json", app);
  const bindings = JSON.parse(readFileSync(existsSync(liveKeys) ? liveKeys : new URL("keys.herdr-plus.json", app), "utf8"));
  const layout = JSON.parse(readFileSync(new URL("layouts/herdr-plus.json", app), "utf8"));
  const keys = bindings["layout:herdr-plus"];
  const find = (node, id) => node.id === id ? node : node.children?.map(child => find(child, id)).find(Boolean);
  const scheduler = registryButtons.find((btn) => btn.id === "scheduler");
  assert.ok(scheduler);
  assert.equal(scheduler.label, "Scheduler");
  assert.equal(scheduler.command, "herdr-plus-tabs.panel:scheduler");
  assert.equal(find(layout, "scheduler")?.content?.mod, "herdr-plus-scheduler");
  assert.equal(keys[`cmd-shift-${scheduler.shortcut}`], scheduler.command);
  assert.equal(keys["cmd-shift-c"], undefined);
});

test("Back and Forward actions match the non-conflicting herdr-plus shortcuts", () => {
  const app = new URL("../../herdr-plus/", import.meta.url);
  const bindings = JSON.parse(readFileSync(new URL("keys.json", app), "utf8"));
  const keys = bindings["layout:herdr-plus"];

  for (const [direction, key] of [["back", "["], ["forward", "]"]]) {
    const action = registryButtons.find((button) => button.history === direction);
    assert.ok(action);
    assert.equal(action.command, `herdr-plus-tabs.${direction}`);
    assert.equal(keys[`cmd-alt-shift-${key}`], action.command);
    assert.equal(keys[`ctrl-alt-shift-${key}`], action.command);
  }
  assert.equal(keys["cmd-["], "herdr-plus-agents.prev");
  assert.equal(keys["cmd-]"], "herdr-plus-agents.next");
});

function makeMockElement(kind) {
  const el = {
    kind,
    idValue: null,
    props: {},
    handlers: {},
    _children: [],
  };
  const proxy = new Proxy(el, {
    get(target, prop) {
      if (prop === "id") return (v) => { target.idValue = v; return proxy; };
      if (prop === "child") return (c) => { if (c !== undefined && c !== null && c !== false) target._children.push(c); return proxy; };
      if (prop === "children") return (arr) => { for (const c of arr ?? []) if (c !== undefined && c !== null && c !== false) target._children.push(c); return proxy; };
      if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (prop === "on_click") return (fn) => { target.handlers.on_click = fn; return proxy; };
      if (prop === "on_hover") return (fn) => { target.handlers.on_hover = fn; return proxy; };
      if (prop === "on_key_down") return (fn) => { target.handlers.on_key_down = fn; return proxy; };
      if (prop === "on_mouse_down") return (btn, fn) => { target.handlers[`on_mouse_down:${btn}`] = fn; return proxy; };
      if (prop === "on_mouse_up") return (btn, fn) => { target.handlers[`on_mouse_up:${btn}`] = fn; return proxy; };
      if (prop === "on_size_change") return (fn) => { target.handlers.on_size_change = fn; return proxy; };
      if (prop === "on_scroll_wheel") return (fn) => { target.handlers.on_scroll_wheel = fn; return proxy; };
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
  if (node.kind === "svg" && typeof node.props?.src === "string") out.push(`[svg:${node.props.src}]`);
  for (const child of node._children ?? []) collectText(child, out);
  return out;
}

function underlinedText(node) {
  if (!node || typeof node !== "object") return [];
  if ("underline" in node.props) return collectText(node);
  return node._children.flatMap(underlinedText);
}

async function loadHerdrTabs(options = {}) {
  const sharedState = new Map(Object.entries(options.shared ?? {}));
  const overlays = [];
  const closed = [];
  const runs = [];
  const reads = [];
  const nextCommands = [...(options.commands ?? [])];
  let currentProps = options.props ?? {};

  globalThis.localStorage = {
    _map: new Map(),
    getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
    setItem(k, v) { this._map.set(k, String(v)); },
  };
  globalThis.window = {
    viewport_size: () => options.viewport ?? { width: 1200, height: 800 },
    paint_path: (_path, background) => {
      const el = makeMockElement("paint_path");
      el.props.background = background;
      return el;
    },
  };

  const pathBuilder = {
    move_to() { return this; },
    line_to() { return this; },
    close() { return this; },
    build() { return { path: true }; },
  };
  const gpuiKit = new SyntheticModule(["View", "div", "svg", "image", "PathBuilder", "Background"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeMockElement("div"));
    this.setExport("svg", (src) => {
      const el = makeMockElement("svg");
      el.props.src = src;
      return el;
    });
    this.setExport("image", (src) => {
      const el = makeMockElement("image");
      el.props.src = src;
      return el;
    });
    this.setExport("PathBuilder", { fill: () => pathBuilder });
    this.setExport("Background", { linear_gradient: (angle, ...stops) => ({ angle, stops }) });
  });

  const gpuiBase = new SyntheticModule(["h_flex", "v_flex", "ScrollHandle"], function () {
    this.setExport("h_flex", () => makeMockElement("h_flex"));
    this.setExport("v_flex", () => makeMockElement("v_flex"));
    this.setExport("ScrollHandle", { new: () => ({
      state: { offset: { x: 0, y: 0 }, viewport: { width: 1200, height: 600 }, index: null },
      scroll_to_item(index) { this.state.index = index; },
      offset() { return this.state.offset; },
      viewport_size() { return this.state.viewport; },
    }) });
  });

  const layoutTree = options.layout ?? {
    id: "root",
    children: [
      { id: "panel", hidden: true, children: [] },
      {
        id: "panel-body",
        active: "files",
        children: [
          { id: "sessions" },
          { id: "files" },
          { id: "changes" },
          { id: "session-changes" },
          { id: "session-commands" },
          { id: "session-file-activity" },
          { id: "agent-prompts" },
          { id: "agent-tasks" },
          { id: "diagrams" },
          { id: "file-diagrams" },
          { id: "change-diagrams" },
        ],
      },
    ],
  };
  const tabsPlus = findNode(layoutTree, "tabs")?.content?.props?.plus ?? {};
  const initialSignature = registrySignature(collectBlocks(findNode(layoutTree, "panel-body")), tabsPlus.include ?? [], tabsPlus.groups ?? {});
  sharedState.set("herdr-plus.toolbar.registry", options.registry ?? realRegistry());
  sharedState.set("herdr-plus.toolbar.signature", options.signature ?? initialSignature);

  const herdrExports = {
    spaces: () => options.spaces ?? [{ id: "sp1", active: true, tabs: options.tabs ?? [{ id: "tb1", name: "Tab 1", named: true, active: true }] }],
    panes: () => options.panes ?? [{ pane: "p1", tab: "tb1", terminal: "term1", title: "zsh", program: { name: "zsh", shell: true } }],
    terminals: () => options.terminals ?? [{ address: "term1" }],
    focused: () => currentFocus,
    run: (name, args) => {
      runs.push({ name, args });
      if (options.onRun) options.onRun(name, args, layoutTree);
    },
    openOverlay: (spec) => { overlays.push(spec); return `ov-${overlays.length}`; },
    closeOverlay: (id) => closed.push(id),
    theme: () => ({
      chrome: "#111", background: "#181a1f", border: "#222", raised: "#333", hover: "#444", selected: "#555",
      foreground: "#fff", muted: "#aaa", dim: "#777", accent: "#abc", working: "#0f0", blocked: "#f00", done: "#0ff",
      ...(options.theme ?? {}),
    }),
    window: () => options.window ?? { platform: "macos", titlebar: "none", buttons: false, fullscreen: false },
    shared: (k) => sharedState.get(k),
    setShared: (k, v) => sharedState.set(k, v),
    layout: () => layoutTree,
    layoutOptions: () => (typeof options.layoutOptions === "function" ? options.layoutOptions() : (options.layoutOptions ?? {})),
    settings: () => ({ zoom: options.zoom ?? 1 }),
    nextCommand: () => {
      if (nextCommands.length) return Promise.resolve(nextCommands.shift());
      return new Promise(() => {});
    },
    checking: () => options.checking ?? true,
    keys: () => options.bindings ?? [],
    props: () => currentProps,
    appHome: () => "/mock-home",
    readTextFile: async (file) => {
      reads.push(file);
      if (Object.hasOwn(options.files ?? {}, file)) return options.files[file];
      const match = /^\/mock-home\/mods\/([^/]+)\/(mod\.json|plus\.json)$/.exec(file);
      if (!match) return null;
      const local = new URL(`../../${match[1]}/mods/${match[1]}/${match[2]}`, import.meta.url);
      return existsSync(local) ? readFileSync(local, "utf8") : null;
    },
  };

  let currentFocus = options.focused ?? { space: "sp1", tab: "tb1", pane: "p1", terminal: "term1", shown: null };

  const herdrMod = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [k, v] of Object.entries(herdrExports)) this.setExport(k, v);
  });

  const reopenMod = new SyntheticModule(["TabReopener"], function () {
    this.setExport("TabReopener", class TabReopener {
      sync() {}
      async reopen() {}
    });
  });

  const sidebarMod = new SourceTextModule(
    readFileSync(new URL("../mods/herdr-plus-tabs/sidebar.js", import.meta.url), "utf8"),
  );
  await sidebarMod.link((specifier) => {
    if (specifier === "herdr") return herdrMod;
    throw new Error(`Unexpected sidebar import: ${specifier}`);
  });
  await sidebarMod.evaluate();

  const buttonSettingsMod = new SourceTextModule(
    readFileSync(new URL("../mods/herdr-plus-tabs/button-settings.js", import.meta.url), "utf8"),
  );
  await buttonSettingsMod.link(() => { throw new Error("button-settings.js should have no imports"); });
  await buttonSettingsMod.evaluate();

  const navigationMod = new SourceTextModule(
    readFileSync(new URL("../mods/herdr-plus-tabs/navigation.js", import.meta.url), "utf8"),
  );
  await navigationMod.link(() => { throw new Error("navigation.js should have no imports"); });
  await navigationMod.evaluate();

  const registryMod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-tabs/registry.js", import.meta.url), "utf8"));
  await registryMod.link(() => { throw new Error("registry.js should have no imports"); });
  await registryMod.evaluate();

  const mainSource = readFileSync(new URL("../mods/herdr-plus-tabs/main.js", import.meta.url), "utf8");
  const mainMod = new SourceTextModule(mainSource);
  await mainMod.link((specifier) => {
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-tabs/_kit/ui-tokens.js", import.meta.url), "utf8"));
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    if (specifier === "./reopen.js") return reopenMod;
    if (specifier === "./sidebar.js") return sidebarMod;
    if (specifier === "./button-settings.js") return buttonSettingsMod;
    if (specifier === "./navigation.js") return navigationMod;
    if (specifier === "./registry.js") return registryMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await mainMod.evaluate();

  const Tabs = mainMod.namespace.default;
  const createView = (givenProps = {}, cx = {}) => {
    currentProps = givenProps;
    const view = new Tabs();
    view.init(givenProps, { spawn: () => {}, focus_handle: () => ({ focus() {} }), ...cx });
    return view;
  };

  return {
    createView, sharedState, overlays, closed, runs, reads, layoutTree,
    setFocused(value) { currentFocus = value; },
    queueCommand(value) { nextCommands.push(value); },
    namespace: mainMod.namespace, sidebar: sidebarMod.namespace,
  };
}

test("tab names animate only when hovered and wider than the label viewport", async () => {
  const { createView } = await loadHerdrTabs({ zoom: 2, tabs: [
    { id: "tb1", name: "A very long tab name", named: true, active: true },
    { id: "tb2", name: "Short", named: true, active: false },
  ] });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  let tree = bar.render(cx);
  findById(tree, "tab-name-measure-tb1").handlers.on_size_change({ width: 500 }, cx);
  findById(tree, "tab-name-measure-tb2").handlers.on_size_change({ width: 120 }, cx);
  tree = bar.render(cx);
  assert.equal(findById(tree, "tab-marquee-tb1"), null);
  findById(tree, "tab-tb1").handlers.on_hover(true, cx);
  tree = bar.render(cx);
  const motion = findById(tree, "tab-marquee-tb1");
  assert.ok(motion);
  assert.equal(motion.props.loop[0], "left");
  assert.equal(motion.props.loop[1].to, -80);
  findById(tree, "tab-tb1").handlers.on_hover(false, cx);
  tree = bar.render(cx);
  assert.equal(findById(tree, "tab-marquee-tb1"), null);
  findById(tree, "tab-tb2").handlers.on_hover(true, cx);
  tree = bar.render(cx);
  assert.equal(findById(tree, "tab-marquee-tb2"), null);
  // Shrinking a hovered title stops the animation after its width is measured again.
  findById(tree, "tab-name-measure-tb1").handlers.on_size_change({ width: 200 }, cx);
  findById(tree, "tab-tb1").handlers.on_hover(true, cx);
  assert.equal(findById(bar.render(cx), "tab-marquee-tb1"), null);
});

test("herdr-tabs renders compact/normal modes with tooltips, width threshold, and hide/show", async () => {
  const { createView, sharedState, overlays } = await loadHerdrTabs({
    shared: {
      layout: "herdr-plus",
      "workspace.panels": ["sessions", "files", "changes", "session-changes", "session-commands"],
      [KEY_DENSITY]: "auto",
    },
    bindings: [
      { section: "layout:herdr-plus", action: "herdr-plus-tabs.back", keys: "cmd-alt-shift-[" },
      { section: "layout:herdr-plus", action: "herdr-plus-tabs.forward", keys: "cmd-alt-shift-]" },
      { section: "layout:herdr-plus", action: "herdr-plus-tabs.panel:files", keys: "cmd-shift-f" },
    ],
  });
  const cx = { notify: () => {}, stop_propagation: () => {} };
  const bar = createView();

  // Before width measurement, Auto renders compact with tooltips
  let tree = bar.render(cx);
  assert.ok(findById(tree, "herdr-tabs-root"));
  assert.ok(findById(tree, "tab-new"));
  assert.ok(findById(tree, "bar-back"));
  assert.ok(findById(tree, "bar-forward"));
  assert.ok(findById(tree, "density-btn"));
  assert.ok(findById(tree, "bar-settings-btn"));
  assert.equal(findById(tree, "action-kanban").props.tooltip, "Kanban");
  assert.equal(findById(tree, "panel-files").props.tooltip, "Files");
  assert.equal(findById(tree, "bar-group-agent").props.tooltip, "Agent");
  assert.equal(findById(tree, "bar-back").props.tooltip, "Back (cmd-alt-shift-[)");
  assert.deepEqual(collectText(findById(tree, "action-kanban")), ["[svg:mods/herdr-plus-kanban/board.svg]"]);
  assert.deepEqual(collectText(findById(tree, "tab-tb1")), ["Tab 1", "Tab 1", "[svg:mods/herdr-plus-tabs/icons/close.svg]"]);

  // Width >= 2250 switches Auto to normal (icon + label, no compact tooltip)
  tree.handlers.on_size_change({ width: 2250, height: 34 }, cx);
  tree = bar.render(cx);
  assert.equal(findById(tree, "action-kanban").props.tooltip, undefined);
  assert.ok(collectText(findById(tree, "action-kanban")).join("").includes("Kanban"));
  assert.ok(collectText(findById(tree, "panel-changes")).join("").includes("Changes"));
  assert.deepEqual(underlinedText(findById(tree, "panel-files")), ["F"]);

  // Width 2249 switches Auto back to compact
  tree.handlers.on_size_change({ width: 2249, height: 34 }, cx);
  tree = bar.render(cx);
  assert.equal(findById(tree, "panel-changes").props.tooltip, "Changes");
  assert.deepEqual(collectText(findById(tree, "panel-changes")), ["[svg:mods/herdr-plus-tabs/icons/changes.svg]"]);

  // Explicit normal keeps labels even when bar is narrow
  sharedState.set(KEY_DENSITY, "normal");
  tree = bar.render(cx);
  assert.ok(collectText(findById(tree, "bar-group-agent")).join("").includes("Agent"));
  assert.deepEqual(underlinedText(findById(tree, "bar-group-agent")), ["A"]);
  assert.equal(findById(tree, "panel-session-changes"), null);
  assert.equal(findById(tree, "panel-session-commands"), null);

  // Hiding individual action buttons hides only those buttons
  sharedState.set(KEY_BUTTONS, { order: ["files", "kanban"], hidden: ["kanban", "changes", "ci"] });
  tree = bar.render(cx);
  assert.equal(findById(tree, "action-kanban"), null);
  assert.equal(findById(tree, "panel-changes"), null);
  assert.ok(findById(tree, "panel-sessions"));
  assert.ok(findById(tree, "panel-files"));
  assert.ok(findById(tree, "bar-group-agent"));

  // Hiding all enabled actions keeps +, density, and settings visible
  sharedState.set(KEY_BUTTONS, {
    order: ["files", "kanban"],
    hidden: ["kanban", "sessions", "files", "changes", "group-agent"],
  });
  tree = bar.render(cx);
  assert.equal(findById(tree, "bar-group-agent"), null);
  assert.ok(findById(tree, "tab-new"));
  assert.ok(findById(tree, "density-btn"));
  assert.ok(findById(tree, "bar-settings-btn"));

  // Settings button stops left mouse-down propagation and opens settings popup
  let stopped = 0;
  const stopCx = { stop_propagation: () => { stopped++; } };
  const settingsBtn = findById(tree, "bar-settings-btn");
  settingsBtn.handlers["on_mouse_down:left"]({}, stopCx);
  assert.equal(stopped, 1);
  settingsBtn.handlers.on_click({}, stopCx);
  assert.equal(stopped, 2);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, "herdr-plus-tabs");
  assert.equal(overlays[0].kind, "popup");
  assert.deepEqual(overlays[0].props, { part: "settings-menu" });
});

test("Back and Forward buttons issue their registered mod commands and appear in settings", async () => {
  const { createView, runs, setFocused } = await loadHerdrTabs({
    shared: {
      layout: "herdr-plus",
      "workspace.panels": ["files", "changes"],
    },
    spaces: [
      { id: "sp1", active: true, tabs: [{ id: "tb1", active: true, name: "One", named: true }] },
      { id: "sp2", active: false, tabs: [{ id: "tb2", active: true, name: "Two", named: true }] },
    ],
    panes: [
      { pane: "p1", tab: "tb1", terminal: "term1", title: "zsh", program: { name: "zsh", shell: true } },
      { pane: "p2", tab: "tb2", terminal: "term2", title: "zsh", program: { name: "zsh", shell: true } },
    ],
    terminals: [{ address: "term1" }, { address: "term2" }],
  });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  bar.render(cx);
  setFocused({ space: "sp2", tab: "tb2", pane: "p2", terminal: "term2", shown: null });
  let tree = bar.render(cx);

  findById(tree, "bar-back").handlers.on_click({}, cx);
  assert.deepEqual(runs.at(-1), { name: "herdr-plus-tabs.back", args: undefined });

  const settings = createView({ part: "settings-menu" });
  tree = settings.render(cx);
  assert.ok(findById(tree, "st-btn-back"));
  assert.ok(findById(tree, "st-btn-forward"));
});

test("command buttons open their manifest mod and honor active state and alignment", async () => {
  const { createView, runs } = await loadHerdrTabs({ shared: { "herdr-plus.kanban.open": true } });
  const cx = { notify() {}, stop_propagation() {} };
  const tree = createView().render(cx);
  const kanban = findById(tree, "action-kanban");
  assert.ok(kanban);
  kanban.handlers.on_click({}, cx);
  assert.deepEqual(runs, [{ name: "mod.open", args: { name: "herdr-plus-kanban" } }]);
  const rootIds = tree._children.map(child => child?.idValue);
  assert.ok(rootIds.indexOf("action-kanban") > rootIds.indexOf("tab-new"));
  assert.ok(findById(findById(tree, "bar-tail"), "panel-scheduler"));
  const activeKey = registryButtons.find(btn => btn.id === "kanban").activeKey;
  const active = await loadHerdrTabs({ shared: { [activeKey]: true } });
  assert.equal(findById(active.createView().render(cx), "action-kanban").props.bg, "#555");
});

test("layout changes load new manifest buttons into the bar, settings, and group menu", async () => {
  const layout = realLayout();
  const files = {
    "/mock-home/mods/herdr-plus-notes/mod.json": JSON.stringify({ plus: { toolbar: {
      id: "notes", label: "Notes", icon: "notes.svg", panel: "notes", shortcut: "n", order: 22,
    } } }),
    "/mock-home/mods/herdr-plus-audit/mod.json": JSON.stringify({ plus: { toolbar: {
      id: "audit", label: "Audit", icon: "audit.svg", panel: "audit", group: "agent", shortcut: "a", order: 90,
    } } }),
  };
  const mock = await loadHerdrTabs({ layout, files, checking: false, signature: realSignature });
  const tasks = [];
  const cx = { notify() {}, stop_propagation() {}, spawn(fn) { tasks.push(fn()); } };
  const bar = mock.createView({}, { spawn() {} });
  assert.equal(findById(bar.render(cx), "panel-notes"), null);
  assert.equal(tasks.length, 0, "matching signatures do not schedule reads");
  const body = findNode(layout, "panel-body");
  body.children.push({ id: "notes", type: "block", content: { mod: "herdr-plus-notes" } });
  body.children.push({ id: "audit", type: "block", content: { mod: "herdr-plus-audit" } });
  bar.render(cx);
  assert.equal(tasks.length, 1);
  await Promise.all(tasks);
  assert.ok(mock.reads.includes("/mock-home/mods/herdr-plus-notes/mod.json"));
  assert.ok(mock.reads.includes("/mock-home/mods/herdr-plus-audit/mod.json"));
  const tree = bar.render(cx);
  assert.ok(findById(tree, "panel-notes"));
  assert.equal(findById(tree, "panel-notes").props.tooltip, "Notes");
  assert.ok(findById(tree, "bar-group-agent"));
  const settings = mock.createView({ part: "settings-menu" }).render(cx);
  assert.ok(findById(settings, "st-btn-notes"));
  assert.ok(collectText(findById(settings, "st-btn-notes")).join("").includes("Notes"));
  findById(settings, "st-btn-notes").handlers.on_click({}, cx);
  assert.equal(findById(bar.render(cx), "panel-notes"), null);
  assert.ok(mock.sharedState.get(KEY_BUTTONS).hidden.includes("notes"));
  const group = mock.createView({ part: "group-menu", groupId: "group-agent" }).render(cx);
  assert.ok(findById(group, "group-item-audit"));
  assert.ok(collectText(findById(group, "group-item-audit")).join("").includes("Audit"));
  assert.deepEqual(underlinedText(findById(group, "group-item-audit")), ["A"]);
  findById(group, "group-item-audit").handlers.on_click({}, cx);
  assert.deepEqual(mock.runs.slice(-2), [
    { name: "layout.select", args: { stack: "panel-body", child: "audit" } },
    { name: "layout.show", args: { id: "panel" } },
  ]);
  assert.equal(mock.sharedState.get("herdr-plus.toolbar.signature"), registrySignature(collectBlocks(body), findNode(layout, "tabs").content.props.plus.include, findNode(layout, "tabs").content.props.plus.groups));
  assert.equal(tasks.length, 1, "completed refresh is not rescheduled");
});

test("a malformed loaded manifest does not break the existing toolbar", async () => {
  const layout = realLayout();
  const mock = await loadHerdrTabs({ layout, checking: false, signature: realSignature,
    files: { "/mock-home/mods/herdr-plus-broken/mod.json": "{ malformed" } });
  const tasks = [];
  const cx = { notify() {}, stop_propagation() {}, spawn(fn) { tasks.push(fn()); } };
  const bar = mock.createView({}, { spawn() {} });
  findNode(layout, "panel-body").children.push({ id: "broken", type: "block", content: { mod: "herdr-plus-broken" } });
  bar.render(cx);
  await Promise.all(tasks);
  const tree = bar.render(cx);
  for (const id of ["bar-back", "bar-forward", "action-kanban", "panel-files", "bar-group-agent"]) assert.ok(findById(tree, id), id);
  assert.equal(findById(tree, "panel-broken"), null);
  assert.ok(mock.sharedState.get("herdr-plus.toolbar.registry").problems.some(problem => problem.includes("invalid JSON")));
  assert.ok(mock.reads.includes("/mock-home/mods/herdr-plus-broken/mod.json"));
  assert.equal(tasks.length, 1);
});

test("the Back keyboard command restores the prior space, tab, and pane in order", async () => {
  const { createView, runs, setFocused } = await loadHerdrTabs({
    checking: false,
    shared: { layout: "herdr-plus", "workspace.panels": ["files", "changes"] },
    commands: ["back"],
    spaces: [
      { id: "sp1", active: true, tabs: [{ id: "tb1", active: true, name: "One", named: true }] },
      { id: "sp2", active: false, tabs: [{ id: "tb2", active: true, name: "Two", named: true }] },
    ],
    panes: [
      { pane: "p1", tab: "tb1", terminal: "term1", title: "zsh", program: { name: "zsh", shell: true } },
      { pane: "p2", tab: "tb2", terminal: "term2", title: "zsh", program: { name: "zsh", shell: true } },
    ],
    terminals: [{ address: "term1" }, { address: "term2" }],
  });
  let commandLoop;
  const bar = createView({}, { spawn: fn => { commandLoop = fn; } });
  const cx = { notify() {}, stop_propagation() {} };
  bar.render(cx);
  setFocused({ space: "sp2", tab: "tb2", pane: "p2", terminal: "term2", shown: null });
  bar.render(cx);
  commandLoop(cx);
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(runs.slice(-3), [
    { name: "space.select", args: { id: "sp1" } },
    { name: "tab.select", args: { id: "tb1" } },
    { name: "pane.focus", args: { pane: "p1" } },
  ]);
});

test("settings-menu popup toggles action buttons, preserves order/unknowns, and cycles density", async () => {
  const { createView, sharedState, runs } = await loadHerdrTabs({
    shared: {
      layout: "herdr-plus",
      "workspace.panels": ["files"], // Bar gating does not restrict settings list
      [KEY_DENSITY]: "auto",
      [KEY_BUTTONS]: { order: ["custom-order", "files"], hidden: ["unknown-btn", "files"] },
    },
    bindings: [
      { section: "layout:herdr-plus", action: "herdr-plus-tabs.panel:files", keys: "cmd-shift-f" },
    ],
  });
  const cx = { notify: () => {}, stop_propagation: () => {} };
  const popup = createView({ part: "settings-menu", overlay: "ov-1" });
  const bar = createView();
  const menuTree = popup.render(cx);

  for (const btn of registryButtons) {
    const row = findById(menuTree, `st-btn-${btn.id}`);
    assert.ok(row, `expected row st-btn-${btn.id}`);
    assert.ok(collectText(row).join("").includes(btn.label));
    const key = btn.id === "files" ? "f" : btn.shortcut;
    const index = key ? btn.label.toLowerCase().indexOf(key.toLowerCase()) : -1;
    assert.deepEqual(underlinedText(row), index >= 0 ? [btn.label[index]] : []);
  }
  assert.equal(findById(menuTree, "st-btn-session-changes"), null);
  assert.equal(findById(menuTree, "st-btn-session-commands"), null);
  assert.ok(findById(menuTree, "st-density"));

  // Toggle Changes off, preserving order and unknown IDs.
  findById(menuTree, "st-btn-changes").handlers.on_click({}, cx);
  assert.deepEqual(sharedState.get(KEY_BUTTONS), {
    order: ["custom-order", "files"],
    hidden: ["unknown-btn", "files", "changes"],
  });

  // Toggle Files on -> removes files, preserves order and other hidden IDs.
  findById(menuTree, "st-btn-files").handlers.on_click({}, cx);
  assert.deepEqual(sharedState.get(KEY_BUTTONS), {
    order: ["custom-order", "files"],
    hidden: ["unknown-btn", "changes"],
  });

  assert.ok(findById(bar.render(cx), "bar-group-agent"));
  findById(popup.render(cx), "st-btn-group-agent").handlers.on_click({}, cx);
  assert.equal(findById(bar.render(cx), "bar-group-agent"), null);
  assert.deepEqual(sharedState.get(KEY_BUTTONS).hidden, ["unknown-btn", "changes", "group-agent"]);
  findById(popup.render(cx), "st-btn-group-agent").handlers.on_click({}, cx);
  assert.ok(findById(bar.render(cx), "bar-group-agent"));
  assert.deepEqual(runs, []); // Visibility does not open or close any pane.

  // Density cycles Auto -> Compact -> Normal -> Auto
  findById(popup.render(cx), "st-density").handlers.on_click({}, cx);
  assert.equal(sharedState.get(KEY_DENSITY), "compact");
  findById(popup.render(cx), "st-density").handlers.on_click({}, cx);
  assert.equal(sharedState.get(KEY_DENSITY), "normal");
  findById(popup.render(cx), "st-density").handlers.on_click({}, cx);
  assert.equal(sharedState.get(KEY_DENSITY), "auto");
});

test("Agent popup underlines each shortcut letter and toggles the existing panels", async () => {
  const { createView, overlays, closed, runs, layoutTree } = await loadHerdrTabs({
    shared: { layout: "herdr-plus", [KEY_BUTTONS]: { hidden: ["session-changes"] } },
  });
  let stopped = 0;
  const cx = { stop_propagation: () => { stopped++; } };
  const bar = createView();
  const button = findById(bar.render(cx), "bar-group-agent");
  button.handlers["on_mouse_down:left"]({}, cx);
  button.handlers.on_click({}, cx);
  assert.equal(stopped, 2);
  assert.equal(overlays.length, 1);
  assert.equal(overlays[0].mod, "herdr-plus-tabs");
  assert.equal(overlays[0].kind, "popup");
  assert.deepEqual(overlays[0].props, { part: "group-menu", groupId: "group-agent" });
  assert.deepEqual(runs, []);

  const [panel, body] = layoutTree.children;
  const menu = () => createView({ ...overlays[0].props, overlay: "ov-1" }).render(cx);
  const edits = agent.items.find(btn => btn.id === "session-changes");
  const commands = agent.items.find(btn => btn.id === "session-commands");
  const activity = agent.items.find(btn => btn.id === "session-file-activity");
  const tasks = agent.items.find(btn => btn.id === "agent-tasks");
  const item = (tree, action) => findById(tree, `group-item-${action.id}`);
  const tree = menu();
  assert.deepEqual(
    tree._children.filter(child => child?.idValue?.startsWith("group-item-")).map(child => child.idValue),
    ["group-item-agent-prompts", "group-item-diagrams", "group-item-session-changes", "group-item-session-file-activity", "group-item-session-commands", "group-item-agent-tasks", "group-item-file-diagrams", "group-item-change-diagrams"],
  );
  assert.equal(collectText(item(tree, edits)).slice(1).join(""), "Edits");
  assert.equal(collectText(item(tree, commands)).slice(1).join(""), "Commands");
  assert.equal(collectText(item(tree, activity)).slice(1).join(""), "File Activity");
  assert.equal(collectText(item(tree, tasks)).slice(1).join(""), "Tasks");
  for (const action of agent.items) {
    assert.equal(underlinedText(item(tree, action)).join("").toLowerCase(), action.menuShortcut);
  }
  item(tree, edits).handlers.on_click({}, cx);
  assert.deepEqual(closed, ["ov-1"]);
  assert.deepEqual(runs.splice(0), [
    { name: "layout.select", args: { stack: "panel-body", child: edits.panelId } },
    { name: "layout.show", args: { id: "panel" } },
  ]);

  panel.hidden = false;
  body.active = edits.panelId;
  assert.equal(findById(bar.render(cx), "bar-group-agent").props.bg, "#555");
  assert.equal(item(menu(), edits).props.bg, "#555");
  item(menu(), commands).handlers.on_click({}, cx);
  assert.deepEqual(runs.splice(0), [
    { name: "layout.select", args: { stack: "panel-body", child: commands.panelId } },
    { name: "layout.show", args: { id: "panel" } },
  ]);

  body.active = commands.panelId;
  item(menu(), commands).handlers.on_click({}, cx);
  assert.deepEqual(runs.splice(0), [{ name: "layout.hide", args: { id: "panel" } }]);

  panel.hidden = true;
  item(menu(), tasks).handlers.on_click({}, cx);
  assert.deepEqual(runs.splice(0), [
    { name: "layout.select", args: { stack: "panel-body", child: tasks.panelId } },
    { name: "layout.show", args: { id: "panel" } },
  ]);
  panel.hidden = false;
  body.active = tasks.panelId;
  assert.equal(findById(bar.render(cx), "bar-group-agent").props.bg, "#555");
  assert.equal(item(menu(), tasks).props.bg, "#555");
  item(menu(), tasks).handlers.on_click({}, cx);
  assert.deepEqual(runs, [{ name: "layout.hide", args: { id: "panel" } }]);
});

test("workspace.panels gating and nextCommand shortcuts stay intact when buttons are hidden", async () => {
  const { createView, runs } = await loadHerdrTabs({
    shared: {
      "workspace.panels": ["files"],
      [KEY_BUTTONS]: { order: [], hidden: ["kanban", "files", "group-agent"] },
    },
    commands: ["panel:files", "panel:session-changes", "panel:session-commands"],
    checking: false,
  });
  const bar = createView({}, { spawn: (fn) => { void fn({}); } });
  const tree = bar.render({});

  // workspace.panels gating omits changes (not in workspace.panels) and hidden omits kanban & files
  assert.equal(findById(tree, "action-kanban"), null);
  assert.equal(findById(tree, "panel-files"), null);
  assert.equal(findById(tree, "panel-changes"), null);
  assert.equal(findById(tree, "bar-group-agent"), null);

  // Let the async nextCommand loop consume the queued commands.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(runs, [
    { name: "layout.select", args: { stack: "panel-body", child: "files" } },
    { name: "layout.show", args: { id: "panel" } },
    { name: "layout.select", args: { stack: "panel-body", child: "session-changes" } },
    { name: "layout.show", args: { id: "panel" } },
    { name: "layout.select", args: { stack: "panel-body", child: "session-commands" } },
    { name: "layout.show", args: { id: "panel" } },
  ]);
});

test("the bound command toggles the Agent popup and reopens it after native dismissal", async () => {
  const command = agent.command.split("herdr-plus-tabs.")[1];
  const { createView, overlays, closed } = await loadHerdrTabs({ commands: [command, command], checking: false });
  const tasks = [];
  const cx = { stop_propagation() {} };
  const bar = createView({}, { spawn: fn => tasks.push(fn) });
  void tasks[0](cx);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(overlays.map(spec => spec.props), [{ part: "group-menu", groupId: agent.id }]);
  assert.deepEqual(closed, ["ov-1"]);

  // The host calls close() when an overlay leaves, even on an outside click.
  const button = findById(bar.render(cx), `bar-${agent.id}`);
  createView({ ...overlays[0].props, overlay: "ov-1" }).close();
  button.handlers.on_click({}, cx);
  createView({ ...overlays[1].props, overlay: "ov-2" }).close();
  button.handlers.on_click({}, cx);
  assert.equal(overlays.length, 3);
  assert.deepEqual(closed, ["ov-1"]);
});

test("the keyboard and toolbar click both open the Agent menu below the toolbar button", async () => {
  const command = agent.command.split("herdr-plus-tabs.")[1];
  const viewport = { width: 1500, height: 900 };
  const { createView, overlays } = await loadHerdrTabs({ commands: [command], checking: false, viewport, zoom: 1.5 });
  const tasks = [];
  const cx = { stop_propagation() {}, notify() {} };
  const bar = createView({}, { spawn: fn => tasks.push(fn) });
  const tree = bar.render(cx);
  tree.handlers.on_size_change({ width: 1100, height: 63 }, cx);
  const tail = findById(tree, "bar-tail");
  tail?.handlers.on_size_change({ width: 99, height: 39 }, cx);

  void tasks[0](cx);
  await new Promise(resolve => setImmediate(resolve));
  const at = { x: 1500 - 99 - (10 + 3 + 240) * 1.5, y: 63 };
  assert.deepEqual(overlays[0].at, at);
  createView({ ...overlays[0].props, overlay: "ov-1" }).close();

  const button = findById(tree, `bar-${agent.id}`);
  button.handlers.on_click({}, cx);
  assert.deepEqual(overlays[1].at, at);
  createView({ ...overlays[1].props, overlay: "ov-2" }).close();

  viewport.width = 1200;
  tail.handlers.on_size_change({ width: 84, height: 39 }, cx);
  button.handlers.on_click({}, cx);
  assert.deepEqual(overlays[2].at, { x: at.x - 300 + 15, y: 63 });
});

test("the Agent popup takes focus, wraps arrow navigation, and activates with Enter", async () => {
  const { createView, runs, closed } = await loadHerdrTabs();
  let focused = false;
  const handle = { focus() { focused = true; } };
  const menu = createView({ part: "group-menu", groupId: agent.id, overlay: "ov-1" }, { focus_handle: () => handle });
  const tree = () => menu.render({});
  const events = [];
  const press = (key, keystroke = key) => tree().handlers.on_key_down({ key, keystroke }, {
    stop_propagation: () => events.push("stop"),
    notify: () => events.push("redraw"),
  });
  const selected = id => findById(tree(), `group-item-${id}`).props.border_color === "#abc";
  assert.equal(focused, true);
  assert.equal(tree().props.track_focus, handle);
  assert.ok(selected("agent-prompts"));
  press("up");
  assert.ok(selected("change-diagrams"));
  press("down");
  assert.ok(selected("agent-prompts"));
  press("down");
  assert.ok(selected("diagrams"));
  press("enter");
  assert.deepEqual(events, ["stop", "redraw", "stop", "redraw", "stop", "redraw", "stop"]);
  assert.deepEqual(closed, ["ov-1"]);
  assert.deepEqual(runs, [
    { name: "layout.select", args: { stack: "panel-body", child: "diagrams" } },
    { name: "layout.show", args: { id: "panel" } },
  ]);
});

test("each Agent popup item responds to its unmodified shortcut and dismisses the menu", async () => {
  const { createView, runs, closed } = await loadHerdrTabs();
  let stopped = 0;
  const cx = { stop_propagation: () => { stopped++; } };
  const shortcuts = { p: "agent-prompts", d: "diagrams", e: "session-changes", f: "session-file-activity",
    c: "session-commands", t: "agent-tasks", g: "file-diagrams", n: "change-diagrams" };
  for (const [key, panelId] of Object.entries(shortcuts)) {
    const overlay = `ov-${key}`;
    const menu = createView({ part: "group-menu", groupId: agent.id, overlay }).render(cx);
    const press = (keystroke) => menu.handlers.on_key_down({ key, keystroke }, cx);
    press(`cmd-${key}`);
    assert.deepEqual(runs, []);
    assert.deepEqual(closed, []);
    press(key);
    assert.deepEqual(closed.splice(0), [overlay]);
    assert.deepEqual(runs.splice(0), [
      { name: "layout.select", args: { stack: "panel-body", child: panelId } },
      { name: "layout.show", args: { id: "panel" } },
    ]);
  }
  assert.equal(stopped, Object.keys(shortcuts).length);
});

test("Escape and the current toggle shortcut dismiss the focused popup without opening a panel", async () => {
  const { createView, closed, runs } = await loadHerdrTabs({
    shared: { layout: "herdr-plus" },
    bindings: [{ section: "layout:herdr-plus", keys: "cmd-shift-a", action: agent.command }],
  });
  let stopped = 0;
  const cx = { stop_propagation: () => { stopped++; } };
  const menu = id => createView({ part: "group-menu", groupId: agent.id, overlay: id }).render(cx);
  menu("ov-1").handlers.on_key_down({ key: "escape", keystroke: "escape" }, cx);
  menu("ov-2").handlers.on_key_down({ key: "a", keystroke: "cmd-shift-a" }, cx);
  assert.equal(stopped, 2);
  assert.deepEqual(closed, ["ov-1", "ov-2"]);
  assert.deepEqual(runs, []);
});

test("herdr-plus layout declares native Look options and valid Joined options.set composition", () => {
  const layout = JSON.parse(readFileSync(new URL("../../herdr-plus/layouts/herdr-plus.json", import.meta.url), "utf8"));
  const findNode = (node, id) => {
    if (!node || typeof node !== "object") return null;
    if (node.id === id) return node;
    for (const child of node.children ?? []) {
      const hit = findNode(child, id);
      if (hit) return hit;
    }
    return null;
  };
  assert.equal(findNode(layout, "sheet-left-margin"), null);
  assert.equal(findNode(layout, "brand")?.content?.mod, "herdr-plus-chrome");
  assert.equal(findNode(layout, "sidebar-footer")?.content?.mod, "herdr-plus-chrome");
  const workBody = findNode(layout, "work-body");
  assert.equal(workBody.padding, 8);
  assert.equal(workBody.gap, 8);

  const opts = layout.options;
  assert.deepEqual(Object.keys(opts), ["pane_gaps", "sidebar_button", "space_marks", "helpers", "joined_panes"]);
  assert.equal(opts.pane_gaps.default, "8");
  assert.equal(opts.pane_gaps.set["8"], undefined);
  assert.deepEqual(opts.pane_gaps.set.off, { main: { content: { pane: { gap: 1 } } } });
  assert.deepEqual(opts.pane_gaps.set["4"], { main: { content: { pane: { gap: 4 } } } });
  assert.deepEqual(opts.pane_gaps.set["12"], { main: { content: { pane: { gap: 12 } } } });
  for (const val of Object.values(opts.pane_gaps.set)) {
    assert.equal(val["work-body"], undefined);
  }
  assert.equal(opts.sidebar_button.default, "rail");
  assert.equal(opts.space_marks.default, "letter");
  assert.equal(opts.helpers.default, "show");
  assert.equal(opts.joined_panes.kind, "switch");
  assert.equal(opts.joined_panes.default, false);

  const joinedSet = opts.joined_panes.set.on;
  assert.deepEqual(joinedSet.root, { background: "chrome", terminal_padding: [6, 18] });
  assert.deepEqual(joinedSet.tabs, { size: { px: 46 } });
  assert.deepEqual(joinedSet["work-body"], { padding: 0, background: "background", corners: { radii: [11, 11, 11, 11], outside: "chrome" } });
  assert.equal(joinedSet.main.background, "border");
  assert.equal(joinedSet.main.content.pane.radius, null);
  assert.deepEqual(joinedSet.main.content.pane.border, { width: 1, color: "background" });
  assert.equal(joinedSet.main.content.pane.veil, 0.15);
  assert.equal(joinedSet.main.content.pane.focus_lone, false);
  assert.deepEqual(joinedSet.main.content.pane.header, { program_background: true, height: 32 });
  assert.equal(joinedSet.main.content.pane.gap, undefined);
});

test("sidebar restoration paths cover rail fold/restore, hide/restore button, Cmd+B, and option sync", async () => {
  const sidebarNode = { id: "sidebar", size: { px: 300 }, hidden: false };
  const layoutState = {
    id: "root",
    cloned_from: { name: "main", version: "0.1.15" },
    children: [
      sidebarNode,
      { id: "panel", hidden: true, children: [] },
      { id: "panel-body", active: "files", children: [{ id: "files" }] },
    ],
  };
  let lookOptions = { sidebar_button: "rail" };
  const { createView, sharedState, runs } = await loadHerdrTabs({
    layout: layoutState,
    shared: { layout: "herdr-plus" },
    layoutOptions: () => lookOptions,
    commands: ["toggle-sidebar", "toggle-sidebar", "toggle-sidebar"],
    checking: false,
    onRun: (name, args) => {
      if (name === "layout.resize" && args.id === "sidebar") sidebarNode.size = { px: args.px };
      if (name === "layout.hide" && args.id === "sidebar") sidebarNode.hidden = true;
      if (name === "layout.show" && args.id === "sidebar") sidebarNode.hidden = false;
    },
  });

  const cx = { notify() {}, stop_propagation() {}, spawn: (fn) => { void fn(cx); } };
  const bar = createView({}, cx);
  // Initial render establishes baseline sidebarMode ("rail") and width 300.
  let tree = bar.render(cx);
  assert.equal(findById(tree, "restore-sidebar"), null);

  // Queued nextCommand toggles run: 300 -> 76 -> 300 -> 76
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sidebarNode.size.px, 76);
  assert.equal(sidebarNode.hidden, false);
  assert.equal(sharedState.get(JSON.stringify(["sidebar.width", "herdr-plus"])), 300);

  // Switch Look option from rail -> hide while folded to rail: hides sidebar and restores expanded width 300
  lookOptions = { sidebar_button: "hide" };
  tree = bar.render(cx);
  assert.equal(sidebarNode.hidden, true);
  assert.equal(sidebarNode.size.px, 300);
  tree = bar.render(cx);
  // Restore button is visible when hidden and restores expanded 300px sidebar
  const restoreBtn = findById(tree, "restore-sidebar");
  assert.ok(restoreBtn);
  restoreBtn.handlers.on_click({}, cx);
  assert.equal(sidebarNode.hidden, false);
  assert.equal(sidebarNode.size.px, 300);
  assert.equal(findById(bar.render(cx), "restore-sidebar"), null);

  // Cmd+B (layout.toggle:sidebar) hides sidebar externally -> restore button appears and restores it
  sidebarNode.hidden = true;
  tree = bar.render(cx);
  assert.ok(findById(tree, "restore-sidebar"));
  // Switching back from hide -> rail while hidden restores rail at 76px
  lookOptions = { sidebar_button: "rail" };
  bar.render(cx);
  assert.equal(sidebarNode.hidden, false);
  assert.equal(sidebarNode.size.px, 76);

  assert.equal(runs.some(r => r.args?.id === "sheet-left-margin"), false);
});

test("joined_panes active tab adopts program_background contrast, falls back cleanly, and returns to custom", async () => {
  let joined = true;
  let paneBg = "#101820";
  const { createView, namespace } = await loadHerdrTabs({
    layoutOptions: () => ({ joined_panes: joined }),
    panes: [{ pane: "p1", tab: "tb1", title: "nvim", program: { name: "Neovim", icon: "icons/nvim.svg", tint: true }, get program_background() { return paneBg; } }],
    theme: {
      chrome: "#111111", background: "#1b1d24", border: "#2a2d36", raised: "#333742", hover: "#444957",
      selected: "#555b6b", foreground: "#f0f2f5", muted: "#a0a6b2", dim: "#707682", accent: "#61afef",
      working: "#e5c07b", blocked: "#e06c75", done: "#98c379",
    },
  });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();

  // Dark program background -> white contrasting ink
  assert.equal(namespace.inkOn("#101820"), "#ffffff");
  assert.equal(namespace.inkOn("#f8fafc"), "#000000");
  assert.equal(namespace.inkOn(null), null);

  let tree = bar.render(cx);
  let tab = findById(tree, "tab-tb1");
  assert.equal(tree.props.border_b, undefined);
  assert.equal("items_end" in findById(tree, "tab-scroll").props, true);
  assert.equal("items_center" in findById(tree, "tab-scroll").props, false);
  assert.equal("overflow_x_scroll" in findById(tree, "tab-scroll").props, true);
  assert.equal("overflow_x_scrollbar" in findById(tree, "tab-scroll").props, false);
  assert.equal(tab.props.rounded_t, RADIUS.md);
  assert.equal(tab.props.rounded, undefined);
  assert.equal(tab.props.border, undefined);
  assert.equal(tab.props.bg, "#101820");
  assert.equal(tab.props.text_color, "#ffffff");
  assert.ok(findById(tree, "tab-slot-tb1"));
  assert.equal("flex_initial" in findById(tree, "tab-scroll-viewport").props, true);
  assert.ok(findById(tree, "tab-new"));
  assert.ok(findById(tree, "density-btn"));
  assert.ok(findById(tree, "bar-settings-btn"));

  // Light program background -> black contrasting ink
  paneBg = "#f8fafc";
  tab = findById(bar.render(cx), "tab-tb1");
  assert.equal(tab.props.bg, "#f8fafc");
  assert.equal(tab.props.text_color, "#000000");

  // Null fallback in joined mode -> theme background & foreground
  paneBg = null;
  tab = findById(bar.render(cx), "tab-tb1");
  assert.equal(tab.props.bg, "#1b1d24");
  assert.equal(tab.props.text_color, "#f0f2f5");

  // Return to custom appearance -> bottom border on bar, centered bordered raised tab
  joined = false;
  paneBg = "#101820";
  tree = bar.render(cx);
  tab = findById(tree, "tab-tb1");
  assert.equal(tree.props.border_b, 1);
  assert.equal("items_center" in findById(tree, "tab-scroll").props, true);
  assert.equal("items_end" in findById(tree, "tab-scroll").props, false);
  assert.equal("overflow_x_scroll" in findById(tree, "tab-scroll").props, true);
  assert.equal("overflow_x_scrollbar" in findById(tree, "tab-scroll").props, false);
  assert.equal(tab.props.rounded, RADIUS.sm);
  assert.equal(tab.props.rounded_t, undefined);
  assert.equal(tab.props.border, 1);
  assert.equal(tab.props.bg, "#333742");
  assert.equal(tab.props.border_color, "#2a2d36");
  assert.equal(findById(tree, "tab-slot-tb1"), null);
});

test("overflowing tabs show side counts and the popup selects a hidden tab", async () => {
  const tabs = Array.from({ length: 5 }, (_, i) => ({
    id: `tb${i + 1}`, name: `Fixture ${i + 1}`, named: true, active: i === 2,
  }));
  const panes = tabs.map((tab, i) => ({
    pane: `p${i + 1}`, tab: tab.id, terminal: `term${i + 1}`, program: { name: "zsh", shell: true },
  }));
  const { createView, overlays, closed, runs } = await loadHerdrTabs({
    tabs,
    panes,
    layoutOptions: { joined_panes: true },
  });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  bar.scroll.state.offset = { x: 150, y: 0 };
  // The strip keeps 48px of padding at each end for the floating counts.
  bar.scroll.state.viewport = { width: 240 + 96, height: 35 };
  let tree = bar.render(cx);

  for (const tab of tabs) {
    const id = tab.active ? `tab-slot-${tab.id}` : `tab-${tab.id}`;
    findById(tree, id).handlers.on_size_change({ width: 100, height: 35 }, cx);
  }
  tree = bar.render(cx);

  const left = findById(tree, "more-left");
  const right = findById(tree, "more-right");
  assert.ok(left);
  assert.ok(right);
  assert.equal(left.props.accessibility_label, "2 more tabs");
  assert.equal(right.props.accessibility_label, "2 more tabs");
  assert.ok(findById(tree, "tab-fade-left"));
  assert.ok(findById(tree, "tab-fade-right"));
  assert.equal("overflow_x_scrollbar" in findById(tree, "tab-scroll").props, false);

  left.handlers.on_click({}, cx);
  assert.deepEqual(overlays[0], {
    mod: "herdr-plus-tabs",
    kind: "popup",
    width: 220,
    height: 72,
    props: { part: "hidden-menu", hidden: ["tb2", "tb1"] },
  });

  let focused = false;
  const menu = createView({ ...overlays[0].props, overlay: "ov-1" }, {
    focus_handle: () => ({ focus() { focused = true; } }),
  });
  const menuTree = () => menu.render(cx);
  assert.equal(focused, true);
  assert.equal(findById(menuTree(), "hidden-tab-tb1").props.bg, "#555");
  menuTree().handlers.on_key_down({ key: "down" }, cx);
  assert.equal(findById(menuTree(), "hidden-tab-tb2").props.bg, "#555");
  menuTree().handlers.on_key_down({ key: "enter" }, cx);
  assert.deepEqual(closed, ["ov-1"]);
  assert.deepEqual(runs, [{ name: "tab.select", args: { id: "tb2" } }]);
});

test("custom tab appearance shows hidden counts without a horizontal scrollbar", async () => {
  const tabs = Array.from({ length: 4 }, (_, i) => ({
    id: `tb${i + 1}`, name: `Fixture ${i + 1}`, named: true, active: i === 3,
  }));
  const { createView } = await loadHerdrTabs({ tabs, layoutOptions: { joined_panes: false } });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  bar.scroll.state.offset = { x: 0, y: 0 };
  bar.scroll.state.viewport = { width: 180 + 96, height: 29 };
  let tree = bar.render(cx);
  for (const tab of tabs) findById(tree, `tab-${tab.id}`).handlers.on_size_change({ width: 100, height: 29 }, cx);
  tree = bar.render(cx);

  assert.equal(findById(tree, "more-left"), null);
  assert.equal(findById(tree, "more-right").props.accessibility_label, "3 more tabs");
  assert.equal("flex_1" in findById(tree, "tab-scroll-viewport").props, true);
  assert.equal("overflow_x_scroll" in findById(tree, "tab-scroll").props, true);
  assert.equal("overflow_x_scrollbar" in findById(tree, "tab-scroll").props, false);
});

test("tab overflow positions include the three-pixel inter-tab gap", async () => {
  const tabs = Array.from({ length: 4 }, (_, i) => ({
    id: `tb${i + 1}`, name: `Fixture ${i + 1}`, named: true, active: i === 3,
  }));
  const { createView } = await loadHerdrTabs({ tabs, layoutOptions: { joined_panes: false } });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  bar.scroll.state.offset = { x: 150, y: 0 };
  bar.scroll.state.viewport = { width: 256 + 96, height: 29 };
  let tree = bar.render(cx);
  for (const tab of tabs) findById(tree, `tab-${tab.id}`).handlers.on_size_change({ width: 100, height: 29 }, cx);
  tree = bar.render(cx);

  assert.equal(findById(tree, "more-left").props.accessibility_label, "2 more tabs");
  assert.equal(findById(tree, "more-right").props.accessibility_label, "1 more tab");
});

test("tab-strip wheel scroll preserves horizontal overflow without selecting tabs", async () => {
  const tabs = Array.from({ length: 4 }, (_, i) => ({
    id: `tb${i + 1}`, name: `Fixture ${i + 1}`, named: true, active: i === 0,
  }));
  const { createView, runs } = await loadHerdrTabs({ tabs, layoutOptions: { joined_panes: false } });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  bar.scroll.state.viewport = { width: 180 + 96, height: 29 };
  let tree = bar.render(cx);
  for (const tab of tabs) findById(tree, `tab-${tab.id}`).handlers.on_size_change({ width: 100, height: 29 }, cx);
  tree = bar.render(cx);

  const tabScroll = findById(tree, "tab-scroll");
  assert.equal("overflow_x_scroll" in tabScroll.props, true);
  assert.equal(tabScroll.props.track_scroll, bar.scroll);
  const wheel = findById(tree, "herdr-tabs-root").handlers.on_scroll_wheel;
  assert.equal(typeof wheel, "function");

  // Model the horizontal scroll handle after the native overflow has moved it.
  bar.scroll.state.offset = { x: 150, y: 0 };
  wheel({ delta_lines: { x: 0, y: 1 } }, cx);
  tree = bar.render(cx);
  assert.equal(findById(tree, "more-left").props.accessibility_label, "2 more tabs");
  assert.equal(findById(tree, "more-right").props.accessibility_label, "1 more tab");

  wheel({ delta_lines: { x: 0, y: -1 } }, cx);
  wheel({ delta: { x: 0, y: 25 }, touch_phase: "started" }, cx);

  assert.deepEqual(runs, []);
});

test("overflow counts float over the strip so showing them never resizes it", async () => {
  const tabs = Array.from({ length: 5 }, (_, i) => ({
    id: `tb${i + 1}`, name: `Fixture ${i + 1}`, named: true, active: i === 2,
  }));
  const { createView } = await loadHerdrTabs({ tabs, layoutOptions: { joined_panes: true } });
  const cx = { notify() {}, stop_propagation() {} };
  const bar = createView();
  const measureAll = () => {
    const tree = bar.render(cx);
    for (const tab of tabs) findById(tree, tab.active ? `tab-slot-${tab.id}` : `tab-${tab.id}`).handlers.on_size_change({ width: 100, height: 35 }, cx);
    return bar.render(cx);
  };
  const childIds = el => (el._children ?? []).map(child => child?.idValue);

  // Everything fits: no end padding and no counts.
  bar.scroll.state.offset = { x: 0, y: 0 };
  bar.scroll.state.viewport = { width: 600, height: 35 };
  let tree = measureAll();
  assert.equal(findById(tree, "tab-scroll").props.px, undefined);
  assert.equal(findById(tree, "more-right"), null);

  // Overflow pads both ends once, whatever the scroll position, so the tabs stay put when counts appear.
  bar.scroll.state.viewport = { width: 336, height: 35 };
  tree = measureAll();
  assert.equal(findById(tree, "tab-scroll").props.px, 48);
  assert.ok(findById(tree, "more-right"));
  assert.equal(findById(tree, "more-left"), null);
  bar.scroll.state.offset = { x: 150, y: 0 };
  tree = measureAll();
  assert.equal(findById(tree, "tab-scroll").props.px, 48);
  assert.ok(findById(tree, "more-left"));

  // The counts live inside the strip's viewport, absolutely positioned, never beside it in the bar.
  const viewport = findById(tree, "tab-scroll-viewport");
  assert.ok(childIds(viewport).includes("more-left-slot"));
  assert.ok(childIds(viewport).includes("more-right-slot"));
  assert.equal("absolute" in findById(tree, "more-left-slot").props, true);
  assert.equal(childIds(findById(tree, "herdr-tabs-root")).includes("more-left-slot"), false);
  assert.equal(childIds(findById(tree, "herdr-tabs-root")).includes("more-right-slot"), false);

  // Scrolling back to either end drops the counts but keeps the padding.
  bar.scroll.state.offset = { x: 0, y: 0 };
  tree = measureAll();
  assert.equal(findById(tree, "more-left"), null);
  assert.equal(findById(tree, "tab-scroll").props.px, 48);
});

test("hidden tab menus scroll long lists and Escape dismisses them", async () => {
  const tabs = Array.from({ length: 11 }, (_, i) => ({
    id: `tb${i + 1}`, name: `Fixture ${i + 1}`, named: true, active: i === 0,
  }));
  const { createView, closed } = await loadHerdrTabs({ tabs });
  const cx = { notify() {}, stop_propagation() {} };
  const menu = createView({ part: "hidden-menu", hidden: tabs.map(tab => tab.id), overlay: "ov-long" });
  const tree = menu.render(cx);
  assert.equal(tree.props.h, 300);
  assert.equal("overflow_y_scrollbar" in tree.props, true);
  tree.handlers.on_key_down({ key: "escape" }, cx);
  assert.deepEqual(closed, ["ov-long"]);
});
