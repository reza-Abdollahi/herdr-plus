// Run with: node --experimental-vm-modules --test goal-lifecycle.test.mjs
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
      if (prop === "content") return (child) => { if (child) target._children.push(child); return proxy; };
      if (prop in target) return target[prop];
      return (...args) => { target.props[String(prop)] = args.length <= 1 ? args[0] : args; return proxy; };
    },
  });
  return proxy;
}

function findNode(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  for (const child of node._children ?? []) {
    const hit = findNode(child, predicate);
    if (hit) return hit;
  }
  return null;
}

function makeState(initial = "") {
  let value = initial;
  return {
    on() {},
    value: () => value,
    set_value(next) { value = next; },
    set_auto_grow() {},
    selected_range: () => [value.length, value.length],
    focus() {},
    blur() {},
    release() {},
  };
}

const TEST_THEME = {
  background: "#181a1f",
  canvas: "#14161a",
  chrome: "#1d2026",
  surface: "#22262e",
  raised: "#2b303a",
  popover: "#262a33",
  selected: "#313744",
  hover: "#2d323d",
  border: "#343946",
  foreground: "#e5e7eb",
  muted: "#9ca3af",
  dim: "#6b7280",
  accent: "#61afef",
  solid: "#e5e7eb",
  solid_foreground: "#181a1f",
  working: "#e5c07b",
  blocked: "#e06c75",
  done: "#98c379",
};

async function createHarness(t) {
  const appDir = await mkdtemp(path.join(os.tmpdir(), "herdr-kanban-goal-"));
  t.after(() => rm(appDir, { recursive: true, force: true }));

  const sharedStore = new Map();
  let liveTerminals = [];
  let livePanes = [];
  let liveAgents = [];
  const liveSpaces = [{ id: "sp1", name: "Workspace", folder: appDir, active: true, machine: null, tabs: [] }];

  const host = {
    agents: () => liveAgents,
    appHome: () => appDir,
    checking: () => false,
    closeOverlay: () => {},
    exec: async (cmd, args) => {
      if (cmd === "mkdir" && args[0] === "-p") {
        await mkdir(args[1], { recursive: true });
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "unexpected exec" };
    },
    hc: async () => ({ code: 0, stdout: "", stderr: "" }),
    home: () => appDir,
    knownAgents: async () => [],
    machines: () => [{ name: null, layout: "ready" }],
    nextCommand: () => new Promise(() => {}),
    notify: () => {},
    openOverlay: () => {},
    panes: () => livePanes,
    pickFolder: async () => null,
    props: () => ({ overlay: "ov1" }),
    readTextFile: async (file) => {
      try {
        return await readFile(file, "utf8");
      } catch (err) {
        if (err?.code === "ENOENT") return null;
        throw err;
      }
    },
    run: () => {},
    setShared: (key, value) => { sharedStore.set(key, value); },
    shared: (key) => sharedStore.get(key),
    spaces: () => liveSpaces,
    terminals: () => liveTerminals,
    theme: () => TEST_THEME,
    writeTextFile: async (file, content) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content, "utf8");
    },
  };

  const herdr = new SyntheticModule(Object.keys(host), function () {
    for (const [key, value] of Object.entries(host)) this.setExport(key, value);
  });
  const gpuiKit = new SyntheticModule(["View", "div", "svg", "image"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeElement("div"));
    this.setExport("svg", (p) => { const el = makeElement("svg"); el.props.path = p; return el; });
    this.setExport("image", (p) => { const el = makeElement("image"); el.props.path = p; return el; });
  });
  const gpuiBase = new SyntheticModule(
    ["v_flex", "h_flex", "Button", "Checkbox", "InputState", "Input", "TextareaState", "Textarea", "ScrollHandle", "Scrollbar", "Popup"],
    function () {
      this.setExport("v_flex", () => makeElement("v_flex"));
      this.setExport("h_flex", () => makeElement("h_flex"));
      this.setExport("Button", { new: () => makeElement("Button") });
      this.setExport("Checkbox", { new: () => makeElement("Checkbox") });
      this.setExport("InputState", { new: () => makeState("") });
      this.setExport("Input", { new: () => makeElement("Input") });
      this.setExport("TextareaState", { new: () => makeState("") });
      this.setExport("Textarea", { new: () => makeElement("Textarea") });
      this.setExport("ScrollHandle", { new: () => ({ scroll_to_item() {} }) });
      this.setExport("Scrollbar", { vertical: () => makeElement("Scrollbar") });
      this.setExport("Popup", { new: (_id, trigger) => makeElement("Popup").child(trigger) });
    },
  );

  const cache = new Map();
  const modDir = new URL("../mods/herdr-plus-kanban/", import.meta.url);
  async function loadMod(rel) {
    if (cache.has(rel)) return cache.get(rel);
    const code = await readFile(new URL(rel, modDir), "utf8");
    const mod = new SourceTextModule(code, { identifier: new URL(rel, modDir).href });
    cache.set(rel, mod);
    await mod.link(async (specifier) => {
      if (specifier === "herdr") return herdr;
      if (specifier === "gpui-kit") return gpuiKit;
      if (specifier === "gpui-base") return gpuiBase;
      if (specifier.startsWith("./")) return loadMod(specifier.slice(2));
      throw new Error(`Unexpected import: ${specifier}`);
    });
    await mod.evaluate();
    return mod;
  }

  const boardMod = await loadMod("board.js");
  const launchMod = await loadMod("launch.js");
  const mainMod = await loadMod("main.js");

  return {
    appDir,
    board: boardMod.namespace,
    launch: launchMod.namespace,
    KanbanBoard: mainMod.namespace.default,
    setLive({ terminals = [], panes = [], agents = [] }) {
      liveTerminals = terminals;
      livePanes = panes;
      liveAgents = agents;
    },
  };
}

test("goalStamp survives saveBoard and loadBoard through normalizeCard so a stale goal label never re-completes a card", async (t) => {
  const { appDir, board } = await createHarness(t);

  const initial = board.emptyBoard("personal");
  const card = board.createCard(initial, {
    title: "Real persistence test",
    agentKey: "opencode",
    agentArgv: ["opencode"],
  });
  board.reserveRun(card);
  board.bindRun(card, card.runId, { terminal: "t1", paneId: "p1", tabId: "tb1", spaceId: "sp1" });
  card.startedAt = "2020-01-01T00:00:00Z";
  card.updatedAt = "2020-01-01T00:00:00Z";
  await board.saveBoard(initial);

  const makeTerm = (status, goal) => [{
    address: "t1",
    state: "live",
    status,
    labels: {
      "herdr-plus-kanban.board": "personal",
      "herdr-plus-kanban.card": card.id,
      "herdr-plus-kanban.run": card.runId,
      ...(goal ? { "herdr-plus-kanban.goal": goal } : {}),
    },
  }];

  // Finishing turns (done / idle) without a goal signal must leave the card in In progress.
  let loaded = await board.loadBoard("personal");
  assert.equal(board.observeTerminals(loaded, makeTerm("working"), [], []), true);
  assert.equal(board.observeTerminals(loaded, makeTerm("done"), [], []), true);
  assert.equal(loaded.cards[0].status, "running");
  await board.saveBoard(loaded);

  loaded = await board.loadBoard("personal");
  assert.equal(board.observeTerminals(loaded, makeTerm("idle"), [], []), true);
  assert.equal(loaded.cards[0].status, "running");
  await board.saveBoard(loaded);

  // Goal label arrives -> card moves to Done and goalStamp persists on disk.
  loaded = await board.loadBoard("personal");
  assert.equal(board.observeTerminals(loaded, makeTerm("working", "1700000001"), [], []), true);
  assert.equal(loaded.cards[0].status, "done");
  assert.equal(loaded.cards[0].goalStamp, "1700000001");
  await board.saveBoard(loaded);

  const onDisk = JSON.parse(await readFile(path.join(appDir, "data/herdr-plus-kanban/personal.json"), "utf8"));
  assert.equal(onDisk.cards[0].status, "done");
  assert.equal(onDisk.cards[0].goalStamp, "1700000001");

  // Reload through loadBoard -> normalizeCard must keep goalStamp; idle -> working returns to In progress.
  loaded = await board.loadBoard("personal");
  assert.equal(loaded.cards[0].goalStamp, "1700000001");
  assert.equal(board.observeTerminals(loaded, makeTerm("idle", "1700000001"), [], []), true);
  assert.equal(loaded.cards[0].status, "done");
  await board.saveBoard(loaded);

  loaded = await board.loadBoard("personal");
  assert.equal(board.observeTerminals(loaded, makeTerm("working", "1700000001"), [], []), true);
  assert.equal(loaded.cards[0].status, "running");
  await board.saveBoard(loaded);

  // A subsequent disk reload while still working with the stale goal label must NOT bounce back to Done.
  loaded = await board.loadBoard("personal");
  assert.equal(loaded.cards[0].goalStamp, "1700000001");
  assert.equal(board.observeTerminals(loaded, makeTerm("working", "1700000001"), [], []), false);
  assert.equal(loaded.cards[0].status, "running");

  // A new goal stamp completes the card again.
  assert.equal(board.observeTerminals(loaded, makeTerm("idle", "1700000002"), [], []), true);
  assert.equal(loaded.cards[0].status, "done");
  assert.equal(loaded.cards[0].goalStamp, "1700000002");
});

test("the agent summary survives saveBoard and loadBoard and is not logged again", async (t) => {
  const { board } = await createHarness(t);
  const initial = board.emptyBoard("personal");
  const card = board.createCard(initial, { title: "Summary persistence", agentKey: "opencode", agentArgv: ["opencode"] });
  board.reserveRun(card);
  board.bindRun(card, card.runId, { terminal: "t1", paneId: "p1", tabId: "tb1", spaceId: "sp1" });
  card.startedAt = "2020-01-01T00:00:00Z";
  card.updatedAt = "2020-01-01T00:00:00Z";
  await board.saveBoard(initial);
  const term = [{ address: "t1", state: "live", status: "idle", labels: {
    "herdr-plus-kanban.board": "personal", "herdr-plus-kanban.card": card.id, "herdr-plus-kanban.run": card.runId,
    "herdr-plus-kanban.goal": "1700000001", "herdr-plus-kanban.summary": "Shipped the fix.",
  } }];

  let loaded = await board.loadBoard("personal");
  assert.equal(board.observeTerminals(loaded, term, [], []), true);
  assert.equal(loaded.cards[0].summary, "Shipped the fix.");
  await board.saveBoard(loaded);

  loaded = await board.loadBoard("personal");
  assert.equal(loaded.cards[0].summary, "Shipped the fix.");
  assert.equal(board.observeTerminals(loaded, term, [], []), false);
  assert.equal(loaded.cards[0].history.filter((h) => h.message === "Agent summary: Shipped the fix.").length, 1);
});

test("KanbanBoard view renders In progress activity labels clearly and saves observed transitions to disk", async (t) => {
  const { appDir, board, KanbanBoard, setLive } = await createHarness(t);

  const state = board.emptyBoard("personal");
  const card = board.createCard(state, { title: "Observe in view", agentKey: "opencode", agentArgv: ["opencode"] });
  board.reserveRun(card);
  board.bindRun(card, card.runId, { terminal: "t1", paneId: "p1", tabId: "tb1", spaceId: "sp1" });
  card.startedAt = "2020-01-01T00:00:00Z";
  card.updatedAt = "2020-01-01T00:00:00Z";
  card.activity = "working";
  await board.saveBoard(state);

  const cx = {
    focus_handle: () => ({ focus() {}, is_focused: () => false }),
    bind_keys() {},
    notify() {},
    stop_propagation() {},
    timer: { after() {} },
    spawn(fn) {
      return Promise.resolve().then(() => fn(cx));
    },
  };
  const until = async (predicate, label) => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`timeout waiting for ${label}`);
  };

  const view = new KanbanBoard();
  view.init({ overlay: "ov1" }, cx);
  await until(() => !view.loading, "initial loadBoard");

  const renderActivity = (status, activity) => {
    const el = view.renderCard(
      { ...card, status, activity },
      TEST_THEME,
      [],
      new Map(),
      new Set(["t1"]),
      cx,
    );
    return findNode(el, (n) => n._children?.some((c) => typeof c === "string" && (
      c === "Idle — waiting for you" || c === "Turn finished — goal not reported" || c === "done"
    )));
  };

  const idleInProgress = renderActivity("running", "idle");
  assert.equal(idleInProgress?._children[0], "Idle — waiting for you");
  assert.equal(idleInProgress?.props.text_color, TEST_THEME.muted);

  const doneInProgress = renderActivity("running", "done");
  assert.equal(doneInProgress?._children[0], "Turn finished — goal not reported");
  assert.equal(doneInProgress?.props.text_color, TEST_THEME.muted);

  const doneInDone = renderActivity("done", "done");
  assert.equal(doneInDone?._children[0], "done");
  assert.equal(doneInDone?.props.text_color, TEST_THEME.done);

  const withSummary = view.renderCard({ ...card, status: "done", activity: "idle", summary: "Shipped the fix." },
    TEST_THEME, [], new Map(), new Set(["t1"]), cx);
  assert.ok(findNode(withSummary, (n) => n._children?.includes("Shipped the fix.")));
  const withoutSummary = view.renderCard({ ...card, summary: "" }, TEST_THEME, [], new Map(), new Set(["t1"]), cx);
  assert.equal(findNode(withoutSummary, (n) => n._children?.includes("Shipped the fix.")), null);

  // Full view render observes a real goal label and writes the Done transition to disk.
  setLive({
    terminals: [{
      address: "t1",
      state: "live",
      status: "done",
      turn: 1,
      labels: {
        "herdr-plus-kanban.board": "personal",
        "herdr-plus-kanban.card": card.id,
        "herdr-plus-kanban.run": card.runId,
        "herdr-plus-kanban.goal": "1700000099",
      },
    }],
    panes: [{ pane: "p1", tab: "tb1", terminal: "t1" }],
  });

  const tree = view.render(cx);
  const boardFile = path.join(appDir, "data/herdr-plus-kanban/personal.json");
  await until(async () => {
    const data = JSON.parse(await readFile(boardFile, "utf8"));
    return data.cards[0]?.status === "done" && !view.observing;
  }, "persisted Done transition");

  const persisted = JSON.parse(await readFile(boardFile, "utf8"));
  assert.equal(persisted.cards[0].status, "done");
  assert.equal(persisted.cards[0].goalStamp, "1700000099");
  assert.ok(findNode(tree, (n) => n.idValue === `card-${card.id}`));
});

test("buildKickoffPrompt instructs agents to set herdr-plus-kanban.goal only when the goal is reached", async (t) => {
  const { launch } = await createHarness(t);
  const prompt = launch.buildKickoffPrompt("personal", {
    id: "card-1",
    runId: "run-1",
    title: "Finish feature",
    description: "Ship it",
  });
  assert.match(prompt, /When the whole goal is reached/);
  assert.match(prompt, /run it again before your final response in any later turn that leaves the goal reached/);
  assert.match(prompt, /"herdr-plus-kanban\.summary=<summary>"/);
  assert.doesNotMatch(prompt, /\bonce\b/);
  assert.match(prompt, /hc label "\$HC_TERMINAL_ID" "herdr-plus-kanban\.goal=\$\(date \+%s\)"/);
});
