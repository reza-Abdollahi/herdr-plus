import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { RADIUS, stroke, strokeColor } from "../mods/herdr-plus-sessions/_kit/ui-tokens.js";

function fixture() {
  const state = { checking: false, window: { visible: true, active: true }, space: "space-a", layout: { content: { mod: "herdr-plus-sessions" } } };
  const timers = [];
  const oneShots = [];
  const sharedState = new Map();
  const runs = [];
  const tasks = [];
  const elements = [];
  function element() {
    const calls = [];
    const builder = new Proxy({}, {
      get(_target, method) {
        if (method === "when") return (condition, fn) => condition ? fn(builder) : builder;
        return (...args) => { calls.push([method, ...args]); return builder; };
      },
    });
    elements.push(calls);
    return builder;
  }
  const source = fs.readFileSync(new URL("../mods/herdr-plus-sessions/main.js", import.meta.url), "utf8")
    .replace(/^import .*;\n/gm, "")
    .replace("export default class Sessions", "globalThis.Sessions = class Sessions");
  const context = vm.createContext({
    View: class {},
    RADIUS, stroke, strokeColor,
    checking: () => state.checking,
    window: () => state.window,
    layout: () => state.layout,
    focused: () => ({ space: state.space }),
    settings: () => ({ zoom: state.zoom ?? 1 }),
    spaces: () => state.spaces ?? [],
    panes: () => state.panes ?? [],
    home: () => "/home/test",
    run: (...args) => runs.push(args),
    div: element,
    svg: element,
    appHome: () => "/home/herdr",
    machines: () => state.machines ?? [],
    readTextFile: (...args) => state.readTextFile(...args),
    exec: (...args) => state.exec ? state.exec(...args) : Promise.resolve({ code: 0, stdout: '{"sessions":[{"id":"new","provider":"opencode","title":"New session"}]}' }),
    parseSearchQuery: (query) => ({ q: query }),
    shared: (key) => sharedState.get(key) ?? null,
    setShared: (key, value) => sharedState.set(key, value),
    buildStarredByMachine: () => new Map(),
    finishSearchBatch: (panel) => { panel.searchInFlight = false; return null; },
  });
  vm.runInContext(source, context);
  const panel = new context.Sessions();
  panel.pollTask = null;
  panel.pollCycle = 0;
  panel.sessions = [];
  panel.lastFetchAt = 0;
  panel.wasVisible = true;
  const realRefresh = panel.refresh.bind(panel);
  const refreshes = [];
  panel.refresh = (cx) => refreshes.push(cx);
  const cx = {
    notify() {},
    spawn(fn) { const task = fn(cx); tasks.push(task); return task; },
    timer: {
      after(ms, callback) {
        const task = { ms, callback, cancelled: false, cancel() { this.cancelled = true; } };
        oneShots.push(task);
        return task;
      },
      every(ms, callback) {
        const task = { ms, callback, cancelled: false, cancel() { this.cancelled = true; } };
        timers.push(task);
        return task;
      },
    },
  };
  return { state, timers, oneShots, sharedState, panel, cx, refreshes, realRefresh, tasks, elements, runs };
}

test("opening an Antigravity session resumes it in an Antigravity tab", () => {
  const f = fixture();
  f.state.spaces = [{ id: "space-agy", active: true, folder: "/tmp/agy-project", tabs: [] }];
  f.state.panes = [];

  f.panel.openSession({
    id: "agy-session-123",
    provider: "antigravity",
    cwd: "/tmp/agy-project",
    cwd_exists: true,
  }, null);

  assert.deepEqual(JSON.parse(JSON.stringify(f.runs)), [["tab.new", {
    name: "Antigravity",
    space: "space-agy",
    argv: ["agy", "--resume", "agy-session-123"],
    folder: "/tmp/agy-project",
  }]]);
});

test("open panel polls every 30 seconds without duplicate timers", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 1);
  assert.equal(f.timers[0].ms, 30000);
  f.timers[0].callback(f.cx);
  assert.deepEqual(f.refreshes, [f.cx]);
});

test("standalone overlay polls without a layout panel", () => {
  const f = fixture();
  f.state.layout = { id: "root" };
  f.panel.overlay = "dialog";
  assert.equal(f.panel.canPoll(), true);
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 1);
});

test("switching spaces while the hidden panel receives no render restarts its old countdown", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.oneShots[0].callback(f.cx);
  const oldCycle = f.panel.pollCycle;
  f.state.space = "space-b";
  // The tab bar first sees the new space before it hides the old panel.
  f.panel.syncPolling(f.cx);
  f.state.layout.hidden = true;
  // Hidden views are not guaranteed a render before switching back.
  f.state.space = "space-a";
  f.state.layout.hidden = false;
  f.panel.syncPolling(f.cx);
  assert.ok(f.panel.pollCycle > oldCycle, "returning must not reuse the previous animation cycle");
  assert.equal(f.panel.countdownStarted, false, "the returned indicator starts empty");
  assert.equal(f.timers[0].cancelled, true);
});

test("headless observer notices an away-and-back transition without a hidden panel render", () => {
  const f = fixture();
  const observer = new f.panel.constructor();
  observer.visibilityId = "observer";
  observer.visibilitySeq = 0;
  observer.observeVisibility(f.cx);
  f.oneShots.at(-1).callback(f.cx);
  f.panel.syncPolling(f.cx);
  const oldCycle = f.panel.pollCycle;
  const oldTimer = f.panel.pollTask;
  f.state.space = "space-b";
  f.state.layout.hidden = true;
  observer.observeVisibility(f.cx);
  f.oneShots.at(-1).callback(f.cx);
  f.state.space = "space-a";
  f.state.layout.hidden = false;
  observer.observeVisibility(f.cx);
  f.oneShots.at(-1).callback(f.cx);
  f.panel.syncPolling(f.cx);
  assert.equal(oldTimer.cancelled, true);
  assert.ok(f.panel.pollCycle > oldCycle);
  assert.equal(f.panel.countdownStarted, false);
  assert.equal(f.panel.wasVisible, false, "the next render refreshes the session list");
});

test("an obsolete animation-start callback cannot revive the old cycle", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  const oldStart = f.oneShots.at(-1);
  f.sharedState.set("herdr-plus-sessions.visibilityEpoch", "new-epoch");
  oldStart.callback(f.cx);
  assert.equal(f.panel.countdownStarted, false);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.timers.length, 2);
});

test("a poll due after a hidden transition cannot start a scan", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.space = "space-b";
  f.state.layout.hidden = true;
  f.sharedState.set("herdr-plus-sessions.visibilityEpoch", "hidden");
  f.timers[0].callback(f.cx);
  assert.equal(f.refreshes.length, 0);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.panel.pollTask, null);
});

test("provider buttons collapse below the minimum width and expand when the panel has room", () => {
  const f = fixture();
  f.panel.panelWidth = 280;
  assert.equal(f.panel.showProviderButtons(), false);

  f.panel.panelWidth = 350;
  assert.equal(f.panel.showProviderButtons(99), false);
  f.panel.panelWidth = 356;
  assert.equal(f.panel.showProviderButtons(99), true);

  f.panel.panelWidth = 368;
  assert.equal(f.panel.showProviderButtons(), true);

  f.state.zoom = 2;
  f.panel.panelWidth = 700;
  assert.equal(f.panel.showProviderButtons(), true);
  f.panel.panelWidth = 698;
  assert.equal(f.panel.showProviderButtons(), false);
});

test("provider selection from the compact menu updates the shared provider filter", () => {
  const f = fixture();
  f.panel.setProvider("antigravity", f.cx);
  assert.equal(f.panel.provider, "antigravity");
  assert.equal(f.sharedState.get("herdr-plus-sessions.provider"), "antigravity");
});

test("the headless observer publishes only on visibility changes", () => {
  const f = fixture();
  const observer = new f.panel.constructor();
  observer.visibilityId = "observer";
  observer.visibilitySeq = 0;
  observer.observeVisibility(f.cx);
  f.oneShots[0].callback(f.cx);
  observer.observeVisibility(f.cx);
  assert.equal(f.oneShots.length, 1);
  f.state.window.active = false;
  observer.observeVisibility(f.cx);
  assert.equal(f.oneShots.length, 2);
});

test("closing panel stops polling even without a hidden render; reopening restarts it", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.layout.hidden = true;
  f.timers[0].callback(f.cx);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.panel.pollTask, null);
  assert.equal(f.panel.wasVisible, false);
  assert.equal(f.refreshes.length, 0);
  f.state.layout.hidden = false;
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 2);
});

test("hidden ancestor or inactive stack child does not poll", () => {
  for (const layout of [
    { hidden: true, children: [{ content: { mod: "herdr-plus-sessions" } }] },
    { type: "stack", active: "other", children: [
      { id: "sessions", content: { mod: "herdr-plus-sessions" } },
      { id: "other", content: { mod: "files" } },
    ] },
  ]) {
    const f = fixture();
    f.state.layout = layout;
    f.panel.syncPolling(f.cx);
    assert.equal(f.timers.length, 0);
  }
});

test("hiding the window cancels polling and showing it permits restart", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.window.visible = false;
  f.timers[0].callback(f.cx);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.refreshes.length, 0);
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 1);
  f.state.window.visible = true;
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 2);
});

test("switching apps stops polling even when Herdr remains visible", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.window.active = false;
  f.timers[0].callback(f.cx);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.refreshes.length, 0);
  assert.equal(f.panel.pollTask, null);
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 1);
  f.state.window.active = true;
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 2);
});

test("inactive app does not start the countdown", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.window.active = false;
  f.oneShots[0].callback(f.cx);
  assert.equal(f.panel.countdownStarted, false);
});

test("headless snapshots, checks and missing windows never start polling", () => {
  for (const mode of ["headless", "checking", "no-window"]) {
    const f = fixture();
    if (mode === "headless") f.panel.headless = true;
    if (mode === "checking") f.state.checking = true;
    if (mode === "no-window") f.state.window = null;
    f.panel.syncPolling(f.cx);
    assert.equal(f.timers.length, 0);
  }
});

test("refresh started during render loads sessions and content search without notifying during render", async () => {
  const f = fixture();
  let rendering = true;
  const tasks = [];
  let searched = false;
  f.panel.extendedSearch = true;
  f.panel.query = "term";
  f.panel.scheduleContentSearch = (cx) => { searched = true; cx.notify(); };
  const renderCx = {
    notify() { if (rendering) throw new Error("cx.notify() is not allowed during render"); },
    spawn(fn) { const task = fn(renderCx); tasks.push(task); return task; },
    timer: f.cx.timer,
  };
  f.realRefresh(renderCx, true);
  rendering = false;
  await Promise.all(tasks);
  assert.equal(f.panel.fetching, false);
  assert.equal(f.panel.sessions.length, 1);
  assert.equal(f.panel.sessions[0].id, "new");
  assert.equal(searched, true);
});

test("refresh pauses countdown and resets it to a full 30 seconds after completion", async () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  const firstCycle = f.panel.pollCycle;
  f.realRefresh(f.cx);
  assert.equal(f.panel.fetching, true);
  assert.equal(f.timers[0].cancelled, true);
  assert.equal(f.panel.pollTask, null);
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers.length, 1, "no countdown while fetching");
  await Promise.all(f.tasks);
  assert.equal(f.panel.fetching, false);
  assert.equal(f.panel.pollCycle, firstCycle + 1);
  assert.equal(f.timers[1].ms, 30000);
});

test("refresh finishing in a hidden space does not restart polling", async () => {
  const f = fixture();
  f.realRefresh(f.cx);
  f.state.layout.hidden = true;
  await Promise.all(f.tasks);
  assert.equal(f.panel.fetching, false);
  assert.equal(f.panel.pollTask, null);
  assert.equal(f.timers.length, 0);
});

test("no scan starts if the app loses focus while the remote script is loading", async () => {
  const f = fixture();
  let finishRead;
  let executions = 0;
  f.state.machines = [{ name: "remote", layout: "ready" }];
  f.state.readTextFile = () => new Promise((resolve) => { finishRead = resolve; });
  f.state.exec = async () => { executions++; return { code: 0, stdout: '{"sessions":[]}' }; };
  f.realRefresh(f.cx, true);
  f.state.window.active = false;
  finishRead("script");
  await Promise.all(f.tasks);
  assert.equal(executions, 0);
  assert.equal(f.panel.fetching, false);
  assert.equal(f.panel.pollTask, null);
});

test("queued or debounced content search does not start in the background", () => {
  const f = fixture();
  f.panel.searchingContent = true;
  f.panel.pendingSearch = { q: "term", seq: 1 };
  f.state.window.active = false;
  f.panel.startOrQueueSearch(f.cx, "term", 1);
  assert.equal(f.panel.searchingContent, false);
  assert.equal(f.panel.pendingSearch, null);
  assert.equal(f.tasks.length, 0);
});

test("extended search does not start scans after losing focus while loading the script", async () => {
  const f = fixture();
  let finishRead;
  let executions = 0;
  f.state.machines = [{ name: "remote", layout: "ready" }];
  f.state.readTextFile = () => new Promise((resolve) => { finishRead = resolve; });
  f.state.exec = async () => { executions++; return { code: 0, stdout: "{}" }; };
  f.panel.startOrQueueSearch(f.cx, "term", 1);
  f.state.window.active = false;
  finishRead("script");
  await Promise.all(f.tasks);
  assert.equal(executions, 0);
  assert.equal(f.panel.searchInFlight, false);
});

test("a forced refresh finishing in the background does not start content search", async () => {
  const f = fixture();
  let finishExec;
  let searches = 0;
  f.state.exec = () => new Promise((resolve) => { finishExec = resolve; });
  f.panel.extendedSearch = true;
  f.panel.query = "term";
  f.panel.scheduleContentSearch = () => { searches++; };
  f.realRefresh(f.cx, true);
  f.state.window.active = false;
  finishExec({ code: 0, stdout: '{"sessions":[]}' });
  await Promise.all(f.tasks);
  assert.equal(searches, 0);
  assert.equal(f.panel.pollTask, null);
});

test("countdown fills smoothly using a native transition, with a spinner during refresh", () => {
  const f = fixture();
  const theme = { accent: "accent", accent_foreground: "foreground" };
  f.panel.syncPolling(f.cx);
  f.panel.refreshIndicator(theme);
  assert.ok(f.elements.flat().some(([method, value]) => method === "h" && value === 0));
  assert.equal(f.oneShots[0].ms, 50);
  f.oneShots[0].callback(f.cx);
  f.elements.length = 0;
  f.panel.refreshIndicator(theme);
  const calls = f.elements.flat();
  assert.ok(calls.some(([method, value]) => method === "h" && value === 18));
  const transition = calls.find(([method]) => method === "transition");
  assert.equal(transition[1], "height");
  assert.equal(transition[2].easing, "linear");
  assert.ok(transition[2].duration > 0 && transition[2].duration <= 30000);
  assert.equal(f.timers.length, 1, "animation adds no repeating JS timer");
  f.elements.length = 0;
  f.panel.fetching = true;
  f.panel.refreshIndicator(theme);
  assert.ok(f.elements.flat().some(([method, value]) => method === "bg" && value === theme.accent));
  assert.ok(f.elements.flat().some(([method, value]) => method === "spin" && value === 900));
  f.elements.length = 0;
  f.state.window.active = false;
  f.panel.syncPolling(f.cx);
  f.panel.refreshIndicator(theme);
  assert.ok(!f.elements.flat().some(([method]) => method === "spin" || method === "transition"), "background fetch does not animate");
  f.elements.length = 0;
  f.panel.fetching = false;
  f.panel.stopPolling();
  f.panel.refreshIndicator(theme);
  assert.ok(!f.elements.flat().some(([method]) => method === "transition"), "inactive circle has no native animation");
});

test("hiding before the animation starts cancels it and reopening starts empty", () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.layout.hidden = true;
  f.panel.syncPolling(f.cx);
  assert.equal(f.oneShots[0].cancelled, true);
  f.oneShots[0].callback(f.cx);
  assert.equal(f.panel.countdownStarted, false);
  f.state.layout.hidden = false;
  f.panel.syncPolling(f.cx);
  assert.equal(f.panel.countdownStarted, false);
  assert.equal(f.oneShots.length, 2);
});

test("hidden render synchronization and close cancel the active timer", async () => {
  const f = fixture();
  f.panel.syncPolling(f.cx);
  f.state.layout.hidden = true;
  f.panel.syncPolling(f.cx);
  assert.equal(f.timers[0].cancelled, true);
  f.state.layout.hidden = false;
  f.panel.syncPolling(f.cx);
  await f.panel.close();
  assert.equal(f.timers[1].cancelled, true);
  assert.equal(f.panel.pollTask, null);
});
