// Run with: node --experimental-vm-modules --test reopen.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

const sessionId = "ses_existing123";

async function setup({ missing = false, alreadyOpen = false } = {}) {
  const calls = [];
  const space = { id: "space", machine: null, tabs: [] };
  const terminal = { address: "t1", state: "finished", reason: "killed", cwd: "/worktree",
    argv: ["/bin/zsh", "-lic", '"$@"', "/bin/zsh", "opencode", "-s", sessionId, "--prompt", "task"] };
  const open = { address: "t2", state: "live", cwd: "/worktree", argv: ["opencode", "-s", sessionId] };
  let newPane = null;
  const host = Object.fromEntries("agents appHome checking exec hc home knownAgents machines notify panes readTextFile run setShared shared spaces terminals writeTextFile"
    .split(" ").map((key) => [key, () => undefined]));
  Object.assign(host, {
    machines: () => [{ name: null, layout: "ready" }], spaces: () => [space],
    terminals: () => alreadyOpen ? [open] : [], panes: () => newPane ? [newPane] : [],
    hc: async (args) => args[0] === "get" ? { code: 0, stdout: JSON.stringify(terminal) } : { code: 0 },
    exec: async (command, args, opts) => {
      calls.push({ command, args, opts });
      return missing ? { code: 1 } : { code: 0, stdout: JSON.stringify({ data: { id: sessionId } }) };
    },
    run: (command, args) => {
      calls.push({ command, args });
      space.tabs.push({ id: "new-tab", name: args.name ?? args.tab });
      newPane = { pane: "new-pane", tab: "new-tab", terminal: "t3" };
    },
  });
  const herdr = new SyntheticModule(Object.keys(host), function () {
    for (const [name, value] of Object.entries(host)) this.setExport(name, value);
  });
  const load = async (file) => new SourceTextModule(await readFile(new URL(`../mods/herdr-plus-kanban/${file}`, import.meta.url), "utf8"));
  const launch = await load("launch.js");
  const board = await load("board.js");
  await board.link((name) => name === "herdr" ? herdr : launch);
  await board.evaluate();
  const state = board.namespace.emptyBoard();
  const card = board.namespace.createCard(state, { title: "Task", agentKey: "opencode", agentArgv: ["opencode"], launchMode: "worktree" });
  board.namespace.reserveRun(card);
  board.namespace.bindRun(card, card.runId, { terminal: "t1", tabId: "old-tab", spaceId: "space" });
  card.activity = "idle";
  card.startedAt = "2020-01-01T00:00:00Z";
  terminal.labels = { "herdr-plus-kanban.board": state.id, "herdr-plus-kanban.card": card.id, "herdr-plus-kanban.run": card.runId };
  return { state, card, terminal, board: board.namespace, launch: launch.namespace, calls, cx: { sleep: async () => {} }, space };
}

test("closing a task tab retains its session without marking it blocked", async () => {
  const { state, card, terminal, board } = await setup();
  board.observeTerminals(state, [terminal], [], []);
  assert.equal(card.activity, "closed");
  assert.equal(card.status, "running");
  assert.equal(card.blockReason, "");
  assert.equal(card.sessionId, sessionId);
  assert.throws(() => board.reserveRun(card), { code: "cannot_start" });
});

test("reopening an archived Done card restores it to the board and keeps it Done", async () => {
  const { state, card, terminal, board, launch, calls, cx } = await setup();
  const runId = card.runId;
  board.moveCard(card, { status: "done" });
  board.observeTerminals(state, [{ ...terminal, state: "live", status: "blocked" }], [], []);
  assert.equal(card.status, "done");
  assert.equal(card.blockReason, "");
  board.observeTerminals(state, [terminal], [], []);
  assert.equal(card.activity, "closed");
  assert.equal(card.sessionId, sessionId);
  board.archiveCard(card);
  assert.deepEqual(board.visibleBoardCards(state.cards, false), []);

  const binding = await launch.reopenCardSession(state.id, card, cx);
  assert.deepEqual(calls.at(-1).args.argv, ["opencode", "-s", sessionId]);
  board.bindRun(card, runId, binding, { reopened: true });
  assert.equal(card.status, "done");
  assert.equal(card.runId, runId);
  assert.equal(card.archived, false);
  assert.deepEqual(board.visibleBoardCards(state.cards, false).map((item) => item.id), [card.id]);
});

test("reopens a legacy card's original session in its existing worktree without a kickoff", async () => {
  const { state, card, board, launch, calls, cx } = await setup();
  const runId = card.runId;
  const binding = await launch.reopenCardSession(state.id, card, cx);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.at(-1), `/api/session/${sessionId}`);
  assert.equal(calls[1].command, "tab.new");
  assert.deepEqual(calls[1].args.argv, ["opencode", "-s", sessionId]);
  assert.equal(calls[1].args.folder, "/worktree");
  assert.ok(!("task" in calls[1].args));
  board.bindRun(card, runId, binding, { reopened: true });
  assert.equal(card.runId, runId);
  assert.equal(card.sessionId, sessionId);
  assert.equal(card.terminal, "t3");
});

test("does not create a replacement when the original OpenCode session is missing", async () => {
  const { state, card, board, launch, calls, cx } = await setup({ missing: true });
  board.moveCard(card, { status: "done" });
  board.archiveCard(card);
  await assert.rejects(launch.reopenCardSession(state.id, card, cx), /original OpenCode session was not found/);
  assert.equal(calls.length, 1);
  assert.equal(card.archived, true);
});

test("uses the already open terminal rather than opening a duplicate", async () => {
  const { state, card, launch, calls, cx } = await setup({ alreadyOpen: true });
  const binding = await launch.reopenCardSession(state.id, card, cx);
  assert.equal(binding.terminal, "t2");
  assert.equal(calls.length, 0);
});

test("closing a card pane uses its live terminal instead of a stale saved pane ID", async () => {
  const { card, board } = await setup();
  card.paneId = "old-pane";
  const closed = [];

  const didClose = board.closeCardPane(card, [
    { pane: "old-pane", terminal: "other-terminal" },
    { pane: "current-pane", terminal: card.terminal },
  ], (pane) => closed.push(pane));

  assert.equal(didClose, true);
  assert.deepEqual(closed, ["current-pane"]);
});

test("closing a card pane does nothing when its terminal is not open", async () => {
  const { card, board } = await setup();
  card.paneId = "stale-pane";
  const closed = [];

  const didClose = board.closeCardPane(card, [
    { pane: "stale-pane", terminal: "other-terminal" },
  ], (pane) => closed.push(pane));

  assert.equal(didClose, false);
  assert.deepEqual(closed, []);
});

test("closing a legacy card pane falls back to its saved pane ID", async () => {
  const { card, board } = await setup();
  card.terminal = "";
  card.paneId = "legacy-pane";
  const closed = [];

  const didClose = board.closeCardPane(card, [{ pane: "legacy-pane", terminal: "t-old" }],
    (pane) => closed.push(pane));

  assert.equal(didClose, true);
  assert.deepEqual(closed, ["legacy-pane"]);
});

test("starting an Auto-model OpenCode task saves the ID even before the terminal reports", async () => {
  const { state, card, launch, calls, cx } = await setup();
  card.launchMode = "tab";
  card.folder = "/project";
  const binding = await launch.startCardSession(state.id, card, cx);
  assert.equal(binding.sessionId, sessionId);
  assert.equal(calls[0].args[4], "post");
  assert.ok(!("model" in JSON.parse(calls[0].args.at(-1))));
  assert.deepEqual(calls[1].args.argv.slice(0, 4), ["opencode", "-s", sessionId, "--prompt"]);
});

test("archived cards can be searched when included on the board", async () => {
  const { board } = await setup();
  const active = { id: "active", title: "Current migration", archived: false };
  const archived = { id: "archived", title: "Legacy migration", archived: true };

  assert.deepEqual(board.visibleBoardCards([active, archived], false).map((card) => card.id), ["active"]);
  assert.deepEqual(
    board.visibleBoardCards([active, archived], true)
      .filter((card) => board.matchesBoardSearch(card, "legacy"))
      .map((card) => card.id),
    ["archived"],
  );
});

test("an agent goal signal moves the card to Done and later work moves it back", async () => {
  const { state, card, terminal, board } = await setup();
  const live = (status, goal) => [{ ...terminal, state: "live", status,
    labels: { ...terminal.labels, ...(goal ? { "herdr-plus-kanban.goal": goal } : {}) } }];
  board.observeTerminals(state, live("idle"), [], []);
  assert.equal(card.status, "running");
  board.observeTerminals(state, live("working", "100"), [], []);
  assert.equal(card.status, "done");
  board.observeTerminals(state, live("working", "100"), [], []);
  assert.equal(card.status, "done");
  board.observeTerminals(state, live("idle", "100"), [], []);
  assert.equal(card.status, "done");
  board.observeTerminals(state, live("working", "100"), [], []);
  assert.equal(card.status, "running");
  board.observeTerminals(state, live("idle", "100"), [], []);
  assert.equal(card.status, "running");
  board.observeTerminals(state, live("idle", "200"), [], []);
  assert.equal(card.status, "done");
});

test("an agent summary label is shown on the card, kept after cloning and searchable", async () => {
  const { state, card, terminal, board } = await setup();
  const live = (summary) => [{ ...terminal, state: "live", status: "idle",
    labels: { ...terminal.labels, "herdr-plus-kanban.goal": "1", "herdr-plus-kanban.summary": summary } }];
  board.observeTerminals(state, live("  Listed   the home folders. "), [], []);
  assert.equal(card.status, "done");
  assert.equal(card.summary, "Listed the home folders.");
  assert.equal(card.history.filter((h) => h.message === "Agent summary: Listed the home folders.").length, 1);
  const next = board.cloneBoard(state);
  board.observeTerminals(next, live("Listed the home folders."), [], []);
  assert.equal(next.cards[0].summary, "Listed the home folders.");
  assert.equal(next.cards[0].history.filter((h) => h.message.startsWith("Agent summary")).length, 1);
  assert.ok(board.matchesBoardSearch(card, "home folders"));
  board.observeTerminals(state, live("x".repeat(400)), [], []);
  assert.equal(card.summary.length, 280);
});

test("finishing a turn without a goal signal does not move the card to Done", async () => {
  const { state, card, terminal, board } = await setup();
  for (const status of ["working", "done", "idle"]) board.observeTerminals(state, [{ ...terminal, state: "live", status }], [], []);
  assert.equal(card.status, "running");
});

test("a goal signal does not override a user-blocked card", async () => {
  const { state, card, terminal, board } = await setup();
  board.moveCard(card, { status: "blocked", blockReason: "Waiting" });
  board.observeTerminals(state, [{ ...terminal, state: "live", status: "idle", labels: { ...terminal.labels, "herdr-plus-kanban.goal": "1" } }], [], []);
  assert.equal(card.status, "blocked");
});

test("the handled goal stamp survives cloning so a stale label cannot re-complete the card", async () => {
  const { state, card, terminal, board } = await setup();
  const live = (status) => [{ ...terminal, state: "live", status, labels: { ...terminal.labels, "herdr-plus-kanban.goal": "1" } }];
  board.observeTerminals(state, live("working"), [], []);
  assert.equal(card.status, "done");
  let next = board.cloneBoard(state);
  board.observeTerminals(next, live("idle"), [], []);
  board.observeTerminals(next, live("working"), [], []);
  assert.equal(next.cards[0].status, "running");
  next = board.cloneBoard(next);
  board.observeTerminals(next, live("working"), [], []);
  assert.equal(next.cards[0].status, "running");
});
