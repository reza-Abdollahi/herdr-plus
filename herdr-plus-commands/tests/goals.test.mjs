// Run with: node --experimental-vm-modules --test goals.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

function element(kind = "div") {
  const node = { kind, props: {}, items: [] };
  const builder = new Proxy(node, {
    get(target, name) {
      if (name in target) return target[name];
      if (name === "when") return (on, fn) => (on ? fn(builder) : builder);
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

function collectText(node, out = []) {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  for (const child of node.items ?? []) collectText(child, out);
  return out;
}

async function createHarness({
  initialCommands = [],
  panelShown = true,
  isChecking = false,
  nodeHandler = null,
} = {}) {
  const sharedState = { layout: "herdr-plus" };
  let commandsList = initialCommands;
  let shown = panelShown;
  let checkingNow = isChecking;
  const writtenFiles = new Map();
  const goalsRequests = [];
  const explainRequests = [];
  const spawned = [];
  const noop = () => {};
  const modules = new Map();

  function mock(name, exports) {
    modules.set(name, new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }));
  }

  mock("gpui-kit", {
    View: class {},
    div: () => element(),
    svg: () => element("svg"),
    image: () => element("image"),
  });
  mock("gpui-base", {
    h_flex: () => element(),
    v_flex: () => element(),
    Input: { new: () => element("input") },
    InputState: { new: () => ({ value: () => "", set_value: noop, focus: noop, on: noop, on_change: noop, on_blur: noop, on_focus: noop, on_submit: noop }) },
    EditorState: { new: ({ value }) => ({ value: () => value, set_value: noop, release: noop }) },
    Editor: { new: (state) => element("editor").child(state.value()) },
  });
  mock("herdr", {
    appHome: () => "/fixture",
    checking: () => checkingNow,
    closeOverlay: noop,
    exec: async (command, args) => {
      if (command === "python3") {
        return {
          code: 0,
          stdout: JSON.stringify({
            resolvedSessions: [{ key: "opencode:s1", provider: "opencode", id: "s1", title: "Session 1", cwd: "/repo" }],
            tabSessions: [{ key: "opencode:s1", provider: "opencode", id: "s1", title: "Session 1", cwd: "/repo" }],
            commands: commandsList,
          }),
          stderr: "",
        };
      }
      if (command === "mkdir") return { code: 0, stdout: "", stderr: "" };
      if (command === "rm") {
        writtenFiles.delete(args[1]);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (command === "node") {
        const requestText = writtenFiles.get(args[1]);
        const request = requestText ? JSON.parse(requestText) : null;
        if (request?.kind === "goals") goalsRequests.push({ path: args[1], request });
        else explainRequests.push({ path: args[1], request });
        if (nodeHandler) return nodeHandler(request, args[1]);
        if (request?.kind === "goals") {
          const goals = Object.fromEntries((request.items ?? []).map((it) => [String(it.n), `Goal for ${it.command}`]));
          return { code: 0, stdout: `${JSON.stringify({ ok: true, goals, archived: true })}\n`, stderr: "" };
        }
        return { code: 0, stdout: `${JSON.stringify({ ok: true, text: "Explained.", archived: true })}\n`, stderr: "" };
      }
      return { code: 1, stdout: "", stderr: `Unexpected command: ${command}` };
    },
    focused: () => ({ tab: "tab-1", pane: "pane-1", terminal: "term-1" }),
    home: () => "/home",
    layout: () => ({
      children: [{
        id: "panel",
        type: "stack",
        hidden: !shown,
        active: "commands",
        children: [{ id: "commands", content: { mod: "herdr-plus-commands", props: { mode: "sidebar" } } }],
      }],
    }),
    nextCommand: () => new Promise(noop),
    openOverlay: noop,
    panes: () => [{ pane: "pane-1", tab: "tab-1", terminal: "term-1", program: { key: "opencode" }, cwd: "/repo" }],
    props: () => ({ mode: "sidebar" }),
    readTextFile: noop,
    run: noop,
    setShared: (key, value) => { sharedState[key] = value; },
    settings: () => ({ font_size: 13, font_family: "JetBrains Mono" }),
    shared: (key) => sharedState[key] ?? null,
    spaces: () => [{ id: "space-1", active: true, folder: "/repo", machine: null, tabs: [{ id: "tab-1", active: true }] }],
    terminals: () => [{ id: "term-1", tab: "tab-1", program: { key: "opencode" }, cwd: "/repo" }],
    theme: () => ({
      background: "#151515", foreground: "#ffffff", muted: "#999999", dim: "#666666",
      selected: "#222222", hover: "#1c1c1c", raised: "#252525", border: "#333333",
      accent: "#007acc", accent_foreground: "#ffffff", working: "#e5c07b", blocked: "#e06c75",
      ansi1: "#e06c75", ansi2: "#98c379",
    }),
    writeTextFile: async (file, text) => { writtenFiles.set(file, text); return null; },
  });

  const load = (name) => {
    if (!modules.has(name)) {
      modules.set(name, new SourceTextModule(readFileSync(new URL(name, new URL("../mods/herdr-plus-commands/", import.meta.url)), "utf8")));
    }
    return modules.get(name);
  };

  const main = load("./main.js");
  await main.link(load);
  await main.evaluate();
  const { renderCommandRow } = modules.get("./chrome.js").namespace;

  const cx = {
    focus_handle: () => ({ focus: noop, is_focused: () => false }),
    notify: noop,
    spawn: (fn) => { const p = fn(cx); spawned.push(p); return p; },
    stop_propagation: noop,
    write_to_clipboard: noop,
    timer: { every: noop },
  };

  const createView = () => {
    const view = new main.namespace.default();
    view.init(null, cx);
    return view;
  };

  const flushSpawned = async () => {
    for (let i = 0; i < 8; i++) await new Promise(setImmediate);
  };

  return {
    createView,
    cx,
    renderCommandRow,
    sharedState,
    goalsRequests,
    explainRequests,
    flushSpawned,
    setCommands: (cmds) => { commandsList = cmds; },
    setPanelShown: (v) => { shown = v; },
    setChecking: (v) => { checkingNow = v; },
  };
}

test("renderCommandRow renders ready, loading, error, and mode-off states", async () => {
  const h = await createHarness();
  const t = { foreground: "#fff", muted: "#999", dim: "#666", hover: "#111", selected: "#222", border: "#333", ansi1: "#f00", ansi2: "#0f0", working: "#ff0", blocked: "#f80" };
  const cmdWithDesc = { id: "c1", index: 1, command: "npm test", description: "Run unit tests", status: "completed", exitCode: 0 };
  const cmdNoDesc = { id: "c2", index: 2, command: "git status", description: "", status: "completed", exitCode: 0 };

  // Ready goal -> non-monospace foreground text + tooltip includes goal
  const readyRow = h.renderCommandRow(
    { key: "c1", cmd: cmdWithDesc },
    { t, font: "JetBrains Mono", goalMode: true, goalFor: () => ({ state: "ready", text: "Execute test suite" }), onClick: () => {} },
  );
  assert.ok(collectText(readyRow).includes("Execute test suite"));
  const readyLabel = search(readyRow, (n) => n?.items?.includes("Execute test suite"));
  assert.equal(readyLabel.props.font_family, undefined);
  assert.equal(readyLabel.props.text_color, t.foreground);
  assert.match(readyRow.items[0].props.tooltip, /goal: Execute test suite/);

  // Loading -> falls back to description if present, else command first line, in muted
  const loadingDesc = h.renderCommandRow(
    { key: "c1", cmd: cmdWithDesc },
    { t, font: "JetBrains Mono", goalMode: true, goalFor: () => ({ state: "loading" }), onClick: () => {} },
  );
  assert.ok(collectText(loadingDesc).includes("Run unit tests"));
  assert.equal(search(loadingDesc, (n) => n?.items?.includes("Run unit tests")).props.text_color, t.muted);

  const loadingRaw = h.renderCommandRow(
    { key: "c2", cmd: cmdNoDesc },
    { t, font: "JetBrains Mono", goalMode: true, goalFor: () => ({ state: "loading" }), onClick: () => {} },
  );
  assert.ok(collectText(loadingRaw).includes("git status"));
  assert.equal(search(loadingRaw, (n) => n?.items?.includes("git status")).props.text_color, t.muted);

  // Error -> falls back to command first line in muted
  const errRow = h.renderCommandRow(
    { key: "c2", cmd: cmdNoDesc },
    { t, font: "JetBrains Mono", goalMode: true, goalFor: () => ({ state: "error", attempts: 1 }), onClick: () => {} },
  );
  assert.ok(collectText(errRow).includes("git status"));
  assert.equal(search(errRow, (n) => n?.items?.includes("git status")).props.text_color, t.muted);

  // Mode off -> raw command in monospace foreground
  const offRow = h.renderCommandRow(
    { key: "c1", cmd: cmdWithDesc },
    { t, font: "JetBrains Mono", goalMode: false, goalFor: () => ({ state: "ready", text: "Execute test suite" }), onClick: () => {} },
  );
  assert.ok(collectText(offRow).includes("npm test"));
  assert.equal(collectText(offRow).includes("Execute test suite"), false);
  const offLabel = search(offRow, (n) => n?.items?.includes("npm test"));
  assert.equal(offLabel.props.font_family, "JetBrains Mono");
  assert.equal(offLabel.props.text_color, t.foreground);
});

test("incremental batching: 3 commands -> +2 new -> no new commands", async () => {
  const cmds3 = [
    { id: "c1", index: 1, command: "pwd", status: "completed" },
    { id: "c2", index: 2, command: "ls", status: "completed" },
    { id: "c3", index: 3, command: "git status", status: "completed" },
  ];
  const h = await createHarness({ initialCommands: cmds3 });
  const view = h.createView();

  view.refresh(h.cx, { quiet: false });
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  assert.equal(h.goalsRequests.length, 1);
  assert.equal(h.goalsRequests[0].request.items.length, 3);
  assert.deepEqual(
    h.goalsRequests[0].request.items.map((i) => i.command).sort(),
    ["git status", "ls", "pwd"],
  );

  // Refresh with 2 new commands -> only those 2 are requested
  h.setCommands([
    ...cmds3,
    { id: "c4", index: 4, command: "npm test", status: "completed" },
    { id: "c5", index: 5, command: "npm run build", status: "completed" },
  ]);
  view.refresh(h.cx, { quiet: true });
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  assert.equal(h.goalsRequests.length, 2);
  assert.deepEqual(
    h.goalsRequests[1].request.items.map((i) => i.command).sort(),
    ["npm run build", "npm test"],
  );

  // Refresh with no new commands -> no new request
  view.refresh(h.cx, { quiet: true });
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 2);
});

test("gating: mode off, hidden panel, and checking mode enqueue no goals", async () => {
  const cmds = [{ id: "c1", index: 1, command: "pwd", status: "completed" }];
  const h = await createHarness({ initialCommands: cmds });
  const view = h.createView();

  // Mode off
  h.sharedState["herdr-plus-commands.goalsOff"] = true;
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 0);

  // Hidden panel
  delete h.sharedState["herdr-plus-commands.goalsOff"];
  h.setPanelShown(false);
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 0);

  // Checking mode
  h.setPanelShown(true);
  h.setChecking(true);
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 0);
});

test("error retry cooldown (2 min) and max 3 attempts using stubbed Date.now", async (t) => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });

  const h = await createHarness({
    initialCommands: [{ id: "c1", index: 1, command: "failing-cmd", status: "completed" }],
    nodeHandler: () => ({ code: 1, stdout: JSON.stringify({ ok: false, error: "boom", archived: false }), stderr: "" }),
  });
  const view = h.createView();

  // Attempt 1
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 1);

  // Immediate refresh -> no retry
  now += 30_000;
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 1);

  // After 2 min cooldown -> Attempt 2
  now += 120_000;
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 2);

  // After another 2 min cooldown -> Attempt 3
  now += 120_000;
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 3);

  // After 3rd failure, max attempts reached -> no 4th attempt
  now += 300_000;
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();
  assert.equal(h.goalsRequests.length, 3);
});

test(">20 pending commands: first batch takes 20 newest, remainder in next batch", async () => {
  const cmds = Array.from({ length: 25 }, (_, i) => ({
    id: `c${i + 1}`,
    index: i + 1,
    command: `cmd-${i + 1}`,
    status: "completed",
  }));
  const h = await createHarness({ initialCommands: cmds });
  const view = h.createView();

  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  assert.equal(h.goalsRequests.length, 1);
  assert.equal(h.goalsRequests[0].request.items.length, 20);
  assert.equal(h.goalsRequests[0].request.items[0].command, "cmd-25");
  assert.equal(h.goalsRequests[0].request.items[19].command, "cmd-6");

  // Next refresh picks up remaining 5
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  assert.equal(h.goalsRequests.length, 2);
  assert.equal(h.goalsRequests[1].request.items.length, 5);
  assert.deepEqual(
    h.goalsRequests[1].request.items.map((i) => i.command),
    ["cmd-5", "cmd-4", "cmd-3", "cmd-2", "cmd-1"],
  );
});

test("two views on same tab produce only one goals request", async () => {
  const cmds = [{ id: "c1", index: 1, command: "pwd", status: "completed" }];
  const h = await createHarness({ initialCommands: cmds });
  const view1 = h.createView();
  const view2 = h.createView();

  view1.refresh(h.cx);
  view2.refresh(h.cx);
  await h.flushSpawned();
  view1.processExplanationQueue(h.cx);
  view2.processExplanationQueue(h.cx);
  await h.flushSpawned();

  assert.equal(h.goalsRequests.length, 1);
});

test("key 'e' and header button toggle goalsOff and switch rendered row text", async () => {
  const cmds = [{ id: "c1", index: 1, command: "npm test", status: "completed" }];
  const h = await createHarness({ initialCommands: cmds });
  const view = h.createView();

  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  // Default ON -> rendered row shows goal text
  const onTree = view.renderSidebar(h.cx);
  assert.ok(collectText(onTree).includes("Goal for npm test"));

  // Press 'e' -> turns OFF -> shared key set, row shows raw command
  assert.equal(view.handleSidebarKey({ key: "e", modifiers: {} }, h.cx), true);
  assert.equal(h.sharedState["herdr-plus-commands.goalsOff"], true);
  const offTree = view.renderSidebar(h.cx);
  assert.ok(collectText(offTree).includes("npm test"));
  assert.equal(collectText(offTree).includes("Goal for npm test"), false);

  // Header button click -> turns back ON
  const goalsBtn = search(offTree, (n) => n?.props?.id === "cmd-goals");
  assert.ok(goalsBtn);
  goalsBtn.props.on_click({}, h.cx);
  assert.equal(h.sharedState["herdr-plus-commands.goalsOff"], false);
});

test("explicit Explain click is not blocked by a running goals batch", async () => {
  let resolveGoals;
  const goalsPending = new Promise((r) => { resolveGoals = r; });
  const cmds = [{ id: "c1", index: 1, command: "ls -la", status: "completed" }];

  const h = await createHarness({
    initialCommands: cmds,
    nodeHandler: async (request) => {
      if (request?.kind === "goals") {
        await goalsPending;
        return { code: 0, stdout: `${JSON.stringify({ ok: true, goals: { 1: "List files" }, archived: true })}\n`, stderr: "" };
      }
      return { code: 0, stdout: `${JSON.stringify({ ok: true, text: "Lists directory contents.", archived: true })}\n`, stderr: "" };
    },
  });
  const view = h.createView();

  // Start goals batch and leave it running
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  assert.equal(view.goalsWorkerBusy, true);
  assert.equal(h.goalsRequests.length, 1);

  // Enqueue explicit Explain job and process queue while goals batch is still running
  view.tabId = "tab-1";
  view.explainCommand({ id: "c1", command: "ls -la" }, h.cx);
  await new Promise(setImmediate);
  view.processExplanationQueue(h.cx);
  await new Promise(setImmediate);

  assert.equal(h.explainRequests.length, 1);
  assert.equal(h.sharedState["herdr-plus-commands.explanations"]["tab-1"]["c1"].state, "ready");
  assert.equal(h.sharedState["herdr-plus-commands.explanations"]["tab-1"]["c1"].text, "Lists directory contents.");

  resolveGoals();
  await h.flushSpawned();
  assert.equal(h.sharedState["herdr-plus-commands.goals"]["tab-1"]["c1"].state, "ready");
});

test("cost tracking: accumulates goals + explain costs, handles missing/failed/no-json, and updates cmd-goals tooltip", async () => {
  const cmds = [
    { id: "c1", index: 1, command: "pwd", status: "completed" },
    { id: "c2", index: 2, command: "ls", status: "completed" },
  ];
  let nextGoalsReply = { ok: true, goals: { 1: "Print dir" }, archived: true, cost: 0.001 };
  let nextExplainReply = { ok: true, text: "Prints working dir.", archived: true, cost: 0.0002 };

  const h = await createHarness({
    initialCommands: [cmds[0]],
    nodeHandler: (request) => {
      if (request?.kind === "goals") {
        if (nextGoalsReply._raw) return nextGoalsReply._raw;
        return { code: nextGoalsReply.ok ? 0 : 1, stdout: `${JSON.stringify(nextGoalsReply)}\n`, stderr: "" };
      }
      if (nextExplainReply._raw) return nextExplainReply._raw;
      return { code: nextExplainReply.ok ? 0 : 1, stdout: `${JSON.stringify(nextExplainReply)}\n`, stderr: "" };
    },
  });
  const view = h.createView();

  // Before any call -> tooltip is exactly the original text
  const initialBtn = search(view.renderSidebar(h.cx), (n) => n?.props?.id === "cmd-goals");
  assert.equal(initialBtn.props.tooltip, "Goals mode on — click to show raw commands (e)");

  // 1) First goals batch with cost 0.001
  view.refresh(h.cx);
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store1 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(typeof store1.since, "number");
  const initialSince = store1.since;
  assert.equal(store1.goals.calls, 1);
  assert.ok(Math.abs(store1.goals.cost - 0.001) < 1e-12);
  const tip1 = search(view.renderSidebar(h.cx), (n) => n?.props?.id === "cmd-goals").props.tooltip;
  assert.ok(tip1.includes("$0.0010"));
  assert.ok(tip1.includes("1 call"));

  // 2) Second goals batch with cost 0.0005 -> additive, incremental, since unchanged
  h.setCommands(cmds);
  nextGoalsReply = { ok: true, goals: { 1: "List files" }, archived: true, cost: 0.0005 };
  view.refresh(h.cx, { quiet: true });
  await h.flushSpawned();
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store2 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store2.since, initialSince);
  assert.equal(store2.goals.calls, 2);
  assert.ok(Math.abs(store2.goals.cost - 0.0015) < 1e-12);
  const tip2 = search(view.renderSidebar(h.cx), (n) => n?.props?.id === "cmd-goals").props.tooltip;
  assert.ok(tip2.includes("$0.0015"));
  assert.ok(tip2.includes("2 calls"));

  // 3) Explain click with cost 0.0002 -> explain.calls 1 and breakdown line appears
  view.tabId = "tab-1";
  view.explainCommand(cmds[0], h.cx);
  await new Promise(setImmediate);
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store3 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store3.explain.calls, 1);
  assert.ok(Math.abs(store3.explain.cost - 0.0002) < 1e-12);
  const tip3 = search(view.renderSidebar(h.cx), (n) => n?.props?.id === "cmd-goals").props.tooltip;
  assert.ok(tip3.includes("This chat: $0.0017 · 3 calls"));
  assert.ok(tip3.includes("goals $0.0015 (2) · explain $0.0002 (1)"));
  assert.equal(tip3.includes("All chats"), false, "single chat: no separate all-chats line");
  assert.equal(store3.tabs["tab-1"].goals.calls, 2);
  assert.equal(store3.tabs["tab-1"].explain.calls, 1);
  assert.ok(Math.abs(store3.tabs["tab-1"].goals.cost - 0.0015) < 1e-12);

  // 4) Reply without cost -> calls+1, cost unchanged
  nextExplainReply = { ok: true, text: "Lists files.", archived: true };
  view.explainCommand(cmds[1], h.cx);
  await new Promise(setImmediate);
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store4 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store4.explain.calls, 2);
  assert.ok(Math.abs(store4.explain.cost - 0.0002) < 1e-12);

  // 5) Failed helper with cost -> calls+1, cost added
  nextExplainReply = { ok: false, error: "boom", archived: false, cost: 0.0004 };
  view.explainCommand(cmds[0], h.cx);
  await new Promise(setImmediate);
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store5 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store5.explain.calls, 3);
  assert.ok(Math.abs(store5.explain.cost - 0.0006) < 1e-12);

  // 6) Failed helper with no JSON (empty stdout) -> nothing recorded
  nextExplainReply = { _raw: { code: 1, stdout: "", stderr: "timed out" } };
  view.explainCommand(cmds[0], h.cx);
  await new Promise(setImmediate);
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store6 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store6.explain.calls, 3);
  assert.ok(Math.abs(store6.explain.cost - 0.0006) < 1e-12);

  // 7) Failed helper JSON without a cost key (failed before any model run) -> nothing recorded
  nextExplainReply = { ok: false, error: "Missing explanation request file.", archived: false };
  view.explainCommand(cmds[0], h.cx);
  await new Promise(setImmediate);
  view.processExplanationQueue(h.cx);
  await h.flushSpawned();

  const store7 = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store7.explain.calls, 3);
  assert.ok(Math.abs(store7.explain.cost - 0.0006) < 1e-12);
});

test("cost tracking: explain and goals finishing in the same tick sum cleanly", async () => {
  let resolveGoals;
  let resolveExplain;
  const goalsGate = new Promise((r) => { resolveGoals = r; });
  const explainGate = new Promise((r) => { resolveExplain = r; });
  const cmds = [{ id: "c1", index: 1, command: "ls -la", status: "completed" }];

  const h = await createHarness({
    initialCommands: cmds,
    nodeHandler: async (request) => {
      if (request?.kind === "goals") {
        await goalsGate;
        return { code: 0, stdout: `${JSON.stringify({ ok: true, goals: { 1: "List files" }, archived: true, cost: 0.001 })}\n`, stderr: "" };
      }
      await explainGate;
      return { code: 0, stdout: `${JSON.stringify({ ok: true, text: "Lists files.", archived: true, cost: 0.0003 })}\n`, stderr: "" };
    },
  });
  const view = h.createView();

  view.refresh(h.cx);
  await h.flushSpawned();
  view.tabId = "tab-1";
  view.explainCommand(cmds[0], h.cx);
  await new Promise(setImmediate);

  view.processExplanationQueue(h.cx);
  assert.equal(view.goalsWorkerBusy, true);
  assert.equal(view.explanationWorkerBusy, true);

  resolveGoals();
  resolveExplain();
  await h.flushSpawned();

  const store = h.sharedState["herdr-plus-commands.cost"];
  assert.equal(store.goals.calls, 1);
  assert.equal(store.explain.calls, 1);
  assert.ok(Math.abs(store.goals.cost + store.explain.cost - 0.0013) < 1e-12);
});
