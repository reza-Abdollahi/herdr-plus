import { agents, appHome, checking, exec, panes, readTextFile, setShared, shared, terminals, writeTextFile } from "herdr";
import { savedSessionId } from "./launch.js";

export const STATUSES = ["backlog", "ready", "running", "blocked", "done"];

export const STATUS_LABELS = {
  backlog: "Backlog",
  ready: "Ready",
  running: "In progress",
  blocked: "Blocked",
  done: "Done",
};

export const SESSION_PROFILES = ["interactive-assisted", "autopilot-allow-all"];

export const SESSION_PROFILE_LABELS = {
  "interactive-assisted": "Interactive - Assisted approvals",
  "autopilot-allow-all": "Autopilot - Allow All permissions",
};

export const LAUNCH_MODES = ["tab", "worktree"];
export const BOARD_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export class BoardError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(message, code = "invalid_input") {
  throw new BoardError(code, message);
}

export function randomId() {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const hex = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${((8 + Math.floor(Math.random() * 4)).toString(16))}${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export function checkBoardId(id) {
  if (typeof id !== "string" || !BOARD_ID_PATTERN.test(id)) fail("Invalid board ID.");
  return id;
}

export function text(value, label, max = 10000, required = false) {
  if (typeof value !== "string" || value.length > max || (required && !value.trim())) {
    fail(`${label} must be ${required ? "a non-empty " : "a "}string of at most ${max} characters.`);
  }
  return value.trim();
}

export function checkSessionProfile(value) {
  if (!SESSION_PROFILES.includes(value)) {
    fail("Choose Interactive - Assisted approvals or Autopilot - Allow All permissions.");
  }
  return value;
}

export function checkLaunchMode(value) {
  if (!LAUNCH_MODES.includes(value)) {
    fail("Launch mode must be tab or worktree.");
  }
  return value;
}

export function boardDir() {
  return `${appHome()}/data/herdr-plus-kanban`;
}

export function boardPath(boardId = "personal") {
  return `${boardDir()}/${checkBoardId(boardId)}.json`;
}

export function boardSharedKey(boardId = "personal") {
  return `herdr-plus-kanban.board.${checkBoardId(boardId)}`;
}

export function emptyBoard(boardId = "personal") {
  return {
    version: 1,
    id: checkBoardId(boardId),
    title: "Agent board",
    revision: 0,
    cards: [],
  };
}

export function visibleBoardCards(cards, showArchived = false) {
  return (Array.isArray(cards) ? cards : []).filter((card) => showArchived || !card?.archived);
}

export function matchesBoardSearch(card, query, spaceName = "") {
  const q = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!q) return true;
  const haystack = [card?.title, card?.description, card?.blockReason, card?.agentName, card?.agentKey, spaceName, card?.folder, card?.liveTitle, card?.summary]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

function cleanSummary(value) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  if (text === "<summary>") return "";
  return text.length > 280 ? `${text.slice(0, 279)}…` : text;
}

function normalizeCard(raw) {
  const now = new Date().toISOString();
  const status = STATUSES.includes(raw?.status) ? raw.status : "backlog";
  const sessionProfile = SESSION_PROFILES.includes(raw?.sessionProfile) ? raw.sessionProfile : "interactive-assisted";
  const launchMode = LAUNCH_MODES.includes(raw?.launchMode) ? raw.launchMode : "tab";
  return {
    id: typeof raw?.id === "string" && raw.id ? raw.id : randomId(),
    title: typeof raw?.title === "string" ? raw.title : "Untitled task",
    description: typeof raw?.description === "string" ? raw.description : "",
    agentKey: typeof raw?.agentKey === "string" ? raw.agentKey : "",
    agentName: typeof raw?.agentName === "string" ? raw.agentName : "",
    agentArgv: Array.isArray(raw?.agentArgv) ? raw.agentArgv.filter((x) => typeof x === "string") : [],
    model: typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : "auto",
    spaceId: typeof raw?.spaceId === "string" ? raw.spaceId : "",
    folder: typeof raw?.folder === "string" ? raw.folder : "",
    machine: typeof raw?.machine === "string" && raw.machine ? raw.machine : null,
    launchMode,
    worktreeBranch: typeof raw?.worktreeBranch === "string" ? raw.worktreeBranch : "",
    sessionProfile,
    status,
    blockReason: typeof raw?.blockReason === "string" ? raw.blockReason : "",
    blockSource: ["", "user", "session"].includes(raw?.blockSource) ? raw.blockSource : "",
    runId: typeof raw?.runId === "string" ? raw.runId : "",
    terminal: typeof raw?.terminal === "string" ? raw.terminal : "",
    paneId: typeof raw?.paneId === "string" ? raw.paneId : "",
    tabId: typeof raw?.tabId === "string" ? raw.tabId : "",
    activity: ["", "starting", "working", "blocked", "done", "idle", "exited", "closed"].includes(raw?.activity) ? raw.activity : "",
    sessionId: typeof raw?.sessionId === "string" ? raw.sessionId : "",
    sessionFolder: typeof raw?.sessionFolder === "string" ? raw.sessionFolder : "",
    liveTitle: typeof raw?.liveTitle === "string" ? raw.liveTitle : "",
    archived: Boolean(raw?.archived),
    createdAt: typeof raw?.createdAt === "string" ? raw.createdAt : now,
    updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : now,
    startedAt: typeof raw?.startedAt === "string" ? raw.startedAt : "",
    lastObservedAt: typeof raw?.lastObservedAt === "string" ? raw.lastObservedAt : "",
    monitorError: typeof raw?.monitorError === "string" ? raw.monitorError : "",
    goalStamp: typeof raw?.goalStamp === "string" ? raw.goalStamp : "",
    summary: cleanSummary(raw?.summary),
    history: Array.isArray(raw?.history)
      ? raw.history.filter((h) => h && typeof h.at === "string" && typeof h.message === "string").slice(-40)
      : [],
  };
}

export function cloneBoard(board) {
  return JSON.parse(JSON.stringify(board));
}

export async function loadBoard(boardId = "personal") {
  const id = checkBoardId(boardId);
  const path = boardPath(id);
  const raw = await readTextFile(path);
  if (raw === null) {
    const cached = shared(boardSharedKey(id));
    const board = cached && cached.version === 1 && Array.isArray(cached.cards)
      ? { ...cached, id, cards: cached.cards.map(normalizeCard) }
      : emptyBoard(id);
    setShared(boardSharedKey(id), board);
    return board;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    fail("The saved board file is not valid JSON.", "invalid_store");
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cards)) {
    fail("The saved board has an unsupported format.", "invalid_store");
  }
  const board = {
    version: 1,
    id,
    title: typeof parsed.title === "string" && parsed.title ? parsed.title : "Agent board",
    revision: Number.isInteger(parsed.revision) ? parsed.revision : 0,
    cards: parsed.cards.map(normalizeCard),
  };
  setShared(boardSharedKey(id), board);
  return board;
}

export async function saveBoard(board) {
  const id = checkBoardId(board?.id ?? "personal");
  const next = cloneBoard(board);
  next.id = id;
  next.version = 1;
  next.revision = (Number.isInteger(next.revision) ? next.revision : 0) + 1;

  if (checking()) {
    setShared(boardSharedKey(id), next);
    return next;
  }

  await exec("mkdir", ["-p", boardDir()]);
  const path = boardPath(id);
  const nextJson = `${JSON.stringify(next, null, 2)}\n`;
  let expected = await readTextFile(path);
  try {
    await writeTextFile(path, nextJson, expected);
  } catch {
    expected = await readTextFile(path);
    await writeTextFile(path, nextJson, expected);
  }
  setShared(boardSharedKey(id), next);
  return next;
}

function touch(card, message) {
  card.updatedAt = new Date().toISOString();
  card.history.push({ at: card.updatedAt, message });
  if (card.history.length > 40) {
    card.history = card.history.slice(-40);
  }
}

export function findCard(board, id) {
  const card = board.cards.find((item) => item.id === id);
  if (!card) fail("The card does not exist.", "card_not_found");
  return card;
}

export function createCard(board, input) {
  const now = new Date().toISOString();
  const initialStatus = input.status === "ready" ? "ready" : "backlog";
  const agentArgv = Array.isArray(input.agentArgv) ? input.agentArgv.filter((x) => typeof x === "string") : [];
  const card = {
    id: randomId(),
    title: text(input.title, "Title", 200, true),
    description: text(input.description ?? "", "Task details", 10000, false),
    agentKey: text(input.agentKey ?? "", "Agent", 200, false),
    agentName: text(input.agentName ?? "", "Agent name", 200, false),
    agentArgv,
    model: text(input.model || "auto", "Model", 200, true),
    spaceId: text(input.spaceId ?? "", "Space", 200, false),
    folder: text(input.folder ?? "", "Folder", 2000, false),
    machine: typeof input.machine === "string" && input.machine.trim() ? input.machine.trim() : null,
    launchMode: checkLaunchMode(input.launchMode ?? "tab"),
    worktreeBranch: text(input.worktreeBranch ?? "", "Branch", 200, false),
    sessionProfile: checkSessionProfile(input.sessionProfile ?? "interactive-assisted"),
    status: initialStatus,
    blockReason: "",
    blockSource: "",
    runId: "",
    terminal: "",
    paneId: "",
    tabId: "",
    activity: "",
    liveTitle: "",
    archived: false,
    createdAt: now,
    updatedAt: now,
    startedAt: "",
    lastObservedAt: "",
    monitorError: "",
    history: [],
  };
  touch(card, "Card created.");
  board.cards.push(card);
  return card;
}

export function editCard(card, input) {
  if (card.runId) {
    fail("Use the agent terminal to change the scope of work already started.", "task_active");
  }
  card.title = text(input.title, "Title", 200, true);
  card.description = text(input.description ?? "", "Task details", 10000, false);
  if (input.agentKey !== undefined) card.agentKey = text(input.agentKey ?? "", "Agent", 200, false);
  if (input.agentName !== undefined) card.agentName = text(input.agentName ?? "", "Agent name", 200, false);
  if (input.agentArgv !== undefined) {
    card.agentArgv = Array.isArray(input.agentArgv) ? input.agentArgv.filter((x) => typeof x === "string") : [];
  }
  if (input.model !== undefined) card.model = text(input.model || "auto", "Model", 200, true);
  if (input.spaceId !== undefined) card.spaceId = text(input.spaceId ?? "", "Space", 200, false);
  if (input.folder !== undefined) card.folder = text(input.folder ?? "", "Folder", 2000, false);
  if (input.machine !== undefined) {
    card.machine = typeof input.machine === "string" && input.machine.trim() ? input.machine.trim() : null;
  }
  if (input.launchMode !== undefined) card.launchMode = checkLaunchMode(input.launchMode);
  if (input.worktreeBranch !== undefined) card.worktreeBranch = text(input.worktreeBranch ?? "", "Branch", 200, false);
  if (input.sessionProfile !== undefined) card.sessionProfile = checkSessionProfile(input.sessionProfile);
  touch(card, "Task details updated.");
  return card;
}

export function assignCard(card, input) {
  if (card.runId) {
    fail("This task already has an agent session. Create a new card to change its assignment.", "task_started");
  }
  card.agentKey = text(input.agentKey ?? "", "Agent", 200, false);
  card.agentName = text(input.agentName ?? "", "Agent name", 200, false);
  card.agentArgv = Array.isArray(input.agentArgv) ? input.agentArgv.filter((x) => typeof x === "string") : [];
  if (input.model !== undefined) card.model = text(input.model || "auto", "Model", 200, true);
  if (input.spaceId !== undefined) card.spaceId = text(input.spaceId ?? "", "Space", 200, false);
  if (input.folder !== undefined) card.folder = text(input.folder ?? "", "Folder", 2000, false);
  if (input.machine !== undefined) {
    card.machine = typeof input.machine === "string" && input.machine.trim() ? input.machine.trim() : null;
  }
  touch(card, "Assignment updated.");
  return card;
}

export function moveCard(card, input) {
  if (!STATUSES.includes(input?.status)) fail("Unknown card status.");
  if (card.activity === "starting") fail("Wait until the agent session has been created.", "task_starting");
  const reason = input.status === "blocked" ? text(input.blockReason, "Blocked reason", 2000, true) : "";
  card.status = input.status;
  card.blockReason = reason;
  card.blockSource = reason ? "user" : "";
  touch(card, `Moved to ${STATUS_LABELS[input.status]}${reason ? `: ${reason}` : "."}`);
  return card;
}

export function archiveCard(card) {
  if (card.runId && card.status !== "done" && !["exited", "closed"].includes(card.activity)) {
    fail("Only unstarted, closed, exited, or completed tasks can be archived.", "cannot_archive");
  }
  card.archived = true;
  touch(card, "Card archived.");
  return card;
}

export function unarchiveCard(card) {
  if (!card.archived) return card;
  card.archived = false;
  touch(card, "Card unarchived.");
  return card;
}

export function closeCardPane(card, paneList, closePane) {
  if (!card || !Array.isArray(paneList) || typeof closePane !== "function") return false;

  let pane = null;
  if (card.terminal) {
    pane = paneList.find((item) => item?.terminal === card.terminal && item.pane) ?? null;
    // A saved pane ID can be stale; never use it to close a pane for another terminal.
    if (!pane) return false;
  } else if (card.paneId) {
    pane = paneList.find((item) => item?.pane === card.paneId) ?? null;
  }

  if (!pane) return false;
  closePane(pane.pane);
  return true;
}

export function reserveRun(card) {
  const canRetry = !card.runId && card.activity === "exited" && card.status !== "done";
  if (card.archived || card.runId || (!["backlog", "ready"].includes(card.status) && !canRetry)) {
    fail("Start only works before a session exists. Reopen an existing session instead.", "cannot_start");
  }
  if (!card.agentKey || !Array.isArray(card.agentArgv) || card.agentArgv.length === 0) {
    fail("Assign an installed agent before starting the task.");
  }
  card.sessionProfile = checkSessionProfile(card.sessionProfile ?? "interactive-assisted");
  card.launchMode = checkLaunchMode(card.launchMode ?? "tab");
  card.runId = randomId();
  card.terminal = "";
  card.paneId = "";
  card.tabId = "";
  card.sessionId = "";
  card.sessionFolder = "";
  card.status = "running";
  card.activity = "starting";
  card.startedAt = new Date().toISOString();
  card.blockReason = "";
  card.blockSource = "";
  card.monitorError = "";
  card.summary = "";
  touch(card, canRetry ? "Retrying agent session..." : "Starting agent session...");
  return card;
}

export function bindRun(card, runId, binding, { reopened = false } = {}) {
  if (card.runId !== runId) fail("This run is no longer current.", "stale_run");
  card.terminal = text(binding.terminal, "Terminal", 200, true);
  card.paneId = text(binding.paneId ?? "", "Pane ID", 200, false);
  card.tabId = text(binding.tabId ?? "", "Tab ID", 200, false);
  if (binding.spaceId !== undefined) card.spaceId = text(binding.spaceId ?? "", "Space ID", 200, false);
  if (binding.machine !== undefined) card.machine = binding.machine;
  if (binding.sessionId) card.sessionId = binding.sessionId;
  if (binding.sessionFolder) card.sessionFolder = binding.sessionFolder;
  card.activity = "starting";
  card.startedAt = new Date().toISOString();
  card.lastObservedAt = new Date().toISOString();
  card.monitorError = "";
  if (reopened && card.status === "blocked" && card.blockSource === "session") {
    card.status = "running";
    card.blockReason = "";
    card.blockSource = "";
  }
  if (reopened) unarchiveCard(card);
  touch(card, `Agent session ${reopened ? "reopened" : "started"} (${card.terminal}).`);
  return card;
}

export function failRun(card, runId, message, keepRunId = false) {
  if (card.runId !== runId) return card;
  if (card.status === "done") return card;
  card.status = "blocked";
  card.blockReason = message;
  card.blockSource = "session";
  card.activity = "exited";
  card.monitorError = message;
  if (!keepRunId) card.runId = "";
  touch(card, message);
  return card;
}

export function observeTerminals(board, termList = terminals(), paneList = panes(), agentList = agents()) {
  let changed = false;
  const now = new Date().toISOString();
  const termByAddr = new Map();
  const termByCard = new Map();
  for (const t of termList ?? []) {
    if (t?.address) termByAddr.set(t.address, t);
    const labels = t?.labels;
    if (t?.state === "live" && labels?.["herdr-plus-kanban.board"] === board.id && labels["herdr-plus-kanban.card"] && labels["herdr-plus-kanban.run"]) {
      termByCard.set(`${labels["herdr-plus-kanban.card"]}:${labels["herdr-plus-kanban.run"]}`, t);
    }
  }
  const paneByTerm = new Map();
  const paneById = new Map();
  for (const p of paneList ?? []) {
    if (p?.terminal) paneByTerm.set(p.terminal, p);
    if (p?.pane) paneById.set(p.pane, p);
  }
  const agentByAddr = new Map();
  for (const a of agentList ?? []) {
    if (a?.address) agentByAddr.set(a.address, a);
  }

  for (const card of board.cards) {
    if (!card.runId || card.archived) continue;
    // Completing a task freezes its column, not the link to its agent session.
    const completed = card.status === "done";

    if (!card.terminal) continue; // Wait for dispatch to bind the new tab.
    const term = termByAddr.get(card.terminal) || termByCard.get(`${card.id}:${card.runId}`) || null;
    if (term && term.address && card.terminal !== term.address) {
      card.terminal = term.address;
      changed = true;
    }

    const pane = (card.terminal && paneByTerm.get(card.terminal)) || (card.paneId && paneById.get(card.paneId)) || null;
    const agent = (card.terminal && agentByAddr.get(card.terminal)) || null;

    const sessionId = savedSessionId(card.agentKey, term);
    if (!card.sessionId && sessionId) {
      card.sessionId = sessionId;
      card.sessionFolder ||= term.cwd || pane?.cwd || "";
      changed = true;
    }

    if (pane) {
      if (pane.pane && card.paneId !== pane.pane) {
        card.paneId = pane.pane;
        changed = true;
      }
      if (pane.tab && card.tabId !== pane.tab) {
        card.tabId = pane.tab;
        changed = true;
      }
    }

    const title = (agent?.title || pane?.title || term?.title || "").trim();
    if (title && card.liveTitle !== title) {
      card.liveTitle = title;
      changed = true;
    }

    const sinceStartMs = Date.now() - (Date.parse(card.startedAt || card.updatedAt) || 0);
    const inStartupGrace = sinceStartMs < 8000;

    if (!term || (term.state && term.state !== "live")) {
      if (inStartupGrace && !(term?.state === "finished" && term.reason === "killed" && !pane)) continue;
      if (!pane && (!term || term.reason === "killed" || term.exit_code === 0)) {
        if (card.activity !== "closed") {
          card.activity = "closed";
          card.lastObservedAt = now;
          if (card.status === "blocked" && card.blockSource === "session" && card.blockReason === "The agent terminal exited before the task was marked Done.") {
            card.status = "running";
            card.blockReason = "";
            card.blockSource = "";
          }
          touch(card, completed ? "Agent tab closed. Reopen the session to review it." : "Agent tab closed. Reopen the session to continue.");
          changed = true;
        }
      } else {
        if (card.activity !== "exited") {
          card.activity = "exited";
          card.lastObservedAt = now;
          changed = true;
        }
        if (card.status === "running" && card.blockSource !== "user") {
          card.status = "blocked";
          card.blockSource = "session";
          card.blockReason = "The agent terminal exited before the task was marked Done.";
          touch(card, card.blockReason);
          changed = true;
        }
      }
      continue;
    }

    if (!inStartupGrace && pane?.program?.shell && !agent && term?.foreground?.argv?.length === 2 && term?.foreground?.argv?.[1] === "-li") {
      if (card.activity !== "exited") {
        card.activity = "exited";
        card.lastObservedAt = now;
        changed = true;
      }
      if (card.status === "running" && card.blockSource !== "user") {
        card.status = "blocked";
        card.blockSource = "session";
        card.blockReason = "The agent process exited before the task was marked Done.";
        touch(card, card.blockReason);
        changed = true;
      }
      continue;
    }

    const summary = cleanSummary(term.labels?.["herdr-plus-kanban.summary"]);
    if (summary && summary !== card.summary) {
      card.summary = summary;
      touch(card, `Agent summary: ${summary}`);
      changed = true;
    }

    const goal = term.labels?.["herdr-plus-kanban.goal"];
    let justCompleted = false;
    if (goal && goal !== card.goalStamp) {
      card.goalStamp = goal;
      changed = true;
      if (["running", "blocked"].includes(card.status) && card.blockSource !== "user") {
        card.status = "done";
        card.blockReason = "";
        card.blockSource = "";
        touch(card, "Agent reported the goal reached. Moved to Done.");
        justCompleted = true;
      }
    }

    const termStatus = typeof term.status === "string" ? term.status : (term.status?.status ?? term.status?.state);
    const rawStatus = agent?.status ?? pane?.status ?? termStatus ?? "";
    const ageMs = Date.now() - (Date.parse(card.updatedAt) || 0);
    const startingGrace = card.activity === "starting" && ageMs < 5000;

    if (rawStatus === "working") {
      if (card.activity !== "working") {
        if (card.status === "done" && !justCompleted && ["idle", "done"].includes(card.activity)) {
          card.status = "running";
          card.blockReason = "";
          card.blockSource = "";
          touch(card, "Agent resumed work. Moved back to In progress.");
        }
        card.activity = "working";
        card.lastObservedAt = now;
        changed = true;
      }
      if (card.status === "blocked" && card.blockSource === "session") {
        card.status = "running";
        card.blockReason = "";
        card.blockSource = "";
        touch(card, "Agent resumed work.");
        changed = true;
      }
    } else if (rawStatus === "blocked" || rawStatus === "error") {
      if (card.activity !== "blocked") {
        card.activity = "blocked";
        card.lastObservedAt = now;
        changed = true;
      }
      if (!completed && card.blockSource !== "user") {
        const msg = "The agent needs your input or approval. Open its terminal.";
        if (card.status !== "blocked" || card.blockReason !== msg || card.blockSource !== "session") {
          card.status = "blocked";
          card.blockSource = "session";
          card.blockReason = msg;
          touch(card, msg);
          changed = true;
        }
      }
    } else if (rawStatus === "done" || rawStatus === "idle") {
      if (startingGrace && rawStatus === "idle") continue;
      const prevActivity = card.activity;
      if (card.activity !== rawStatus) {
        card.activity = rawStatus;
        card.lastObservedAt = now;
        if (prevActivity === "working") {
          touch(card, rawStatus === "done" ? "Agent finished its turn." : "Agent is idle.");
        }
        changed = true;
      }
      if (card.status === "blocked" && card.blockSource === "session") {
        card.status = "running";
        card.blockReason = "";
        card.blockSource = "";
        touch(card, rawStatus === "done" ? "Agent finished its turn." : "Agent is idle.");
        changed = true;
      }
    } else if (card.activity === "starting" && !startingGrace) {
      card.activity = "idle";
      card.lastObservedAt = now;
      changed = true;
    }
  }

  return changed;
}
