// Agent Session Commands mod (`herdr-plus-commands`):
// - mode "sidebar" (default in herdr-plus panel-body): lists all shell commands
//   run by the active tab's agent session(s) and sub-agents in chronological
//   order, along with output previews and exit status.
// - mode "layout-detail" (full-height layout block) or "detail" (tab pane): full
//   command, metadata (session, cwd, timing, pid/shell, model, call id, paths),
//   and full selectable/copyable output.
// - mode "keys": keymap reference dialog opened via `?`.

import { View, div, svg } from "gpui-kit";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import { v_flex, h_flex, Editor, EditorState, InputState } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  layout,
  nextCommand,
  openOverlay,
  panes,
  props,
  readTextFile,
  run,
  setShared,
  settings,
  shared,
  spaces,
  terminals,
  theme,
  writeTextFile,
} from "herdr";
import {
  CommandList,
  costSummary,
  displayPath,
  isDark,
  latestCommandRow,
  sameCommand,
  sameShown,
  statusMeta,
} from "./model.js";
import { Scroller } from "./_kit/scroller.js";
import {
  CMD_ROW,
  actionPill,
  commandsHeader,
  detailHeader,
  footer,
  keycap,
  metadataStrip,
  PROMPT_DIVIDER_H,
  renderCommandRow,
  searchBar,
  sectionHeader,
  statsSummary,
} from "./chrome.js";

const VIEWS_KEY = "herdr-plus-commands.views";
const ASK_KEY = "herdr-plus-commands.ask";
const ANSWER_KEY = "herdr-plus-commands.answer";
const WRAP_OFF_KEY = "herdr-plus-commands.wrapOff";
const REVERSE_KEY = "herdr-plus-commands.reverse";
const KEYS_OVERLAY_KEY = "herdr-plus-commands.keys";
const PANE_WIDTH_KEY = "herdr-plus-commands.paneWidth";
const DETAIL_REDRAW_KEY = "herdr-plus-commands.detail-redraw";
const DETAIL_TAB_KEY = "herdr-plus-commands.detail-tab";
const DETAIL_SLOT_ID = "session-command-detail";
const FOCUS_OWNER_KEY = "herdr-plus-commands.focus-owner";
const NON_RIGHT_EDGE_TTL_MS = 30000;
const EXPLANATIONS_KEY = "herdr-plus-commands.explanations";
const EXPLANATION_JOBS_KEY = "herdr-plus-commands.explanation-jobs";
const GOALS_OFF_KEY = "herdr-plus-commands.goalsOff";
const GOALS_KEY = "herdr-plus-commands.goals";
const COST_KEY = "herdr-plus-commands.cost";

const EXEC_TIMEOUT_MS = 45000;
const ASK_TTL_MS = 10000;
const EXPLAIN_EXEC_TIMEOUT_MS = 180000;
const EXPLAIN_STALE_MS = EXPLAIN_EXEC_TIMEOUT_MS + 60000;
const MAX_EXPLANATIONS_PER_TAB = 100;
const GOALS_BATCH_SIZE = 20;
const GOALS_WINDOW = 300;
const MAX_GOALS_PER_TAB = 600;
const GOALS_RETRY_COOLDOWN_MS = 2 * 60 * 1000;
const GOALS_MAX_ATTEMPTS = 3;

const liveTabs = () => new Set(spaces().flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
const onlyLive = (all, live) => Object.fromEntries(Object.entries(all ?? {}).filter(([k]) => live.has(k)));
const goalsModeOn = () => !shared(GOALS_OFF_KEY);

const finiteOr0 = (n) => (Number.isFinite(n) && n >= 0 ? n : 0);

const emptyBucket = () => ({ goals: { calls: 0, cost: 0 }, explain: { calls: 0, cost: 0 } });

function costBuckets(saved) {
  return {
    goals: { calls: finiteOr0(saved?.goals?.calls), cost: finiteOr0(saved?.goals?.cost) },
    explain: { calls: finiteOr0(saved?.explain?.calls), cost: finiteOr0(saved?.explain?.cost) },
  };
}

function costStore() {
  const saved = shared(COST_KEY);
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return { since: null, ...emptyBucket(), tabs: {} };
  const tabs = {};
  for (const [id, entry] of Object.entries(saved.tabs && typeof saved.tabs === "object" ? saved.tabs : {})) {
    tabs[id] = costBuckets(entry);
  }
  return { since: saved.since ?? null, ...costBuckets(saved), tabs };
}

function recordCost(kind, cost, tab = null) {
  if (kind !== "goals" && kind !== "explain") return;
  const cur = costStore();
  const add = Number.isFinite(cost) && cost >= 0 ? cost : 0;
  const bump = (buckets) => ({
    goals: buckets.goals,
    explain: buckets.explain,
    [kind]: { calls: buckets[kind].calls + 1, cost: buckets[kind].cost + add },
  });
  const tabs = tab ? onlyLive(cur.tabs, liveTabs()) : cur.tabs;
  if (tab && liveTabs().has(tab)) tabs[tab] = bump(tabs[tab] ?? emptyBucket());
  setShared(COST_KEY, { since: cur.since ?? Date.now(), ...bump(cur), tabs });
}

function goalsIn(tab) {
  return tab ? ((shared(GOALS_KEY) ?? {})[tab] ?? {}) : {};
}

function goalFor(tab, commandId, now = Date.now()) {
  const saved = goalsIn(tab)[commandId] ?? null;
  if (saved?.state === "loading" && now - (saved.at ?? 0) > EXPLAIN_STALE_MS) {
    return { state: "error", attempts: (saved.attempts ?? 0) + 1, at: saved.at };
  }
  return saved;
}

function goalSearchMap(tab) {
  const map = {};
  for (const [id, entry] of Object.entries(goalsIn(tab))) {
    if (entry?.state === "ready" && entry.text) map[id] = entry.text;
  }
  return map;
}

function setGoals(tab, entriesById, at = Date.now()) {
  if (!tab || !entriesById) return;
  const live = liveTabs();
  if (!live.has(tab)) return;
  const all = onlyLive(shared(GOALS_KEY), live);
  const merged = { ...(all[tab] ?? {}) };
  for (const [id, entry] of Object.entries(entriesById)) {
    merged[id] = { ...entry, at: entry.at ?? at };
  }
  const recent = Object.entries(merged)
    .sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
    .slice(0, MAX_GOALS_PER_TAB);
  setShared(GOALS_KEY, { ...all, [tab]: Object.fromEntries(recent) });
}

function pendingGoalCommands(tab, commands, now = Date.now()) {
  if (!tab || !Array.isArray(commands) || commands.length === 0) return [];
  const windowCmds = commands.slice(-GOALS_WINDOW);
  const batch = [];
  for (let i = windowCmds.length - 1; i >= 0; i--) {
    const cmd = windowCmds[i];
    if (!cmd?.id || !String(cmd.command ?? "").trim()) continue;
    const saved = goalsIn(tab)[cmd.id] ?? null;
    if (!saved) {
      batch.push(cmd);
    } else if (saved.state === "loading") {
      if (now - (saved.at ?? 0) > EXPLAIN_STALE_MS) {
        const attempts = (saved.attempts ?? 0) + 1;
        if (attempts < GOALS_MAX_ATTEMPTS && now - (saved.at ?? 0) >= GOALS_RETRY_COOLDOWN_MS) {
          batch.push(cmd);
        }
      }
    } else if (saved.state === "error") {
      const attempts = saved.attempts ?? 1;
      if (attempts < GOALS_MAX_ATTEMPTS && now - (saved.at ?? 0) >= GOALS_RETRY_COOLDOWN_MS) {
        batch.push(cmd);
      }
    }
    if (batch.length >= GOALS_BATCH_SIZE) break;
  }
  return batch;
}

function hasOutstandingGoalsJob(tab, now = Date.now()) {
  return Object.values(explanationJobs()).some((job) =>
    job?.kind === "goals" &&
    job.tab === tab &&
    (job.state === "queued" || (job.state === "running" && now - (job.startedAt ?? job.at ?? 0) <= EXPLAIN_STALE_MS)),
  );
}

function explanationIn(tab, commandId) {
  const saved = (shared(EXPLANATIONS_KEY) ?? {})[tab]?.[commandId] ?? null;
  if (saved?.state === "loading" && Date.now() - (saved.at ?? 0) > EXPLAIN_STALE_MS) {
    return { state: "error", error: "The archived explanation did not finish. Click Explain to retry.", at: saved.at };
  }
  return saved;
}

function setExplanation(tab, commandId, entry) {
  if (!tab || !commandId) return;
  const live = liveTabs();
  if (!live.has(tab)) return;
  const all = onlyLive(shared(EXPLANATIONS_KEY), live);
  const byCommand = { ...(all[tab] ?? {}), [commandId]: { ...entry, at: Date.now() } };
  const recent = Object.entries(byCommand)
    .sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
    .slice(0, MAX_EXPLANATIONS_PER_TAB);
  setShared(EXPLANATIONS_KEY, { ...all, [tab]: Object.fromEntries(recent) });
}

function explanationJobs() {
  const jobs = shared(EXPLANATION_JOBS_KEY);
  return jobs && typeof jobs === "object" && !Array.isArray(jobs) ? jobs : {};
}

function enqueueExplanation(job) {
  setShared(EXPLANATION_JOBS_KEY, { ...explanationJobs(), [job.id]: job });
}

function removeExplanationJob(id) {
  const jobs = { ...explanationJobs() };
  if (!jobs[id]) return;
  delete jobs[id];
  setShared(EXPLANATION_JOBS_KEY, jobs);
}

async function createExplanationRequest(payload) {
  const body = typeof payload === "string" ? { command: payload } : payload;
  const dir = `${appHome()}/data/herdr-plus-commands-requests`;
  const file = `${dir}/.req-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}.json`;
  const mkdir = await exec("mkdir", ["-p", dir]);
  if (mkdir.code !== 0) throw new Error((mkdir.stderr || "Could not create the explanation request folder.").trim());
  await writeTextFile(file, JSON.stringify(body), null);
  return file;
}

async function runExplanationHelper(file) {
  const helper = `${appHome()}/mods/herdr-plus-commands/explain.mjs`;
  try {
    const res = await exec("node", [helper, file], { timeout: EXPLAIN_EXEC_TIMEOUT_MS });
    const line = (res.stdout ?? "").trim().split(/\r?\n/).at(-1);
    if (!line) throw new Error((res.stderr || `node exited with code ${res.code}`).trim());
    let result;
    try { result = JSON.parse(line); }
    catch { throw new Error("The explanation helper returned invalid JSON."); }
    const cost = Number.isFinite(result.cost) && result.cost >= 0 ? result.cost : null;
    const failure = (message) => {
      const err = new Error(message);
      if ("cost" in result) err.cost = cost;
      return err;
    };
    if (res.code !== 0 || !result.ok) throw failure(result.error || (res.stderr || "The explanation failed.").trim());
    if (result.archived !== true) throw failure("The explanation session was not confirmed as archived.");
    if (result.goals && typeof result.goals === "object" && !Array.isArray(result.goals)) {
      return { goals: result.goals, cost };
    }
    const text = String(result.text ?? "").trim();
    if (!text) throw failure("The explanation session returned no answer.");
    return { text, cost };
  } finally {
    await exec("rm", ["-f", file]).catch(() => null);
  }
}

function viewIn(tab) {
  return tab ? ((shared(VIEWS_KEY) ?? {})[tab] ?? null) : null;
}

const liveView = (v) => (v && !v.empty && v.id ? v : null);

function setView(tab, view) {
  const live = liveTabs();
  const all = onlyLive(shared(VIEWS_KEY), live);
  const before = all[tab];
  const seq = (before?.seq ?? 0) + 1;
  const showing = (before?.showing ?? 0) + (sameCommand(liveView(before), view) ? 0 : 1);
  all[tab] = view ? { ...view, empty: false, seq, showing } : { empty: true, seq, showing };
  setShared(VIEWS_KEY, all);
  return all[tab];
}

function answerIn(tab) {
  return (shared(ANSWER_KEY) ?? {})[tab] ?? null;
}

function askIn(tab) {
  const a = (shared(ASK_KEY) ?? {})[tab];
  const ans = answerIn(tab);
  if (!a || a.seq <= (ans?.seq ?? 0) || Date.now() - (a.at ?? 0) > ASK_TTL_MS) return null;
  return a;
}

function sendAsk(tab, op, view) {
  const live = liveTabs();
  const all = onlyLive(shared(ASK_KEY), live);
  const seq = Math.max(all[tab]?.seq ?? 0, answerIn(tab)?.seq ?? 0) + 1;
  setShared(ASK_KEY, { ...all, [tab]: { seq, op, view, at: Date.now() } });
  return seq;
}

function sendAnswer(tab, seq, msg = null) {
  const live = liveTabs();
  setShared(ANSWER_KEY, { ...onlyLive(shared(ANSWER_KEY), live), [tab]: { seq, msg } });
  const asks = { ...(shared(ASK_KEY) ?? {}) };
  if (asks[tab] && asks[tab].seq <= seq) {
    delete asks[tab];
    setShared(ASK_KEY, asks);
  }
}

function notifyDetailRedraw(tab, seq) {
  if (!tab) return;
  const previous = shared(DETAIL_REDRAW_KEY);
  const revision = typeof previous?.revision === "number" ? previous.revision + 1 : 1;
  setShared(DETAIL_REDRAW_KEY, { revision, tab, seq });
}

function detailPane(tab) {
  return tab ? (panes().find((p) => p.tab === tab && p.mod === "herdr-plus-commands") ?? null) : null;
}

function slotPath(node, matches, trail = []) {
  if (!node) return null;
  const here = [...trail, node];
  if (matches(node)) return here;
  for (const child of node.children ?? []) {
    const found = slotPath(child, matches, here);
    if (found) return found;
  }
  return null;
}

function panelState() {
  const path = slotPath(layout(), (node) =>
    node.content?.mod === "herdr-plus-commands" && (node.content.props?.mode ?? "sidebar") === "sidebar",
  );
  if (!path) return null;
  const at = path.findLastIndex((n) => n.type === "stack");
  const stack = at >= 0 ? path[at] : null;
  const slot = path[path.length - 1];
  const panel = at > 0 ? path[at - 1] : slot;
  const visible = path.every((n) => !n.hidden);
  return {
    stack: stack?.id ?? null,
    slot: slot.id,
    panel: panel.id,
    shown: visible && (!stack || stack.active === slot.id),
  };
}

function detailSlot() {
  return slotPath(layout(), (node) => node.id === DETAIL_SLOT_ID)?.at(-1) ?? null;
}

function layoutDetailTab() {
  const tab = shared(DETAIL_TAB_KEY);
  return tab && focused()?.tab === tab && panelState()?.shown ? tab : null;
}

function hideLayoutDetail() {
  const slot = detailSlot();
  if (!slot || (slot.hidden && !shared(DETAIL_TAB_KEY))) return false;
  setShared(DETAIL_TAB_KEY, null);
  run("layout.hide", { id: DETAIL_SLOT_ID });
  return true;
}

function detectProvider(pane, term) {
  const named = (value) => (value === "agy" ? "antigravity" : value);
  const k = named(pane?.program?.key);
  if (k === "opencode" || k === "copilot" || k === "claude" || k === "antigravity") return k;
  const app = named(term?.status?.app || term?.agent || pane?.app);
  if (app === "opencode" || app === "copilot" || app === "antigravity") return app;
  if (app === "claude" || app === "claude-code") return "claude";
  const argv = [...(term?.foreground?.argv ?? []), ...(term?.argv ?? [])];
  for (const a of argv) {
    if (typeof a !== "string") continue;
    const base = named(a.split(/[\\/]/).pop()?.toLowerCase());
    if (base === "opencode" || base === "copilot" || base === "claude" || base === "antigravity") return base;
  }
  return null;
}

function extractSessionId(term, provider) {
  if (term?.records && typeof term.records === "object") {
    const keys = Object.keys(term.records);
    if (keys.length === 1) return keys[0];
  }
  for (const argv of [term?.foreground?.argv, term?.argv]) {
    if (!Array.isArray(argv)) continue;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (typeof a !== "string") continue;
      if (a.startsWith("--resume=")) return a.slice("--resume=".length);
      if (a.startsWith("--session-id=")) return a.slice("--session-id=".length);
      if (provider === "antigravity" && a.startsWith("--conversation=")) return a.slice("--conversation=".length);
      const flags = ["-s", "--session", "--resume", "--session-id"];
      if (provider === "antigravity") flags.push("-r", "--conversation");
      if (flags.includes(a) && typeof argv[i + 1] === "string") {
        return argv[i + 1];
      }
    }
  }
  return null;
}

function buildTabCandidates(tabId) {
  if (!tabId) return [];
  const termMap = new Map();
  for (const tm of terminals()) termMap.set(tm.address, tm);
  const space = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === tabId));
  const tabPanes = panes().filter((p) => p.tab === tabId && p.terminal);

  const candidates = [];
  const rootAddrs = new Set();
  for (const p of tabPanes) {
    const term = termMap.get(p.terminal) ?? null;
    const provider = detectProvider(p, term);
    if (!provider) continue;
    rootAddrs.add(p.terminal);
    candidates.push({
      terminal: p.terminal,
      provider,
      sessionId: extractSessionId(term, provider),
      pid: term?.foreground?.pid ?? null,
      titles: [p.title, term?.title, term?.status?.title].filter(Boolean),
      cwd: p.cwd || term?.cwd || space?.folder || "",
      createdMs: term?.created_at ?? term?.started_at ?? null,
      isSubagent: false,
      parentTerminal: null,
    });
  }

  const allLiveTerms = terminals().filter((t) => t.state === "live");
  let added = true;
  while (added) {
    added = false;
    for (const tm of allLiveTerms) {
      if (rootAddrs.has(tm.address)) continue;
      if (tm.parent && rootAddrs.has(tm.parent)) {
        const provider = detectProvider(null, tm);
        rootAddrs.add(tm.address);
        added = true;
        if (provider) {
          candidates.push({
            terminal: tm.address,
            provider,
            sessionId: extractSessionId(tm, provider),
            pid: tm.foreground?.pid ?? null,
            titles: [tm.title, tm.status?.title].filter(Boolean),
            cwd: tm.cwd || space?.folder || "",
            createdMs: tm.created_at ?? tm.started_at ?? null,
            isSubagent: true,
            parentTerminal: tm.parent,
          });
        }
      }
    }
  }
  return candidates;
}

function safeRun(name, args) {
  try {
    run(name, args);
    return true;
  } catch {
    return false;
  }
}

function keyName(e) {
  const m = e.modifiers ?? {};
  if (m.platform || m.control || m.alt) return null;
  if (m.shift && e.key === "/") return "?";
  return m.shift && /^[a-z]$/.test(e.key) ? e.key.toUpperCase() : e.key;
}

function keyEvent(k) {
  const one = k.length === 1;
  return { key: one ? k.toLowerCase() : k, modifiers: { shift: one && k !== k.toLowerCase() } };
}

function takeKeyboard(view, cx, { tab = null, role = null } = {}) {
  const where = JSON.stringify(focused());
  const arrival = (view.arrival = {});
  const ownerSeq = role && tab ? (shared(FOCUS_OWNER_KEY)?.seq ?? 0) + 1 : null;
  if (role && tab) setShared(FOCUS_OWNER_KEY, { tab, owner: role, seq: ownerSeq });
  try { view.handle.focus(); } catch { /* not mounted yet */ }
  cx.spawn(async (cx) => {
    let held = 0;
    for (let step = 0; step < 10 && view.arrival === arrival; step++) {
      await cx.sleep(100);
      if (view.arrival !== arrival || view.typing || JSON.stringify(focused()) !== where) break;
      if (role && tab) {
        const curOwner = shared(FOCUS_OWNER_KEY);
        if (curOwner?.tab === tab && (curOwner.owner !== role || curOwner.seq !== ownerSeq)) break;
      }
      if (view.handle.is_focused()) {
        if (++held >= 2) break;
        continue;
      }
      held = 0;
      try { view.handle.focus(); } catch { /* not mounted yet */ }
      cx.notify();
    }
    if (view.arrival === arrival) view.arrival = null;
  });
}

function toggleKeysOverlay(title, groups) {
  const open = shared(KEYS_OVERLAY_KEY);
  if (open?.overlay) {
    closeOverlay(open.overlay);
    setShared(KEYS_OVERLAY_KEY, null);
    return;
  }
  const rows = groups.reduce((n, g) => n + 1 + g.keys.length, 0);
  openOverlay({
    mod: "herdr-plus-commands",
    kind: "dialog",
    width: 480,
    height: Math.min(600, 96 + rows * 24 + groups.length * 14),
    props: { mode: "keys", title, groups },
  });
}

async function openOrCopyPath(rawPath, cwd, machine, cx, flash) {
  if (!rawPath) return;
  const absPath = rawPath.startsWith("/") ? rawPath : (cwd ? `${cwd.replace(/\/+$/, "")}/${rawPath}` : rawPath);
  if (!machine && absPath.startsWith("/")) {
    const text = await readTextFile(absPath, { on: null }).catch(() => null);
    if (text !== null) {
      const space = spaces().find((s) => s.active)?.id;
      if (space) {
        const entries = shared("herdr-plus.files.viewers") ?? {};
        const live = Object.entries(entries).find(
          ([, entry]) => entry?.space === space && entry?.file?.path === absPath && entry?.tab && panes().some((p) => p.tab === entry.tab && p.mod === "herdr-plus-files"),
        );
        if (live) {
          run("tab.select", { id: live[1].tab });
          return;
        }
        const id = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const name = absPath.split("/").pop() || absPath;
        const fileObj = { path: absPath, name, kind: "file" };
        const others = panes().filter((p) => p.mod === "herdr-plus-files").map((p) => p.tab);
        setShared("herdr-plus.files.viewers", { ...entries, [id]: { space, file: fileObj, preview: false, tab: null, others, at: Date.now() } });
        run("tab.new", { space, name, mod: "herdr-plus-files", props: { mode: "viewer", viewer: id, space, file: fileObj } });
        return;
      }
    }
  }
  cx.write_to_clipboard(absPath);
  flash(`Copied ${absPath}`);
}

function editorSyntax(t) {
  return {
    keyword: t.ansi5,
    string: t.ansi2,
    comment: t.dim,
    function: t.ansi4,
    type: t.ansi3,
    number: t.ansi1,
    constant: t.ansi6,
    boolean: t.ansi6,
    operator: t.ansi6,
    "string.escape": t.ansi6,
  };
}

// ---------------------------------------------------------------------------
// Python runner
// ---------------------------------------------------------------------------

let cachedScriptSource = null;

async function runExtractor(payload, machine = null) {
  const scriptPath = `${appHome()}/mods/herdr-plus-commands/extract_session_commands.py`;
  const arg = JSON.stringify(payload);
  let res;
  if (machine) {
    if (!cachedScriptSource) {
      cachedScriptSource = await readTextFile(scriptPath).catch(() => null);
    }
    if (!cachedScriptSource) throw new Error("Unable to read extract_session_commands.py");
    res = await exec("python3", ["-c", cachedScriptSource, arg], { on: machine, timeout: EXEC_TIMEOUT_MS });
  } else {
    res = await exec("python3", [scriptPath, arg], { timeout: EXEC_TIMEOUT_MS });
  }
  if (res.code !== 0) {
    throw new Error((res.stderr || res.stdout || `exit ${res.code}`).trim());
  }
  const parsed = JSON.parse(res.stdout || "{}");
  if (parsed.error) throw new Error(parsed.error);
  return parsed;
}

// ---------------------------------------------------------------------------
// View Class (dispatches sidebar / detail / keys modes)
// ---------------------------------------------------------------------------

export default class SessionCommands extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.overlay = p.overlay;
    this.mode = p.mode ?? "sidebar";
    this.handle = cx.focus_handle();
    if (this.mode === "keys") {
      this.given = p;
      if (!checking()) this.handle.focus();
      setShared(KEYS_OVERLAY_KEY, { overlay: p.overlay ?? null });
      if (!checking()) {
        cx.spawn(async (cx) => {
          for (;;) {
            const cmd = await nextCommand();
            if (cmd === "escape" || cmd === "?" || cmd === "key:escape" || cmd === "key:?") {
              closeOverlay(this.given.overlay);
            }
            cx.notify();
          }
        });
      }
      return;
    }

    this.flashText = null;
    this.flashAt = 0;
    if (!checking()) {
      cx.timer.every(2000, (cx) => {
        if (this.flashText && Date.now() - this.flashAt > 5000) {
          this.flashText = null;
          cx.notify();
        }
      });
    }

    if (this.mode === "detail" || this.mode === "layout-detail") {
      this.initDetail(p, cx);
    } else {
      this.initSidebar(cx);
    }
  }

  flash(text) {
    this.flashText = text;
    this.flashAt = Date.now();
  }

  async close() {
    if (this.mode === "keys" && shared(KEYS_OVERLAY_KEY)?.overlay === this.given?.overlay) {
      setShared(KEYS_OVERLAY_KEY, null);
    }
    this.releaseEditors();
  }

  releaseEditors() {
    try { this.cmdEditor?.release(); } catch { /* ignore */ }
    try { this.outEditor?.release(); } catch { /* ignore */ }
    this.cmdEditor = null;
    this.outEditor = null;
  }

  // =========================================================================
  // SIDEBAR MODE
  // =========================================================================

  panelShown() { return Boolean(this.overlay || panelState()?.shown); }

  initSidebar(cx) {
    this.scroll = new Scroller("cmd-list");
    this.width = 0;
    this.query = "";
    this.typing = false;
    this.failedOnly = false;
    this.searchInput = InputState.new({ placeholder: "Filter commands or output…" });
    this.searchInput.on("change", (_e, cx) => {
      this.query = this.searchInput.value();
      if (this.cmdList) {
        this.cmdList.rebuild(this.query, this.failedOnly, Boolean(shared(REVERSE_KEY)));
      }
      cx.notify();
    });
    this.searchInput.on("focus", (_e, cx) => {
      this.typing = true;
      cx.notify();
    });
    this.searchInput.on("blur", (_e, cx) => {
      this.typing = false;
      cx.notify();
    });

    this.scopeByTab = {};
    this.lastAgentByTab = {};
    this.nonRightEdgeDetailByTab = {};
    this.resolvedSessions = [];
    this.tabSessions = [];
    this.cmdList = new CommandList([], { homeDir: home(), reverse: Boolean(shared(REVERSE_KEY)) });
    this.loading = false;
    this.refreshing = false;
    this.error = null;
    this.lastFetchAt = 0;
    this.fetchSeq = 0;
    this.openSeq = 0;
    this.opening = null;
    this.seenAsks = {};
    this.wasShown = null;
    this.wasSpace = null;
    this.lastCtxKey = null;
    this.lastSelectionKey = null;
    this.lastTabId = null;
    this.focusSeq = 0;
    this.focusTransit = null;
    this.cancelledTransit = null;
    this.restoringPane = null;
    this.pendingRestorePane = null;
    this.lastHostLatencyMs = 0;
    this.appFocusWhere = null;
    this.explanationWorkerBusy = false;
    this.goalsWorkerBusy = false;

    if (checking()) return;

    this.kick = this.makeDebounce(cx, (cx) => this.notice(cx));
    cx.timer.every(800, (cx) => {
      this.processExplanationQueue(cx);
      if (this.stale()) {
        this.notice(cx);
        cx.notify();
      }
    });
    cx.timer.every(2000, (cx) => {
      if (!this.panelShown() || !this.tab() || this.refreshing) return;
      const interval = (this.cmdList?.runningCount() ?? 0) > 0 ? 2000 : 5000;
      if (Date.now() - this.lastFetchAt >= interval - 100) {
        this.refresh(cx, { quiet: true });
      }
    });

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          const curPane = focused()?.pane ?? null;
          const guardMs = this.guardWindowMs();
          if (this.cancelledTransit && Date.now() - this.cancelledTransit.at < guardMs) {
            const ct = this.cancelledTransit;
            if (ct.pendingGo && (curPane === null || curPane === ct.switchedTo)) {
              ct.pendingGo = false;
              if (!ct.pendingDp) this.cancelledTransit = null;
              if (curPane === null && ct.switchedTo) {
                safeRun("pane.focus", { pane: ct.switchedTo });
                if (focused()?.pane !== ct.switchedTo) {
                  this.restoringPane = { tab: ct.tab, pane: ct.switchedTo, from: null, at: Date.now() };
                }
              }
              continue;
            }
          }
          if (this.restoringPane && Date.now() - this.restoringPane.at < this.restoreWindowMs()) {
            const tab = this.tab();
            if (tab) delete this.nonRightEdgeDetailByTab[tab];
            if (curPane === null && this.restoringPane.pane) {
              safeRun("pane.focus", { pane: this.restoringPane.pane });
            }
            continue;
          }
          if (this.focusTransit?.cancelled) {
            const stale =
              this.focusTransit.goSent &&
              curPane === this.focusTransit.switchedTo &&
              Date.now() - this.focusTransit.at < guardMs;
            this.focusTransit = null;
            if (stale) continue;
          } else if (this.focusTransit) {
            if (curPane !== null && curPane !== this.focusTransit.detailPane) {
              this.cancelFocusTransit();
              continue;
            }
            this.cancelFocusTransit();
          }
          if (!this.panelShown()) continue;
          const activeTab = this.tab();
          if (activeTab) delete this.nonRightEdgeDetailByTab[activeTab];
          this.viaApp = true;
          this.appFocusWhere = JSON.stringify(focused());
          takeKeyboard(this, cx, { tab: activeTab, role: "sidebar" });
        } else if (cmd.startsWith("key:")) {
          this.handleSidebarKey(keyEvent(cmd.slice(4)), cx);
        } else if (cmd === "refresh") {
          this.refresh(cx, { quiet: false });
        }
        cx.notify();
      }
    });

    this.notice(cx);
  }

  makeDebounce(cx, work) {
    let wake = null;
    let queued = false;
    cx.spawn(async (cx) => {
      for (;;) {
        if (!queued) await new Promise((r) => (wake = r));
        wake = null;
        queued = false;
        work(cx);
        cx.notify();
      }
    });
    return () => {
      queued = true;
      if (wake) wake();
    };
  }

  processExplanationQueue(cx) {
    if (this.explanationWorkerBusy && this.goalsWorkerBusy) return;
    let jobs = { ...explanationJobs() };
    const now = Date.now();
    let cleaned = false;
    for (const [id, job] of Object.entries(jobs)) {
      if (job?.state !== "running" || now - (job.startedAt ?? job.at ?? 0) <= EXPLAIN_STALE_MS) continue;
      if (job.kind === "goals") {
        const currentGoals = goalsIn(job.tab);
        const updates = {};
        for (const item of job.items ?? []) {
          const prevAttempts = currentGoals[item.commandId]?.attempts ?? 0;
          updates[item.commandId] = { state: "error", attempts: prevAttempts + 1, at: now };
        }
        setGoals(job.tab, updates, now);
      } else {
        setExplanation(job.tab, job.commandId, {
          state: "error",
          error: "The archived explanation worker stopped. Click Explain to retry.",
        });
      }
      delete jobs[id];
      cleaned = true;
      if (job.requestFile) {
        cx.spawn(async () => { await exec("rm", ["-f", job.requestFile]).catch(() => null); });
      }
    }
    if (cleaned) setShared(EXPLANATION_JOBS_KEY, jobs);

    if (!this.explanationWorkerBusy) {
      const explainJob = Object.values(jobs).find((candidate) => candidate?.state === "queued" && !candidate.kind);
      if (explainJob) {
        this.explanationWorkerBusy = true;
        jobs = { ...jobs, [explainJob.id]: { ...explainJob, state: "running", startedAt: now } };
        setShared(EXPLANATION_JOBS_KEY, jobs);

        cx.spawn(async (cx) => {
          let helperDone = false;
          try {
            const result = await runExplanationHelper(explainJob.requestFile);
            helperDone = true;
            recordCost("explain", result.cost, explainJob.tab);
            setExplanation(explainJob.tab, explainJob.commandId, { state: "ready", text: result.text });
          } catch (e) {
            if (!helperDone && e && "cost" in e) recordCost("explain", e.cost, explainJob.tab);
            setExplanation(explainJob.tab, explainJob.commandId, { state: "error", error: String(e?.message ?? e) });
          } finally {
            removeExplanationJob(explainJob.id);
            this.explanationWorkerBusy = false;
            cx.notify();
          }
        });
      }
    }

    if (!this.goalsWorkerBusy) {
      const goalsJob = Object.values(jobs).find((candidate) => candidate?.state === "queued" && candidate.kind === "goals");
      if (goalsJob) {
        this.goalsWorkerBusy = true;
        jobs = { ...jobs, [goalsJob.id]: { ...goalsJob, state: "running", startedAt: now } };
        setShared(EXPLANATION_JOBS_KEY, jobs);

        cx.spawn(async (cx) => {
          let helperDone = false;
          try {
            const result = await runExplanationHelper(goalsJob.requestFile);
            helperDone = true;
            recordCost("goals", result.cost, goalsJob.tab);
            const returned = result.goals ?? {};
            const currentGoals = goalsIn(goalsJob.tab);
            const doneAt = Date.now();
            const updates = {};
            for (const item of goalsJob.items ?? []) {
              const rawText = returned[String(item.n)];
              const text = typeof rawText === "string" ? rawText.trim() : "";
              const prevAttempts = currentGoals[item.commandId]?.attempts ?? 0;
              if (text) {
                updates[item.commandId] = { state: "ready", text, at: doneAt };
              } else {
                updates[item.commandId] = { state: "error", attempts: prevAttempts + 1, at: doneAt };
              }
            }
            setGoals(goalsJob.tab, updates, doneAt);
            if (this.tab() === goalsJob.tab) this.cmdList?.setGoals(goalSearchMap(goalsJob.tab));
          } catch (e) {
            if (!helperDone && e && "cost" in e) recordCost("goals", e.cost, goalsJob.tab);
            const currentGoals = goalsIn(goalsJob.tab);
            const errAt = Date.now();
            const updates = {};
            for (const item of goalsJob.items ?? []) {
              const prevAttempts = currentGoals[item.commandId]?.attempts ?? 0;
              updates[item.commandId] = { state: "error", attempts: prevAttempts + 1, at: errAt };
            }
            setGoals(goalsJob.tab, updates, errAt);
          } finally {
            removeExplanationJob(goalsJob.id);
            this.goalsWorkerBusy = false;
            if (this.tab() === goalsJob.tab) this.queueGoals(cx, goalsJob.tab);
            cx.notify();
          }
        });
      }
    }
  }

  tab() {
    return focused()?.tab ?? null;
  }

  guardWindowMs() {
    return Math.min(350, Math.max(200, 2 * (this.lastHostLatencyMs ?? 0) + 80));
  }

  restoreWindowMs() {
    return Math.min(300, Math.max(150, 2 * (this.lastHostLatencyMs ?? 0) + 60));
  }

  flushPendingRestore() {
    const req = this.pendingRestorePane;
    if (!req) return;
    this.pendingRestorePane = null;
    if (this.tab() !== req.tab) return;
    if (focused()?.pane === req.pane) {
      this.restoringPane = null;
      return;
    }
    safeRun("pane.focus", { pane: req.pane });
    if (focused()?.pane === req.pane) {
      this.restoringPane = null;
    } else if (this.restoringPane) {
      this.restoringPane.at = Date.now();
    }
  }

  sidebarContext() {
    const f = focused();
    const tabId = f?.tab ?? null;
    const guardMs = this.guardWindowMs();
    const restoreMs = this.restoreWindowMs();
    if (
      this.cancelledTransit &&
      (tabId !== this.cancelledTransit.tab ||
        Date.now() - this.cancelledTransit.at >= guardMs ||
        (!this.cancelledTransit.pendingDp && !this.cancelledTransit.pendingGo))
    ) {
      this.cancelledTransit = null;
    }

    if (
      f?.pane &&
      this.focusTransit &&
      !this.focusTransit.cancelled &&
      f.pane !== this.focusTransit.detailPane &&
      (this.focusTransit.dpConfirmed || f.pane !== this.focusTransit.originPane)
    ) {
      const probeInFlight = this.focusTransit.awaitingGo && Boolean(f.terminal);
      if (probeInFlight) {
        this.focusTransit.probePanes?.add(f.pane);
      } else {
        const hadGo = this.focusTransit.goSent;
        const pendingDp = !this.focusTransit.dpConfirmed;
        this.focusSeq++;
        if (hadGo || pendingDp) {
          this.cancelledTransit = {
            tab: this.focusTransit.tab,
            detailPane: this.focusTransit.detailPane,
            switchedTo: f.pane,
            pendingDp,
            pendingGo: hadGo,
            at: Date.now(),
          };
        }
        if (hadGo) {
          this.focusTransit = { ...this.focusTransit, cancelled: true, switchedTo: f.pane, at: Date.now() };
        } else {
          this.focusTransit = null;
        }
      }
    }

    let suppressedByCancelled = false;
    if (this.cancelledTransit && f?.pane && f.pane !== this.cancelledTransit.switchedTo) {
      const ct = this.cancelledTransit;
      if ((ct.pendingDp && f.pane === ct.detailPane) || ct.pendingGo) {
        if (ct.pendingDp && f.pane === ct.detailPane) ct.pendingDp = false;
        else ct.pendingGo = false;
        suppressedByCancelled = true;
        this.pendingRestorePane = { tab: tabId, pane: ct.switchedTo, from: f.pane, at: Date.now() };
        this.restoringPane = { tab: tabId, pane: ct.switchedTo, from: f.pane, at: Date.now() };
      }
      if (!ct.pendingDp && !ct.pendingGo) {
        this.cancelledTransit = null;
      }
    }

    let suppressedByRestore = false;
    if (this.restoringPane) {
      if (f?.pane === this.restoringPane.pane || Date.now() - this.restoringPane.at > restoreMs) {
        this.restoringPane = null;
      } else if (f?.pane && f.pane !== this.restoringPane.from) {
        // An unexpected pane (e.g. a late queued pane.go) landed while restoring origin: invalidate cache and keep restoring.
        if (tabId) delete this.nonRightEdgeDetailByTab[tabId];
        suppressedByRestore = true;
        this.restoringPane = { tab: tabId, pane: this.restoringPane.pane, from: f.pane, at: Date.now() };
        this.pendingRestorePane = { tab: tabId, pane: this.restoringPane.pane, from: f.pane, at: Date.now() };
      }
    }
    const space = spaces().find((s) => s.active) ?? null;
    const candidates = buildTabCandidates(tabId);
    const agentTerms = new Set(candidates.filter((c) => !c.isSubagent).map((c) => c.terminal));
    const activeTransit = Boolean(this.focusTransit?.tab === tabId && !this.focusTransit.cancelled);
    const activeRestore = Boolean(
      this.restoringPane?.tab === tabId && (f?.pane === this.restoringPane.from || suppressedByRestore),
    );
    if (f?.terminal && agentTerms.has(f.terminal) && !activeTransit && !activeRestore && !suppressedByCancelled) {
      this.lastAgentByTab[tabId] = f.terminal;
    }
    const preferredTerminal =
      (this.lastAgentByTab[tabId] && candidates.some((c) => c.terminal === this.lastAgentByTab[tabId])
        ? this.lastAgentByTab[tabId]
        : null) ?? candidates[0]?.terminal ?? null;
    const scope = (tabId && this.scopeByTab[tabId]) || "focused";
    const focusedCandidate = candidates.find((c) => c.terminal === preferredTerminal) ?? null;
    const selectionKey = JSON.stringify({
      tabId,
      machine: space?.machine ?? null,
      scope,
      preferredTerminal: scope === "focused" ? preferredTerminal : null,
      session:
        scope === "focused" && focusedCandidate
          ? [focusedCandidate.provider, focusedCandidate.sessionId]
          : null,
    });
    const key = JSON.stringify({
      tabId,
      machine: space?.machine ?? null,
      scope,
      preferredTerminal,
      candidates: candidates.map((c) => [c.terminal, c.provider, c.sessionId, c.cwd, c.titles[0] ?? "", c.parentTerminal, c.pid ?? null]),
    });
    return {
      tabId,
      spaceId: space?.id ?? null,
      machine: space?.machine ?? null,
      folder: candidates.find((c) => c.terminal === preferredTerminal)?.cwd || space?.folder || null,
      candidates,
      preferredTerminal,
      scope,
      selectionKey,
      key,
    };
  }

  activeSpaceDetailPanes() {
    const sp = spaces().find((s) => s.active);
    if (!sp) return [];
    const ids = new Set((sp.tabs ?? []).map((t) => t.id));
    return panes().filter((p) => p.mod === "herdr-plus-commands" && ids.has(p.tab));
  }

  stale() {
    const p = panelState();
    const nowShown = Boolean(this.overlay || p?.shown);
    const slot = detailSlot();
    if (slot && (!slot.hidden || shared(DETAIL_TAB_KEY)) && !layoutDetailTab()) return true;
    const sp = spaces().find((s) => s.active) ?? null;
    const nowSpace = sp?.id ?? null;
    if (nowShown !== this.wasShown) return true;
    if (!nowShown && this.activeSpaceDetailPanes().length > 0) return true;
    if (!nowShown) return false;
    const tabId = this.tab();
    if (tabId !== this.lastTabId) return true;
    if (askIn(tabId)) return true;
    const ctx = this.sidebarContext();
    if (this.pendingRestorePane) return true;
    if (ctx.key !== this.lastCtxKey) return true;
    return false;
  }

  notice(cx) {
    this.flushPendingRestore();
    const p = panelState();
    const nowShown = Boolean(this.overlay || p?.shown);
    const sp = spaces().find((s) => s.active) ?? null;
    const nowSpace = sp?.id ?? null;
    const wasShown = this.wasShown;
    const wasSpace = this.wasSpace;
    this.wasShown = nowShown;
    this.wasSpace = nowSpace;

    if (!layoutDetailTab()) hideLayoutDetail();
    if (!nowShown) {
      const movedSpace = wasSpace !== null && nowSpace !== wasSpace;
      if (!movedSpace) {
        for (const dp of this.activeSpaceDetailPanes()) {
          run("pane.close", { pane: dp.pane });
        }
      }
      return;
    }

    const edgeShown = wasShown !== true;
    const ctx = this.sidebarContext();
    this.flushPendingRestore();
    const keyChanged = ctx.key !== this.lastCtxKey;
    const selectionChanged = ctx.selectionKey !== this.lastSelectionKey;
    this.lastTabId = ctx.tabId;

    if (edgeShown && !keyChanged) {
      this.ctx = ctx;
      const latest = latestCommandRow(this.cmdList, Boolean(shared(REVERSE_KEY)));
      if (latest) this.selectCommandRow(latest, cx, { open: false });
    }

    if (keyChanged || (edgeShown && Date.now() - this.lastFetchAt > 1000)) {
      this.refresh(cx, {
        quiet: !keyChanged && !edgeShown,
        navigateToLatest: selectionChanged || edgeShown,
      });
    }

    this.followAsk(cx);
  }

  followAsk(cx) {
    const tabId = this.tab();
    const a = askIn(tabId);
    if (!tabId || !a || a.seq <= (this.seenAsks[tabId] ?? 0)) return;
    this.seenAsks[tabId] = a.seq;
    if (a.op === "reload") {
      this.refresh(cx, { quiet: false });
      return sendAnswer(tabId, a.seq);
    }
    if ((a.op === "next" || a.op === "prev") && a.view?.id) {
      const next = this.cmdList.stepCommand(a.view.id, a.op === "next" ? 1 : -1);
      if (next) this.selectCommandRow(next, cx, { open: false });
      return sendAnswer(tabId, a.seq, next ? null : a.op === "next" ? "last command" : "first command");
    }
    sendAnswer(tabId, a.seq);
  }

  refresh(cx, { quiet = false, navigateToLatest = false } = {}) {
    const ctx = this.sidebarContext();
    this.lastCtxKey = ctx.key;
    this.lastSelectionKey = ctx.selectionKey;
    this.ctx = ctx;

    if (!ctx.tabId || ctx.candidates.length === 0) {
      this.fetchSeq++;
      this.loading = false;
      this.refreshing = false;
      this.resolvedSessions = [];
      this.tabSessions = [];
      this.cmdList = new CommandList([], {
        baseCwd: ctx.folder,
        homeDir: ctx.machine ? null : home(),
        query: this.query,
        failedOnly: this.failedOnly,
        reverse: Boolean(shared(REVERSE_KEY)),
      });
      this.error = null;
      if (ctx.tabId) setView(ctx.tabId, null);
      cx.notify();
      return;
    }

    const seq = ++this.fetchSeq;
    this.refreshing = true;
    if (!quiet) this.loading = true;
    this.lastFetchAt = Date.now();
    const currentSelected = this.cmdList.shownCommand()?.cmd?.id ?? liveView(viewIn(ctx.tabId))?.id ?? null;

    const payload = {
      candidates: ctx.candidates,
      preferredTerminal: ctx.preferredTerminal,
      scope: ctx.scope,
      selectedCommand: currentSelected,
      onlyCommand: null,
      storeRoots: null,
    };

    cx.spawn(async (cx) => {
      try {
        const res = await runExtractor(payload, ctx.machine);
        if (seq !== this.fetchSeq) return;
        this.error = null;
        this.resolvedSessions = res.resolvedSessions ?? [];
        this.tabSessions = res.tabSessions ?? [];
        const baseCwd = this.resolvedSessions[0]?.cwd || ctx.folder;
        const commands = res.commands ?? [];
        const revOrder = Boolean(shared(REVERSE_KEY));
        const goalMap = goalSearchMap(ctx.tabId);
        if (this.cmdList) {
          this.cmdList.reverse = revOrder;
          this.cmdList.failedOnly = this.failedOnly;
          this.cmdList.query = this.query;
          this.cmdList.setGoals(goalMap);
          this.cmdList.update(commands, { baseCwd, homeDir: ctx.machine ? null : home() });
        } else {
          this.cmdList = new CommandList(commands, {
            baseCwd,
            homeDir: ctx.machine ? null : home(),
            query: this.query,
            failedOnly: this.failedOnly,
            reverse: revOrder,
            goals: goalMap,
          });
        }
        const shown = navigateToLatest
          ? latestCommandRow(this.cmdList, revOrder)
          : this.cmdList.shownCommand();
        if (shown) {
          this.cmdList.select(shown);
          if (navigateToLatest) this.revealRow(this.cmdList.index(shown));
          const v = this.buildViewObj(shown, ctx, payload);
          const was = liveView(viewIn(ctx.tabId));
          if (!was || !sameShown(was, v)) {
            setView(ctx.tabId, v);
          }
        } else {
          setView(ctx.tabId, null);
        }
        this.queueGoals(cx, ctx.tabId);
      } catch (e) {
        if (seq !== this.fetchSeq) return;
        this.error = String(e?.message ?? e);
      } finally {
        if (seq === this.fetchSeq) {
          this.loading = false;
          this.refreshing = false;
          cx.notify();
        }
      }
    });
  }

  queueGoals(cx, tabId) {
    if (checking() || !this.panelShown() || !goalsModeOn() || !tabId) return;
    const now = Date.now();
    if (hasOutstandingGoalsJob(tabId, now)) return;
    const commands = this.cmdList?.commandsList ?? [];
    const batch = pendingGoalCommands(tabId, commands, now);
    if (!batch.length) return;

    const currentGoals = goalsIn(tabId);
    const loadingEntries = {};
    const jobItems = [];
    const reqItems = [];
    batch.forEach((cmd, idx) => {
      const n = String(idx + 1);
      const prior = currentGoals[cmd.id];
      const retriedStale = prior?.state === "loading";
      loadingEntries[cmd.id] = { state: "loading", attempts: (prior?.attempts ?? 0) + (retriedStale ? 1 : 0), at: now };
      jobItems.push({ n, commandId: cmd.id });
      reqItems.push({ n, command: cmd.command, description: cmd.description ?? "" });
    });
    setGoals(tabId, loadingEntries, now);

    cx.spawn(async (cx) => {
      let requestFile = null;
      try {
        requestFile = await createExplanationRequest({ kind: "goals", items: reqItems });
        if (hasOutstandingGoalsJob(tabId, Date.now())) {
          await exec("rm", ["-f", requestFile]).catch(() => null);
          return;
        }
        enqueueExplanation({
          id: `goals-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          kind: "goals",
          tab: tabId,
          items: jobItems,
          requestFile,
          state: "queued",
          at: Date.now(),
        });
      } catch {
        if (requestFile) await exec("rm", ["-f", requestFile]).catch(() => null);
        const latestGoals = goalsIn(tabId);
        const errAt = Date.now();
        const updates = {};
        for (const item of jobItems) {
          updates[item.commandId] = { state: "error", attempts: (latestGoals[item.commandId]?.attempts ?? 0) + 1, at: errAt };
        }
        setGoals(tabId, updates, errAt);
      } finally {
        cx.notify();
      }
    });
  }

  buildViewObj(row, ctx, queryPayload = null) {
    const v = this.cmdList.viewFor(row);
    if (!v) return null;
    const idx = this.cmdList.index(row);
    return {
      ...v,
      cwdDisplay: displayPath(v.cwd, null, ctx.machine ? null : home()),
      hasPrev: idx > 0,
      hasNext: idx >= 0 && idx < this.cmdList.rows.length - 1,
      on: ctx.machine ?? null,
      space: ctx.spaceId ?? null,
      queryPayload: queryPayload ?? {
        candidates: ctx.candidates,
        preferredTerminal: ctx.preferredTerminal,
        scope: ctx.scope,
        storeRoots: null,
      },
    };
  }

  selectCommandRow(row, cx, { open = true } = {}) {
    if (!row || !this.cmdList) return;
    this.cmdList.select(row);
    this.revealRow(this.cmdList.index(row));
    const ctx = this.ctx ?? this.sidebarContext();
    const tabId = ctx.tabId;
    if (!tabId || tabId !== this.tab()) return;
    const next = this.buildViewObj(row, ctx);
    const was = liveView(viewIn(tabId));
    if (!was || !sameShown(was, next) || was.hasPrev !== next.hasPrev || was.hasNext !== next.hasNext) {
      setView(tabId, next);
    }
    if (open && this.panelShown()) {
      this.ensureDetailPane(tabId, cx);
    }
  }

  ensureDetailPane(tab, cx, { focusPane = false } = {}) {
    if (!tab || !this.panelShown()) return;
    const slot = detailSlot();
    if (slot) {
      if (shared(DETAIL_TAB_KEY) !== tab) setShared(DETAIL_TAB_KEY, tab);
      if (slot.hidden) run("layout.show", { id: DETAIL_SLOT_ID });
      const oldPane = detailPane(tab);
      if (oldPane) run("pane.close", { pane: oldPane.pane });
      return;
    }
    if (detailPane(tab)) return;
    if (this.opening?.tab === tab && Date.now() - this.opening.at < 10000) return;

    const openSeq = ++this.openSeq;
    this.opening = { tab, seq: openSeq, at: Date.now() };
    const startFocused = focused();
    const originPane = startFocused?.tab === tab && startFocused?.pane ? startFocused.pane : null;
    const originTerminal =
      startFocused?.tab === tab && startFocused?.terminal
        ? startFocused.terminal
        : (this.lastAgentByTab[tab] ?? null);

    cx.spawn(async (cx) => {
      try {
        const staleCompanions = panes().filter(
          (p) => p.tab === tab && (p.mod === "gitview-diff" || p.mod === "herdr-plus-edits"),
        );
        if (staleCompanions.length > 0) {
          for (const sp of staleCompanions) run("pane.close", { pane: sp.pane });
          for (let i = 0; i < 40; i++) {
            await cx.sleep(25);
            if (this.opening?.seq !== openSeq || !this.panelShown() || this.tab() !== tab) return;
            if (!panes().some((p) => p.tab === tab && (p.mod === "gitview-diff" || p.mod === "herdr-plus-edits"))) break;
          }
          await cx.sleep(25);
        }

        if (this.opening?.seq !== openSeq || !this.panelShown() || this.tab() !== tab) return;
        if (detailPane(tab)) return;

        const tabPanes = panes().filter((p) => p.tab === tab);
        const anchor = tabPanes.filter((p) => p.terminal && !p.mod).at(-1) ?? tabPanes.filter((p) => !p.mod).at(-1);
        if (!anchor) return;

        run("pane.split", {
          direction: "right",
          pane: anchor.pane,
          mod: "herdr-plus-commands",
          props: { mode: "detail", tab },
        });

        for (let i = 0; i < 40; i++) {
          await cx.sleep(25);
          const created = detailPane(tab);
          if (this.opening?.seq !== openSeq) return;
          if (created) {
            const cur = focused();
            const userSwitchedPane = Boolean(cur?.pane && cur.pane !== created.pane && cur.pane !== originPane);
            if (focusPane) {
              if (!userSwitchedPane) run("pane.focus", { pane: created.pane });
            } else if (!userSwitchedPane && cur?.tab === tab && this.panelShown()) {
              this.focusList(cx, { originPane, originTerminal });
            }
            break;
          }
        }
      } finally {
        if (this.opening?.seq === openSeq) this.opening = null;
        cx.notify();
      }
    });
  }

  tabPaneOrderKey(tab) {
    return panes()
      .filter((p) => p.tab === tab)
      .map((p) => p.pane)
      .join("|");
  }

  isKnownNonRightEdge(tab, dpPane) {
    const remembered = this.nonRightEdgeDetailByTab[tab];
    if (!remembered || remembered.pane !== dpPane) return false;
    if (Date.now() - (remembered.at ?? 0) >= NON_RIGHT_EDGE_TTL_MS) {
      delete this.nonRightEdgeDetailByTab[tab];
      return false;
    }
    return remembered.order === this.tabPaneOrderKey(tab);
  }

  rememberNonRightEdge(tab, dpPane) {
    this.nonRightEdgeDetailByTab[tab] = { pane: dpPane, order: this.tabPaneOrderKey(tab), at: Date.now() };
  }

  cancelFocusTransit() {
    this.focusSeq++;
    this.focusTransit = null;
  }

  provisionalFocus() {
    this.arrival = null;
    this.cancelFocusTransit();
    this.viaApp = false;
    this.appFocusWhere = null;
    if (!this.typing) {
      try { this.handle.focus(); } catch { /* not mounted yet */ }
    }
  }

  hasAppFocus() {
    if (!this.viaApp) return false;
    if (!(this.handle.is_focused() || this.typing)) return false;
    if (this.appFocusWhere != null && JSON.stringify(focused()) !== this.appFocusWhere) return false;
    return true;
  }

  focusList(cx, { originPane = null, originTerminal = null } = {}) {
    const tab = this.tab();
    if (!tab) return;
    if (this.hasAppFocus()) {
      if (!this.typing) this.handle.focus();
      return;
    }
    const dp = detailPane(tab);
    if (!dp) {
      this.provisionalFocus();
      return;
    }
    if (this.isKnownNonRightEdge(tab, dp.pane)) {
      this.provisionalFocus();
      return;
    }
    if (this.focusTransit?.tab === tab && !this.focusTransit.cancelled) {
      return;
    }

    const curFocused = focused();
    const savedPane = originPane ?? (curFocused?.pane && curFocused.pane !== dp.pane ? curFocused.pane : null);
    const savedTerminal =
      originTerminal ?? (curFocused?.terminal ?? (savedPane ? null : this.lastAgentByTab[tab] ?? null));
    const seq = ++this.focusSeq;
    this.arrival = null;
    this.viaApp = false;
    this.appFocusWhere = null;
    this.cancelledTransit = null;
    this.pendingRestorePane = null;
    this.focusTransit = {
      seq,
      tab,
      detailPane: dp.pane,
      originPane: savedPane,
      originTerminal: savedTerminal,
      dpConfirmed: false,
      goSent: false,
      awaitingGo: false,
      probePanes: new Set(),
      probeWindowMs: 60,
      cancelled: false,
      switchedTo: null,
      at: Date.now(),
    };

    const restoreOrigin = (fromPane) => {
      if (savedPane) {
        safeRun("pane.focus", { pane: savedPane });
        if (focused()?.pane !== savedPane) {
          this.restoringPane = { tab, pane: savedPane, from: fromPane, at: Date.now() };
        }
      } else if (savedTerminal) {
        safeRun("pane.focus", { terminal: savedTerminal });
      }
    };

    const isStale = () =>
      this.focusSeq !== seq || !this.focusTransit || this.focusTransit.seq !== seq || this.focusTransit.cancelled;

    const handleGoResult = (after) => {
      if (isStale()) return "done";
      if (this.viaApp && this.handle.is_focused()) {
        this.focusTransit = null;
        return "done";
      }
      if (after?.pane == null) return "arrived-null";
      if (after.pane !== dp.pane) {
        const probePanes = this.focusTransit.probePanes;
        probePanes?.add(after.pane);
        const unambiguous = !probePanes || probePanes.size <= 1;
        this.focusTransit = null;
        if (after.terminal) {
          if (unambiguous) this.rememberNonRightEdge(tab, dp.pane);
          if (after.pane !== savedPane) restoreOrigin(after.pane);
          this.provisionalFocus();
        }
        return "done";
      }
      return "still-dp";
    };

    const finishAfterGo = async (cx, probeWindowMs) => {
      const goStartAt = Date.now();
      for (;;) {
        const state = handleGoResult(focused());
        if (state === "done") return;
        if (state === "arrived-null") {
          if (this.focusTransit?.seq === seq) this.focusTransit.awaitingGo = false;
          break;
        }
        if (Date.now() - goStartAt >= probeWindowMs) break;
        await cx.sleep(15);
        if (isStale()) return;
        if (this.viaApp && this.handle.is_focused()) {
          this.focusTransit = null;
          return;
        }
      }
      if (this.focusTransit?.seq === seq) this.focusTransit.awaitingGo = false;

      const afterShort = handleGoResult(focused());
      if (afterShort === "done") return;
      if (afterShort === "arrived-null") {
        for (let i = 0; i < 3; i++) {
          await cx.sleep(150);
          if (isStale()) return;
          if (this.viaApp && this.handle.is_focused()) {
            this.focusTransit = null;
            return;
          }
          if (focused()?.pane != null) {
            this.focusTransit = null;
            return;
          }
        }
        if (this.focusTransit?.seq === seq) this.focusTransit = null;
        return;
      }

      for (let i = 0; i < 3; i++) {
        await cx.sleep(150);
        if (isStale()) return;
        if (this.viaApp || this.handle.is_focused()) {
          this.focusTransit = null;
          return;
        }
        const now = focused();
        if (now?.pane !== dp.pane) {
          this.focusTransit = null;
          return;
        }
        this.focusTransit.awaitingGo = true;
        if (!safeRun("pane.go", { direction: "right" })) {
          this.focusTransit = null;
          return;
        }
        if (isStale()) return;

        const retryStartAt = Date.now();
        for (;;) {
          const r = handleGoResult(focused());
          if (r === "done") return;
          if (r === "arrived-null") {
            if (this.focusTransit?.seq === seq) this.focusTransit.awaitingGo = false;
            await cx.sleep(150);
            if (this.focusTransit?.seq === seq) this.focusTransit = null;
            return;
          }
          if (Date.now() - retryStartAt >= probeWindowMs) break;
          await cx.sleep(15);
          if (isStale()) return;
          if (this.viaApp && this.handle.is_focused()) {
            this.focusTransit = null;
            return;
          }
        }
        if (this.focusTransit?.seq === seq) this.focusTransit.awaitingGo = false;
      }
      if (this.focusTransit?.seq === seq) this.focusTransit = null;
    };

    const dpIssuedAt = Date.now();
    if (!safeRun("pane.focus", { pane: dp.pane })) {
      this.provisionalFocus();
      return;
    }
    if (isStale()) return;

    if (focused()?.pane === dp.pane) {
      this.lastHostLatencyMs = 0;
      this.focusTransit.dpConfirmed = true;
      this.focusTransit.goSent = true;
      this.focusTransit.awaitingGo = true;
      this.focusTransit.probeWindowMs = 60;
      if (!safeRun("pane.go", { direction: "right" })) {
        this.provisionalFocus();
        return;
      }
      if (isStale()) return;
      const syncState = handleGoResult(focused());
      if (syncState === "done") return;
      cx.spawn(async (cx) => finishAfterGo(cx, 60));
      return;
    }

    cx.spawn(async (cx) => {
      for (let i = 0; i < 12; i++) {
        await cx.sleep(15);
        if (isStale()) return;
        if (this.viaApp && this.handle.is_focused()) {
          this.focusTransit = null;
          return;
        }
        const cur = focused();
        if (cur?.pane === dp.pane) {
          this.focusTransit.dpConfirmed = true;
          break;
        }
        if (cur?.pane != null && cur.pane !== savedPane) {
          this.focusTransit = null;
          return;
        }
        if (Date.now() - dpIssuedAt >= 180) break;
      }
      if (isStale() || focused()?.pane !== dp.pane) {
        if (this.focusTransit?.seq === seq) this.focusTransit = null;
        return;
      }
      const observedLatency = Math.max(0, Date.now() - dpIssuedAt);
      this.lastHostLatencyMs = observedLatency;
      const probeWindowMs = Math.min(250, Math.max(60, 2 * observedLatency + 30));
      this.focusTransit.dpConfirmed = true;
      this.focusTransit.goSent = true;
      this.focusTransit.awaitingGo = true;
      this.focusTransit.probeWindowMs = probeWindowMs;
      if (!safeRun("pane.go", { direction: "right" })) {
        this.provisionalFocus();
        return;
      }
      if (isStale()) return;
      await finishAfterGo(cx, probeWindowMs);
    });
  }

  focusHere(cx) {
    if (detailSlot()) {
      if (!this.typing) this.handle.focus();
      return;
    }
    if (this.hasAppFocus()) {
      if (!this.typing) this.handle.focus();
      return;
    }
    const tab = this.tab();
    const dp = tab ? detailPane(tab) : null;
    if (dp) {
      if (this.isKnownNonRightEdge(tab, dp.pane)) {
        this.provisionalFocus();
        return;
      }
      this.focusList(cx);
      return;
    }
    this.provisionalFocus();
  }

  showsFocus() {
    const unchanged = this.appFocusWhere == null || JSON.stringify(focused()) === this.appFocusWhere;
    const has = (this.handle.is_focused() || this.typing) && unchanged;
    if (!has) {
      this.viaApp = false;
      this.appFocusWhere = null;
    }
    return has && (this.viaApp || Boolean(detailSlot()));
  }

  revealRow(idx) {
    if (idx >= 0) this.scroll.reveal(idx, { margin: CMD_ROW });
  }

  cycleScope(cx) {
    const tabId = this.tab();
    if (!tabId || this.tabSessions.length <= 1) return;
    const cur = this.scopeByTab[tabId] || "focused";
    const order = ["focused", "tab", ...this.tabSessions.map((s) => `session:${s.key}`)];
    const at = order.indexOf(cur);
    this.scopeByTab[tabId] = order[(at + 1) % order.length];
    this.refresh(cx, { quiet: false });
  }

  toggleFailedOnly(cx) {
    this.failedOnly = !this.failedOnly;
    this.cmdList.rebuild(this.query, this.failedOnly, Boolean(shared(REVERSE_KEY)));
    const shown = this.cmdList.shownCommand();
    if (shown) this.selectCommandRow(shown, cx, { open: false });
    cx.notify();
  }

  toggleOrder(cx) {
    const next = !shared(REVERSE_KEY);
    setShared(REVERSE_KEY, next);
    this.cmdList.rebuild(this.query, this.failedOnly, next);
    const shown = this.cmdList.shownCommand();
    if (shown) this.selectCommandRow(shown, cx, { open: false });
    cx.notify();
  }

  toggleGoals(cx) {
    const nextOff = !shared(GOALS_OFF_KEY);
    setShared(GOALS_OFF_KEY, nextOff);
    if (!nextOff) {
      const tabId = this.ctx?.tabId ?? this.tab();
      if (tabId) this.queueGoals(cx, tabId);
    }
    cx.notify();
  }

  handleSidebarKey(e, cx) {
    if (this.typing) {
      if (e.key === "escape") {
        this.typing = false;
        this.handle.focus();
        return true;
      }
      return false;
    }
    const k = keyName(e);
    if (!k) return false;
    const cl = this.cmdList;
    if (k === "escape") {
      if (hideLayoutDetail()) return true;
      const tab = this.tab();
      const pane = detailPane(tab);
      if (!pane) return false;
      if (this.opening?.tab === tab) this.opening = null;
      run("pane.close", { pane: pane.pane });
      return true;
    }
    if (k === "/") {
      this.searchInput.focus();
      return true;
    }
    if (k === "j" || k === "down") {
      const r = cl.step(1);
      if (r) this.selectCommandRow(r, cx);
      return true;
    }
    if (k === "k" || k === "up") {
      const r = cl.step(-1);
      if (r) this.selectCommandRow(r, cx);
      return true;
    }
    if (k === "g" || k === "home") {
      const r = cl.edge(false);
      if (r) this.selectCommandRow(r, cx);
      return true;
    }
    if (k === "G" || k === "end") {
      const r = cl.edge(true);
      if (r) this.selectCommandRow(r, cx);
      return true;
    }
    if (k === "enter") {
      const r = cl.shownCommand();
      if (r) this.selectCommandRow(r, cx, { open: true });
      return true;
    }
    if (k === "c") {
      const r = cl.shownCommand();
      if (r?.cmd?.command) {
        cx.write_to_clipboard(r.cmd.command);
        this.flash("Copied command");
      }
      return true;
    }
    if (k === "f") {
      this.toggleFailedOnly(cx);
      return true;
    }
    if (k === "o") {
      this.toggleOrder(cx);
      return true;
    }
    if (k === "e") {
      this.toggleGoals(cx);
      return true;
    }
    if (k === "r") {
      this.refresh(cx, { quiet: false });
      return true;
    }
    if (k === "?") {
      toggleKeysOverlay("Session Commands: list", [
        {
          title: "Navigation",
          keys: [
            { caps: ["j", "k"], label: "move up / down" },
            { caps: ["g", "G"], label: "first / last command" },
            { caps: ["/"], label: "filter commands & output" },
          ],
        },
        {
          title: "Actions",
          keys: [
            { caps: ["enter"], label: "open command detail pane" },
            { caps: ["esc"], label: "close command detail pane" },
            { caps: ["c"], label: "copy selected command" },
            { caps: ["e"], label: "toggle goals / raw commands" },
            { caps: ["f"], label: "toggle failed only" },
            { caps: ["o"], label: "toggle chronological / newest first" },
            { caps: ["r"], label: "refresh" },
            { caps: ["?"], label: "all keys" },
          ],
        },
      ]);
      return true;
    }
    return false;
  }

  renderSidebar(cx) {
    if (!checking() && this.stale()) this.kick?.();
    const t = theme();
    const focusedNow = this.showsFocus();
    const cl = this.cmdList;
    const rows = cl.rows;
    const reverse = Boolean(shared(REVERSE_KEY));
    const goalMode = goalsModeOn();
    const activeTab = this.tab();
    const font = settings().font_family ?? "JetBrains Mono";

    this.scroll.measure(rows.map((row) => CMD_ROW + (row.showPromptDivider ? PROMPT_DIVIDER_H : 0)));

    const ctx = {
      t,
      font,
      selected: cl.selected,
      focused: focusedNow,
      goalMode,
      goalFor: (id) => (activeTab ? goalFor(activeTab, id) : null),
      onClick: (row, _e, cx) => {
        this.selectCommandRow(row, cx, { open: true });
        this.focusHere(cx);
        cx.notify();
      },
    };

    const primary = this.resolvedSessions[0] ?? null;
    const curScope = (this.tab() && this.scopeByTab[this.tab()]) || "focused";
    let scopePill = null;
    if (this.tabSessions.length > 1) {
      scopePill = curScope === "tab" ? `All (${this.tabSessions.length})` : curScope === "focused" ? "Focused" : "Session";
    }

    const sessionTitle = curScope === "tab" && this.tabSessions.length > 1
      ? `${this.tabSessions.length} tab sessions`
      : primary?.title || "Session Commands";
    const sessionTooltip = this.resolvedSessions.length
      ? this.resolvedSessions.map((s) => `${s.isSubagent ? "↳ " : ""}${s.provider}: ${s.title}${s.subagentSource ? ` (${s.subagentSource})` : ""}`).join("\n")
      : null;

    const emptyText = this.error
      ? this.error
      : !this.ctx?.candidates?.length
        ? "No agent session in this tab"
        : this.loading
          ? "Scanning session…"
          : this.failedOnly
            ? "No failed commands"
            : this.query
              ? "No matching commands"
              : "No commands recorded in this session";

    const chips = [
      { caps: ["j", "k"], label: "move" },
      { caps: ["enter"], label: "inspect" },
      { caps: ["e"], label: goalMode ? "raw" : "goals" },
      { caps: ["f"], label: this.failedOnly ? "all" : "failed" },
      { caps: ["/"], label: "filter" },
    ];

    return stroke(v_flex()
      .id("session-commands")
      .size_full()
      .min_h(0)
      .rounded(RADIUS.md)
      .overflow_hidden()
      .bg(t.background), t, focusedNow)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => {
        this.focusHere(cx);
        cx.notify();
      })
      .on_size_change((size, cx) => {
        if (size.width === this.width) return;
        this.width = size.width;
        cx.notify();
      })
      .on_key_down((e, cx) => {
        if (!this.handleSidebarKey(e, cx)) return;
        this.flashText = null;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        commandsHeader(t, {
          provider: curScope === "tab" ? null : primary?.provider ?? null,
          sessionTitle,
          sessionTooltip,
          scopePill,
          scopeTip: "Click to cycle Focused / All in tab / specific session",
          onScope: (cx) => this.cycleScope(cx),
          total: cl.totalCount(),
          failed: cl.failedCount(),
          running: cl.runningCount(),
          failedOnly: this.failedOnly,
          onToggleFailed: (cx) => this.toggleFailedOnly(cx),
          goalMode,
          costTip: costSummary(shared(COST_KEY), activeTab),
          onToggleGoals: (cx) => this.toggleGoals(cx),
          reverse,
          onToggleOrder: (cx) => this.toggleOrder(cx),
          loading: this.loading,
          onRefresh: (cx) => this.refresh(cx, { quiet: false }),
        }),
      )
      .child(
        searchBar(t, {
          inputState: this.searchInput,
          query: this.query,
          typing: this.typing,
          onClear: (cx) => {
            this.query = "";
            this.searchInput.set_value("");
            cl.rebuild("", this.failedOnly, reverse);
            cx.notify();
          },
        }),
      )
      .child(
        rows.length > 0
          ? div().flex_1().min_h(0).flex().flex_col().py(4).child(this.scroll.view(t, (i) => renderCommandRow(rows[i], ctx)))
          : v_flex().flex_1().items_center().justify_center().px(16).text_size(12).text_color(this.error ? t.ansi1 : t.dim).child(emptyText),
      )
      .child(
        footer(t, {
          flash: this.flashText,
          chips,
          width: this.width,
          onKeys: () => this.handleSidebarKey({ key: "?", modifiers: {} }, cx),
          id: "cmd-keys-button",
        }),
      );
  }

  // =========================================================================
  // DETAIL PANE MODE
  // =========================================================================

  initDetail(p, cx) {
    this.tabId = this.mode === "layout-detail" ? layoutDetailTab() : p.tab ?? null;
    this.view = null;
    this.detail = null;
    this.detailProblem = null;
    this.seq = 0;
    this.showing = 0;
    this.loading = false;
    this.detailSeq = 0;
    this.width = shared(PANE_WIDTH_KEY) ?? 0;
    this.dark = isDark(theme().background);
    this.cmdEditor = null;
    this.outEditor = null;
    this.editorMetaKey = null;

    if (checking()) return;

    this.kick = this.makeDebounce(cx, (cx) => this.syncDetail(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          const mine = this.myPane();
          if ((mine && focused()?.pane === mine) || (this.mode === "layout-detail" && layoutDetailTab())) {
            takeKeyboard(this, cx, { tab: this.tabId, role: "detail" });
          }
        } else if (cmd === "close") this.closeDetailPane();
        else if (cmd.startsWith("key:")) this.handleDetailKey(keyEvent(cmd.slice(4)), cx);
        cx.notify();
      }
    });

    this.syncDetail(cx);
  }

  myPane() {
    return detailPane(this.tabId)?.pane ?? null;
  }

  focusDetailPane(cx) {
    const me = this.myPane();
    if (me) safeRun("pane.focus", { pane: me });
    takeKeyboard(this, cx, { tab: this.tabId, role: "detail" });
  }

  focusDetailHere(cx) {
    if (this.myPane() && focused()?.pane === this.myPane()) this.handle.focus();
    else this.focusDetailPane(cx);
  }

  closeDetailPane() {
    if (this.mode === "layout-detail") {
      hideLayoutDetail();
      return;
    }
    const p = detailPane(this.tabId);
    if (p) run("pane.close", { pane: p.pane });
  }

  explainCommand(view, cx) {
    const command = typeof view?.command === "string" ? view.command : "";
    const tab = this.tabId;
    if (checking() || !tab || !view?.id) return;
    if (!command.trim()) {
      setExplanation(tab, view.id, { state: "error", error: "No command text to explain." });
      cx.notify();
      return;
    }
    if (explanationIn(tab, view.id)?.state === "loading") return;
    setExplanation(tab, view.id, { state: "loading" });
    cx.notify();

    cx.spawn(async (cx) => {
      let requestFile = null;
      try {
        requestFile = await createExplanationRequest(command);
        enqueueExplanation({
          id: `explain-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          tab,
          commandId: view.id,
          requestFile,
          state: "queued",
          at: Date.now(),
        });
      } catch (e) {
        if (requestFile) await exec("rm", ["-f", requestFile]).catch(() => null);
        setExplanation(tab, view.id, { state: "error", error: String(e?.message ?? e) });
      } finally {
        cx.notify();
      }
    });
  }

  syncEditors(force = false) {
    if (checking()) return;
    const d = this.detail ?? this.view;
    if (!d) {
      this.releaseEditors();
      this.editorMetaKey = null;
      return;
    }
    const wrapOut = !shared(WRAP_OFF_KEY);
    const font = settings().font_family ?? "JetBrains Mono";
    const fontSize = Math.max(11, Math.min(16, (settings().font_size ?? 13) - 1));
    const cmdText = d.command ?? "";
    const outText = d.output ?? "";
    const metaKey = `${d.id}|${wrapOut}|${font}|${fontSize}|${this.dark}`;
    if (!force && this.editorMetaKey === metaKey && this.cmdEditor && (this.outEditor || !outText)) {
      if (this.cmdEditor.value() !== cmdText) this.cmdEditor.set_value(cmdText);
      if (outText && this.outEditor && this.outEditor.value() !== outText) this.outEditor.set_value(outText);
      return;
    }
    this.releaseEditors();
    this.editorMetaKey = metaKey;
    const syn = editorSyntax(theme());
    const cmdLines = cmdText ? cmdText.split(/\r?\n/).length : 1;
    this.cmdEditor = EditorState.new({
      language: "bash",
      value: cmdText,
      readonly: true,
      line_numbers: cmdLines > 1,
      folding: false,
      soft_wrap: true,
      font_family: font,
      font_size: fontSize,
      syntax: syn,
    });
    if (outText) {
      this.outEditor = EditorState.new({
        language: "txt",
        value: outText,
        readonly: true,
        line_numbers: true,
        folding: false,
        soft_wrap: wrapOut,
        font_family: font,
        font_size: fontSize,
        syntax: syn,
      });
    }
  }

  syncDetail(cx) {
    if (this.mode === "layout-detail") {
      const tab = layoutDetailTab();
      if (tab !== this.tabId) {
        this.tabId = tab;
        this.detailSeq++;
        this.seq = 0;
        this.showing = 0;
        this.view = null;
        this.detail = null;
        this.detailProblem = null;
        this.loading = false;
        this.flashText = null;
        this.releaseEditors();
      }
    }
    const nowDark = isDark(theme().background);
    const themeChanged = nowDark !== this.dark;
    if (themeChanged) this.dark = nowDark;

    const stored = viewIn(this.tabId);
    if ((stored?.seq ?? 0) === this.seq && !themeChanged) return;
    const fresh = (stored?.showing ?? 0) !== this.showing;
    this.seq = stored?.seq ?? 0;
    this.showing = stored?.showing ?? 0;
    if (stored?.focus) this.focusDetailPane(cx);
    const view = liveView(stored);
    const same = !fresh && sameCommand(view, this.view);
    const changed = !same || (view && !sameShown(view, this.view));
    this.view = view;
    if (!same) {
      this.detail = null;
      this.detailProblem = null;
      this.releaseEditors();
      this.editorMetaKey = null;
    }
    if (!view) {
      this.detail = null;
      this.releaseEditors();
      return;
    }
    // Prepare the command editor before fetching output; rendering must not create retained state.
    this.syncEditors(themeChanged);
    if (changed) {
      this.loadSingleCommand(cx, { quiet: same });
    }
  }

  loadSingleCommand(cx, { quiet = false } = {}) {
    const view = this.view;
    if (!view || !view.queryPayload) return;
    const seq = ++this.detailSeq;
    this.detailProblem = null;
    if (!quiet) this.loading = true;
    const payload = {
      ...view.queryPayload,
      onlyCommand: view.id,
    };

    cx.spawn(async (cx) => {
      try {
        const res = await runExtractor(payload, view.on ?? null);
        const cmd = res.command ?? null;
        if (seq !== this.detailSeq || !sameCommand(this.view, view)) return;
        if (cmd) {
          this.detail = {
            ...view,
            ...cmd,
            cwdDisplay: displayPath(cmd.cwd, null, view.on ? null : home()),
          };
          this.syncEditors();
        } else {
          this.detailProblem = "Command result is no longer in the session history.";
        }
      } catch (e) {
        if (seq === this.detailSeq && sameCommand(this.view, view)) {
          this.detailProblem = `Couldn't load output: ${String(e?.message ?? e)}`;
        }
      } finally {
        if (seq === this.detailSeq) {
          this.loading = false;
          notifyDetailRedraw(this.tabId, seq);
          cx.notify();
        }
      }
    });
  }

  stepCommand(delta, cx) {
    if (!this.view || !this.tabId) return;
    const tab = this.tabId;
    const seq = sendAsk(tab, delta > 0 ? "next" : "prev", this.view);
    cx.spawn(async (cx) => {
      for (let i = 0; i < 40 && this.tabId === tab && (answerIn(tab)?.seq ?? 0) < seq; i++) await cx.sleep(50);
      if (this.tabId !== tab) return;
      const ans = answerIn(tab);
      if (ans?.seq === seq && ans.msg) this.flash(ans.msg);
      this.syncDetail(cx);
      cx.notify();
    });
  }

  reloadDetail(cx) {
    if (!this.view) return;
    this.loadSingleCommand(cx, { quiet: false });
    if (this.tabId) sendAsk(this.tabId, "reload", this.view);
  }

  toggleWrap(cx) {
    setShared(WRAP_OFF_KEY, !shared(WRAP_OFF_KEY));
    this.syncEditors(true);
    cx.notify();
  }

  handleDetailKey(e, cx) {
    const k = keyName(e);
    if (!k) return false;
    const cur = this.detail ?? this.view;
    if (k === "escape") {
      this.closeDetailPane();
      return true;
    }
    if (k === "J") {
      this.stepCommand(1, cx);
      return true;
    }
    if (k === "K") {
      this.stepCommand(-1, cx);
      return true;
    }
    if (k === "c") {
      if (cur?.command) {
        cx.write_to_clipboard(cur.command);
        this.flash("Copied command");
      }
      return true;
    }
    if (k === "y") {
      const text = this.detail?.output ?? cur?.outputPreview ?? "";
      if (text) {
        cx.write_to_clipboard(text);
        this.flash("Copied output");
      } else {
        this.flash("No output to copy");
      }
      return true;
    }
    if (k === "w") {
      this.toggleWrap(cx);
      return true;
    }
    if (k === "r") {
      this.reloadDetail(cx);
      return true;
    }
    if (k === "?") {
      toggleKeysOverlay("Session Commands: detail pane", [
        {
          title: "Detail Pane",
          keys: [
            { caps: ["J", "K"], label: "next / previous command" },
            { caps: ["esc"], label: "close detail pane" },
            { caps: ["c"], label: "copy command" },
            { caps: ["y"], label: "copy output" },
            { caps: ["w"], label: "toggle output line wrap" },
            { caps: ["r"], label: "reload" },
            { caps: ["?"], label: "all keys" },
          ],
        },
      ]);
      return true;
    }
    return false;
  }

  renderDetail(cx) {
    if (this.mode === "layout-detail" && layoutDetailTab() !== this.tabId) {
      this.kick?.();
      return div();
    }
    if (!checking() && ((viewIn(this.tabId)?.seq ?? 0) !== this.seq || isDark(theme().background) !== this.dark)) {
      this.kick?.();
    }
    const t = theme();
    const cur = this.detail ?? this.view;
    const explanation = cur ? explanationIn(this.tabId, cur.id) : null;
    const explainLabel = explanation?.state === "loading" ? "Explaining…"
      : explanation?.state === "ready" ? "Explain again"
        : explanation?.state === "error" ? "Retry explain" : "Explain";
    const wrapOn = !shared(WRAP_OFF_KEY);

    const cmdText = cur?.command ?? "";
    const rawLines = cmdText ? cmdText.split(/\r?\n/) : [""];
    const cmdLines = rawLines.length;
    const fontSize = Math.max(11, Math.min(16, (settings().font_size ?? 13) - 1));
    const gutterW = cmdLines > 1 ? 46 : 18;
    const availW = Math.max(160, (this.width || 460) - gutterW - 18);
    const cols = Math.max(16, Math.floor(availW / (fontSize * 0.62)));
    let visualLines = 0;
    for (const ln of rawLines) {
      visualLines += Math.max(1, Math.ceil(Math.max(1, ln.length) / cols));
    }
    const lineH = Math.ceil(fontSize * 1.55);
    const cmdHeight = Math.min(220, Math.max(40, visualLines * lineH + 18));

    const hasOut = Boolean(this.detail?.output);
    const hasErr = Boolean(cur?.error);
    const isPending = Boolean(cur && statusMeta(cur).running && !this.detailProblem);
    const outEmptyMsg = this.detailProblem ?? (isPending
      ? "Waiting for response…"
      : this.loading
        ? "Loading output…"
        : "(no output)");

    let body;
    if (!cur) {
      body = v_flex()
        .flex_1()
        .items_center()
        .justify_center()
        .gap(4)
        .text_color(t.dim)
        .child(div().child("No command selected"))
        .child(div().text_size(12).child("Click a command in the Commands panel."));
    } else {
      body = v_flex()
        .flex_1()
        .min_h(0)
        .child(
          metadataStrip(t, cur, {
            onCopyCwd: (cwd, cx) => {
              cx.write_to_clipboard(cwd);
              this.flash("Copied directory path");
              cx.notify();
            },
            onCopyCallId: (cid, cx) => {
              cx.write_to_clipboard(cid);
              this.flash("Copied call ID");
              cx.notify();
            },
            onOpenPath: (p, cx) => {
              openOrCopyPath(p, cur.cwd, cur.on ?? null, cx, (m) => this.flash(m));
              cx.notify();
            },
          }),
        )
        .child(
          sectionHeader(t, "cmd-sec-command", "COMMAND", {
            subtitle: cmdLines > 1 ? `${cmdLines} lines` : null,
            actions: [
              actionPill(
                t,
                "cmd-explain",
                explainLabel,
                "Run a no-tools Haiku session in the archive; only its one-sentence result appears here. The command text is sent to OpenCode.",
                (cx) => this.explainCommand(cur, cx),
                { active: explanation?.state === "loading" },
              ),
              actionPill(t, "cmd-copy-command", "Copy", "Copy command (c)", (cx) => {
                cx.write_to_clipboard(cur.command ?? "");
                this.flash("Copied command");
                cx.notify();
              }),
            ],
          }),
        )
        .child(
          div()
            .id("cmd-editor-wrap")
            .flex_none()
            .h(cmdHeight)
            .w_full()
            .overflow_hidden()
            .border_b(1)
            .border_color(strokeColor(t))
            .when(Boolean(this.cmdEditor), (e) => e.child(Editor.new(this.cmdEditor).size_full()))
            .when(!this.cmdEditor, (e) =>
              e.px(14).py(8).font_family(settings().font_family ?? "JetBrains Mono").text_size(12).child(cur.command ?? ""),
            ),
        )
        .when(Boolean(explanation), (e) =>
          e.child(
            v_flex()
              .id("cmd-explanation")
              .flex_none()
              .border_b(1)
              .border_color(strokeColor(t))
              .child(
                sectionHeader(t, "cmd-sec-explanation", "EXPLANATION", {
                  subtitle: explanation.state === "ready" ? "Haiku · archived" : null,
                  warn: explanation.state === "error" ? "failed" : null,
                }),
              )
              .child(
                explanation.state === "loading"
                  ? h_flex()
                      .id("cmd-explanation-loading")
                      .flex_none()
                      .gap(8)
                      .items_center()
                      .px(14)
                      .py(9)
                      .text_size(12)
                      .text_color(t.muted)
                      .child(svg("mods/herdr-plus-commands/icons/spinner.svg").size(14).flex_none().text_color(t.working).spin(900))
                      .child("Explaining in an archived session…")
                  : div()
                      .id(explanation.state === "ready" ? "cmd-explanation-text" : "cmd-explanation-error")
                      .flex_none()
                      .px(14)
                      .py(9)
                      .text_size(12)
                      .text_color(explanation.state === "error" ? t.ansi1 : t.foreground)
                      .child(explanation.text ?? explanation.error ?? "No explanation returned."),
              ),
          ),
        )
        .child(
          sectionHeader(t, "cmd-sec-output", "OUTPUT", {
            subtitle: statsSummary(cur),
            warn: cur.outputTruncated ? "truncated" : null,
            actions: [
              actionPill(t, "cmd-toggle-wrap", "Wrap", "Toggle line wrap (w)", (cx) => this.toggleWrap(cx), {
                active: wrapOn,
              }),
              actionPill(t, "cmd-copy-output", "Copy", "Copy output (y)", (cx) => {
                const txt = this.detail?.output ?? cur.outputPreview ?? "";
                if (txt) {
                  cx.write_to_clipboard(txt);
                  this.flash("Copied output");
                } else {
                  this.flash("No output to copy");
                }
                cx.notify();
              }),
            ],
          }),
        )
        .when(hasErr, (e) =>
          e.child(
            div()
              .flex_none()
              .px(14)
              .py(6)
              .border_b(1)
              .border_color(strokeColor(t))
              .bg(`${t.ansi1}18`)
              .font_family(settings().font_family ?? "JetBrains Mono")
              .text_size(12)
              .text_color(t.ansi1)
              .child(cur.error),
          ),
        )
        .child(
          hasOut && this.outEditor
            ? v_flex().flex_1().min_h(0).child(Editor.new(this.outEditor).flex_1().min_h(0))
            : v_flex()
                .flex_1()
                .min_h(0)
                .gap(8)
                .items_center()
                .justify_center()
                .text_size(12)
                .text_color(this.detailProblem ? t.ansi1 : isPending ? t.working : t.dim)
                .when(isPending, (e) =>
                  e.child(svg("mods/herdr-plus-commands/icons/spinner.svg").size(16).flex_none().text_color(t.working).spin(900)),
                )
                .child(outEmptyMsg),
        );
    }

    const chips = cur
      ? [
          { caps: ["J", "K"], label: "next / prev" },
          { caps: ["c"], label: "copy cmd" },
          { caps: ["y"], label: "copy out" },
          { caps: ["w"], label: wrapOn ? "nowrap" : "wrap" },
        ]
      : [];

    return v_flex()
      .id("session-commands-detail")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .when(this.mode === "layout-detail", (el) =>
        stroke(el.rounded(RADIUS.md).overflow_hidden(), t),
      )
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => {
        this.focusDetailHere(cx);
        cx.notify();
      })
      .on_size_change((size, cx) => {
        if (size.width === this.width) return;
        this.width = size.width;
        if (Math.abs((shared(PANE_WIDTH_KEY) ?? 0) - size.width) > 20) {
          setShared(PANE_WIDTH_KEY, Math.round(size.width));
        }
        cx.notify();
      })
      .on_key_down((e, cx) => {
        if (!this.handleDetailKey(e, cx)) return;
        this.flashText = null;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        detailHeader(t, cur, {
          loading: this.loading,
          canPrev: Boolean(this.view?.hasPrev),
          canNext: Boolean(this.view?.hasNext),
          onPrev: (cx) => this.stepCommand(-1, cx),
          onNext: (cx) => this.stepCommand(1, cx),
          onClose: () => this.closeDetailPane(),
        }),
      )
      .child(body)
      .child(
        footer(t, {
          flash: this.flashText,
          chips,
          width: this.width,
          onKeys: () => this.handleDetailKey({ key: "?", modifiers: {} }, cx),
          id: "cmd-detail-keys-button",
        }),
      );
  }

  // =========================================================================
  // KEYS OVERLAY MODE
  // =========================================================================

  renderKeys() {
    const t = theme();
    const p = this.given ?? {};
    return v_flex()
      .id("cmd-keys-overlay")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        const k = e.modifiers?.shift && e.key === "/" ? "?" : e.key;
        if (k === "escape" || k === "?") {
          closeOverlay(p.overlay);
          cx.stop_propagation();
        }
      })
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(p.title ?? "Keys"))
          .child(keycap(t, "escape"))
          .child(keycap(t, "?")),
      )
      .child(
        v_flex()
          .id("cmd-keys-groups")
          .flex_1()
          .min_h(0)
          .gap(12)
          .overflow_y_scrollbar()
          .children(
            (p.groups ?? []).map((g, gi) =>
              v_flex()
                .gap(2)
                .child(
                  div()
                    .h(20)
                    .text_size(11)
                    .font_semibold()
                    .text_color(gi === 0 ? t.accent : t.muted)
                    .child(g.title.toUpperCase()),
                )
                .children(
                  g.keys.map((k) =>
                    h_flex()
                      .h(22)
                      .gap(10)
                      .items_center()
                      .child(h_flex().w(104).flex_none().gap(3).children(k.caps.map((c) => keycap(t, c, { size: 11 }))))
                      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(k.label)),
                  ),
                ),
            ),
          ),
      );
  }

  render(cx) {
    if (this.mode === "keys") return this.renderKeys();
    if (this.mode === "detail" || this.mode === "layout-detail") return this.renderDetail(cx);
    return this.renderSidebar(cx);
  }
}
