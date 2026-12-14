// Run with: node --experimental-vm-modules --test chart-render.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";
import * as chartModel from "../mods/herdr-plus-activity/chart-view.js";
import * as activityModel from "../mods/herdr-plus-activity/model.js";
import * as uiTokens from "../mods/herdr-plus-activity/_kit/ui-tokens.js";

function element(kind) {
  const node = { kind, props: {}, items: [] };
  const el = new Proxy(node, {
    get(target, key) {
      if (key === "child") return (child) => { node.items.push(child); return el; };
      if (key === "children") return (children) => { node.items.push(...children); return el; };
      if (key === "when") return (condition, fn) => condition ? fn(el) : el;
      if (key in target) return target[key];
      return (...args) => { node.props[key] = args.at(-1); return el; };
    },
  });
  return el;
}

const theme = { raised: "#151a22", foreground: "#ffffff", border: "#445566", muted: "#aabbcc" };
const callable = () => {};
const calls = [];
let dialogResult = "activity-dialog";
let live = false;
let layoutTree;
const requests = [];
const activity = { session: { title: "Loaded session", cwd: "/repo" }, files: [{ path: "/repo/tiny.ts", reads: 2, edits: 1 }] };
let activityResponse = activity;
const rendered = { ratio: 0.8, regions: [
  { x: 0, y: 0, w: 0.5, h: 0.5, file: true, label: "tiny.ts", fill: "#28678b", stroke: "#28678b", color: "#ffffff" },
] };
const herdr = {
  ...Object.fromEntries(`appHome panes props readTextFile setShared shared spaces terminals`.split(" ").map((name) => [name, callable])),
  layout: () => layoutTree,
  checking: () => !live,
  focused: () => ({ tab: "tab-one", space: "space-one" }),
  settings: () => ({ zoom: 1 }),
  theme: () => theme,
  window: () => ({ visible: true }),
  exec: async (_program, args) => {
    const request = args.includes("-B") ? "extract" : "mermaid";
    requests.push(request);
    return { code: 0, stdout: JSON.stringify(request === "extract" ? activityResponse : rendered) };
  },
  openOverlay: (spec) => { calls.push(["open", spec]); return dialogResult; },
  run: (...args) => { calls.push(args); },
  closeOverlay: (id) => { calls.push(["close", id]); },
};
const imports = {
  "gpui-kit": { View: class {}, div: () => element("div"), svg: () => element("svg"), image: () => element("image") },
  "gpui-base": {
    v_flex: () => element("column"), h_flex: () => element("row"),
    TextView: { markdown(id, text) { return element("text").id(id).child(text); } },
  },
  "herdr": herdr,
  "./chart-view.js": chartModel,
  "./model.js": activityModel,
  "./_kit/ui-tokens.js": uiTokens,
};

const main = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-activity/main.js", import.meta.url), "utf8"));
await main.link((name) => {
  const mod = imports[name];
  return new SyntheticModule(Object.keys(mod), function () {
    for (const [key, value] of Object.entries(mod)) this.setExport(key, value);
  });
});
await main.evaluate();

function chart(scale) {
  const view = new main.namespace.default();
  view.innerWidth = 350;
  view.chartView = { scale, x: 0, y: 0 };
  view.chart = { path: "cached-fit.svg", ratio: 0.8, regions: [
    { x: 0, y: 0, w: 0.08, h: 0.18, file: true, label: "tiny.ts", fill: "#28678b", stroke: "#28678b", color: "#ffffff" },
  ] };
  return view.renderChart(theme);
}

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  return predicate(node) ? node : node.items.map((child) => find(child, predicate)).find(Boolean);
}

test("the actual chart view uses no image at fit, during zoom, or at maximum zoom", () => {
  for (const scale of [0.5, 1, 1.01, 4, 8]) {
    const tree = chart(scale);
    assert.ok(!find(tree, (node) => node.kind === "image"), `image drawn at zoom ${scale}`);
    assert.ok(find(tree, (node) => node.props.id === "treemap-tile-0"), `missing native tile at zoom ${scale}`);
  }
});

test("magnifying the same file increases the native label's font size", () => {
  const label = (scale) => find(chart(scale), (node) => node.items.some((item) => typeof item === "string" && item.replaceAll("\n", "") === "tiny.ts"));
  assert.ok(label(8).props.text_size > label(2).props.text_size, "filename stays the same size when zoomed");
});

test("roomy tiles wrap long filenames and zoom reveals more characters, not just larger text", () => {
  const name = "a-very-long-configuration-filename-for-the-activity-diagram.test.mjs";
  const labelAt = (scale) => {
    const view = new main.namespace.default();
    view.innerWidth = 350;
    view.chartView = { scale, x: 0, y: 0 };
    view.chart = { ratio: 0.8, regions: [
      { x: 0, y: 0, w: 0.4, h: 1, file: true, label: name, fill: "#28678b", stroke: "#28678b", color: "#ffffff" },
    ] };
    return find(view.renderChart(theme), (node) => node.items.some((item) => typeof item === "string" && item.replaceAll("\n", "") === name));
  };
  const fit = labelAt(1);
  assert.ok(fit, "the full label must survive layout");
  assert.ok(!("truncate" in fit.props), "roomy tile still forces a single ellipsized line");
  assert.ok(fit.items[0].includes("\n"), "unused tile height should hold additional label lines");
  assert.match(fit.props.line_height, /^\d+px$/, "native line-height numbers are multipliers, not pixels");
  const zoomed = labelAt(4);
  assert.ok(zoomed);
  assert.ok(zoomed.items[0].split("\n").length < fit.items[0].split("\n").length, "zoom must reveal more characters per line");
});

test("File Activity shows a red Deleted legend box and labels deleted rows", () => {
  const view = new main.namespace.default();
  view.init({ overlay: "full-activity" });
  Object.assign(view, activityModel.activityModel({ session: { cwd: "/repo" }, files: [
    { path: "/repo/old.ts", reads: 1, edits: 1, deleted: true },
  ] }));
  const ui = view.render({});
  const color = activityModel.GROUPS.find(({ id }) => id === "deleted").fill;
  const legend = find(ui, (node) => node.items.includes("Deleted · 1"));
  assert.equal(legend.items[0].props.bg, color);
  const row = find(ui, (node) => node.props.id === "activity-file-0");
  assert.equal(row.items[0].props.bg, color);
  assert.ok(find(row, (node) => node.items.includes("Deleted · 1R · 1E")));
});

test("file rows open the original path in a viewer dialog on the activity's machine", () => {
  for (const [overlay, machine] of [[undefined, null], ["activity-dialog", "remote"]]) {
    const view = new main.namespace.default();
    view.init(overlay ? { overlay } : {});
    Object.assign(view, activityModel.activityModel({ session: { cwd: "/repo" }, files: [
      { path: "/elsewhere/a file.md", reads: 1 }, { path: "/repo/deleted.txt", edits: 1, deleted: true },
    ] }), { resultSpace: "origin-space", resultMachine: machine });
    const ui = view.render({});
    for (const i of [0, 1]) {
      const file = view.files[i];
      const row = find(ui, (node) => node.props.id === `activity-file-${i}`);
      row.props.on_click();
      const [[action, spec]] = calls.splice(0);
      assert.equal(action, "open");
      assert.equal(spec.mod, "herdr-plus-files");
      assert.equal(spec.kind, "dialog");
      assert.equal(spec.props.mode, "viewer");
      assert.match(spec.props.viewer, /^activity-/);
      assert.equal(spec.props.space, "origin-space");
      assert.deepEqual(spec.props.file, {
        path: file.path, root: file.path.slice(0, file.path.lastIndexOf("/")), on: machine,
      });
    }
  }
});

test("the sidebar counts as shown when its block id differs from the mod id", () => {
  // Mirrors herdr-plus.json: the block is "session-file-activity", the mod is "herdr-plus-activity".
  const tree = (hidden, active) => ({
    id: "root", children: [{ id: "panel", hidden, children: [{ id: "panel-body", type: "stack", active, children: [
      { id: "files", type: "block", content: { mod: "herdr-plus-files" } },
      { id: "session-file-activity", type: "block", content: { mod: "herdr-plus-activity" } },
    ] }] }],
  });
  const view = new main.namespace.default();
  view.init({});
  try {
    layoutTree = tree(false, "session-file-activity");
    assert.equal(view.shown(), true);
    layoutTree = tree(false, "files");
    assert.equal(view.shown(), false);
    layoutTree = tree(true, "session-file-activity");
    assert.equal(view.shown(), false);
    layoutTree = undefined;
    assert.equal(view.shown(), false);
  } finally {
    layoutTree = undefined;
  }
});

test("the sidebar button opens a full-size dialog for the same agent, then hides the sidebar", () => {
  const view = new main.namespace.default();
  view.init({});
  view.shown = () => true;
  view.context = () => ({ preferredTerminal: "agent-two" });
  const button = find(view.render({}), (node) => node.props.id === "open-full-size");
  assert.equal(button.props.tooltip, "Open full size");
  button.props.on_click({}, { stop_propagation() {} });
  assert.deepEqual(calls.splice(0), [
    ["open", { mod: "herdr-plus-activity", kind: "dialog", width: 0.94, height: 0.94,
      props: { activityAgent: { tab: "tab-one", terminal: "agent-two" } } }],
    ["layout.hide", { id: "panel" }],
  ]);

  dialogResult = null;
  button.props.on_click({}, { stop_propagation() {} });
  assert.deepEqual(calls.splice(0).map(([name]) => name), ["open"], "failed dialog must not hide the sidebar");
  dialogResult = "activity-dialog";
});

test("the expanded dialog has Close instead of another expand button", () => {
  const view = new main.namespace.default();
  const activityAgent = { tab: "tab-one", terminal: "agent-two" };
  view.init({ overlay: "activity-dialog", activityAgent });
  assert.equal(view.lastAgent, activityAgent);
  const ui = view.render({});
  assert.ok(!find(ui, (node) => node.props.id === "open-full-size"));
  find(ui, (node) => node.props.id === "close").props.on_click();
  assert.deepEqual(calls.splice(0), [["close", "activity-dialog"]]);
});

test("expanding a loaded sidebar displays its session and treemap without extracting or rendering again", async () => {
  live = true;
  const pending = [];
  const cx = { timer: { every() {} }, spawn(task) { pending.push(task(cx)); }, notify() {}, stop_propagation() {} };
  const context = () => ({ key: "agent-two-folders", viewKey: "agent-two-folders", candidates: [{}],
    preferredTerminal: "agent-two", groupBy: "folders" });
  try {
    const sidebar = new main.namespace.default();
    sidebar.init({}, cx);
    sidebar.shown = () => true;
    sidebar.context = context;
    sidebar.render(cx);
    await Promise.all(pending.splice(0));
    sidebar.render(cx);
    await Promise.all(pending.splice(0));
    const sidebarUI = sidebar.render(cx);
    assert.ok(find(sidebarUI, (node) => node.props.id === "treemap-tile-0"), "sidebar must have a rendered chart");
    assert.deepEqual(requests.splice(0), ["extract", "mermaid"]);
    find(sidebarUI, (node) => node.props.id === "zoom-in").props.on_click({}, cx);
    find(sidebarUI, (node) => node.props.id === "open-full-size").props.on_click({}, cx);
    const [[, spec]] = calls.splice(0);

    const dialog = new main.namespace.default();
    dialog.init({ ...spec.props, overlay: "activity-dialog" }, cx);
    dialog.context = context;
    const ui = dialog.render(cx);
    assert.deepEqual(requests, [], "opening the dialog must not run a helper");
    assert.ok(find(ui, (node) => node.items.includes("Loaded session")));
    assert.ok(find(ui, (node) => node.props.id === "activity-file-0"));
    assert.ok(find(ui, (node) => node.props.id === "treemap-tile-0"));
    assert.ok(find(ui, (node) => node.items.includes("Reset · 125%")));
    find(ui, (node) => node.props.id === "activity-treemap").props.on_size_change({ width: 1100 }, cx);
    assert.ok(find(dialog.render(cx), (node) => node.props.id === "treemap-tile-0"));
    assert.deepEqual(requests, [], "laying out the larger viewport must not rerun Mermaid");

    const refresh = () => find(dialog.render(cx), (node) => node.props.id === "refresh").props.on_click({}, cx);
    refresh();
    await Promise.all(pending.splice(0));
    dialog.render(cx);
    assert.deepEqual(requests.splice(0), ["extract"], "unchanged file activity keeps the transferred chart");

    activityResponse = { ...activity, files: [...activity.files, { path: "/repo/new.ts", reads: 1 }] };
    refresh();
    await Promise.all(pending.splice(0));
    const updatedUI = dialog.render(cx);
    assert.ok(find(updatedUI, (node) => node.items.includes("Files · 2")));
    assert.deepEqual(requests.splice(0), ["extract", "mermaid"], "new file activity lays out an updated chart");
  } finally {
    await Promise.all(pending.splice(0));
    live = false;
    activityResponse = activity;
    requests.length = 0;
  }
});

test("Open from File Activity opens a diagram-only dialog with its own zoom and exact source", () => {
  const fileActivity = new main.namespace.default();
  fileActivity.init({ overlay: "full-activity" });
  Object.assign(fileActivity, { result: activity, ...activityModel.activityModel(activity), chart: rendered });
  fileActivity.chartSource = fileActivity.source = activityModel.mermaidSource(fileActivity.files);
  const { source } = fileActivity;
  const clipboard = [];
  const cx = { notify() {}, spawn() { assert.fail("unexpected helper"); }, write_to_clipboard: (text) => clipboard.push(text) };
  const byId = (view, id) => find(view.render(cx), (node) => node.props.id === id);
  const click = (view, id) => byId(view, id).props.on_click({}, cx);
  assert.ok(byId(fileActivity, "diagram-source").items.includes("Copy Mermaid"));
  click(fileActivity, "diagram-source");
  assert.deepEqual(clipboard, [source]);
  assert.ok(byId(fileActivity, "diagram-source").items.includes("Copied"));
  clipboard.length = 0;
  click(fileActivity, "zoom-out");
  assert.equal(fileActivity.chartView.scale, 0.8);
  click(fileActivity, "zoom-reset");
  click(fileActivity, "zoom-in");
  click(fileActivity, "diagram-open");
  const [[action, spec], ...other] = calls.splice(0);
  assert.equal(action, "open");
  assert.equal(spec.kind, "dialog");
  assert.equal(spec.props.mode, "diagram");
  assert.deepEqual(Object.keys(spec.props).sort(), ["diagramExpansion", "mode"]);
  assert.deepEqual(other, [], "Open must not hide the sidebar or close the parent dialog");

  live = true;
  try {
    const viewer = new main.namespace.default();
    viewer.init({ ...spec.props, overlay: "diagram-only" }, cx);
    const ui = viewer.render(cx);
    assert.ok(find(ui, (node) => node.items.includes("File Activity Treemap")));
    assert.ok(byId(viewer, "treemap-tile-0"));
    for (const id of ["refresh", "group-folders", "activity-file-0", "diagram-open", "open-full-size", "activity-mermaid-source"]) {
      assert.ok(!byId(viewer, id), `${id} does not belong in the diagram-only dialog`);
    }
    assert.equal(viewer.chartView.scale, 1.25);
    byId(viewer, "treemap-viewport").props.on_size_change({ width: 1100, height: 440 }, cx);
    assert.ok(byId(viewer, "treemap-tile-0"));
    click(viewer, "zoom-reset");
    click(viewer, "zoom-out");
    assert.equal(viewer.chartView.scale, 0.8);
    assert.equal(fileActivity.chartView.scale, 1.25);
    fileActivity.source = "replacement source";
    find(fileActivity.renderChart(theme), (node) => node.props.id === "diagram-source").props.on_click({}, cx);
    click(viewer, "diagram-source");
    assert.deepEqual(clipboard, [source, source], "both charts copy their displayed source even after parent activity changes");
    click(viewer, "close");
    assert.deepEqual(calls.splice(0), [["close", "diagram-only"]]);
    assert.deepEqual(requests, [], "diagram viewer must not extract files or rerender Mermaid");
  } finally {
    live = false;
  }
  assert.ok(!byId(fileActivity, "diagram-open"), "an old chart cannot open with the new source");
  fileActivity.chart = null;
  fileActivity.chartError = "No browser found";
  click(fileActivity, "diagram-source");
  assert.equal(clipboard.at(-1), "replacement source", "source can be copied even when chart rendering fails");
});

test("the interactive viewport zooms by gestures, pans by wheel or drag, and releases at the scroll limit", () => {
  const view = new main.namespace.default();
  view.init({ overlay: "full-activity" });
  view.chart = rendered;
  const viewport = () => find(view.renderChart(theme), (node) => node.props.id === "treemap-viewport").props;
  let stopped = 0;
  const cx = { notify() {}, stop_propagation() { stopped++; } };
  const local_position = { x: 80, y: 64 };
  viewport().on_pinch({ delta: 0.5, touch_phase: "cancelled", local_position }, cx);
  assert.equal(view.chartView.scale, 1);
  viewport().on_pinch({ delta: 0.5, touch_phase: "moved", local_position }, cx);
  assert.deepEqual(view.chartView, { scale: 1.5, x: 40, y: 32 });
  for (const modifier of ["control", "platform"]) {
    const before = view.chartView.scale;
    viewport().on_scroll_wheel({ modifiers: { [modifier]: true }, delta_lines: { y: 1 }, local_position }, cx);
    assert.equal(view.chartView.scale, before * 1.25);
  }
  const { x, y } = view.chartView;
  viewport().on_scroll_wheel({ modifiers: { shift: true }, delta: { x: 0, y: -25 } }, cx);
  assert.deepEqual([view.chartView.x, view.chartView.y], [x + 25, y]);
  viewport().on_mouse_down({ position: { x: 100, y: 100 } }, cx);
  assert.ok("cursor_grabbing" in viewport());
  viewport().on_window_mouse_move({ pressed_button: "left", position: { x: 80, y: 90 } }, cx);
  assert.deepEqual([view.chartView.x, view.chartView.y], [x + 45, y + 10]);
  viewport().on_window_mouse_up({}, cx);
  assert.ok("cursor_grab" in viewport());
  viewport().on_scroll_wheel({ modifiers: {}, delta: { x: 1e4, y: 1e4 } }, cx);
  assert.deepEqual([view.chartView.x, view.chartView.y], [0, 0]);
  const atEdge = stopped;
  viewport().on_scroll_wheel({ modifiers: {}, delta: { x: 0, y: 10 } }, cx);
  assert.equal(stopped, atEdge, "outer File Activity can scroll once the chart reaches its edge");
});
