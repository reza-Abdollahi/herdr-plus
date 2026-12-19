// Run with: node --experimental-vm-modules --test detail.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

function element(kind = "div") {
  const node = { kind, props: {}, items: [] };
  const builder = new Proxy(node, {
    get(target, name) {
      if (name in target) return target[name];
      if (name === "when") return (on, fn) => on ? fn(builder) : builder;
      if (name === "child") return (item) => { node.items.push(item); return builder; };
      if (name === "children") return (items) => { node.items.push(...items); return builder; };
      return (arg) => { node.props[name] = arg; return builder; };
    },
  });
  return builder;
}

function search(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node?.items ?? []) {
    const found = search(child, predicate);
    if (found !== undefined) return found;
  }
}

test("detail publishes an async redraw and gives wrapped command text room", async () => {
  const command = 'printf "%s\\n" ' + "abcdefghij ".repeat(12);
  const view = {
    id: "command-1", index: 1, provider: "opencode", command, status: "running",
    space: "space-1", cwd: "/repo", on: null, queryPayload: {},
  };
  let published = { ...view, seq: 1, showing: 1 };
  let reply;
  let duringRender = false;
  let onSharedWrite = () => {};
  let sharedRender = null;
  const sharedState = {};
  let paneList = [];
  const commands = [];
  const writtenFiles = new Map();
  const explainRequests = [];
  const goalsRequests = [];
  const explanationText = "It prints the supplied text followed by a newline.";
  const runHistory = () => new Promise((resolve) => { reply = resolve; });
  const modules = new Map();
  function mock(name, exports) {
    modules.set(name, new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }));
  }
  mock("gpui-kit", { View: class {}, div: () => element(), svg: () => element("svg"), image: () => element("image") });
  mock("gpui-base", {
    h_flex: () => element(), v_flex: () => element(), Input: {}, InputState: {},
    EditorState: { new: ({ value }) => {
      assert.equal(duringRender, false, "EditorState must not be allocated during render");
      return { value: () => value, release() {} };
    } },
    Editor: { new: (state) => element("editor").child(state.value()) },
  });
  const noop = () => {};
  mock("herdr", {
    appHome: () => "/fixture", checking: () => false,
    exec: (command, args) => {
      if (command === "python3") return runHistory();
      if (command === "mkdir") return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      if (command === "node") {
        const requestText = writtenFiles.get(args[1]);
        const request = requestText ? JSON.parse(requestText) : null;
        if (request?.kind === "goals") {
          goalsRequests.push({ path: args[1], request });
          const goals = Object.fromEntries((request.items ?? []).map((it) => [String(it.n), "Run command"]));
          return Promise.resolve({
            code: 0,
            stdout: `${JSON.stringify({ ok: true, goals, archived: true })}\n`,
            stderr: "",
          });
        }
        explainRequests.push({ path: args[1], request });
        return Promise.resolve({
          code: 0,
          stdout: `${JSON.stringify({ ok: true, text: explanationText, archived: true })}\n`,
          stderr: "",
        });
      }
      if (command === "rm") {
        writtenFiles.delete(args[1]);
        return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      }
      return Promise.resolve({ code: 1, stdout: "", stderr: `Unexpected command: ${command}` });
    },
    home: () => "/home",
    props: () => ({ tab: "tab-1", mode: "detail" }),
    shared: (key) => key === "herdr-plus-commands.views" ? { "tab-1": published } : sharedState[key] ?? null,
    theme: () => ({ background: "#151515" }), settings: () => ({ font_size: 14 }),
    closeOverlay: noop, focused: () => ({ tab: "tab-1" }),
    layout: noop, nextCommand: () => new Promise(noop),
    openOverlay: noop, panes: () => paneList, readTextFile: noop,
    run: (name, args) => commands.push({ name, args }),
    writeTextFile: async (file, text) => { writtenFiles.set(file, text); return null; },
    setShared: (key, value) => {
      sharedState[key] = value;
      onSharedWrite(key, value);
    },
    spaces: () => [{ id: "space-1", active: true, folder: "/repo", machine: null, tabs: [{ id: "tab-1" }] }],
    terminals: () => [],
  });
  const load = (name) => {
    if (!modules.has(name)) modules.set(name, new SourceTextModule(readFileSync(new URL(name, new URL("../mods/herdr-plus-commands/", import.meta.url)), "utf8")));
    return modules.get(name);
  };
  const main = load("./main.js");
  await main.link(load);
  await main.evaluate();
  const { renderCommandRow } = modules.get("./chrome.js").namespace;
  const state = new main.namespace.default();
  const spawned = [];
  const cx = {
    focus_handle: () => ({}), notify: noop,
    spawn: (fn) => { const task = fn(cx); spawned.push(task); return task; },
    stop_propagation: noop,
    timer: { every: noop },
  };
  state.init(null, cx);
  const render = () => {
    duringRender = true;
    try { return state.render(cx); }
    finally { duringRender = false; }
  };
  onSharedWrite = (key) => {
    if (key === "herdr-plus-commands.detail-redraw") sharedRender = render();
  };
  const byId = (id) => (node) => node?.props?.id === id;
  // The pending presentation must be safe even if no editor has been set up yet.
  const editor = state.cmdEditor;
  state.cmdEditor = null;
  assert.equal(search(render(), (node) => node === command), command);
  state.cmdEditor = editor;

  const waiting = "Waiting for response…";
  const wide = search(render(), byId("cmd-editor-wrap"));
  assert.equal(wide.items[0].kind, "editor");
  assert.equal(search(render(), (node) => node === waiting), waiting);
  const row = renderCommandRow({ key: view.id, cmd: view }, { t: {}, font: "mono" });
  assert.ok(search(row, (node) => node?.kind === "svg" && node.props.spin));
  assert.equal(search(row, (node) => node === waiting), waiting);
  state.width = 230;
  const narrow = search(render(), byId("cmd-editor-wrap"));
  assert.ok(narrow.props.h > wide.props.h);
  assert.ok("overflow_hidden" in narrow.props);

  reply({ code: 0, stdout: JSON.stringify({ command: view }) });
  // Let the extractor continuation settle before the next refresh.
  await new Promise(setImmediate);
  published = { ...published, seq: 2, status: "completed", exitCode: 0, rev: "done" };
  state.syncDetail(cx);
  reply({ code: 0, stdout: JSON.stringify({ command: { ...view, status: "completed", exitCode: 0, output: "hello" } }) });
  await new Promise(setImmediate);
  assert.ok(sharedRender, "detail completion should publish a redraw signal through shared state");
  assert.equal(search(sharedRender, (node) => node === "hello"), "hello");
  const done = render();
  assert.equal(search(done, (node) => node === waiting), undefined);
  assert.equal(search(done, (node) => node === "hello"), "hello");

  const commandHeader = search(render(), byId("cmd-sec-command"));
  const actionIds = commandHeader.items.map((item) => item?.props?.id).filter(Boolean);
  assert.deepEqual(actionIds, ["cmd-explain", "cmd-copy-command"]);
  const explainButton = search(commandHeader, byId("cmd-explain"));
  const beforeExplain = spawned.length;
  explainButton.props.on_click({}, cx);
  await spawned[beforeExplain];
  const queued = Object.values(sharedState["herdr-plus-commands.explanation-jobs"] ?? {});
  assert.equal(queued.length, 1);
  assert.equal(queued[0].state, "queued");
  assert.equal(explainRequests.length, 0, "the detail pane should queue work, not start a visible agent tab");

  const worker = new main.namespace.default();
  worker.explanationWorkerBusy = false;
  const beforeWork = spawned.length;
  worker.processExplanationQueue(cx);
  await spawned[beforeWork];
  assert.equal(explainRequests.length, 1);
  assert.equal(explainRequests[0].request.command, command);
  assert.equal(explainRequests[0].path, queued[0].requestFile);
  assert.equal(commands.some((c) => c.name === "tab.new"), false);

  const explanationTree = render();
  const explanation = search(explanationTree, byId("cmd-explanation-text"));
  assert.equal(search(explanation, (node) => node === explanationText), explanationText);
  const detailBody = search(explanationTree, (node) => node?.items?.some((item) => item?.props?.id === "cmd-editor-wrap"));
  const bodyIds = detailBody.items.map((item) => item?.props?.id);
  assert.ok(bodyIds.indexOf("cmd-editor-wrap") < bodyIds.indexOf("cmd-explanation"));
  assert.ok(bodyIds.indexOf("cmd-explanation") < bodyIds.indexOf("cmd-sec-output"));
  commands.length = 0;

  const escape = { key: "escape", modifiers: {} };
  paneList = [
    { tab: "other-tab", mod: "herdr-plus-commands", pane: "other-pane" },
    { tab: "tab-1", mod: "herdr-plus-commands", pane: "detail-pane" },
  ];
  assert.equal(state.handleDetailKey(escape, cx), true);
  assert.deepEqual(commands.pop(), { name: "pane.close", args: { pane: "detail-pane" } });
  assert.equal(state.handleDetailKey({ key: "escape", modifiers: { control: true } }, cx), false);

  state.typing = false;
  state.opening = { tab: "tab-1", seq: 1 };
  assert.equal(state.handleSidebarKey(escape, cx), true);
  assert.equal(state.opening, null);
  assert.deepEqual(commands.pop(), { name: "pane.close", args: { pane: "detail-pane" } });
  paneList = [paneList[0]];
  assert.equal(state.handleSidebarKey(escape, cx), false);
  let focused = false;
  state.typing = true;
  state.handle = { focus: () => { focused = true; } };
  assert.equal(state.handleSidebarKey(escape, cx), true);
  assert.equal(focused, true);
  assert.equal(state.typing, false);
  assert.deepEqual(commands, []);
});
