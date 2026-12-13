// Run with: node --experimental-vm-modules --test view.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule, createContext } from "node:vm";
import { modPath } from "./_home.mjs";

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

function find(node, id) {
  if (!node || typeof node !== "object") return null;
  return node.props.id === id ? node : node.items.map((child) => find(child, id)).find(Boolean) ?? null;
}

function includesText(node, text) {
  if (typeof node === "string") return node.includes(text);
  return node?.items?.some((child) => includesText(child, text)) ?? false;
}

async function fixture() {
  const calls = [];
  const storage = new Map();
  const context = createContext({ localStorage: {
    getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  } });
  const module = (name) => new SourceTextModule(readFileSync(modPath("herdr-plus-diagrams", name), "utf8"), { context });
  const main = module("main.js");
  const agent = { address: "t1", tab: "tab1", space: "s1", status: "done", title: "Agent one" };
  const other = { ...agent, address: "t2", title: "Agent two" };
  const panel = { id: "panel", children: [{ type: "stack", active: "diagrams", children: [
    { id: "diagrams", content: { mod: "herdr-plus-diagrams" } },
  ] }] };
  const app = { focus: { tab: agent.tab, terminal: agent.address, space: agent.space }, open: "dialog-id", calls, storage, panel,
    theme: "dark", terminals: [], agents: [agent, other], spaces: [{ id: agent.space }], archives: [], extraction: null, files: new Map() };
  const noop = () => {};
  const imports = {
    "gpui-kit": { View: class {}, div: () => element("div"), image: () => element("image"), svg: () => element("svg") },
    "gpui-base": {
      v_flex: () => element("column"), h_flex: () => element("row"),
      TextareaState: { new: () => ({ text: "", value() { return this.text; }, set_value(value) { this.text = value; }, on: noop }) },
      Textarea: { new: () => element("textarea") },
    },
    herdr: {
      agents: () => app.agents, appHome: () => "/fixture/herdr", checking: () => app.checking ?? true,
      closeOverlay: (...args) => calls.push(["close", ...args]),
      exec: async (program, args) => {
        let result = { ok: true, sessions: app.archives };
        if (program === "python3") result = typeof app.extraction === "function" ? await app.extraction(JSON.parse(args[1])) : app.extraction;
        if (program === "node" && args[1] === "progress") {
          assert.ok(app.generate, "Live generation must always be mocked");
          result = await app.generate(JSON.parse(app.files.get(args[2])));
        }
        if (program === "node" && args[1] === "render-live") {
          assert.ok(app.renderLive, "Live Mermaid render must always be mocked");
          result = await app.renderLive(JSON.parse(app.files.get(args[2])));
        }
        return { code: 0, stdout: JSON.stringify(result) };
      },
      focused: () => app.focus,
      layout: () => panel, openOverlay: (spec) => { calls.push(["open", spec]); return app.open; },
      props: () => null, readTextFile: async (file) => app.files.get(file) ?? null, run: (...args) => calls.push(args), settings: () => ({ zoom: 1 }),
      spaces: () => app.spaces, terminals: () => app.terminals,
      theme: () => ({
        background: app.theme === "light" ? "#ffffff" : "#111111",
        accent: "accent", accent_foreground: "accent-foreground", raised: "raised", foreground: "foreground", muted: "muted", border: "border", blocked: "blocked",
      }),
      window: () => ({ visible: true }), writeTextFile: async (file, value, expected) => {
        if ((file.endsWith("-live.json") || file.endsWith("-live-process.json")) && app.saveError) throw new Error(app.saveError);
        assert.equal(app.files.get(file) ?? null, expected);
        app.files.set(file, value);
      },
    },
  };
  await main.link((name) => {
    if (name === "./model.js" || name === "./progress.js" || name === "./_kit/ui-tokens.js") return module(name);
    const exports = imports[name];
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await main.evaluate();
  const pending = [];
  const cx = {
    stopped: false,
    notify() {},
    stop_propagation() { this.stopped = true; },
    focus_handle() { return { focus() {} }; },
    timer: { every() {} },
    spawn(fn) { pending.push(fn(cx)); },
  };
  const view = (options = {}) => {
    const instance = new main.namespace.default();
    instance.init(options, cx);
    return instance;
  };
  const sidebar = view();
  const diagram = { image: "test.png", width: 1400, height: 900, title: "Loaded diagram", mermaid: "flowchart LR" };
  sidebar.state.current = { key: "/t1", agent };
  sidebar.set("/t1", { state: "ready", diagram, session: { title: "Loaded session" } });
  // Match the focus signature so a tick after expansion doesn't trigger extraction.
  sidebar.state.sigs["/t1"] = "done|||[null,null,null,null]";
  sidebar.state.lookupSigs["/t1"] = sidebar.state.sigs["/t1"];
  return { app, cx, view, sidebar, pending, diagram };
}

const click = (view, id, cx) => find(view.render(), id).props.on_click({}, cx);

test("Explain, Process, Live, Live Detailed, and Live Process are distinct modes; static generation remains explicit", async () => {
  const { cx, sidebar } = await fixture();
  const tree = () => sidebar.render();
  const headerTop = find(tree(), "ad-header-top");
  const group = find(tree(), "ad-mode-group");
  assert.ok(headerTop, "top header row exists");
  assert.ok(find(headerTop, "ad-refresh"));
  assert.ok(find(headerTop, "ad-expand"));
  assert.equal(find(headerTop, "ad-mode-group"), null, "mode controls live in the second row");
  assert.ok("flex_wrap" in group.props, "mode controls row wraps at narrow sidebar widths");
  assert.deepEqual(group.items.map((item) => item.props.id), [
    "ad-mode-explain", "ad-mode-process", "ad-mode-live", "ad-mode-live-detailed", "ad-mode-live-mermaid",
  ]);
  assert.equal(group.props.border_color, "border");
  assert.equal(find(tree(), "ad-mode-explain").props.bg, "raised");
  assert.equal(find(tree(), "ad-mode-process").props.text_color, "muted");
  assert.equal(find(tree(), "ad-refresh").props.bg, "accent");
  click(sidebar, "ad-mode-process", cx);
  assert.equal(find(tree(), "ad-mode-process").props.bg, "raised");
  assert.equal(find(tree(), "ad-mode-explain").props.text_color, "muted");
  assert.equal(find(tree(), "ad-refresh").props.bg, "accent");
  sidebar.set("/t1", { state: "loading" });
  assert.notEqual(find(tree(), "ad-refresh").props.bg, "accent");
  click(sidebar, "ad-mode-explain", cx);
  assert.equal(sidebar.state.mode, "process");
  click(sidebar, "ad-mode-live", cx);
  assert.equal(sidebar.state.viewMode, "live");
  assert.equal(find(tree(), "ad-refresh").items[0], "Start");
  assert.equal(sidebar.state.livePaused, true);
  assert.equal(find(tree(), "ad-refresh").props.bg, "accent");
  click(sidebar, "ad-refresh", cx);
  assert.equal(find(tree(), "ad-refresh").items[0], "Pause");
  click(sidebar, "ad-mode-live-detailed", cx);
  assert.equal(sidebar.state.viewMode, "live-detailed");
  assert.equal(find(tree(), "ad-mode-live-detailed").props.bg, "raised");
  assert.equal(find(tree(), "ad-refresh").items[0], "Pause");
  click(sidebar, "ad-mode-live-mermaid", cx);
  assert.equal(sidebar.state.viewMode, "live-mermaid");
  assert.equal(find(tree(), "ad-mode-live-mermaid").props.bg, "raised");
  assert.equal(find(tree(), "ad-refresh").items[0], "Pause");
});

test("live Start/Pause state is per session and a newly focused session waits for Start", async () => {
  const { app, cx, sidebar } = await fixture();
  const tree = () => sidebar.render();
  click(sidebar, "ad-mode-live", cx);
  click(sidebar, "ad-refresh", cx);
  assert.equal(find(tree(), "ad-refresh").items[0], "Pause");
  assert.equal(sidebar.state.liveStarted, true);

  const first = sidebar.state.current;
  sidebar.state.current = { key: "/t2", agent: app.agents[1], term: null, machine: null };
  assert.equal(sidebar.state.liveStarted, false);
  assert.equal(sidebar.state.livePaused, true);
  assert.equal(find(tree(), "ad-refresh").items[0], "Start");
  assert.equal(find(tree(), "ad-refresh").props.bg, "accent");

  click(sidebar, "ad-refresh", cx);
  assert.equal(find(tree(), "ad-refresh").items[0], "Pause");

  sidebar.state.current = first;
  assert.equal(find(tree(), "ad-refresh").items[0], "Pause");
  assert.equal(sidebar.state.livePaused, false);
});

test("Copy Mermaid copies the exact current or failed diagram source", async () => {
  const { cx, sidebar, diagram } = await fixture();
  const copied = [];
  cx.write_to_clipboard = (text) => copied.push(text);
  diagram.mermaid = "flowchart LR\n  A[\"日本語 `x`\"] --> B\n";
  assert.ok(includesText(find(sidebar.render(), "ad-source"), "Copy Mermaid"));
  click(sidebar, "ad-source", cx);
  assert.equal(copied[0], diagram.mermaid);
  assert.ok(includesText(find(sidebar.render(), "ad-source"), "Copied"));
  diagram.mermaid = "flowchart TD\n  B --> C";
  assert.ok(includesText(find(sidebar.render(), "ad-source"), "Copy Mermaid"));
  click(sidebar, "ad-source", cx);
  assert.equal(copied[1], diagram.mermaid);
  sidebar.set("/t1", { state: "error", error: "Render failed", mermaid: "invalid\nsource" });
  click(sidebar, "ad-copy-failed", cx);
  assert.equal(copied[2], "invalid\nsource");
});

test("diagram loading status shows a native spinner beside its progress text", async () => {
  const { sidebar } = await fixture();
  sidebar.set("/t1", { state: "loading", step: "Drawing the diagram…" });

  const tree = sidebar.render();
  const status = find(tree, "ad-loading-status");
  const spinner = find(status, "ad-loading-spinner");
  assert.ok(status);
  assert.equal(spinner.kind, "svg");
  assert.equal(spinner.props.spin, 850);
  assert.equal(status.items[0], spinner);
  assert.ok(includesText(status, "Drawing the diagram…"));

  sidebar.set("/t1", { state: "ready" });
  assert.equal(find(sidebar.render(), "ad-loading-spinner"), null);
});

test("Live mode merges only new transcript text and shows cumulative generation costs", async () => {
  const { cx, sidebar } = await fixture();
  const target = { key: "/t1", agent: sidebar.state.current.agent, term: null, machine: null };
  sidebar.state.current = target;
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  const jobs = [];
  sidebar.startLiveUpdate = (job) => jobs.push(job);
  const initialText = "USER:\nFix login\n\nASSISTANT:\nInspect the token path.";
  const initial = liveSnapshot("ses_main", initialText);
  sidebar.acceptLiveSnapshot(target, "opencode", initial, cx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].bootstrap, true);
  assert.equal(jobs[0].activity.delta, initialText);

  const entry = sidebar.liveEntry(target);
  entry.graph = { topic: "Login", currentNode: "tests", nodes: [
    { id: "goal", kind: "goal", title: "Fix login after token expiry", status: "active" },
    { id: "pivot", kind: "turning_point", title: "Moved refresh to reconnect", status: "done", confidence: "inferred" },
    { id: "registry", kind: "blocker", title: "Registry unavailable", status: "blocked" },
    { id: "tests", kind: "test", title: "Auth suite: 17 passed", status: "passed", check: "npm test -- auth", evidence: "17 passed, 0 failed" },
  ], edges: [] };
  entry.costAttempts = [
    { sessionId: "ses_bootstrap", stage: "bootstrap", cost: 0.002 },
    { sessionId: "ses_delta", stage: "progress", cost: 0.001 },
  ];
  entry.lastCostAttempts = [{ sessionId: "ses_delta", stage: "progress", cost: 0.001 }];
  entry.updateCount = 2;
  entry.lastUpdatedAt = Date.now();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;

  const quiet = liveSnapshot("ses_main", "");
  sidebar.acceptLiveSnapshot(target, "opencode", quiet, cx);
  assert.equal(jobs.length, 1, "an evidence-free delta does not start another AI session");
  assert.deepEqual(entry.cursor, quiet.activity.cursor, "the cursor still advances over filtered records");
  const nextText = "USER:\nRun the test suite.\n\nASSISTANT:\nAll auth tests passed.";
  sidebar.acceptLiveSnapshot(target, "opencode", liveSnapshot("ses_main", nextText), cx);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].bootstrap, false);
  assert.equal(jobs[1].activity.delta, nextText);

  const tree = sidebar.render();
  assert.ok(includesText(find(tree, "ad-live-cost"), "$0.003 USD"));
  assert.ok(includesText(find(tree, "ad-live-cost"), "$0.001 USD"));
  assert.ok(includesText(find(tree, "ad-live-cost"), "Latest generation call"));
  assert.ok(includesText(find(tree, "ad-live-cost"), "2 identified background sessions"));
  assert.ok(includesText(find(tree, "ad-live-summary"), "Goal · Fix login after token expiry"));
  assert.ok(!includesText(find(tree, "ad-live-summary"), "Live · Live"));
  assert.ok(includesText(find(tree, "ad-live-summary"), "Open blocker · Registry unavailable"));
  assert.ok(includesText(find(tree, "ad-live-summary"), "Current milestone · Auth suite: 17 passed"));
  assert.ok(includesText(find(tree, "ad-live-node-pivot"), "TURNING POINT"));
  assert.ok(includesText(find(tree, "ad-live-node-pivot"), "INFERRED"));
  assert.ok(includesText(find(tree, "ad-live-node-registry"), "OPEN"));
  assert.ok(includesText(find(tree, "ad-live-node-tests"), "PASSED"));
  assert.ok(includesText(find(tree, "ad-live-node-tests"), "npm test -- auth"));
  assert.ok(includesText(find(tree, "ad-live-node-tests"), "Evidence · 17 passed, 0 failed"));
});

const liveDisk = "/fixture/herdr/data/herdr-plus-diagrams-live.json";
function liveSnapshot(id, delta, settled = true) {
  return { ok: true, match: "exact", session: { id, title: "Login" },
    activity: { id: delta, delta, settled, cursor: { anchors: [[id, 3, "hash"]], at: 42 } } };
}

test("Live debounces mutable in-turn changes and can update while the agent is still working", async () => {
  const { app, sidebar, cx } = await fixture();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  app.agents[0].status = "working";
  const target = sidebar.state.current;
  const jobs = [];
  sidebar.startLiveUpdate = (job) => jobs.push(job);
  sidebar.acceptLiveSnapshot(target, "opencode", liveSnapshot("ses_main", "stream", false), cx);
  const observation = [...sidebar.liveStore("live").observations.values()][0];
  observation.since -= 11000;
  const changed = liveSnapshot("ses_main", "stream grew", false);
  sidebar.acceptLiveSnapshot(target, "opencode", changed, cx);
  assert.equal(jobs.length, 0);
  [...sidebar.liveStore("live").observations.values()][0].since -= 11000;
  sidebar.acceptLiveSnapshot(target, "opencode", changed, cx);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].target.agent.status, "working");
});

test("a rejected helper launch and a reload both retain unavailable costs", async () => {
  const { app, cx, sidebar, view, pending } = await fixture();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  await sidebar.loadLive();
  app.generate = () => {
    const persisted = Object.values(JSON.parse(app.files.get(liveDisk)).entries)[0];
    assert.equal(persisted.inFlight.attempt.cost, null, "persist the attempt before dispatch");
    throw new Error("exec rejected with no output");
  };
  sidebar.acceptLiveSnapshot(sidebar.state.current, "opencode", liveSnapshot("ses_main", "Payable activity"), cx);
  await Promise.all(pending.splice(0));
  const entry = sidebar.liveEntry();
  assert.equal(entry.costAttempts.length, 1);
  assert.equal(entry.costAttempts[0].sessionId, null);
  assert.equal(entry.cursor, undefined);
  sidebar.showLiveCosts = true;
  const cost = find(sidebar.render(), "ad-live-cost");
  assert.ok(includesText(cost, "1 call with unavailable cost"));
  assert.ok(!includesText(cost, "$0.00 USD"));
  assert.equal(find(cost, "ad-live-cost-0").items[1].props.text_color, "muted");

  const saved = JSON.parse(app.files.get(liveDisk));
  Object.values(saved.entries)[0].inFlight = { id: "crashed", attempt: { sessionId: null, cost: null } };
  app.files.set(liveDisk, JSON.stringify(saved));
  const reopened = view();
  await reopened.loadLive();
  assert.equal(Object.values(reopened.liveStore("live").entries)[0].costAttempts.length, 2);
});

test("Live reports disk failures and never launches a call before successfully saving its cost record", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  await sidebar.loadLive();
  app.saveError = "disk full";
  let launches = 0;
  app.generate = () => { launches++; };
  sidebar.acceptLiveSnapshot(sidebar.state.current, "opencode", liveSnapshot("ses_main", "start"), cx);
  await Promise.all(pending.splice(0));
  assert.equal(launches, 0);
  assert.ok(includesText(sidebar.render(), "Could not save Live progress: disk full"));
});

test("the queue retains separate target intents, protects pending entries, and re-reads on return", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  await sidebar.loadLive();
  app.agents[1].app = "opencode";
  const first = sidebar.state.current;
  const select = (agent) => {
    app.focus.terminal = agent.address;
    sidebar.state.current = { key: `/${agent.address}`, agent };
    sidebar.state.liveStarted = true;
    sidebar.state.livePaused = false;
  };
  let finish;
  let launch;
  const launched = new Promise((resolve) => { launch = resolve; });
  app.generate = () => { launch(); return new Promise((resolve) => { finish = resolve; }); };
  sidebar.acceptLiveSnapshot(first, "opencode", liveSnapshot("ses_first", "Start"), cx);
  await launched;
  const liveStore = sidebar.liveStore("live");
  const runningKey = liveStore.activeKey;
  liveStore.entries[runningKey].updatedAt = 0;
  for (let i = 0; i < 10; i++) liveStore.entries[`extra-${i}`] = { updatedAt: i + 1 };
  app.agents.push({ ...app.agents[1], address: "t3" });
  for (const [index, agent] of app.agents.slice(1).entries()) {
    select(agent);
    sidebar.acceptLiveSnapshot(sidebar.state.current, "opencode", liveSnapshot(`ses_queued_${index}`, "stale snapshot"), cx);
  }
  assert.equal(liveStore.queued.size, 2);
  assert.ok(liveStore.entries[runningKey]);
  finish({ ok: true, patch: { nodes: [], edges: [] }, attempts: [{ sessionId: "ses_paid", cost: 0.1 }] });
  await Promise.all(pending.splice(0));
  assert.equal(liveStore.entries[runningKey].costAttempts[0].cost, 0.1);
  assert.equal(liveStore.queued.size, 2, "finishing did not replay queued text");
  select(app.agents[1]);
  app.checking = false;
  app.extraction = (req) => {
    assert.equal(req.scope, "live");
    return liveSnapshot("ses_queued_0", "fresh activity");
  };
  const jobs = [];
  sidebar.startLiveUpdate = (job) => jobs.push(job);
  sidebar.refreshLive(cx);
  await Promise.all(pending.splice(0));
  assert.deepEqual(jobs.map((job) => job.activity.delta), ["fresh activity"]);
  assert.equal(liveStore.queued.size, 1);
});

test("an extraction for a replaced terminal cannot change the current graph or launch generation", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  app.checking = false;
  app.agents[0].app = "opencode";
  const previous = { address: "t1", created_ms: 1, foreground: { pid: 11 } };
  app.terminals = [previous];
  sidebar.state.current.term = previous;
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  let respond;
  app.extraction = () => new Promise((resolve) => { respond = resolve; });
  sidebar.startLiveUpdate = () => assert.fail("the stale terminal must not launch a call");
  await sidebar.loadLive();
  sidebar.refreshLive(cx);
  await Promise.resolve();
  app.terminals = [{ ...previous, created_ms: 2 }];
  respond(liveSnapshot("ses_old", "Old transcript"));
  await Promise.all(pending.splice(0));
  assert.equal(Object.keys(sidebar.liveStore("live").entries).length, 0);
});

test("reopening the same session in another terminal resumes its cursor and cost history", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.viewMode = "live";
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  app.agents.forEach((agent) => { agent.app = "opencode"; });
  await sidebar.loadLive();
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  sidebar.startLiveUpdate = () => assert.fail("read with no delta must not launch a call");
  sidebar.acceptLiveSnapshot(sidebar.state.current, "opencode", liveSnapshot("ses_same", ""), cx);
  const entry = sidebar.liveEntry();
  entry.graph = { topic: "Saved progress", nodes: [], edges: [] };
  entry.cursor = { anchors: [["seen", 4, "cursor"]], at: 42 };
  entry.costAttempts.push({ sessionId: "ses_paid", cost: 0.1 });
  app.focus.terminal = "t2";
  sidebar.state.current = { key: "/t2", agent: app.agents[1] };
  sidebar.state.liveStarted = true;
  sidebar.state.livePaused = false;
  app.checking = false;
  app.extraction = (req) => {
    assert.deepEqual(req.liveCursors.ses_same.cursor, entry.cursor);
    return liveSnapshot("ses_same", "");
  };
  sidebar.refreshLive(cx);
  await Promise.all(pending.splice(0));
  assert.equal(sidebar.liveEntry(), entry);
  assert.equal(Object.keys(sidebar.liveStore("live").entries).length, 1);
});

test("opening the panel loads completed answers without generating; the selected answer is generated on demand", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.results = {};
  sidebar.state.sigs = {};
  sidebar.state.lookupSigs = {};
  sidebar.state.archiveStale = false;
  sidebar.state.current.agent.app = "opencode";
  const session = { id: "ses_x", title: "Session" };
  const answers = [{ id: "old", turn: 1, label: "Earlier question" }];
  const requests = [], draws = [];
  app.extraction = (req) => {
    requests.push(req);
    return { ok: true, match: "exact", session, answers, selection: req.selection, complete: true, answerId: "old", answer: "Answer" };
  };
  sidebar.draw = async (_key, req) => draws.push(req);
  sidebar.tick(cx);
  await Promise.all(pending.splice(0));
  assert.equal(requests.length, 1);
  assert.equal(draws.length, 0);
  assert.ok(includesText(sidebar.render(), "Select Generate to draw a diagram."));
  assert.ok(includesText(find(sidebar.render(), "ad-refresh"), "Generate"));
  assert.ok(find(sidebar.render(), "ad-answer-select"));
  click(sidebar, "ad-answer-select", cx);
  assert.ok(includesText(sidebar.render(), "Turn 1 · Earlier question"));
  click(sidebar, "ad-answer-1", cx);
  assert.equal(draws.length, 0);
  click(sidebar, "ad-refresh", cx);
  await Promise.all(pending.splice(0));
  assert.deepEqual(requests[1].selection, { id: "old", sessionId: "ses_x" });
  assert.equal(draws.length, 1);
  assert.equal(draws[0].force, false);
});

test("whole session is an explicit source while Latest answer remains the default", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.results = {};
  sidebar.state.sigs = {};
  sidebar.state.lookupSigs = {};
  sidebar.state.archiveStale = false;
  sidebar.state.current.agent.app = "opencode";
  const session = { id: "ses_all", title: "Whole session" };
  const answers = [{ id: "last", turn: 2, label: "Follow-up" }];
  const transcript = "USER:\nFirst question\n\nASSISTANT:\nFirst answer\n\nUSER:\nFollow-up\n\nASSISTANT:\nLast answer";
  sidebar.set("/t1", { state: "idle", session, answers, selection: null, scope: "answer" });
  assert.ok(includesText(sidebar.render(), "Answer: Latest"));

  const requests = [], draws = [];
  app.extraction = (req) => {
    requests.push(req);
    return { ok: true, match: "exact", session, answers, selection: req.selection, scope: "session",
      complete: false, answerId: "session:digest", answer: transcript, prompt: "Follow-up", context: [], tools: { Read: 2 } };
  };
  sidebar.draw = async (key, req, meta) => { draws.push(req); sidebar.set(key, { state: "ready", ...meta }); };

  click(sidebar, "ad-answer-select", cx);
  assert.ok(find(sidebar.render(), "ad-answer-session"));
  click(sidebar, "ad-answer-session", cx);
  assert.equal(sidebar.state.results["/t1"].selection.scope, "session");
  assert.equal(sidebar.state.results["/t1"].selection.sessionId, session.id);
  assert.ok(includesText(sidebar.render(), "Source: Whole session"));

  click(sidebar, "ad-refresh", cx);
  await Promise.all(pending.splice(0));
  assert.deepEqual(requests[0].selection, { scope: "session", sessionId: session.id });
  assert.equal(requests[0].requireSelection, true);
  assert.equal(draws[0].scope, "session");
  assert.equal(draws[0].summaryModel, "github-copilot/claude-haiku-4.5");
  assert.equal(draws[0].answer, transcript);
  assert.equal(draws[0].prompt, "");
  assert.equal(draws[0].context.length, 0);
  assert.equal(sidebar.state.results["/t1"].scope, "session");

  click(sidebar, "ad-answer-select", cx);
  click(sidebar, "ad-answer-latest", cx);
  assert.equal(sidebar.state.results["/t1"].selection, null);
  assert.ok(includesText(sidebar.render(), "Answer: Latest"));
});

test("whole-session summarizer defaults to Haiku and persists a GPT-6 Luna choice", async () => {
  const { app, cx, view, sidebar, pending } = await fixture();
  const session = { id: "ses_summary_choice", title: "Summary model fixture" };
  sidebar.state.current.agent.app = "opencode";
  sidebar.state.archiveStale = false;
  sidebar.state.sigs["/t1"] = "done|||[null,null,null,null]";
  sidebar.state.lookupSigs["/t1"] = sidebar.state.sigs["/t1"];
  sidebar.set("/t1", { state: "ready", session, answers: [], scope: "session",
    selection: { scope: "session", sessionId: session.id } });

  assert.ok(includesText(sidebar.render(), "Summary model: Haiku"));
  click(sidebar, "ad-summary-model-select", cx);
  assert.ok(find(sidebar.render(), "ad-summary-model-haiku"));
  assert.ok(find(sidebar.render(), "ad-summary-model-luna"));
  click(sidebar, "ad-summary-model-luna", cx);
  assert.equal(sidebar.state.summaryModel, "github-copilot/gpt-6-luna");
  assert.equal(sidebar.state.results["/t1"].state, "stale");
  assert.ok(includesText(sidebar.render(), "Summary model: GPT-6 Luna"));

  const transcript = "USER:\nFirst question\n\nASSISTANT:\nAnswer";
  app.extraction = (req) => ({ ok: true, match: "exact", session, answers: [], selection: req.selection,
    scope: "session", complete: false, answerId: "session:fingerprint", answer: transcript, tools: {} });
  const draws = [];
  sidebar.draw = async (key, req, meta) => { draws.push(req); sidebar.set(key, { state: "ready", ...meta }); };
  click(sidebar, "ad-refresh", cx);
  await Promise.all(pending.splice(0));
  assert.equal(draws[0].summaryModel, "github-copilot/gpt-6-luna");

  sidebar.tick(cx);
  assert.equal(app.storage.get("summaryModel"), "github-copilot/gpt-6-luna");
  assert.equal(view().state.summaryModel, "github-copilot/gpt-6-luna");
});

test("first layout discovers answers before the active stack is reported", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  app.checking = false;
  app.panel.children[0].active = "other";
  sidebar.state.results = {};
  sidebar.state.lookupSigs = {};
  sidebar.state.archiveStale = false;
  sidebar.state.current.agent.app = "opencode";
  app.extraction = { ok: true, match: "exact", complete: true, session: { id: "ses_x" },
    answers: [{ id: "a", turn: 1, label: "Question" }] };
  sidebar.draw = () => assert.fail("layout must not generate");
  find(sidebar.render(), "ad-root").props.on_size_change({ width: 360, height: 600 }, cx);
  await Promise.all(pending.splice(0));
  assert.ok(find(sidebar.render(), "ad-answer-select"));
});

test("read-only lookup exposes earlier completed answers even while the latest turn is incomplete", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  sidebar.state.results = {};
  sidebar.state.lookupSigs = {};
  sidebar.state.archiveStale = false;
  sidebar.state.current.agent.app = "opencode";
  sidebar.state.current.agent.status = "working";
  app.extraction = { ok: true, match: "exact", complete: false, session: { id: "ses_x" },
    answers: [{ id: "old", turn: 1, label: "Finished question" }] };
  sidebar.draw = () => assert.fail("lookup must not generate");
  sidebar.tick(cx);
  await Promise.all(pending.splice(0));
  click(sidebar, "ad-answer-select", cx);
  assert.ok(includesText(sidebar.render(), "Turn 1 · Finished question"));
  assert.ok(includesText(sidebar.render(), "Select Generate to draw a diagram."));
});

test("an incomplete answer waits for a new explicit request", async () => {
  const { app, cx, sidebar } = await fixture();
  const target = { ...sidebar.state.current, agent: { ...sidebar.state.current.agent, app: "opencode" } };
  app.extraction = { ok: true, match: "exact", complete: false, session: { id: "ses_x" } };
  sidebar.draw = () => assert.fail("must not draw an incomplete answer");
  await sidebar.work({ kind: "session", target, force: true }, cx);
  sidebar.schedule = () => assert.fail("must not retry automatically");
  sidebar.state.archiveStale = false;
  sidebar.tick(cx);
  assert.ok(includesText(sidebar.render(), "use Generate to try again"));
});

test("full-size dialog reuses the loaded diagram, pins its agent, and hides the sidebar only when it opens", async () => {
  const { app, cx, view, sidebar } = await fixture();
  assert.equal(find(sidebar.render(), "ad-expand").props.tooltip, "Open full size");
  app.open = null;
  click(sidebar, "ad-expand", cx);
  assert.deepEqual(app.calls.splice(0).map(([name]) => name), ["open"]);
  assert.equal(sidebar.state.dialog, null);

  app.open = "dialog-id";
  click(sidebar, "ad-zoom-in", cx);
  click(sidebar, "ad-expand", cx);
  const [[, spec], [command, options]] = app.calls.splice(0);
  assert.equal(spec.kind, "dialog");
  assert.equal(spec.mod, "herdr-plus-diagrams");
  assert.equal(spec.width, 0.94);
  assert.equal(spec.height, 0.94);
  assert.equal(command, "layout.hide");
  assert.equal(options.id, "panel");

  app.panel.hidden = true;
  app.focus = { tab: "tab1", terminal: "t2" };
  sidebar.startWork = () => assert.fail("expansion must not queue a fresh session read");
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  sidebar.tick(cx);
  assert.equal(dialog.state.current.agent.address, "t1");
  assert.equal(dialog.state, sidebar.state);
  assert.ok(find(dialog.render(), "ad-image"));
  assert.equal(dialog.zoom, 1.25);
  assert.equal(find(dialog.render(), "ad-expand"), null);
  click(dialog, "ad-close", cx);
  assert.deepEqual(app.calls.splice(0), [["close", "dialog-id"]]);
  dialog.close();
  assert.equal(sidebar.state.dialog, null);
});

test("Escape closes the full-size dialog and diagram image viewer", async () => {
  const { app, cx, view, sidebar, diagram } = await fixture();
  click(sidebar, "ad-expand", cx);
  const [[, spec]] = app.calls;
  app.calls.splice(0);
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  const dialogKeys = find(dialog.render(), "ad-root").props.on_key_down;
  dialogKeys({ key: "escape" }, cx);
  assert.deepEqual(app.calls.splice(0), [["close", "dialog-id"]]);
  assert.equal(cx.stopped, true);

  cx.stopped = false;
  const viewer = view({ ...diagram, mode: "viewer", overlay: "viewer-id" });
  const viewerKeys = find(viewer.render(), "ad-viewer").props.on_key_down;
  viewerKeys({ key: "escape" }, cx);
  assert.deepEqual(app.calls.splice(0), [["close", "viewer-id"]]);
  assert.equal(cx.stopped, true);
});

test("dialog mode changes wait for an explicit regeneration on the retained sidebar", async () => {
  const { app, cx, view, sidebar, pending } = await fixture();
  click(sidebar, "ad-expand", cx);
  const [[, spec]] = app.calls;
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  const jobs = [];
  sidebar.work = async (job) => { jobs.push(job); sidebar.set("/t1", { state: "ready", note: "Updated" }); };
  click(dialog, "ad-mode-process", cx);
  sidebar.tick(cx);
  assert.equal(jobs.length, 0);
  assert.equal(app.storage.get("mode"), "process");
  assert.ok(includesText(dialog.render(), "Select Regenerate"));
  click(dialog, "ad-refresh", cx);
  dialog.close();
  app.panel.hidden = true;
  sidebar.tick(cx);
  await Promise.all(pending);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].target.agent.address, "t1");
  assert.equal(jobs[0].force, true);
  assert.equal(sidebar.state.results["/t1"].note, "Updated");
  assert.equal(sidebar.state.busy, false);
});

test("sidebar, full-size dialog, and image viewer share pinch, wheel, buttons, and reset zoom", async () => {
  const { app, cx, view, sidebar, diagram } = await fixture();
  click(sidebar, "ad-expand", cx);
  const [[, spec]] = app.calls;
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  const viewer = view({ ...diagram, mode: "viewer", overlay: "viewer-id" });
  for (const [instance, id, max] of [[sidebar, "ad-zoom-surface", 4], [dialog, "ad-zoom-surface", 4], [viewer, "adv-zoom-surface", 6]]) {
    const surface = () => find(instance.render(), id);
    const initialWidth = surface().items[0].props.w;
    surface().props.on_pinch({ delta: 0.2, touch_phase: "moved" }, cx);
    assert.equal(instance.zoom, 1.2);
    assert.ok(surface().items[0].props.w > initialWidth);
    cx.stopped = false;
    surface().props.on_scroll_wheel({ modifiers: {}, delta: { y: 120 } }, cx);
    assert.equal(cx.stopped, false, "ordinary scrolling must still scroll");
    assert.equal(instance.zoom, 1.2);
    surface().props.on_scroll_wheel({ modifiers: { platform: true }, delta_lines: { y: -1 } }, cx);
    assert.equal(cx.stopped, true);
    assert.ok(instance.zoom < 1.2);
    surface().props.on_scroll_wheel({ modifiers: { control: true }, delta: { y: 80 } }, cx);
    assert.ok(instance.zoom > 1);
    for (let i = 0; i < 10; i++) click(instance, "ad-zoom-in", cx);
    assert.equal(instance.zoom, max);
    click(instance, "ad-zoom-out", cx);
    assert.ok(instance.zoom < max);
    click(instance, "ad-zoom-reset", cx);
    assert.equal(instance.zoom, 1);
    assert.equal(surface().items[0].props.w, initialWidth);
  }
});

test("dragging a zoomed diagram pans it in both the full-size dialog and image viewer", async () => {
  const { app, cx, view, sidebar, diagram } = await fixture();
  click(sidebar, "ad-expand", cx);
  const [[, spec]] = app.calls;
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  const viewer = view({ ...diagram, mode: "viewer", overlay: "viewer-id" });
  for (const [instance, id] of [[dialog, "ad-zoom-surface"], [viewer, "adv-zoom-surface"]]) {
    const surface = () => find(instance.render(), id);
    click(instance, "ad-zoom-in", cx);
    click(instance, "ad-zoom-in", cx);
    const before = surface().items[0].props;
    assert.equal(typeof surface().props.on_mouse_down, "function", "the canvas must respond to a drag");
    surface().props.on_mouse_down({ position: { x: 120, y: 120 } }, cx);
    surface().props.on_window_mouse_move({ position: { x: 80, y: 60 }, pressed_button: "left" }, cx);
    const panned = surface().items[0].props;
    assert.ok(panned.left < before.left && panned.top < before.top, "drag must pan in both axes");
    surface().props.on_window_mouse_up({}, cx);
    surface().props.on_window_mouse_move({ position: { x: 20, y: 20 }, pressed_button: "left" }, cx);
    assert.equal(surface().items[0].props.top, panned.top, "release must end the drag");
    surface().props.on_scroll_wheel({ modifiers: {}, delta: { x: 15, y: 20 } }, cx);
    assert.ok(surface().items[0].props.top > panned.top, "ordinary trackpad scrolling must pan the viewport");
    click(instance, "ad-zoom-reset", cx);
    assert.equal(instance.zoom, 1);
    assert.ok(surface().items[0].props.left >= 0 && surface().items[0].props.top >= 0, "reset must return to the whole diagram");
  }
});

test("archive shows total count and offers a confirmed cleanup of only idle, unopened sessions", async () => {
  const { app, cx, sidebar } = await fixture();
  app.terminals = [{ address: "t3", state: "live", foreground: { argv: ["opencode", "--session", "ses_open"] } }];
  sidebar.state.archives = { sessions: [{ id: "ses_ready", cost: 0.02 }, { id: "ses_open", cost: 0 }, { id: "ses_busy", busy: true }] };
  assert.ok(includesText(sidebar.render(), "Archived sessions: 3"));
  click(sidebar, "ad-archive-manage", cx);
  assert.ok(includesText(sidebar.render(), "$0.02 USD"));
  assert.ok(includesText(sidebar.render(), "Delete archived (1)"));
  const actions = [];
  sidebar.queueArchive = (_cx, action) => actions.push(action);
  click(sidebar, "ad-archive-delete", cx);
  assert.equal(actions.length, 0);
  assert.ok(includesText(sidebar.render(), "Permanently delete 1 archived generation session?"));
  click(sidebar, "ad-archive-cancel", cx);
  assert.equal(actions.length, 0);
  click(sidebar, "ad-archive-delete", cx);
  click(sidebar, "ad-archive-confirm", cx);
  assert.equal(actions[0].kind, "delete");
  assert.equal(actions[0].ids.join(","), "ses_ready");
});

test("the diagram shows saved cost and reopens its exact session without starting a new generation", async () => {
  const { app, cx, sidebar, diagram } = await fixture();
  sidebar.state.archives = { sessions: [{ id: "ses_gen1" }] };
  sidebar.set("/t1", { diagram: { ...diagram, cached: true, cost: 0.015, attempts: [{ sessionId: "ses_gen1" }] } });
  assert.ok(includesText(sidebar.render(), "Generation cost: $0.015 USD"));
  click(sidebar, "ad-gen-open-0", cx);
  const [[name, args]] = app.calls;
  assert.equal(name, "tab.new");
  assert.equal(args.space, "s1");
  assert.equal(JSON.stringify(args.argv), JSON.stringify(["node", "/fixture/herdr/mods/herdr-plus-diagrams/helper/diagram.mjs", "open-session", "--session", "ses_gen1"]));
  app.terminals = [{ address: "t1", state: "live", foreground: { argv: ["opencode", "--session", "ses_gen1"] } }];
  sidebar.state.archiveStale = false;
  sidebar.schedule = () => assert.fail("should not read a generator session as a source answer");
  sidebar.tick(cx);
  assert.equal(sidebar.state.reason, "generation-session");
  sidebar.state.current = { key: "/t1", agent: { status: "done" } };
  sidebar.state.archives = { sessions: [] };
  assert.equal(find(sidebar.render(), "ad-gen-open-0"), null);
  assert.ok(includesText(sidebar.render(), "Generation cost: $0.015 USD"));
});

test("whole-session cost details distinguish the summarizer and diagram sessions", async () => {
  const { sidebar } = await fixture();
  sidebar.state.archives.sessions = [{ id: "ses_summary" }, { id: "ses_diagram" }];
  const details = sidebar.generationDetails({
    accent: "accent", accent_foreground: "accent-foreground", raised: "raised",
    foreground: "foreground", muted: "muted", border: "border",
  }, {
    cost: 0.0012,
    costBreakdown: { summary: 0.0002, diagram: 0.001, repair: 0 },
    summaryModel: "github-copilot/claude-haiku-4.5",
    model: "github-copilot/claude-sonnet-5.5",
    attempts: [
      { sessionId: "ses_summary", stage: "summary" },
      { sessionId: "ses_diagram", stage: "diagram" },
    ],
  });
  assert.ok(includesText(details, "Generation cost: $0.0012 USD"));
  assert.ok(includesText(details, "Summary (claude-haiku-4.5): $0.0002 USD"));
  assert.ok(includesText(details, "Diagram (claude-sonnet-5.5): $0.001 USD"));
  assert.ok(includesText(find(details, "ad-gen-open-0"), "Open diagram session"));
  assert.ok(includesText(find(details, "ad-gen-open-1"), "Open summary session"));
});

test("an unverified answer cannot trigger generation, even on Refresh, or leave a stale diagram visible", async () => {
  const { app, cx, sidebar } = await fixture();
  app.extraction = { ok: true, match: "guess", complete: true, answer: "Unrelated automation answer", answerId: "old" };
  const target = { ...sidebar.state.current, agent: { ...sidebar.state.current.agent, app: "opencode", title: "OpenCode", status: "idle" } };
  sidebar.draw = () => assert.fail("must not send an unverified answer to the model");
  await sidebar.work({ kind: "session", target, force: true }, cx);
  assert.ok(includesText(sidebar.render(), "No active session identified"));
  assert.ok(includesText(sidebar.render(), "Choose session / paste"));
  assert.equal(find(sidebar.render(), "ad-image"), null);
});

test("answer and mode selections wait for regeneration and preserve the selected turn", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  const session = { id: "ses_answers", title: "Answers fixture" };
  const answers = [{ id: "new", turn: 3, label: "New question" }, { id: "old", turn: 1, label: "Earlier question" }];
  sidebar.state.current.agent.app = "opencode";
  sidebar.set("/t1", { session, answers });
  const requests = [], draws = [];
  app.extraction = (req) => {
    requests.push(req);
    const answerId = req.selection?.id ?? "new";
    return { ok: true, match: "exact", session, answers, selection: req.selection, answerId, complete: true, answer: answerId };
  };
  sidebar.draw = async (key, req, meta) => { draws.push(req); sidebar.set(key, { state: "ready", ...meta }); };
  const settle = () => Promise.all(pending.splice(0));
  click(sidebar, "ad-answer-select", cx);
  click(sidebar, "ad-answer-1", cx);
  assert.equal(requests.length, 0);
  assert.ok(includesText(sidebar.render(), "Answer: Turn 1"));
  click(sidebar, "ad-refresh", cx);
  await settle();
  assert.deepEqual(requests[0].selection, { id: "old", sessionId: "ses_answers" });
  assert.equal(draws[0].answer, "old");
  click(sidebar, "ad-mode-process", cx);
  assert.equal(draws.length, 1);
  click(sidebar, "ad-refresh", cx);
  await settle();
  assert.equal(draws[1].answer, "old");
  assert.equal(draws[1].mode, "process");
  click(sidebar, "ad-answer-select", cx);
  click(sidebar, "ad-answer-latest", cx);
  assert.equal(draws.length, 2);
  click(sidebar, "ad-refresh", cx);
  await settle();
  assert.equal(requests.at(-1).selection, null);
  assert.equal(draws.at(-1).answer, "new");
  assert.ok(includesText(sidebar.render(), "Answer: Latest"));
});

const liveProcessDisk = "/fixture/herdr/data/herdr-plus-diagrams-live-process.json";

test("Live Detailed restores legacy live-process preference, keeps two-row controls at narrow width, and restores paused graphs without paid calls", async () => {
  const { app, cx, view, sidebar, pending } = await fixture();
  app.checking = false;
  sidebar.state.archiveStale = false;
  app.agents[0].app = "opencode";
  const targetId = JSON.stringify(["/t1", undefined, undefined, undefined, "opencode"]);
  app.files.set(liveDisk, JSON.stringify({
    version: 2,
    entries: {
      "/t1::opencode::ses_shared": {
        provider: "opencode", session: { id: "ses_shared", title: "Shared" },
        graph: { topic: "Concise Live", currentNode: "s1", nodesTrimmed: true, nodes: [{ id: "s1", kind: "step", status: "done", title: "Concise milestone" }], edges: [] },
        costAttempts: [{ sessionId: "ses_live", stage: "bootstrap", cost: 0.002 }],
        lastCostAttempts: [{ sessionId: "ses_live", stage: "bootstrap", cost: 0.002 }],
        cursor: { format: 2, anchors: [["a", 1, "h"]], at: 1 }, updateCount: 1, updatedAt: 10,
      },
    },
    current: { [targetId]: "/t1::opencode::ses_shared" },
  }));
  app.files.set(liveProcessDisk, JSON.stringify({
    version: 2,
    entries: {
      "/t1::opencode::ses_shared": {
        variant: "live-process", provider: "opencode", session: { id: "ses_shared", title: "Shared" },
        graph: {
          topic: "Detailed Process", currentNode: "rev1", nodesTrimmed: true,
          nodes: [
            { id: "tool1", kind: "tool", status: "done", title: "Read main.js & progress.js", evidence: "Read: main.js (completed)" },
            { id: "hand1", kind: "handoff", status: "done", title: "Handed off to reviewer", evidence: "hc send t2" },
            { id: "rev1", kind: "review", status: "passed", title: "Code review passed", evidence: "Verdict: PASS" },
          ],
          edges: [],
        },
        costAttempts: [{ sessionId: "ses_proc", stage: "process-bootstrap", cost: 0.005 }],
        lastCostAttempts: [{ sessionId: "ses_proc", stage: "process-bootstrap", cost: 0.005 }],
        cursor: { format: 2, anchors: [["b", 9, "p"]], at: 2 }, updateCount: 1, updatedAt: 20,
      },
    },
    current: { [targetId]: "/t1::opencode::ses_shared" },
  }));

  // Reload with legacy saved live-process + paused state: must restore live-detailed, graph & cost without extract() or generate().
  app.storage.set("viewMode", "live-process");
  app.storage.set("livePaused", "true");
  app.extraction = () => assert.fail("paused restore must not call extract");
  app.generate = () => assert.fail("paused restore must not call generate");

  const restored = view();
  restored.state.archiveStale = false;
  restored.state.current = { key: "/t1", agent: app.agents[0], term: null, machine: null };
  find(restored.render(), "ad-root").props.on_size_change({ width: 260, height: 600 }, cx);
  assert.equal(restored.state.viewMode, "live-detailed");
  assert.equal(restored.state.livePaused, true);
  assert.equal(restored.width, 260);
  await Promise.all(pending.splice(0));

  const tree = restored.render();
  const topRow = find(tree, "ad-header-top");
  const modeRow = find(tree, "ad-mode-group");
  assert.ok(find(topRow, "ad-refresh"));
  assert.ok(find(topRow, "ad-expand"));
  assert.equal(find(topRow, "ad-refresh").items[0], "Start");
  assert.deepEqual(modeRow.items.map((item) => item.props.id), [
    "ad-mode-explain", "ad-mode-process", "ad-mode-live", "ad-mode-live-detailed", "ad-mode-live-mermaid",
  ]);
  assert.ok("flex_wrap" in modeRow.props);

  assert.ok(includesText(find(tree, "ad-live-summary"), "Live Detailed · Paused"));
  assert.ok(includesText(find(tree, "ad-live-body"), "40-node graph limit"));
  assert.ok(includesText(find(tree, "ad-live-cost"), "$0.005 USD"));
  assert.ok(includesText(find(tree, "ad-live-node-tool1"), "TOOL"));
  assert.ok(includesText(find(tree, "ad-live-node-hand1"), "HANDOFF"));
  assert.ok(includesText(find(tree, "ad-live-node-rev1"), "REVIEW"));

  // Switching live-detailed -> live while paused preserves pause and loads Live's independent graph & cost.
  click(restored, "ad-mode-live", cx);
  assert.equal(restored.state.livePaused, true);
  assert.equal(app.storage.get("viewMode"), "live");
  await Promise.all(pending.splice(0));
  const liveTree = restored.render();
  assert.ok(includesText(find(liveTree, "ad-live-summary"), "Live · Paused"));
  assert.ok(!includesText(find(liveTree, "ad-live-body"), "40-node graph limit"));
  assert.ok(includesText(find(liveTree, "ad-live-summary"), "Concise milestone"));
  assert.ok(includesText(find(liveTree, "ad-live-cost"), "$0.002 USD"));

  // Switching to Live Process while paused shows Live Process · Paused and triggers only local renderLive.
  const renderReqs = [];
  app.renderLive = (req) => {
    renderReqs.push(req);
    return { ok: true, diagram: true, title: "Detailed Process", type: "flowchart", mermaid: "flowchart TD\n  n0[\"X\"]", image: "live/p1.png", width: 600, height: 800, at: Date.now() };
  };
  click(restored, "ad-mode-live-mermaid", cx);
  await Promise.all(pending.splice(0));
  assert.equal(renderReqs.length, 1);
  const mermaidTree = restored.render();
  assert.ok(includesText(find(mermaidTree, "ad-live-summary"), "Live Process · Paused"));
  assert.ok(includesText(find(mermaidTree, "ad-live-cost"), "$0.005 USD"));
  assert.ok(find(mermaidTree, "ad-image"));

  // Expanded dialog shares state and viewChanged tracks mode/revision updates.
  click(restored, "ad-expand", cx);
  const [[, spec]] = app.calls.splice(0);
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  dialog.render();
  assert.equal(dialog.viewChanged(), false);
  click(dialog, "ad-mode-live-detailed", cx);
  assert.equal(dialog.viewChanged(), true);
  assert.ok(includesText(find(dialog.render(), "ad-live-summary"), "Live Detailed · Paused"));
  assert.equal(sidebar.state.viewMode, "diagram");
});

test("live stores stay isolated across deferred reads, mid-flight switches, and single-lane concurrency", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  app.checking = false;
  sidebar.state.archiveStale = false;
  app.agents[0].app = "opencode";
  await sidebar.loadLive("live");
  await sidebar.loadLive("live-process");

  // 1. Entering Live Detailed from static mode unpauses, suppresses static lookup, and drops stale deferred reads on switch.
  let resolveExtract;
  const extractCalls = [];
  app.extraction = (req) => {
    extractCalls.push(req);
    return new Promise((resolve) => { resolveExtract = resolve; });
  };
  sidebar.schedule = () => assert.fail("Live Detailed must never schedule static lookup");
  click(sidebar, "ad-mode-live-detailed", cx);
  click(sidebar, "ad-refresh", cx);
  await Promise.resolve();
  assert.equal(extractCalls.length, 1);
  assert.equal(extractCalls[0].scope, "live-process");
  assert.equal(extractCalls[0].list, false);

  // Switch to Live while live-process extraction is still in flight.
  let resolveLiveExtract;
  app.extraction = (req) => {
    extractCalls.push(req);
    return new Promise((resolve) => { resolveLiveExtract = resolve; });
  };
  click(sidebar, "ad-mode-live", cx);
  await Promise.resolve();
  assert.equal(extractCalls[1].scope, "live");

  // Stale live-process extraction resolves after mode changed: must not create live-process entry or launch generation.
  app.generate = () => assert.fail("stale extraction must not launch generation");
  resolveExtract(liveSnapshot("ses_stale", "Should be discarded"));
  resolveLiveExtract(liveSnapshot("ses_live_only", ""));
  await Promise.all(pending.splice(0));
  assert.equal(Object.keys(sidebar.state.liveStores["live-process"].entries).length, 0);
  assert.equal(Object.keys(sidebar.state.liveStores.live.entries).length, 1);

  // 2. Dispatched live-process update commits graph, cursor, and cost to live-process even after switching to Live,
  //    while preventing concurrent live calls across stores and waking Live when the lane frees.
  let finishGen;
  let launchedGen;
  const genLaunched = new Promise((resolve) => { launchedGen = resolve; });
  const genRequests = [];
  app.generate = (req) => {
    genRequests.push(req);
    launchedGen();
    return new Promise((resolve) => { finishGen = resolve; });
  };
  app.extraction = (req) => liveSnapshot("ses_shared", req.scope === "live-process" ? "Detailed delta" : "Concise delta");
  click(sidebar, "ad-mode-live-detailed", cx);
  await genLaunched;
  assert.equal(genRequests.length, 1);
  assert.equal(genRequests[0].liveMode, "live-process");

  // Switch back to Live while live-process generation is running: Live cannot launch a second concurrent model call.
  const followUpScopes = [];
  app.extraction = (req) => {
    followUpScopes.push(req.scope);
    return liveSnapshot("ses_shared", req.scope === "live" ? "Concise queued delta" : "");
  };
  click(sidebar, "ad-mode-live", cx);
  for (let i = 0; i < 8; i++) await Promise.resolve();
  assert.equal(genRequests.length, 1, "single active live generation lane blocks concurrent Live call");
  assert.equal(sidebar.state.liveStores.live.queued.size, 1);

  // Finish live-process call while UI is on Live: result/cursor/cost commit strictly to live-process, then wake Live.
  let finishLiveGen;
  let launchedLiveGen;
  const liveGenLaunched = new Promise((resolve) => { launchedLiveGen = resolve; });
  app.generate = (req) => {
    genRequests.push(req);
    launchedLiveGen();
    return new Promise((resolve) => { finishLiveGen = resolve; });
  };
  finishGen({
    ok: true,
    patch: { currentNode: "step1", nodes: [{ id: "step1", kind: "tool", status: "done", title: "Read auth.js", evidence: "Read: auth.js (completed)" }], edges: [] },
    attempts: [{ sessionId: "ses_proc_gen", stage: "process-bootstrap", cost: 0.004 }],
  });
  // Drain live-process's task and woken Live's extraction, then wait for Live's preflight/launch.
  await Promise.all(pending.splice(0));
  await Promise.all(pending.splice(0));
  await liveGenLaunched;

  const procEntry = Object.values(sidebar.state.liveStores["live-process"].entries)[0];
  assert.equal(procEntry.graph.nodes[0].kind, "tool");
  assert.equal(procEntry.costAttempts[0].cost, 0.004);
  assert.deepEqual(JSON.parse(JSON.stringify(procEntry.cursor.anchors)), [["ses_shared", 3, "hash"]]);
  assert.ok(app.files.get(liveProcessDisk).includes("Read auth.js"));
  assert.equal(genRequests.length, 2, "woken Live mode re-read and launched after lane freed");
  assert.equal(genRequests[1].liveMode, "live");

  finishLiveGen({
    ok: true,
    patch: { currentNode: "m1", nodes: [{ id: "m1", kind: "step", status: "done", title: "Concise step", evidence: "Found bug" }], edges: [] },
    attempts: [{ sessionId: "ses_live_gen", stage: "bootstrap", cost: 0.001 }],
  });
  await Promise.all(pending.splice(0));
  const liveEntry = sidebar.liveEntry(sidebar.state.current, "live");
  assert.equal(liveEntry.graph.nodes[0].title, "Concise step");
  assert.equal(liveEntry.costAttempts[0].cost, 0.001);
  assert.ok(!app.files.get(liveDisk).includes("Read auth.js"));
});

test("live-detailed and live-mermaid share one store without duplicate model calls, fit narrow/tall width, and preserve pan/zoom", async () => {
  const { app, cx, sidebar, pending } = await fixture();
  app.checking = false;
  sidebar.state.archiveStale = false;
  app.agents[0].app = "opencode";
  await sidebar.loadLive("live-process");

  // Populate via live-detailed first.
  app.extraction = () => liveSnapshot("ses_shared", "Initial work");
  app.generate = () => ({
    ok: true,
    patch: {
      currentNode: "step1",
      nodes: [
        { id: "goal1", kind: "goal", status: "active", title: "Build live mermaid" },
        { id: "step1", kind: "step", status: "done", title: "Read main.js" },
      ],
      edges: [],
    },
    attempts: [{ sessionId: "ses_g1", stage: "process-bootstrap", cost: 0.003 }],
  });
  click(sidebar, "ad-mode-live-detailed", cx);
  click(sidebar, "ad-refresh", cx);
  while (pending.length) await Promise.all(pending.splice(0));
  const store = sidebar.liveStore("live-process");
  const entry = sidebar.liveEntry(sidebar.state.current, "live-process");
  assert.equal(entry.graph.nodes.length, 2);
  store.nextPollAt = Date.now() + 60_000;

  // Switching live-detailed -> live-mermaid must NOT call extract() or generate(), even mid-flight or settled.
  app.extraction = () => assert.fail("presentation switch must not re-run extraction");
  app.generate = () => assert.fail("presentation switch must not duplicate paid generation");
  const renderCalls = [];
  app.renderLive = (req) => {
    renderCalls.push(req);
    return {
      ok: true,
      diagram: true,
      title: "Build live mermaid",
      type: "flowchart",
      mermaid: "flowchart TD\n  n0[\"Goal\"] --> n1[\"Step\"]",
      image: `live/img-${renderCalls.length}.png`,
      width: 600,
      height: 4000,
      at: Date.now(),
    };
  };

  find(sidebar.render(), "ad-root").props.on_size_change({ width: 320, height: 600 }, cx);
  click(sidebar, "ad-mode-live-mermaid", cx);
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 1);
  assert.equal(renderCalls[0].theme, "dark");

  // Verify narrow/tall live canvas fits full available width (300px = 600/2, capped at natural/2, not squished by 4000px height),
  // omits static Clear cache & duplicate generationDetails, keeps Open (with fitWidth) & Copy Mermaid, and pans vertically from top.
  const tree = sidebar.render();
  assert.equal(find(tree, "ad-clear"), null, "static Clear cache must stay hidden in live mode");
  assert.equal(find(tree, "ad-generation-cost"), null, "duplicate generationDetails must stay hidden in live mode");
  assert.ok(includesText(find(tree, "ad-live-cost"), "$0.003 USD"));
  assert.ok(find(tree, "ad-source"));
  const surface = () => find(sidebar.render(), "ad-zoom-surface");
  const imgProps = surface().items[0].props;
  assert.equal(imgProps.w, 292, "tall live flowchart must fit available width (300 - 8 padding), not a tiny height-fitted strip");
  assert.ok(imgProps.h > 1900);
  assert.equal(imgProps.top, 4, "tall live diagram must start aligned at the top");
  surface().props.on_scroll_wheel({ modifiers: {}, delta: { y: -120 } }, cx);
  assert.ok(surface().items[0].props.top < 4, "ordinary scroll wheel pans tall live diagram vertically");

  // Open snapshot passes fitWidth: true to the image-only viewer.
  click(sidebar, "ad-open", cx);
  const [[, openSpec]] = app.calls.splice(0);
  assert.equal(openSpec.props.mode, "viewer");
  assert.equal(openSpec.props.fitWidth, true);

  // Switching live-mermaid -> live-detailed -> live-mermaid reuses the cached render result with no extra renderLive or model calls.
  click(sidebar, "ad-mode-live-detailed", cx);
  assert.ok(includesText(find(sidebar.render(), "ad-live-node-step1"), "Read main.js"));
  click(sidebar, "ad-mode-live-mermaid", cx);
  await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 1, "same graph & theme must not re-render");

  // Incremental update for the same target/entry/theme keeps zoom & pan across the new immutable PNG path.
  click(sidebar, "ad-zoom-in", cx);
  const savedZoom = sidebar.zoom;
  const savedTop = surface().items[0].props.top;
  app.extraction = () => liveSnapshot("ses_shared", "More work");
  app.generate = () => ({
    ok: true,
    patch: { currentNode: "step2", nodes: [{ id: "step2", kind: "test", status: "passed", title: "Tests passed", evidence: "exit 0" }], edges: [] },
    attempts: [{ sessionId: "ses_g2", stage: "process-progress", cost: 0.001 }],
  });
  sidebar.refreshLive(cx, true, "live-process");
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 2);
  assert.equal(sidebar.zoom, savedZoom);
  assert.equal(surface().items[0].props.top, savedTop, "pan stays preserved across incremental live render for same target/entry/theme");

  // Presentation switch mid-flight during extraction + generation must not cancel or duplicate live-process work.
  let resolveMidExtract;
  let resolveMidGen;
  let midExtractStarted;
  let midGenStarted;
  const waitMidExtract = new Promise((resolve) => { midExtractStarted = resolve; });
  const waitMidGen = new Promise((resolve) => { midGenStarted = resolve; });
  let extractCount = 0;
  let genCount = 0;
  app.extraction = () => {
    extractCount++;
    midExtractStarted();
    return new Promise((resolve) => { resolveMidExtract = resolve; });
  };
  app.generate = () => {
    genCount++;
    midGenStarted();
    return new Promise((resolve) => { resolveMidGen = resolve; });
  };
  sidebar.refreshLive(cx, true, "live-process");
  await waitMidExtract;
  click(sidebar, "ad-mode-live-detailed", cx);
  resolveMidExtract(liveSnapshot("ses_shared", "Mid-switch delta"));
  await waitMidGen;
  click(sidebar, "ad-mode-live-mermaid", cx);
  resolveMidGen({
    ok: true,
    patch: { currentNode: "step3", nodes: [{ id: "step3", kind: "review", status: "passed", title: "Review PASS", evidence: "Verdict: PASS" }], edges: [] },
    attempts: [{ sessionId: "ses_g3", stage: "process-progress", cost: 0.002 }],
  });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(extractCount, 1);
  assert.equal(genCount, 1);
  assert.equal(renderCalls.length, 3);
  assert.equal(sidebar.liveEntry(sidebar.state.current, "live-process").graph.nodes.length, 4);
});

test("live-mermaid handles paused initial render, noop skip, empty history, and local render failure/retry without paid calls", async () => {
  const { app, cx, view, pending } = await fixture();
  app.checking = false;
  app.agents[0].app = "opencode";
  const targetId = JSON.stringify(["/t1", undefined, undefined, undefined, "opencode"]);
  app.files.set(liveProcessDisk, JSON.stringify({
    version: 2,
    entries: {
      "/t1::opencode::ses_saved": {
        variant: "live-process", provider: "opencode", session: { id: "ses_saved", title: "Saved" },
        graph: { topic: "Saved topic", currentNode: "s1", nodes: [{ id: "s1", kind: "step", status: "done", title: "Saved step" }], edges: [] },
        costAttempts: [{ sessionId: "ses_paid", stage: "process-bootstrap", cost: 0.004 }],
        cursor: { format: 2, anchors: [["a", 1, "h"]], at: 1 }, updateCount: 1, updatedAt: 10,
      },
    },
    current: { [targetId]: "/t1::opencode::ses_saved" },
  }));

  app.storage.set("viewMode", "live-mermaid");
  app.storage.set("livePaused", "true");
  app.extraction = () => assert.fail("paused initial render must not call extract");
  app.generate = () => assert.fail("paused initial render must not call generate");

  const renderCalls = [];
  app.renderLive = (req) => {
    renderCalls.push(req);
    return { ok: true, diagram: true, title: "Saved topic", type: "flowchart", mermaid: "flowchart TD\n  n0[\"Saved\"]", image: `live/s-${renderCalls.length}.png`, width: 500, height: 300, at: Date.now() };
  };

  const sidebar = view();
  sidebar.state.archiveStale = false;
  sidebar.state.current = { key: "/t1", agent: app.agents[0], term: null, machine: null };
  find(sidebar.render(), "ad-root").props.on_size_change({ width: 340, height: 600 }, cx);
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 1, "saved paused graph must render locally without extraction");
  assert.ok(find(sidebar.render(), "ad-image"));

  // Resume, get a noop update: must NOT re-render.
  app.extraction = () => liveSnapshot("ses_saved", "Noop chatter");
  app.generate = () => ({ ok: true, patch: { noop: true, nodes: [], edges: [] }, attempts: [{ sessionId: "ses_noop", stage: "process-progress", cost: 0.0005 }] });
  click(sidebar, "ad-refresh", cx); // Resume
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 1, "noop update must not trigger local render");

  // Incremental non-noop update fails locally while keeping previous same-session/same-theme diagram visible.
  app.extraction = () => liveSnapshot("ses_saved", "Next real step");
  app.generate = () => ({
    ok: true,
    patch: { currentNode: "s2", nodes: [{ id: "s2", kind: "step", status: "active", title: "Second step" }], edges: [] },
    attempts: [{ sessionId: "ses_step2", stage: "process-progress", cost: 0.001 }],
  });
  let finishSlowFail;
  let slowFailLaunched;
  const waitSlowFail = new Promise((resolve) => { slowFailLaunched = resolve; });
  app.renderLive = (req) => {
    renderCalls.push(req);
    slowFailLaunched();
    return new Promise((resolve) => { finishSlowFail = resolve; });
  };
  sidebar.refreshLive(cx, true, "live-process");
  await waitSlowFail;
  assert.equal(renderCalls.length, 2);
  const whileRenderingTree = sidebar.render();
  assert.ok(find(whileRenderingTree, "ad-live-render-loading-status"));
  assert.ok(find(whileRenderingTree, "ad-image"), "previous same-session/same-theme image stays visible while newer graph renders");

  finishSlowFail({ ok: false, stage: "render", error: "Could not render the diagram: Chromium exited", mermaid: "flowchart TD\n  n0[\"Fail\"]" });
  while (pending.length) await Promise.all(pending.splice(0));

  const failedTree = sidebar.render();
  assert.ok(find(failedTree, "ad-live-render-error"));
  assert.ok(includesText(find(failedTree, "ad-live-render-error"), "Chromium exited"));
  assert.ok(find(failedTree, "ad-live-render-retry"));
  assert.ok(find(failedTree, "ad-live-render-copy"));
  assert.ok(find(failedTree, "ad-image"), "previous valid diagram remains visible alongside error");

  // Ticking again must NOT retry the failed render in a loop.
  sidebar.liveStore("live-process").nextPollAt = Date.now() + 60_000;
  sidebar.tick(cx);
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 2, "failed render must not auto-loop on tick");

  // Render retry uses render-live ONLY (no extract or generate), and preserves exact cost/history.
  app.extraction = () => assert.fail("render retry must not call extract");
  app.generate = () => assert.fail("render retry must not call generate");
  app.renderLive = (req) => {
    renderCalls.push(req);
    return { ok: true, diagram: true, title: "Saved topic", type: "flowchart", mermaid: "flowchart TD\n  n1[\"Recovered\"]", image: "live/recovered.png", width: 500, height: 400, at: Date.now() };
  };
  click(sidebar, "ad-live-render-retry", cx);
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(renderCalls.length, 3);
  assert.equal(renderCalls[2].force, true);
  assert.equal(find(sidebar.render(), "ad-live-render-error"), null);
  assert.equal(sidebar.liveEntry(sidebar.state.current, "live-process").costAttempts.length, 3);

  // Empty graph does not launch renderLive.
  const entry = sidebar.liveEntry(sidebar.state.current, "live-process");
  entry.graph = { topic: "Empty", nodes: [], edges: [] };
  app.renderLive = () => assert.fail("empty graph must not call renderLive");
  sidebar.syncLiveMermaidRender(cx);
  assert.ok(find(sidebar.render(), "ad-live-empty"));
});

test("expanded dialog observes live-mermaid start/completion/theme transitions and discards stale dark/target renders", async () => {
  const { app, cx, view, pending } = await fixture();
  app.checking = false;
  app.agents[0].app = "opencode";
  app.agents[1].app = "opencode";
  const target1Id = JSON.stringify(["/t1", undefined, undefined, undefined, "opencode"]);
  app.files.set(liveProcessDisk, JSON.stringify({
    version: 2,
    entries: {
      "/t1::opencode::ses_one": {
        variant: "live-process", provider: "opencode", session: { id: "ses_one", title: "Session 1" },
        graph: { topic: "Theme race", currentNode: "s1", nodes: [{ id: "s1", kind: "step", status: "active", title: "Working" }], edges: [] },
        costAttempts: [], cursor: { format: 2, anchors: [["a", 1, "h"]], at: 1 }, updateCount: 1, updatedAt: 10,
      },
    },
    current: { [target1Id]: "/t1::opencode::ses_one" },
  }));

  app.storage.set("viewMode", "live-mermaid");
  app.storage.set("livePaused", "true");
  app.extraction = () => assert.fail("paused test must not call extract");
  app.generate = () => assert.fail("paused test must not call generate");

  const renders = [];
  let notifyRender;
  const nextRenderLaunch = () => new Promise((resolve) => { notifyRender = resolve; });
  let waitRender = nextRenderLaunch();
  app.renderLive = (req) => new Promise((resolve) => {
    renders.push({ req, resolve });
    const done = notifyRender;
    waitRender = nextRenderLaunch();
    done?.();
  });

  const sidebar = view();
  sidebar.state.archiveStale = false;
  sidebar.state.current = { key: "/t1", agent: app.agents[0], term: null, machine: null };
  find(sidebar.render(), "ad-root").props.on_size_change({ width: 340, height: 600 }, cx);
  await waitRender;
  assert.equal(renders.length, 1);
  assert.equal(renders[0].req.theme, "dark");

  // Open expanded dialog: dialog shares liveRender state and owns no jobs.
  click(sidebar, "ad-expand", cx);
  const [[, spec]] = app.calls.splice(0);
  const dialog = view({ ...spec.props, overlay: "dialog-id" });
  dialog.render();
  assert.equal(dialog.viewChanged(), false);
  assert.ok(find(dialog.render(), "ad-live-render-loading-status"));

  // Switch theme to light while dark render is still in flight.
  app.theme = "light";
  assert.equal(dialog.viewChanged(), true, "dialog must observe theme change immediately via viewChanged()");
  dialog.render();
  assert.equal(dialog.viewChanged(), false);

  // Resolving the dark render after switching to light must discard the dark image and trigger light render on sidebar.
  renders[0].resolve({
    ok: true, diagram: true, title: "Dark stale", type: "flowchart",
    mermaid: "flowchart TD\n  n0[\"Dark\"]", image: "live/dark-stale.png", width: 500, height: 300, at: 1,
  });
  await waitRender;
  assert.equal(renders.length, 2);
  assert.equal(renders[1].req.theme, "light");
  assert.equal(sidebar.state.liveRender.result, null, "stale dark image must be discarded, not committed");
  assert.equal(dialog.viewChanged(), true, "dialog must observe render start/discard revision update");
  assert.equal(find(dialog.render(), "ad-image"), null, "dark image must never be displayed on light theme");

  // Resolve light render: dialog observes completion without polling or sidebar clicks.
  renders[1].resolve({
    ok: true, diagram: true, title: "Light fresh", type: "flowchart",
    mermaid: "flowchart TD\n  n0[\"Light\"]", image: "live/light-fresh.png", width: 500, height: 300, at: 2,
  });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(dialog.viewChanged(), true, "dialog must observe render completion via shared revision");
  const completedDialogTree = dialog.render();
  assert.equal(find(completedDialogTree, "ad-zoom-surface").items[0].props.w > 0, true);
  assert.equal(sidebar.state.liveRender.result.diagram.image, "live/light-fresh.png");
  dialog.close();

  // Target change during an in-flight render discards stale target's result.
  const entry = sidebar.liveEntry(sidebar.state.current, "live-process");
  entry.graph = { topic: "Updated", currentNode: "s2", nodes: [{ id: "s2", kind: "step", status: "done", title: "Step 2" }], edges: [] };
  sidebar.tick(cx);
  await waitRender;
  assert.equal(renders.length, 3);
  app.focus.terminal = "t2";
  // Even before sidebar.tick(cx) updates state.current, stale focus must hide the old t1 image immediately.
  assert.equal(find(sidebar.render(), "ad-image"), null, "stale focus before tick must hide old t1 image");
  sidebar.tick(cx);
  renders[2].resolve({
    ok: true, diagram: true, title: "Stale target1", type: "flowchart",
    mermaid: "flowchart TD\n  n0[\"Old\"]", image: "live/t1-stale.png", width: 500, height: 300, at: 3,
  });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.equal(sidebar.state.liveRender.result.diagram.image, "live/light-fresh.png", "stale target1 result must not commit after focus moved to t2");
  assert.equal(find(sidebar.render(), "ad-image"), null, "t1 image must not display when focused on t2");

  // Manual binding change that disagrees with entry.session.id (while paused) hides old image and never starts render.
  app.focus.terminal = "t1";
  sidebar.tick(cx);
  await waitRender;
  renders[3].resolve({
    ok: true, diagram: true, title: "T1 bound", type: "flowchart",
    mermaid: "flowchart TD\n  n0[\"S2\"]", image: "live/t1-s2.png", width: 500, height: 300, at: 4,
  });
  while (pending.length) await Promise.all(pending.splice(0));
  assert.ok(find(sidebar.render(), "ad-image"));
  const bKey = sidebar.bindingKey(sidebar.state.current);
  sidebar.state.bindings[bKey] = { id: "ses_manual_other", fingerprint: JSON.stringify([undefined, undefined, undefined, undefined]) };
  app.renderLive = () => assert.fail("mismatched binding must not start render");
  sidebar.syncLiveMermaidRender(cx);
  assert.equal(find(sidebar.render(), "ad-image"), null, "mismatched binding must hide old session diagram");
});
