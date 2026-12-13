// Agent Session Changes mod (`herdr-plus-edits`):
// - mode "sidebar" (default in herdr-plus panel-body): lists files touched by the
//   active tab's agent session(s) and sub-agents, with cumulative counts.
// - mode "diff" (companion tab pane via props { mode: "diff", tab }): full-height
//   cumulative unified diff viewer matching gitview-diff's look and feel.
// - mode "keys": keymap reference dialog opened via `?`.

import { View, div } from "gpui-kit";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import { v_flex, h_flex, InputState, TextView } from "gpui-base";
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
} from "herdr";
import { FileList, isDark, sameFile, sameShown } from "./model.js";
import { Scroller } from "./_kit/scroller.js";
import {
  DIFF_ROW,
  LIST_ROW,
  contentWidth,
  diffHeader,
  filesHeader,
  footer,
  keycap,
  renderDiffRow,
  renderListRow,
  searchBar,
} from "./chrome.js";

const VIEWS_KEY = "herdr-plus-edits.views";
const ASK_KEY = "herdr-plus-edits.ask";
const ANSWER_KEY = "herdr-plus-edits.answer";
const TREE_KEY = "herdr-plus-edits.tree";
const PREVIEW_OFF_KEY = "herdr-plus-edits.previewOff";
const KEYS_OVERLAY_KEY = "herdr-plus-edits.keys";
const PANE_WIDTH_KEY = "herdr-plus-edits.paneWidth";

const EXEC_TIMEOUT_MS = 45000;
const ASK_TTL_MS = 10000;
const EMPTY_DIFF = { rows: [] };
const MARKDOWN_EXTS = new Set(["md", "markdown", "mdx"]);

const liveTabs = () => new Set(spaces().flatMap((s) => (s.tabs ?? []).map((t) => t.id)));
const onlyLive = (all, live) => Object.fromEntries(Object.entries(all ?? {}).filter(([k]) => live.has(k)));

function viewIn(tab) {
  return tab ? ((shared(VIEWS_KEY) ?? {})[tab] ?? null) : null;
}

const liveView = (v) => (v && !v.empty && v.path ? v : null);

function setView(tab, view) {
  const live = liveTabs();
  const all = onlyLive(shared(VIEWS_KEY), live);
  const before = all[tab];
  const seq = (before?.seq ?? 0) + 1;
  const showing = (before?.showing ?? 0) + (sameFile(liveView(before), view) ? 0 : 1);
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

function diffPane(tab) {
  return tab ? (panes().find((p) => p.tab === tab && p.mod === "herdr-plus-edits") ?? null) : null;
}

function slotPath(node, modId, trail = []) {
  if (!node) return null;
  const here = [...trail, node];
  if (node.content?.mod === modId) return here;
  for (const child of node.children ?? []) {
    const found = slotPath(child, modId, here);
    if (found) return found;
  }
  return null;
}

function panelState() {
  const path = slotPath(layout(), "herdr-plus-edits");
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

function isMarkdownFile(path) {
  const ext = /\.([^./]+)$/.exec(path ?? "")?.[1]?.toLowerCase();
  return Boolean(ext && MARKDOWN_EXTS.has(ext));
}

function detectProvider(pane, term) {
  const k = pane?.program?.key;
  if (k === "opencode" || k === "copilot" || k === "claude") return k;
  const app = term?.status?.app || term?.agent || pane?.app;
  if (app === "opencode" || app === "copilot") return app;
  if (app === "claude" || app === "claude-code") return "claude";
  const argv = [...(term?.foreground?.argv ?? []), ...(term?.argv ?? [])];
  for (const a of argv) {
    if (typeof a !== "string") continue;
    const base = a.split(/[\\/]/).pop()?.toLowerCase();
    if (base === "opencode" || base === "copilot" || base === "claude") return base;
  }
  return null;
}

function extractSessionId(term) {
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
      if ((a === "-s" || a === "--session" || a === "--resume" || a === "--session-id") && typeof argv[i + 1] === "string") {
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
      sessionId: extractSessionId(term),
      titles: [p.title, term?.title, term?.status?.title].filter(Boolean),
      cwd: p.cwd || term?.cwd || space?.folder || "",
      createdMs: term?.created_at ?? term?.started_at ?? null,
      isSubagent: false,
      parentTerminal: null,
    });
  }

  // Include live `hc` child terminals whose parent chain leads to a tab terminal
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
            sessionId: extractSessionId(tm),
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

function takeKeyboard(view, cx) {
  const where = JSON.stringify(focused());
  const arrival = (view.arrival = {});
  try { view.handle.focus(); } catch { /* not mounted yet */ }
  cx.spawn(async (cx) => {
    let held = 0;
    for (let step = 0; step < 10 && view.arrival === arrival; step++) {
      await cx.sleep(100);
      if (view.arrival !== arrival || JSON.stringify(focused()) !== where) break;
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
    mod: "herdr-plus-edits",
    kind: "dialog",
    width: 480,
    height: Math.min(600, 96 + rows * 24 + groups.length * 14),
    props: { mode: "keys", title, groups },
  });
}

async function openInBetterFiles(absPath, machine, flash) {
  if (!absPath) return;
  if (machine) {
    flash("File viewer supports local files only");
    return;
  }
  const text = await readTextFile(absPath, { on: null }).catch(() => null);
  if (text === null) {
    flash("File does not exist on disk");
    return;
  }
  const space = spaces().find((s) => s.active)?.id;
  if (!space) return;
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
}

// ---------------------------------------------------------------------------
// Python runner
// ---------------------------------------------------------------------------

let cachedScriptSource = null;

async function runExtractor(payload, machine = null) {
  const scriptPath = `${appHome()}/mods/herdr-plus-edits/extract_session_changes.py`;
  const arg = JSON.stringify(payload);
  let res;
  if (machine) {
    if (!cachedScriptSource) {
      cachedScriptSource = await readTextFile(scriptPath).catch(() => null);
    }
    if (!cachedScriptSource) throw new Error("Unable to read extract_session_changes.py");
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
// View Class (dispatches sidebar / diff / keys modes)
// ---------------------------------------------------------------------------

export default class SessionChanges extends View {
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

    if (this.mode === "diff") {
      this.initDiff(p, cx);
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
  }

  // =========================================================================
  // SIDEBAR MODE
  // =========================================================================

  panelShown() { return Boolean(this.overlay || panelState()?.shown); }

  initSidebar(cx) {
    this.scroll = new Scroller("sc-list");
    this.width = 0;
    this.query = "";
    this.typing = false;
    this.searchInput = InputState.new({ placeholder: "Filter changed files…" });
    this.searchInput.on("change", (_e, cx) => {
      this.query = this.searchInput.value();
      if (this.fileList) {
        this.fileList.rebuild(Boolean(shared(TREE_KEY)), this.query);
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
    this.resolvedSessions = [];
    this.tabSessions = [];
    this.fileList = new FileList([], { homeDir: home(), tree: Boolean(shared(TREE_KEY)) });
    this.loading = false;
    this.error = null;
    this.lastFetchAt = 0;
    this.fetchSeq = 0;
    this.openSeq = 0;
    this.opening = null;
    this.seenAsks = {};
    this.wasShown = null;
    this.wasSpace = null;
    this.lastCtxKey = null;
    this.lastTabId = null;

    if (checking()) return;

    this.kick = this.makeDebounce(cx, (cx) => this.notice(cx));
    cx.timer.every(800, (cx) => {
      if (this.stale()) {
        this.notice(cx);
        cx.notify();
      }
    });
    cx.timer.every(5000, (cx) => {
      if (this.panelShown() && this.tab() && !this.loading) {
        this.refresh(cx, { quiet: true });
      }
    });

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.viaApp = true;
          takeKeyboard(this, cx);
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

  tab() {
    return focused()?.tab ?? null;
  }

  sidebarContext() {
    const f = focused();
    const tabId = f?.tab ?? null;
    const space = spaces().find((s) => s.active) ?? null;
    const candidates = buildTabCandidates(tabId);
    const agentTerms = new Set(candidates.filter((c) => !c.isSubagent).map((c) => c.terminal));
    if (f?.terminal && agentTerms.has(f.terminal)) {
      this.lastAgentByTab[tabId] = f.terminal;
    }
    const preferredTerminal =
      (this.lastAgentByTab[tabId] && candidates.some((c) => c.terminal === this.lastAgentByTab[tabId])
        ? this.lastAgentByTab[tabId]
        : null) ?? candidates[0]?.terminal ?? null;
    const scope = (tabId && this.scopeByTab[tabId]) || "focused";
    const key = JSON.stringify({
      tabId,
      machine: space?.machine ?? null,
      scope,
      preferredTerminal,
      candidates: candidates.map((c) => [c.terminal, c.provider, c.sessionId, c.cwd, c.titles[0] ?? "", c.parentTerminal]),
    });
    return {
      tabId,
      spaceId: space?.id ?? null,
      machine: space?.machine ?? null,
      folder: candidates.find((c) => c.terminal === preferredTerminal)?.cwd || space?.folder || null,
      candidates,
      preferredTerminal,
      scope,
      key,
    };
  }

  activeSpaceDiffPanes() {
    const sp = spaces().find((s) => s.active);
    if (!sp) return [];
    const ids = new Set((sp.tabs ?? []).map((t) => t.id));
    return panes().filter((p) => p.mod === "herdr-plus-edits" && ids.has(p.tab));
  }

  stale() {
    const p = panelState();
    const nowShown = Boolean(this.overlay || p?.shown);
    const sp = spaces().find((s) => s.active) ?? null;
    const nowSpace = sp?.id ?? null;
    if (nowShown !== this.wasShown) return true;
    if (!nowShown && this.activeSpaceDiffPanes().length > 0) return true;
    if (!nowShown) return false;
    const tabId = this.tab();
    if (tabId !== this.lastTabId) return true;
    if (askIn(tabId)) return true;
    const ctx = this.sidebarContext();
    if (ctx.key !== this.lastCtxKey) return true;
    return false;
  }

  notice(cx) {
    const p = panelState();
    const nowShown = Boolean(this.overlay || p?.shown);
    const sp = spaces().find((s) => s.active) ?? null;
    const nowSpace = sp?.id ?? null;
    const wasShown = this.wasShown;
    const wasSpace = this.wasSpace;
    this.wasShown = nowShown;
    this.wasSpace = nowSpace;

    if (!nowShown) {
      // Condition 4 & 5: close all session-changes diff panes in active space when hidden or switched
      const movedSpace = wasSpace !== null && nowSpace !== wasSpace;
      if (!movedSpace) {
        for (const dp of this.activeSpaceDiffPanes()) {
          run("pane.close", { pane: dp.pane });
        }
      }
      return;
    }

    const edgeShown = wasShown !== true;
    const ctx = this.sidebarContext();
    const keyChanged = ctx.key !== this.lastCtxKey;
    this.lastTabId = ctx.tabId;

    if (keyChanged || (edgeShown && Date.now() - this.lastFetchAt > 1000)) {
      this.refresh(cx, { quiet: !keyChanged && !edgeShown });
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
    if ((a.op === "next" || a.op === "prev") && a.view?.path) {
      const next = this.fileList.stepFile(a.view.path, a.op === "next" ? 1 : -1);
      if (next) this.selectFileRow(next, cx, { open: false });
      return sendAnswer(tabId, a.seq, next ? null : a.op === "next" ? "last file" : "first file");
    }
    sendAnswer(tabId, a.seq);
  }

  refresh(cx, { quiet = false } = {}) {
    const ctx = this.sidebarContext();
    this.lastCtxKey = ctx.key;
    this.ctx = ctx;

    if (!ctx.tabId || ctx.candidates.length === 0) {
      this.fetchSeq++;
      this.loading = false;
      this.resolvedSessions = [];
      this.tabSessions = [];
      this.fileList = new FileList([], { baseCwd: ctx.folder, homeDir: ctx.machine ? null : home(), tree: Boolean(shared(TREE_KEY)), query: this.query });
      this.error = null;
      if (ctx.tabId) setView(ctx.tabId, null);
      cx.notify();
      return;
    }

    const seq = ++this.fetchSeq;
    if (!quiet) this.loading = true;
    this.lastFetchAt = Date.now();
    const currentSelected = this.fileList.shownFile()?.file?.path ?? liveView(viewIn(ctx.tabId))?.path ?? null;

    const payload = {
      candidates: ctx.candidates,
      preferredTerminal: ctx.preferredTerminal,
      scope: ctx.scope,
      selectedFile: currentSelected,
      onlyFile: null,
      unfold: false,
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
        const files = res.files ?? [];
        const prevTree = Boolean(shared(TREE_KEY));
        if (this.fileList) {
          this.fileList.tree = prevTree;
          this.fileList.query = this.query;
          this.fileList.update(files, { baseCwd, homeDir: ctx.machine ? null : home() });
        } else {
          this.fileList = new FileList(files, { baseCwd, homeDir: ctx.machine ? null : home(), tree: prevTree, query: this.query });
        }
        const shown = this.fileList.shownFile();
        if (shown) {
          this.fileList.select(shown);
          const v = this.buildViewObj(shown, ctx, payload);
          const was = liveView(viewIn(ctx.tabId));
          if (!was || !sameShown(was, v) || (res.diff && !was.initialDiffSynced)) {
            setView(ctx.tabId, v);
          }
        } else {
          setView(ctx.tabId, null);
        }
      } catch (e) {
        if (seq !== this.fetchSeq) return;
        this.error = String(e?.message ?? e);
      } finally {
        if (seq === this.fetchSeq) {
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  buildViewObj(row, ctx, queryPayload = null) {
    const v = this.fileList.viewFor(row);
    if (!v) return null;
    return {
      ...v,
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

  selectFileRow(row, cx, { open = true } = {}) {
    if (!row || !this.fileList) return;
    this.fileList.select(row);
    this.revealRow(this.fileList.index(row));
    if (row.kind !== "file") return;
    const ctx = this.ctx ?? this.sidebarContext();
    const tabId = ctx.tabId;
    if (!tabId) return;
    const next = this.buildViewObj(row, ctx);
    const was = liveView(viewIn(tabId));
    if (!was || !sameShown(was, next)) {
      setView(tabId, next);
    }
    if (open && this.panelShown()) {
      this.ensureDiffPane(tabId, cx);
    }
  }

  ensureDiffPane(tab, cx, { focusPane = false } = {}) {
    if (!tab || !this.panelShown()) return;
    if (diffPane(tab)) return;
    if (this.opening?.tab === tab && Date.now() - this.opening.at < 10000) return;

    const openSeq = ++this.openSeq;
    this.opening = { tab, seq: openSeq, at: Date.now() };

    cx.spawn(async (cx) => {
      try {
        // Condition 6: Close any gitview-diff pane in this tab first and wait for panes() to settle
        const gvDiffs = panes().filter((p) => p.tab === tab && p.mod === "gitview-diff");
        if (gvDiffs.length > 0) {
          for (const gvp of gvDiffs) run("pane.close", { pane: gvp.pane });
          for (let i = 0; i < 40; i++) {
            await cx.sleep(25);
            if (this.opening?.seq !== openSeq || !this.panelShown() || this.tab() !== tab) return;
            if (!panes().some((p) => p.tab === tab && p.mod === "gitview-diff")) break;
          }
          await cx.sleep(25);
        }

        if (this.opening?.seq !== openSeq || !this.panelShown() || this.tab() !== tab) return;
        if (diffPane(tab)) return;

        // Re-read fresh panes() and anchor on the rightmost terminal pane (never a mod pane)
        const tabPanes = panes().filter((p) => p.tab === tab);
        const anchor = tabPanes.filter((p) => p.terminal && !p.mod).at(-1) ?? tabPanes.filter((p) => !p.mod).at(-1);
        if (!anchor) return;

        run("pane.split", {
          direction: "right",
          pane: anchor.pane,
          mod: "herdr-plus-edits",
          props: { mode: "diff", tab },
        });

        for (let i = 0; i < 40; i++) {
          await cx.sleep(25);
          const created = diffPane(tab);
          if (this.opening?.seq !== openSeq) return;
          if (created) {
            if (focusPane) run("pane.focus", { pane: created.pane });
            else this.focusList(cx);
            break;
          }
        }
      } finally {
        if (this.opening?.seq === openSeq) this.opening = null;
        cx.notify();
      }
    });
  }

  focusList(cx) {
    this.viaApp = false;
    const dp = diffPane(this.tab());
    if (dp) run("pane.focus", { pane: dp.pane });
    run("pane.go", { direction: "right" });
    cx.spawn(async (cx) => {
      for (let i = 0; i < 3 && !this.viaApp; i++) {
        await cx.sleep(150);
        if (!this.viaApp && !this.handle.is_focused()) run("pane.go", { direction: "right" });
      }
    });
  }

  focusHere(cx) {
    if (this.viaApp) this.handle.focus();
    else this.focusList(cx);
  }

  showsFocus() {
    const has = this.handle.is_focused() || this.typing;
    if (!has) this.viaApp = false;
    return has && Boolean(this.viaApp);
  }

  revealRow(idx) {
    if (idx >= 0) this.scroll.reveal(idx, { margin: LIST_ROW });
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

  toggleTree(cx) {
    const next = !shared(TREE_KEY);
    setShared(TREE_KEY, next);
    this.fileList.collapsed = new Set();
    this.fileList.rebuild(next, this.query);
    if (!next) this.fileList.selectIntoFolder();
    this.revealRow(this.fileList.selectedIndex());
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
    const fl = this.fileList;
    if (k === "escape") {
      const tab = this.tab();
      const pane = diffPane(tab);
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
      const r = fl.step(1);
      if (r) this.selectFileRow(r, cx);
      return true;
    }
    if (k === "k" || k === "up") {
      const r = fl.step(-1);
      if (r) this.selectFileRow(r, cx);
      return true;
    }
    if (k === "g" || k === "home") {
      const r = fl.edge(false);
      if (r) this.selectFileRow(r, cx);
      return true;
    }
    if (k === "G" || k === "end") {
      const r = fl.edge(true);
      if (r) this.selectFileRow(r, cx);
      return true;
    }
    if (k === "h" || k === "left") {
      const row = fl.row();
      if (row?.kind === "dir" && !row.collapsed) fl.toggleFold(row);
      else if (row && fl.tree) {
        const parent = fl.parent(row);
        if (parent) this.selectFileRow(parent, cx, { open: false });
      }
      return true;
    }
    if (k === "right") {
      const row = fl.row();
      if (row?.kind === "dir" && row.collapsed) fl.toggleFold(row);
      return true;
    }
    if (k === "enter" || k === "e") {
      const row = fl.row();
      if (row?.kind === "dir") fl.toggleFold(row);
      else if (row?.kind === "file") {
        if (row.file.status === "D" || row.file.transient) this.flash("File does not exist on disk");
        else openInBetterFiles(row.file.path, this.ctx?.machine ?? null, (m) => this.flash(m));
      }
      return true;
    }
    if (k === "t") {
      this.toggleTree(cx);
      return true;
    }
    if (k === "r") {
      this.refresh(cx, { quiet: false });
      return true;
    }
    if (k === "?") {
      toggleKeysOverlay("Session Edits: file list", [
        {
          title: "Navigation",
          keys: [
            { caps: ["j", "k"], label: "move up / down" },
            { caps: ["g", "G"], label: "top / bottom" },
            { caps: ["h", "left", "right"], label: "fold / unfold folder" },
            { caps: ["/"], label: "filter files" },
          ],
        },
        {
          title: "Actions",
          keys: [
            { caps: ["enter", "e"], label: "open file in viewer" },
            { caps: ["esc"], label: "close diff pane" },
            { caps: ["t"], label: "flat / tree view" },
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
    const focused = this.showsFocus();
    const fl = this.fileList;
    const rows = fl.rows;
    const totals = fl.totals();
    const tree = Boolean(shared(TREE_KEY));

    this.scroll.measure(rows.map(() => LIST_ROW));

    const ctx = {
      t,
      selected: fl.selected,
      focused,
      tree,
      onClick: (row, e, cx) => {
        this.focusHere(cx);
        if (row.kind === "dir") {
          fl.select(row);
          fl.toggleFold(row);
        } else if (e.click_count >= 2) {
          if (row.file.status === "D" || row.file.transient) this.flash("File does not exist on disk");
          else openInBetterFiles(row.file.path, this.ctx?.machine ?? null, (m) => this.flash(m));
        } else {
          this.selectFileRow(row, cx, { open: true });
        }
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
      : primary?.title || "Session Edits";
    const sessionTooltip = this.resolvedSessions.length
      ? this.resolvedSessions.map((s) => `${s.isSubagent ? "↳ " : ""}${s.provider}: ${s.title}${s.subagentSource ? ` (${s.subagentSource})` : ""}`).join("\n")
      : null;

    const emptyText = this.error
      ? this.error
      : !this.ctx?.candidates?.length
        ? "No agent session in this tab"
        : this.loading
          ? "Scanning session…"
          : this.query
            ? "No matching files"
            : "No file edits recorded in this session";

    const chips = [
      { caps: ["j", "k"], label: "move" },
      { caps: ["enter"], label: "open" },
      { caps: ["t"], label: tree ? "list" : "tree" },
      { caps: ["/"], label: "filter" },
    ];

    return stroke(v_flex()
      .id("session-changes")
      .size_full()
      .min_h(0)
      .rounded(RADIUS.md)
      .overflow_hidden()
      .bg(t.background), t, focused)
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
        filesHeader(t, {
          provider: curScope === "tab" ? null : primary?.provider ?? null,
          sessionTitle,
          sessionTooltip,
          scopePill,
          scopeTip: "Click to cycle Focused / All in tab / specific session",
          onScope: (cx) => this.cycleScope(cx),
          add: totals.add,
          del: totals.del,
          files: fl.filesCount(),
          loading: this.loading,
          tree,
          onTree: (cx) => this.toggleTree(cx),
          onRefresh: (cx) => this.refresh(cx, { quiet: false }),
          onDiagram: this.resolvedSessions.length ? () => {
            const ctx = this.sidebarContext();
            openOverlay({ mod: "herdr-plus-change-diagrams", kind: "dialog", width: 780, height: 670,
              props: { source: "session", cwd: ctx.folder, machine: ctx.machine, session: {
                candidates: ctx.candidates, preferredTerminal: ctx.preferredTerminal, scope: ctx.scope,
              } } });
          } : null,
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
            fl.rebuild(tree, "");
            cx.notify();
          },
        }),
      )
      .child(
        rows.length > 0
          ? div().flex_1().min_h(0).flex().flex_col().py(4).child(this.scroll.view(t, (i) => renderListRow(rows[i], ctx)))
          : v_flex().flex_1().items_center().justify_center().px(16).text_size(12).text_color(this.error ? t.ansi1 : t.dim).child(emptyText),
      )
      .child(
        footer(t, {
          flash: this.flashText,
          chips,
          width: this.width,
          onKeys: () => this.handleSidebarKey({ key: "?", modifiers: {} }, cx),
          id: "sc-keys-button",
        }),
      );
  }

  // =========================================================================
  // DIFF PANE MODE
  // =========================================================================

  initDiff(p, cx) {
    this.tabId = p.tab ?? null;
    this.scroll = new Scroller("sc-diff-rows");
    this.view = null;
    this.diffView = null;
    this.diff = EMPTY_DIFF;
    this.seq = 0;
    this.showing = 0;
    this.cursor = 0;
    this.unfold = false;
    this.loading = false;
    this.diffSeq = 0;
    this.width = shared(PANE_WIDTH_KEY) ?? 0;
    this.previewText = null;
    this.previewView = null;
    this.dark = isDark(theme().background);

    if (checking()) return;

    this.kick = this.makeDebounce(cx, (cx) => this.syncDiff(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") takeKeyboard(this, cx);
        else if (cmd === "close") this.closeDiffPane();
        else if (cmd.startsWith("key:")) this.handleDiffKey(keyEvent(cmd.slice(4)), cx);
        cx.notify();
      }
    });

    this.syncDiff(cx);
  }

  myPane() {
    return diffPane(this.tabId)?.pane ?? null;
  }

  focusDiffPane(cx) {
    const me = this.myPane();
    if (me) run("pane.focus", { pane: me });
    takeKeyboard(this, cx);
  }

  focusDiffHere(cx) {
    if (this.myPane() && focused()?.pane === this.myPane()) this.handle.focus();
    else this.focusDiffPane(cx);
  }

  closeDiffPane() {
    const p = diffPane(this.tabId);
    if (p) run("pane.close", { pane: p.pane });
  }

  wantsPreview() {
    return Boolean(this.view && isMarkdownFile(this.view.path) && !shared(PREVIEW_OFF_KEY));
  }

  syncDiff(cx) {
    if (isDark(theme().background) !== this.dark) {
      this.dark = !this.dark;
    }
    const stored = viewIn(this.tabId);
    if ((stored?.seq ?? 0) === this.seq) return;
    const fresh = (stored?.showing ?? 0) !== this.showing;
    this.seq = stored?.seq ?? 0;
    this.showing = stored?.showing ?? 0;
    if (stored?.focus) this.focusDiffPane(cx);
    const view = liveView(stored);
    const same = !fresh && sameFile(view, this.view);
    const changed = !same || (view && !sameShown(view, this.view));
    this.view = view;
    if (!same) {
      this.unfold = false;
      this.cursor = 0;
      this.scroll.top = 0;
      this.scroll.left = 0;
      this.previewText = null;
      this.previewView = null;
    }
    if (!view) {
      this.diff = EMPTY_DIFF;
      this.diffView = null;
      return;
    }
    if (changed) {
      this.loadSingleDiff(cx, { keep: same, quiet: same });
    }
  }

  loadSingleDiff(cx, { keep = false, quiet = false } = {}) {
    const view = this.view;
    if (!view || !view.queryPayload) return;
    const seq = ++this.diffSeq;
    if (!quiet) this.loading = true;
    const payload = {
      ...view.queryPayload,
      onlyFile: view.path,
      unfold: this.unfold,
    };

    cx.spawn(async (cx) => {
      try {
        const res = await runExtractor(payload, view.on ?? null);
        if (seq !== this.diffSeq || !sameFile(this.view, view)) return;
        const diff = res.diff ?? EMPTY_DIFF;
        const prevCursorRow = keep ? this.diff.rows?.[this.cursor] : null;
        this.diff = diff;
        this.diffView = view;
        if (!keep) {
          const first = diff.rows?.findIndex((r) => r.k === "add" || r.k === "del") ?? 0;
          this.cursor = Math.max(0, first);
          this.pendingReveal = { row: this.cursor, center: true };
        } else if (prevCursorRow) {
          const idx = diff.rows?.findIndex((r) => (prevCursorRow.n ? r.n === prevCursorRow.n : r.o === prevCursorRow.o)) ?? -1;
          if (idx >= 0) this.cursor = idx;
        }
        this.cursor = Math.min(this.cursor, Math.max(0, (diff.rows?.length ?? 1) - 1));

        // Populate Markdown preview text if applicable
        if (isMarkdownFile(view.path)) {
          let md = view.status === "D" ? diff.beforeText : diff.afterText;
          if (md == null && view.status !== "D") {
            md = await readTextFile(view.path, { on: view.on ?? null }).catch(() => null);
          }
          if (seq === this.diffSeq && sameFile(this.view, view)) {
            this.previewText = md;
            this.previewView = view;
          }
        }
      } catch (e) {
        if (seq === this.diffSeq && sameFile(this.view, view)) {
          this.diff = { rows: [], error: String(e?.message ?? e) };
          this.diffView = view;
        }
      } finally {
        if (seq === this.diffSeq) {
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  moveLine(delta) {
    const n = this.diff.rows?.length ?? 0;
    if (!n) return;
    this.cursor = Math.min(n - 1, Math.max(0, this.cursor + delta));
    this.pendingReveal = { row: this.cursor, margin: DIFF_ROW * 2 };
  }

  pageLines() {
    return Math.max(1, Math.floor((this.scroll.height || 360) / DIFF_ROW) - 2);
  }

  stepFile(delta, cx) {
    if (!this.view || !this.tabId) return;
    const seq = sendAsk(this.tabId, delta > 0 ? "next" : "prev", this.view);
    cx.spawn(async (cx) => {
      for (let i = 0; i < 40 && (answerIn(this.tabId)?.seq ?? 0) < seq; i++) await cx.sleep(50);
      const ans = answerIn(this.tabId);
      if (ans?.seq === seq && ans.msg) this.flash(ans.msg);
      this.syncDiff(cx);
      cx.notify();
    });
  }

  reloadDiff(cx) {
    if (!this.view) return;
    this.loadSingleDiff(cx, { keep: true, quiet: false });
    if (this.tabId) sendAsk(this.tabId, "reload", this.view);
  }

  handleDiffKey(e, cx) {
    const k = keyName(e);
    if (!k) return false;
    if (k === "escape") {
      this.closeDiffPane();
      return true;
    }
    const preview = this.wantsPreview();
    if (k === "j" || k === "down") {
      if (preview) this.flash("Move keys work in Diff (press m)");
      else this.moveLine(1);
      return true;
    }
    if (k === "k" || k === "up") {
      if (preview) this.flash("Move keys work in Diff (press m)");
      else this.moveLine(-1);
      return true;
    }
    if (k === "pagedown" || k === "space") {
      if (!preview) this.moveLine(this.pageLines());
      return true;
    }
    if (k === "pageup") {
      if (!preview) this.moveLine(-this.pageLines());
      return true;
    }
    if (k === "g" || k === "home") {
      if (!preview) this.moveLine(-Infinity);
      return true;
    }
    if (k === "G" || k === "end") {
      if (!preview) this.moveLine(Infinity);
      return true;
    }
    if (k === "J") {
      this.stepFile(1, cx);
      return true;
    }
    if (k === "K") {
      this.stepFile(-1, cx);
      return true;
    }
    if (k === "u") {
      this.unfold = true;
      this.loadSingleDiff(cx, { keep: true, quiet: false });
      return true;
    }
    if (k === "m") {
      if (!isMarkdownFile(this.view?.path)) {
        this.flash("Preview is available for Markdown files");
      } else {
        setShared(PREVIEW_OFF_KEY, !shared(PREVIEW_OFF_KEY));
      }
      return true;
    }
    if (k === "enter" || k === "e") {
      if (!preview && this.diff.rows?.[this.cursor]?.k === "fold") {
        this.unfold = true;
        this.loadSingleDiff(cx, { keep: true, quiet: false });
        return true;
      }
      if (this.view) {
        if (this.view.status === "D" || this.view.transient) this.flash("File does not exist on disk");
        else openInBetterFiles(this.view.path, this.view.on ?? null, (m) => this.flash(m));
      }
      return true;
    }
    if (k === "r") {
      this.reloadDiff(cx);
      return true;
    }
    if (k === "?") {
      toggleKeysOverlay("Session Edits: diff pane", [
        {
          title: "Diff Pane",
          keys: [
            { caps: ["j", "k"], label: "move cursor" },
            { caps: ["pageup", "pagedown"], label: "page up / down" },
            { caps: ["g", "G"], label: "top / bottom" },
            { caps: ["J", "K"], label: "next / previous file" },
            { caps: ["esc"], label: "close diff pane" },
            { caps: ["u"], label: "unfold full context" },
            { caps: ["m"], label: "diff / markdown preview" },
            { caps: ["enter", "e"], label: "open file in viewer" },
            { caps: ["r"], label: "reload" },
            { caps: ["?"], label: "all keys" },
          ],
        },
      ]);
      return true;
    }
    return false;
  }

  renderDiff(cx) {
    if (!checking() && ((viewIn(this.tabId)?.seq ?? 0) !== this.seq || isDark(theme().background) !== this.dark)) {
      this.kick?.();
    }
    const t = theme();
    const focused = this.handle.is_focused();
    const diff = this.diff ?? EMPTY_DIFF;
    const rows = diff.rows ?? [];
    const display = rows.map((row, index) => ({ row, index }));
    if (diff.truncated) display.push({ cut: rows.length });

    if (this.lastDispDiff !== diff) {
      this.lastDispDiff = diff;
      this.scroll.contentWidth = contentWidth(diff);
      this.scroll.measure(display.map(() => DIFF_ROW));
    }

    if (this.pendingReveal) {
      const r = this.pendingReveal;
      this.pendingReveal = null;
      this.scroll.reveal(r.row, r);
    }

    const ctx = {
      t,
      cursor: this.cursor,
      focused,
      onDown: (index, e, cx) => {
        this.focusDiffHere(cx);
        if (diff.rows?.[index]?.k === "fold") {
          this.unfold = true;
          this.loadSingleDiff(cx, { keep: true, quiet: false });
          return;
        }
        this.cursor = index;
        if (e.click_count >= 2 && this.view) {
          if (this.view.status === "D" || this.view.transient) this.flash("File does not exist on disk");
          else openInBetterFiles(this.view.path, this.view.on ?? null, (m) => this.flash(m));
        }
        cx.notify();
      },
    };

    const rich = Boolean(this.view && isMarkdownFile(this.view.path));
    const preview = this.wantsPreview();

    let body;
    if (!this.view) {
      body = v_flex()
        .flex_1()
        .items_center()
        .justify_center()
        .gap(4)
        .text_color(t.dim)
        .child(div().child("No file selected"))
        .child(div().text_size(12).child("Select a file in the Edits panel."));
    } else if (preview) {
      body = v_flex()
        .id("sc-preview")
        .flex_1()
        .min_h(0)
        .px(18)
        .py(12)
        .gap(8)
        .font_family(settings().ui_font ?? "Geist")
        .text_size(13)
        .text_color(t.foreground)
        .child(
          this.previewText !== null
            ? TextView.markdown("sc-preview-text", this.previewText).selectable(true).scrollable(true).flex_1().min_h(0)
            : div().text_color(t.dim).child(this.loading ? "Loading preview…" : "Preview unavailable for partial edit"),
        );
    } else {
      body = div()
        .flex_1()
        .min_h(0)
        .flex()
        .flex_col()
        .relative()
        .font_family(settings().font_family ?? "JetBrains Mono")
        .text_size(12)
        .when(Boolean(this.view?.transient), (e) =>
          e.child(
            div()
              .flex_none()
              .px(14)
              .py(5)
              .border_b(1)
              .border_color(strokeColor(t))
              .bg(t.raised)
              .text_size(11.5)
              .text_color(t.blocked)
              .child("Created and deleted during this session"),
          ),
        )
        .child(this.scroll.view(t, (i) => renderDiffRow(display[i], ctx)))
        .when(Boolean(diff.error || diff.empty), (e) =>
          e.child(
            div()
              .absolute()
              .top(12)
              .px(14)
              .text_color(diff.error ? t.ansi1 : t.dim)
              .child(diff.error ? `Couldn't load diff: ${diff.error}` : this.loading ? "Loading diff…" : "No text changes"),
          ),
        );
    }

    const chips = this.view
      ? [
          { caps: ["j", "k"], label: "move" },
          { caps: ["J", "K"], label: "next / prev file" },
          { caps: ["enter"], label: "open" },
          ...(rich ? [{ caps: ["m"], label: "diff / preview" }] : []),
          { caps: ["u"], label: "unfold" },
        ]
      : [];

    return v_flex()
      .id("session-changes-diff")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => {
        this.focusDiffHere(cx);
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
        if (!this.handleDiffKey(e, cx)) return;
        this.flashText = null;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        diffHeader(t, this.view, {
          loading: this.loading,
          onClose: () => this.closeDiffPane(),
          rich: rich
            ? {
                preview,
                compact: this.width < 420,
                onPick: (val, cx) => {
                  setShared(PREVIEW_OFF_KEY, !val);
                  cx.notify();
                },
              }
            : null,
        }),
      )
      .child(body)
      .child(
        footer(t, {
          flash: this.flashText,
          chips,
          width: this.width,
          onKeys: () => this.handleDiffKey({ key: "?", modifiers: {} }, cx),
          id: "sc-diff-keys-button",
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
      .id("sc-keys-overlay")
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
          .id("sc-keys-groups")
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
    if (this.mode === "diff") return this.renderDiff(cx);
    return this.renderSidebar(cx);
  }
}
