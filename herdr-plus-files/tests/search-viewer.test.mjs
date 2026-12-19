import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as model from "../mods/herdr-plus-files/files/model.js";
import { RADIUS, stroke, strokeColor } from "../mods/herdr-plus-files/_kit/ui-tokens.js";

// Exercise the real viewer methods with the native UI/scroll handles replaced by fakes.
const source = readFileSync(new URL("../mods/herdr-plus-files/views/viewer.js", import.meta.url), "utf8")
  .replace(/import\s+[\s\S]*?\s+from\s+["'][^"']+["'];\s*/g, "")
  .replace("export const viewerMethods =", "globalThis.viewerMethods =");
const context = { ...model, RADIUS, stroke, strokeColor };
vm.runInNewContext(source, context);
const methods = context.viewerMethods;
assert.equal(model.relativeToRoot("/repo/src/a file.md", "/repo"), "src/a file.md");
assert.equal(model.relativeToRoot("/repo/a.md", "/repo/"), "a.md");
assert.equal(model.relativeToRoot("/a.md", "/"), "a.md");
assert.equal(model.relativeToRoot("/other/a.md", "/repo/sub"), "../../other/a.md");
assert.equal(model.relativeToRoot("/repo/a.md", "/repo2"), "../repo/a.md");
assert.equal(model.relativeToRoot("/repo/./src/../a.md", "/repo"), "a.md");
assert.equal(model.relativeToRoot("/repo/a.md", undefined), null);
assert.equal(model.relativeToRoot("relative/a.md", "/repo"), null);
assert.deepEqual(model.viewerPathBase({ path: "/repo/docs/a.md", root: "/repo/docs" }, { folder: "/repo", machine: null }), { root: "/repo", label: "Relative to space" });
assert.deepEqual(model.viewerPathBase({ path: "/other/a.md", root: "/other" }, { folder: "/repo", machine: null }), { root: "/other", label: "Relative to root" });
assert.deepEqual(model.viewerPathBase({ path: "/repo/a.md", root: "/repo", on: "remote" }, { folder: "/repo", machine: null }), { root: "/repo", label: "Relative to root" });
const notifications = [];
const scrolls = [];
const sideways = [];
let query = "alpha";
const viewer = Object.assign(Object.create(methods), {
  file: { path: "/example.md" },
  text: "alpha\nsecond ALPHA\nalpha",
  searchOpen: true,
  searchInput: { value: () => query, set_value: (s) => { query = s; } },
  searchScroll: { scroll_to_item: (row, strategy) => scrolls.push([row, strategy]) },
  hScroll: { scroll_to_item: (index) => sideways.push(index) },
  viewerFocus: { focus() {} },
  hunks: [],
  openHunks: new Set(),
  editing: false,
  viewerEntry: () => ({ markdown: "preview" }),
});
const cx = { notify: () => notifications.push(true) };
viewer.updateFileSearch(cx);
assert.equal(viewer.searchMatches.length, 3);
assert.deepEqual(scrolls.at(-1), [0, "center"]);
assert.equal(viewer.showsPreview(), false);
viewer.stepFileSearch(-1, cx);
assert.equal(viewer.searchIndex, 2);
assert.deepEqual(scrolls.at(-1), [2, "center"]);
// Without wrapping, a match far along a line is also scrolled into view sideways (child 1 is its marker).
assert.equal(sideways.at(-1), 1);
query = "missing";
viewer.updateFileSearch(cx);
assert.equal(viewer.searchIndex, -1);
assert.equal(viewer.searchMatches.length, 0);
query = "alpha";
let selection;
viewer.editing = true;
viewer.editCode = { value: () => "changed alpha", set_selected_range: (range) => { selection = range; } };
viewer.updateFileSearch(cx);
assert.equal(selection.start, 8);
assert.equal(selection.end, 13);
selection = null;
viewer.updateFileSearch(cx, false);
assert.equal(selection, null, "typing in the editor must not move its selection");
viewer.editing = false;
viewer.closeFileSearch(cx);
assert.equal(viewer.showsPreview(), true);
assert.equal(query, "");
assert.ok(notifications.length);
// A dialog is not a pane: it must never claim a real viewer tab underneath it.
let claimed = 0;
const dialogViewer = Object.assign(Object.create(methods), {
  overlay: "dialog-1", file: { path: "/dialog.md" }, viewerFile: { path: "/dialog.md" },
  viewerEntry: () => null, claimTab: () => { claimed++; }, publishHead() {},
});
dialogViewer.syncViewer(cx);
assert.equal(claimed, 0);
dialogViewer.overlay = null;
dialogViewer.syncViewer(cx);
assert.equal(claimed, 1);

// The viewer menu must offer Finder for local macOS files, even without editors.
const node = () => {
  let proxy;
  const el = { when(condition, fn) { if (condition) fn(proxy); return proxy; } };
  proxy = new Proxy(el, { get(target, key) { return key in target ? target[key] : () => proxy; } });
  return proxy;
};
let platform = "macos";
let editors = [];
Object.assign(context, {
  h_flex: node,
  foundEditors: () => editors,
  window: () => ({ platform }),
  MenuButton: (options) => options,
  TextButton: (options) => options,
});
let menu;
let revealed;
let opened;
const menuViewer = Object.assign(Object.create(methods), {
  file: { path: "/repo/a file.md", on: null },
  viewerEntry: () => null,
  showsPreview: () => false,
  canEdit: () => false,
  fileSearchControl: () => null,
  chooser: (options) => { menu = options; return node(); },
  revealInFinder: (path) => { revealed = path; },
  openInEditor: (editor, path) => { opened = [editor, path]; },
});
menuViewer.viewerActions();
assert.equal(menu.choices.length, 1);
assert.equal(menu.choices[0].label, "Show in Finder");
menu.onChoose("show-in-finder");
assert.equal(revealed, "/repo/a file.md");
editors = [{ bundle: "editor.test", name: "Editor" }];
menuViewer.viewerActions();
assert.equal(menu.choices.length, 2);
menu.onChoose("editor.test");
assert.deepEqual(opened, [editors[0], "/repo/a file.md"]);
menu = null;
menuViewer.file.on = "remote";
menuViewer.viewerActions();
assert.equal(menu, null, "remote file paths must not be sent to local apps");
menuViewer.file.on = null;
platform = "linux";
menuViewer.viewerActions();
assert.equal(menu.choices.length, 1);
assert.equal(menu.choices[0].id, "editor.test");
// The restore marker is the first direct child of the tracked preview scroll area.
const previewCalls = [];
const previewNode = (kind) => {
  let proxy;
  proxy = new Proxy({}, { get: (_target, method) => (...args) => { previewCalls.push([kind, method, ...args]); return proxy; } });
  return proxy;
};
Object.assign(context, { v_flex: () => previewNode("container"), div: () => previewNode("marker") });
const handle = {};
const previewViewer = Object.assign(Object.create(methods), {
  previewScroll: handle,
  previewScrollState: { markerY: 3097 },
  previewBlocks: () => [],
});
previewViewer.previewView();
assert.ok(previewCalls.some(([kind, method, value]) => kind === "container" && method === "track_scroll" && value === handle));
assert.ok(previewCalls.some(([kind, method, value]) => kind === "marker" && method === "top" && value === 3097));
assert.ok(previewCalls.findIndex(([kind, method]) => kind === "container" && method === "child") <
  previewCalls.findIndex(([kind, method]) => kind === "container" && method === "children"));

// Explain with Diagram toolbar button: normal/edit branches, exact opener props/space, hidden on remote/image, disabled on dirty.
const diagramButtons = new Map();
let diagramOpened = null;
Object.assign(context, {
  h_flex: () => node(),
  TextButton: (opts) => {
    if (opts?.id) diagramButtons.set(opts.id, opts);
    return node();
  },
  isImage: (p) => /\.(png|jpg)$/i.test(p || ""),
});
const diagramViewer = Object.assign(Object.create(methods), {
  file: { path: "/repo/app.js", on: null },
  viewerId: "v1",
  viewerSpace: "space-fallback",
  viewerEntry: () => ({ space: "space-entry", preview: false }),
  showsPreview: () => false,
  canEdit: () => true,
  editing: false,
  dirty: false,
  fileSearchControl: () => null,
  chooser: () => null,
  explainWithDiagram: (target, space) => { diagramOpened = { target, space }; },
});

diagramButtons.clear();
diagramViewer.viewerActions();
const normalBtn = diagramButtons.get("viewer-explain-diagram");
assert.ok(normalBtn);
assert.equal(normalBtn.disabled, false);
normalBtn.onClick();
assert.deepEqual(JSON.parse(JSON.stringify(diagramOpened)), {
  target: { path: "/repo/app.js", on: null, dir: false },
  space: "space-entry",
});

// Edit branch, clean: enabled and clickable.
diagramOpened = null;
diagramViewer.editing = true;
diagramViewer.dirty = false;
diagramButtons.clear();
diagramViewer.viewerActions();
const cleanEditBtn = diagramButtons.get("viewer-explain-diagram");
assert.ok(cleanEditBtn);
assert.equal(cleanEditBtn.disabled, false);
cleanEditBtn.onClick();
assert.deepEqual(JSON.parse(JSON.stringify(diagramOpened)), {
  target: { path: "/repo/app.js", on: null, dir: false },
  space: "space-entry",
});

// Edit branch, dirty: disabled with save-first hint, onClick does not open.
diagramOpened = null;
diagramViewer.editing = true;
diagramViewer.dirty = true;
diagramButtons.clear();
diagramViewer.viewerActions();
const dirtyBtn = diagramButtons.get("viewer-explain-diagram");
assert.ok(dirtyBtn);
assert.equal(dirtyBtn.disabled, true);
assert.match(dirtyBtn.label, /save first/i);
dirtyBtn.onClick();
assert.equal(diagramOpened, null);

// Overlay viewer (viewerEntry() null -> viewerSpace, closes overlay).
let closedOverlayId = null;
Object.assign(context, { closeOverlay: (id) => { closedOverlayId = id; } });
diagramOpened = null;
diagramViewer.editing = false;
diagramViewer.dirty = false;
diagramViewer.overlay = "overlay-99";
diagramViewer.viewerEntry = () => null;
diagramButtons.clear();
diagramViewer.viewerActions();
const overlayBtn = diagramButtons.get("viewer-explain-diagram");
assert.ok(overlayBtn);
overlayBtn.onClick();
assert.deepEqual(JSON.parse(JSON.stringify(diagramOpened)), {
  target: { path: "/repo/app.js", on: null, dir: false },
  space: "space-fallback",
});
assert.equal(closedOverlayId, "overlay-99");

// Hidden on remote and images.
diagramViewer.editing = false;
diagramViewer.dirty = false;
diagramViewer.file = { path: "/repo/app.js", on: "remote-box" };
diagramButtons.clear();
diagramViewer.viewerActions();
assert.equal(diagramButtons.has("viewer-explain-diagram"), false);

diagramViewer.file = { path: "/repo/pic.png", on: null };
diagramButtons.clear();
diagramViewer.viewerActions();
assert.equal(diagramButtons.has("viewer-explain-diagram"), false);

console.log("file search and preview viewer tests passed");
