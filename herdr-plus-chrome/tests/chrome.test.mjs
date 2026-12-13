// Run with: node --experimental-vm-modules --test mods/herdr-plus-chrome/chrome.test.mjs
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

test("herdr-workspace-chrome routes sidebar toggle to herdr-tabs-plus.toggle-sidebar and reflects Look tooltip", async () => {
  const runs = [];
  let look = { sidebar_button: "rail" };
  let sidebarWidth = 268;
  let currentProps = {};
  let fullscreen = false;
  let updateState = { mode: "auto", app: { ready: null, available: null, downloading: false } };

  const gpuiKit = new SyntheticModule(["View", "div", "image", "svg"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeMockElement("div"));
    this.setExport("image", (src) => { const el = makeMockElement("image"); el.props.src = src; return el; });
    this.setExport("svg", (src) => { const el = makeMockElement("svg"); el.props.src = src; return el; });
  });
  const gpuiBase = new SyntheticModule(["h_flex", "v_flex"], function () {
    this.setExport("h_flex", () => makeMockElement("h_flex"));
    this.setExport("v_flex", () => makeMockElement("v_flex"));
  });
  const herdrExports = {
    theme: () => ({ chrome: "#111", border: "#222", hover: "#333", foreground: "#fff", muted: "#aaa", dim: "#777", accent: "#abc" }),
    run: (name, args) => runs.push({ name, args }),
    props: () => currentProps,
    window: () => ({ platform: "macos", titlebar: "none", fullscreen }),
    updates: () => updateState,
    layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: sidebarWidth } }] }),
    layoutOptions: () => look,
    keys: () => [{ section: "global", action: "app.palette", keys: "cmd-shift-p" }],
  };
  const herdrMod = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [k, v] of Object.entries(herdrExports)) this.setExport(k, v);
  });

  const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-chrome/main.js", import.meta.url), "utf8"));
  await mod.link((specifier) => {
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-chrome/_kit/ui-tokens.js", import.meta.url), "utf8"));
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await mod.evaluate();

  const Chrome = mod.namespace.default;
  const brand = new Chrome();
  brand.init({});
  let tree = brand.render();
  const btn = findById(tree, "sidebar-toggle");
  assert.ok(btn);
  assert.equal(btn.props.tooltip, "Fold sidebar");
  btn.handlers.on_click({}, { stop_propagation() {} });
  assert.deepEqual(runs, [{ name: "herdr-plus-tabs.toggle-sidebar", args: undefined }]);

  look = { sidebar_button: "hide" };
  tree = brand.render();
  assert.equal(findById(tree, "sidebar-toggle").props.tooltip, "Hide sidebar");

  look = { sidebar_button: "rail", joined_panes: true };
  assert.equal(findById(brand.render(), "sheet-search"), null);
  fullscreen = true;
  tree = brand.render();
  const search = findById(tree, "sheet-search");
  assert.equal(search.props.accessibility_label, "Search or run");
  assert.equal(search._children[2]._children[0], "⇧⌘P");
  search.handlers.on_click();
  assert.equal(runs.at(-1).name, "app.palette");
  sidebarWidth = 76;
  assert.equal(findById(brand.render(), "sheet-search"), null);

  currentProps = { footer: true };
  const footer = new Chrome();
  footer.init({ footer: true });
  const footerTree = footer.render();
  assert.ok(findById(footerTree, "settings"));
  assert.ok(findById(footerTree, "machine"));
  assert.equal(findById(footerTree, "sidebar-toggle"), null);
  assert.equal(findById(footerTree, "settings-update-dot"), null);

  updateState = { mode: "auto", app: { ready: null, available: true, downloading: true } };
  assert.equal(findById(footer.render(), "settings-update-dot"), null);
  updateState = { mode: "auto", app: { ready: null, available: true, downloading: false } };
  assert.ok(findById(footer.render(), "settings-update-dot"));
  updateState = { mode: "notify", app: { ready: null, available: true, downloading: true } };
  assert.ok(findById(footer.render(), "settings-update-dot"));
  updateState = { mode: "off", app: { ready: true, available: false, downloading: false } };
  assert.ok(findById(footer.render(), "settings-update-dot"));
  updateState = { mode: "off", app: { ready: null, available: false, downloading: false } };
  assert.equal(findById(footer.render(), "settings-update-dot"), null);
  void sidebarWidth;
});
