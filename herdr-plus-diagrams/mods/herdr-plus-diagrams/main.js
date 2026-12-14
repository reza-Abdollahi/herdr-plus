// Agent Diagrams (`herdr-plus-diagrams`): draws a Mermaid diagram for the focused
// agent's latest answer, a completed answer chosen by the user, or the whole session.
// - Panel mode (default): follows the agent, reads its session read-only (python, on the
//   agent's machine), generates and renders on this Mac when requested (helper/diagram.mjs).
// - Expanded dialog: another view of the same panel and generation state.
// - Viewer mode (props { mode: "viewer" }): a larger window with one diagram image.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import {
  agents, appHome, checking, closeOverlay, exec, focused, layout, openOverlay, props,
  readTextFile, run, settings, spaces, terminals, theme, window, writeTextFile,
} from "herdr";
import {
  SUPPORTED, SUMMARY_MODELS, DEFAULT_SUMMARY_MODEL, providerOf, sessionIdFromArgv, pickTarget,
  isFinished, sourceText, sameSelection, targetKey, ago, bindingFingerprint, replaceQueued,
} from "./model.js";
import { addProgressAttempts, compactProgressCosts, isOpenProgressBlocker, legacyTranscriptMarker, mergeProgress, progressCost,
  progressCostLabel, progressCostRows, visibleProgressEdges } from "./progress.js";

const MOD = "herdr-plus-diagrams";
const MAX_ANSWER = 24000;
const GENERATE_TIMEOUT = 360000;
const ZOOM_STEP = 1.25;
const ZOOM_TIP = "Pinch or Ctrl/⌘ + scroll to zoom. Drag or scroll to pan.";
const ARCHIVE_TIMEOUT = 180000;
const LIVE_TIMEOUT = 180000;
const LIVE_RENDER_TIMEOUT = 35000;
const LIVE_POLL_MS = 5000;
const LIVE_SETTLE_MS = 10000;
const LIVE_WORKING_INTERVAL_MS = 20000;
const LIVE_STORAGE_KEY = "liveProgress.v1";
const LIVE_FILE_LIMIT = 1024 * 1024; // readTextFile's maximum, in UTF-8 bytes.
const LIVE_MODES = {
  live: {
    label: "Live",
    file: `${MOD}-live.json`,
    legacyStorageKey: LIVE_STORAGE_KEY,
    scope: "live",
  },
  "live-process": {
    label: "Detailed process",
    file: `${MOD}-live-process.json`,
    legacyStorageKey: null,
    scope: "live-process",
  },
};
const LIVE_PRESENTATIONS = {
  live: {
    backing: "live",
    label: "Live",
    tooltip: "Follow this session and incrementally update its concise progress diagram",
  },
  "live-detailed": {
    backing: "live-process",
    label: "Live Detailed",
    tooltip: "Follow this session and incrementally update detailed process cards",
  },
  "live-mermaid": {
    backing: "live-process",
    label: "Live Process",
    tooltip: "Follow this session and incrementally update a live Mermaid process diagram",
  },
};
const isLiveView = (viewMode) => Boolean(LIVE_PRESENTATIONS[viewMode]);
const liveModeOf = (viewMode) => LIVE_PRESENTATIONS[viewMode]?.backing ?? (LIVE_MODES[viewMode] ? viewMode : null);
const makeLiveRender = () => ({
  revision: 0,
  inFlight: null,
  forceNext: false,
  result: null,
  error: null,
});
const makeLiveStore = () => ({
  entries: {},
  current: {},
  historyTrimmed: false,
  savedText: null,
  loaded: false,
  loadPromise: null,
  saveError: null,
  saveTail: null,
  activeKey: null,
  reading: null,
  refresh: null,
  nextPollAt: 0,
  queued: new Map(),
  observations: new Map(),
  selection: null,
  revision: 0,
});
// Pass only a token through the overlay host. Results and queued jobs stay in memory.
let expansion;

function slotPath(node, trail = []) {
  if (!node) return null;
  const here = [...trail, node];
  if (node.content?.mod === MOD) return here;
  for (const child of node.children ?? []) {
    const found = slotPath(child, here);
    if (found) return found;
  }
  return null;
}

/** True when the panel is in the layout, not hidden, and the active item of its stack. */
function panelShown() {
  const path = slotPath(layout());
  return Boolean(path && path.every((node, i) => !node.hidden && (node.type !== "stack" || node.active === path[i + 1]?.id)));
}

function isDark(hex) {
  const n = parseInt(String(hex).slice(1, 7), 16);
  if (Number.isNaN(n)) return true;
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 128;
}

let extractorSource = null;
async function extract(payload, machine) {
  const script = `${appHome()}/mods/${MOD}/extract_answer.py`;
  const arg = JSON.stringify(payload);
  let res;
  if (machine) {
    extractorSource ??= await readTextFile(script);
    if (!extractorSource) throw new Error("Could not read extract_answer.py.");
    res = await exec("python3", ["-c", extractorSource, arg], { on: machine, timeout: 30000 });
  } else {
    res = await exec("python3", [script, arg], { timeout: 30000 });
  }
  if (res.code !== 0) throw new Error((res.stderr || res.stdout || `python3 exit ${res.code}`).trim());
  return JSON.parse(res.stdout || "{}");
}

async function helper(args, timeout = GENERATE_TIMEOUT) {
  const res = await exec("node", [`${appHome()}/mods/${MOD}/helper/diagram.mjs`, ...args], { timeout });
  const out = (res.stdout || "").trim().split("\n").pop();
  if (!out) throw new Error((res.stderr || `node exit ${res.code}`).trim());
  return JSON.parse(out);
}

async function request(command, req, timeout, beforeLaunch) {
  const dir = `${appHome()}/data/${MOD}-requests`;
  const file = `${dir}/.req-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.json`;
  const mkdir = await exec("mkdir", ["-p", dir]);
  if (mkdir.code !== 0) throw new Error(mkdir.stderr || "Could not create the diagram request folder.");
  await writeTextFile(file, JSON.stringify(req), null);
  try {
    if (beforeLaunch && !await beforeLaunch()) {
      await exec("rm", ["-f", file]);
      return null;
    }
    return await helper([command, file], timeout);
  } catch (error) {
    // The helper normally removes the request as soon as it reads it.
    await exec("rm", ["-f", file]).catch(() => {});
    throw error;
  }
}

function liveTargetId(target) {
  // A title change triggers revalidation of a read but does not replace a terminal.
  return JSON.stringify([target.key, target.term?.created_ms, target.term?.foreground?.pid,
    termSessionIDs(target.term)[0], providerOf(target.agent, target.term)]);
}

// Started/paused state is per session and never persisted, so a reload or a
// newly focused session always waits for an explicit Start.
function liveSessionAccessors(state) {
  const entry = (create) => {
    if (!state.current) return null;
    const id = state.current.key;
    return state.liveSessions[id] ?? (create ? (state.liveSessions[id] = { started: false, paused: true }) : null);
  };
  Object.defineProperties(state, {
    livePaused: { enumerable: true, get: () => entry(false)?.paused ?? true, set: (v) => { const e = entry(true); if (e) e.paused = !!v; } },
    liveStarted: { enumerable: true, get: () => entry(false)?.started ?? false, set: (v) => { const e = entry(true); if (e) e.started = !!v; } },
  });
}

function fitsLiveFile(text) {
  if (text.length * 3 <= LIVE_FILE_LIMIT) return true;
  let bytes = 0;
  for (const character of text) {
    const code = character.codePointAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > LIVE_FILE_LIMIT) return false;
  }
  return true;
}

function termSessionIDs(term) {
  return [sessionIdFromArgv(term?.foreground?.argv), sessionIdFromArgv(term?.argv)].filter(Boolean);
}

function openSessionIDs() {
  return terminals().filter((term) => term.state !== "finished" && !term.address?.includes("/")).flatMap(termSessionIDs);
}

function isGenerationTerminal(term, sessions) {
  if (sessions?.some(({ id }) => termSessionIDs(term).includes(id))) return true;
  return [term?.argv, term?.foreground?.argv].some((argv) => {
    const command = argv?.join(" ") ?? "";
    return command.includes(`/${MOD}/helper/diagram.mjs`) && command.includes("open-session");
  });
}

function costLabel(cost) {
  if (!Number.isFinite(cost) || cost < 0) return "Not recorded";
  if (cost === 0) return "$0.00 USD";
  if (cost < 0.00001) return "Less than $0.00001 USD";
  return `$${cost.toFixed(5).replace(/(\.\d{2,}?)0+$/, "$1")} USD`;
}

const LIMITS = {
  unsupported: "This agent's session files cannot be read yet. Paste its answer below.",
  "no-session": "No active session found. Start or resume a chat to generate a diagram.",
  "unverified-session": "No active session identified. Start or resume a chat, or choose a session manually.",
  "answer-unavailable": "The selected source is no longer available. Choose another source or switch to Latest.",
  unreadable: "The session files could not be read. Paste the answer below.",
  paste: "Paste the text you want explained.",
  incomplete: "The complete answer is not available in the session file. Paste the answer below, or use Generate to try again.",
};

function button(t, id, label, onPress, { tip = null, accent = false, primary = false, icon = null } = {}) {
  return div()
    .id(id).flex_none().px(8).py(3).rounded(RADIUS.sm).text_size(11.5).cursor_pointer()
    .when(accent, (e) => e.bg(t.accent).text_color(t.accent_foreground))
    .when(!accent, (e) => stroke(e, t).text_color(t.foreground))
    .hover((s) => primary && accent ? s.bg(t.accent).text_color(t.accent_foreground) : s.bg(t.raised).text_color(t.foreground))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onPress(cx); })
    .child(icon ? svg(`mods/${MOD}/${icon}.svg`).size(13) : label);
}

const note = (t, text, color) => div().text_size(12).text_color(color ?? t.muted).child(text);
const loadingNote = (t, text, prefix = "ad-loading") => h_flex().id(`${prefix}-status`).gap(7).items_center()
  .child(svg(`mods/${MOD}/spinner.svg`).id(`${prefix}-spinner`).w(14).h(14).text_color(t.accent).spin(850))
  .child(note(t, text));

export default class AgentDiagrams extends View {
  init(given, cx) {
    this.p = given?.overlay ? given : props() ?? given ?? {};
    this.handle = cx.focus_handle();
    if (this.p.overlay) this.handle.focus();
    this.zoom = 1;
    this.width = 0;
    this.height = 0;
    if (this.p.mode === "viewer") return;

    if (this.p.overlay && expansion && this.p.expansion === expansion.token) {
      this.expanded = expansion.token;
      this.state = expansion.state;
      this.zoom = expansion.zoom;
      expansion = undefined;
    } else {
      const savedViewMode = localStorage.getItem("viewMode");
      const normalizedViewMode = savedViewMode === "live-process" ? "live-detailed" : savedViewMode;
      this.state = {
        remembered: {}, results: {}, sigs: {}, lookupSigs: {}, busy: false, queued: null,
        current: null, reason: null, dialog: null, copiedMermaid: null, draft: "",
        archives: {}, archiveAction: null, archiveStale: true,
        mode: localStorage.getItem("mode") === "process" ? "process" : "explain",
        viewMode: isLiveView(normalizedViewMode) ? normalizedViewMode : "diagram",
        liveSessions: {},
        liveStores: { live: makeLiveStore(), "live-process": makeLiveStore() },
        liveRender: makeLiveRender(),
        summaryModel: localStorage.getItem("summaryModel") === SUMMARY_MODELS.luna.id ? SUMMARY_MODELS.luna.id : DEFAULT_SUMMARY_MODEL,
      };
      liveSessionAccessors(this.state);
      try { this.state.bindings = JSON.parse(localStorage.getItem("bindings") ?? "{}"); } catch { this.state.bindings = {}; }
    }
    this.paste = TextareaState.new({ placeholder: "Paste the agent's answer here…", rows: 6 });
    this.paste.set_value(this.state.draft);
    this.paste.on("change", (_e, cx) => { this.state.draft = this.paste.value(); cx.notify(); });

    if (checking()) return;
    // Let the retained sidebar own jobs even when the dialog starts one. Closing
    // the dialog then won't cancel a request or leave the shared queue stuck.
    if (this.expanded) {
      cx.timer.every(1500, (cx) => {
        if (window()?.visible !== false && this.viewChanged()) cx.notify();
      });
    } else {
      cx.timer.every(1500, (cx) => { if (this.tick(cx)) cx.notify(); });
      this.tick(cx);
    }
  }

  close() {
    if (this.expanded && this.state.dialog?.token === this.expanded) this.state.dialog = null;
  }

  overlayRoot(root) {
    if (!this.p.overlay) return root;
    return root.track_focus(this.handle).on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      closeOverlay(this.p.overlay);
      cx.stop_propagation();
    });
  }

  openFullSize() {
    const state = this.state;
    if (this.p.overlay || state.dialog) return;
    const token = Math.random().toString(36).slice(2);
    const focus = focused();
    state.dialog = { token, focus: state.current ? { ...focus, terminal: state.current.agent.address } : focus };
    expansion = { token, state, zoom: this.zoom };
    let id;
    try {
      id = openOverlay({ mod: MOD, kind: "dialog", width: 0.94, height: 0.94, props: { expansion: token } });
    } finally {
      if (!id) {
        state.dialog = null;
        if (expansion?.token === token) expansion = undefined;
      }
    }
    if (id && slotPath(layout())?.some((node) => node.id === "panel")) run("layout.hide", { id: "panel" });
  }

  currentThemeName() {
    return isDark(theme().background) ? "dark" : "light";
  }

  viewChanged() {
    const { current, reason, results, archives, viewMode, mode, livePaused, liveRender } = this.state;
    const last = this.rendered;
    const liveRevision = isLiveView(viewMode) ? this.liveStore(viewMode).revision : null;
    const renderRevision = viewMode === "live-mermaid" ? (liveRender?.revision ?? 0) : null;
    const renderTheme = viewMode === "live-mermaid" ? this.currentThemeName() : null;
    return !last || last.key !== current?.key || last.status !== current?.agent.status ||
      last.reason !== reason || last.result !== results[current?.key] || last.archives !== archives ||
      last.viewMode !== viewMode || last.mode !== mode || last.livePaused !== livePaused ||
      last.liveRevision !== liveRevision || last.renderRevision !== renderRevision ||
      last.renderTheme !== renderTheme;
  }

  /** Tracks the target and services explicitly requested work. True when the UI changed. */
  tick(cx, shown = false) {
    const state = this.state;
    if (state.saveMode) {
      localStorage.setItem("mode", state.mode);
      state.saveMode = false;
    }
    if (state.saveSummaryModel) {
      localStorage.setItem("summaryModel", state.summaryModel);
      state.saveSummaryModel = false;
    }
    if (state.saveBindings) {
      localStorage.setItem("bindings", JSON.stringify(state.bindings));
      state.saveBindings = false;
    }
    if (!state.busy && state.queued && !this.activeLiveMode()) {
      const next = state.queued;
      state.queued = null;
      this.startWork(cx, next);
    }
    const visible = window()?.visible !== false && (shown || state.dialog || this.p.overlay || panelShown());
    const archiveQueued = state.archiveAction || (visible && state.archiveStale);
    if (!state.archives.loading && archiveQueued && !(state.busy && state.archiveAction?.kind === "delete")) this.workArchives(cx);
    if (visible && !state.dialog && this.paste.value() !== state.draft) this.paste.set_value(state.draft);
    const f = state.dialog?.focus ?? focused();
    const pick = pickTarget(f, agents(), f?.tab ? state.remembered[f.tab] : null);
    const prev = state.current?.key ?? null;
    state.reason = pick.reason;
    if (!pick.agent) {
      state.current = null;
      return prev !== null;
    }
    const a = pick.agent;
    state.remembered[a.tab] = a.address;
    const term = terminals().find((x) => x.address === a.address) ?? null;
    const machine = spaces().find((s) => s.id === a.space)?.machine ?? null;
    if (!machine && isGenerationTerminal(term, state.archives.sessions)) {
      state.current = null;
      state.reason = "generation-session";
      return prev !== null;
    }
    const key = targetKey(machine, a.address);
    state.current = { key, agent: a, term, machine };
    if (!visible) return prev !== key;
    const sig = `${a.status}|${term?.turn ?? ""}|${term?.status_ms ?? ""}|${bindingFingerprint(term)}`;
    const changed = state.sigs[key] !== sig;
    state.sigs[key] = sig;
    if (isLiveView(state.viewMode)) {
      const liveMode = liveModeOf(state.viewMode);
      const store = this.liveStore(liveMode);
      if (state.livePaused) {
        if (!this.expanded && !store.loaded && !store.loadPromise && !store.saveError) {
          cx.spawn(async (cx) => {
            await this.loadLive(liveMode);
            this.syncLiveMermaidRender(cx);
            cx.notify();
          });
        }
      } else if (changed || store.refresh || Date.now() >= (store.nextPollAt ?? 0)) {
        const retry = store.refresh?.targetId === liveTargetId(state.current) && store.refresh.retry;
        if (!this.expanded) store.refresh = null;
        this.refreshLive(cx, retry, liveMode);
      }
      if (!this.expanded && state.viewMode === "live-mermaid") this.syncLiveMermaidRender(cx);
    }
    // Discover completed answers read-only, without starting diagram generation.
    if (!isLiveView(state.viewMode) && !state.busy && !state.queued && state.lookupSigs[key] !== sig &&
        (!state.lookupSigs[key] || isFinished(a.status))) {
      state.lookupSigs[key] = sig;
      this.schedule(cx, { kind: "lookup" });
    }
    const activeRevision = isLiveView(state.viewMode) ? this.liveStore(state.viewMode).revision : null;
    const renderRevision = state.viewMode === "live-mermaid" ? (state.liveRender?.revision ?? 0) : null;
    const renderTheme = state.viewMode === "live-mermaid" ? this.currentThemeName() : null;
    return prev !== key || changed || this.rendered?.viewMode !== state.viewMode ||
      (isLiveView(state.viewMode) && this.rendered?.liveRevision !== activeRevision) ||
      (state.viewMode === "live-mermaid" && (this.rendered?.renderRevision !== renderRevision || this.rendered?.renderTheme !== renderTheme));
  }

  queueArchive(cx, action) {
    const state = this.state;
    if (state.archives.loading || state.archiveAction) return;
    state.archiveAction = action;
    if (this.expanded || (state.busy && action.kind === "delete")) cx.notify();
    else this.workArchives(cx);
  }

  workArchives(cx) {
    const state = this.state;
    const action = state.archiveAction;
    state.archiveAction = null;
    state.archiveStale = false;
    state.archives = { ...state.archives, loading: true, error: null, message: null };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const deleting = action?.kind === "delete";
        const res = deleting
          ? await request("delete-archives", { ids: action.ids, protectedIDs: openSessionIDs() }, ARCHIVE_TIMEOUT)
          : await helper(["archives"], ARCHIVE_TIMEOUT);
        if (!res.ok) throw new Error(res.error || "Could not load archived sessions.");
        const summary = deleting ? `Deleted ${res.deleted}. ${res.skipped ? `Skipped ${res.skipped}. ` : ""}${res.failed ? `Could not delete ${res.failed}.` : ""}`.trim() : null;
        state.archives = { sessions: res.sessions, message: summary };
      } catch (e) {
        state.archives = { ...state.archives, loading: false, error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  schedule(cx, job) {
    const state = this.state;
    if (!state.current) return;
    job.target = state.current;
    if (state.busy || this.expanded || (job.kind !== "lookup" && this.activeLiveMode())) {
      state.queued = replaceQueued(state.queued, job, state.sigs);
    } else this.startWork(cx, job);
  }

  startWork(cx, job) {
    const state = this.state;
    state.busy = true;
    cx.spawn(async (cx) => {
      let next = job;
      while (next) {
        await this.work(next, cx).catch((e) => this.set(next.target.key, { state: "error", error: String(e?.message ?? e) }));
        cx.notify();
        next = state.queued;
        state.queued = null;
      }
      state.busy = false;
      cx.notify();
    });
  }

  set(key, patch) {
    const results = this.state.results;
    results[key] = { ...(results[key] ?? {}), ...patch };
  }

  bindingKey(target) {
    return `${target.key}@${target.term?.created_ms ?? ""}`;
  }

  liveStore(mode = this.state.viewMode) {
    return this.state.liveStores[liveModeOf(mode) ?? "live"];
  }

  activeLiveMode() {
    return Object.keys(LIVE_MODES).find((mode) => Boolean(this.state.liveStores[mode].activeKey)) ?? null;
  }

  async loadLive(mode = "live") {
    const backing = liveModeOf(mode) ?? "live";
    const store = this.liveStore(backing);
    if (store.loaded) return true;
    if (store.loadPromise) return store.loadPromise;
    const cfg = LIVE_MODES[backing];
    store.loadPromise = (async () => {
      try {
        const disk = await readTextFile(`${appHome()}/data/${cfg.file}`);
        const legacy = disk == null && cfg.legacyStorageKey ? localStorage.getItem(cfg.legacyStorageKey) : null;
        const saved = JSON.parse(disk ?? legacy ?? "{}");
        const entries = saved.entries ?? {};
        for (const entry of Object.values(entries)) {
          if (entry.graph) entry.graph = { ...mergeProgress(entry.graph, {}), updatedAt: entry.graph.updatedAt };
          if (cfg.legacyStorageKey && entry.graph && entry.transcript) entry.legacy = legacyTranscriptMarker(entry.transcript);
          delete entry.transcript;
          Object.assign(entry, compactProgressCosts(entry.costAttempts, entry.earlierCost));
          const interrupted = entry.inFlight?.attempt ?? (cfg.legacyStorageKey && saved.version !== 2 && entry.pending &&
            entry.lastAttemptedAnswerId && entry.lastAttemptedAnswerId !== entry.answerId ? { sessionId: null, cost: null } : null);
          if (interrupted) {
            const { added, ...costs } = addProgressAttempts(entry, [interrupted], entry.inFlight?.id ?? "interrupted-v1");
            Object.assign(entry, costs, { lastCostAttempts: added, error: "A generation call was interrupted. Its cost is unavailable." });
          }
          delete entry.inFlight;
          delete entry.pending;
          delete entry.agentStatus;
          delete entry.lastActivityAt;
          delete entry.answerId;
          delete entry.lastAttemptedAnswerId;
        }
        store.entries = entries;
        store.current = saved.version === 2 ? saved.current ?? {} : {};
        store.historyTrimmed = Boolean(saved.historyTrimmed);
        store.savedText = disk ?? null;
        store.loaded = true;
        store.revision++;
        if (legacy) await this.persistLive(backing);
        return true;
      } catch (error) {
        store.saveError = `Could not load ${cfg.label} progress: ${error.message ?? error}`;
        store.revision++;
        return false;
      } finally {
        store.loadPromise = null;
      }
    })();
    return store.loadPromise;
  }

  persistLive(mode = "live") {
    const backing = liveModeOf(mode) ?? "live";
    const store = this.liveStore(backing);
    const cfg = LIVE_MODES[backing];
    const pinned = new Set([store.activeKey, this.state.current && store.current[liveTargetId(this.state.current)],
      ...Array.from(store.queued.values(), ({ progressKey }) => progressKey)].filter(Boolean));
    const inactive = Object.keys(store.entries).filter((key) => !pinned.has(key))
      .sort((a, b) => store.entries[b].updatedAt - store.entries[a].updatedAt);
    const trim = () => {
      delete store.entries[inactive.pop()];
      store.historyTrimmed = true;
    };
    const serialize = () => {
      store.current = Object.fromEntries(Object.entries(store.current).filter(([, key]) => store.entries[key]));
      return JSON.stringify({ version: 2, entries: store.entries, current: store.current, historyTrimmed: store.historyTrimmed });
    };
    while (inactive.length > Math.max(0, 8 - pinned.size)) trim();
    let data = serialize();
    while (!fitsLiveFile(data) && inactive.length) {
      trim();
      data = serialize();
    }
    for (const [key, job] of store.queued) if (!store.entries[job.progressKey]) store.queued.delete(key);
    for (const key of store.observations.keys()) if (!store.entries[key]) store.observations.delete(key);
    // Serialize atomic compare-and-write operations, including the pre-launch
    // record. A second view or reload cannot silently overwrite newer data.
    store.saveTail = Promise.resolve(store.saveTail).then(async () => {
      try {
        if (!fitsLiveFile(data)) throw new Error("the active and queued sessions exceed the storage limit");
        if (data !== store.savedText) await writeTextFile(`${appHome()}/data/${cfg.file}`, data, store.savedText ?? null);
        store.savedText = data;
        if (cfg.legacyStorageKey && localStorage.getItem(cfg.legacyStorageKey) != null) {
          localStorage.removeItem(cfg.legacyStorageKey);
        }
        store.saveError = null;
        store.revision++;
        return true;
      } catch (error) {
        store.saveError = `Could not save ${cfg.label} progress: ${error.message ?? error}`;
        store.revision++;
        return false;
      }
    });
    return store.saveTail;
  }

  liveEntry(target = this.state.current, mode = this.state.viewMode) {
    if (!target) return null;
    const store = this.liveStore(mode);
    const key = store.current?.[liveTargetId(target)];
    return key ? store.entries?.[key] ?? null : null;
  }

  liveBinding(target) {
    const saved = this.state.bindings[this.bindingKey(target)];
    return saved?.fingerprint === bindingFingerprint(target.term) ? saved.id : null;
  }

  liveSessionEntries(target, provider, mode = "live") {
    // Resume the same graph if a session is reopened in another terminal on
    // the same machine. Terminal identity still gates reads and queue intents.
    const store = this.liveStore(mode);
    return new Map(Object.entries(store.entries).filter(([, entry]) => entry.provider === provider &&
      (entry.machine ?? entry.targetKey?.split("/")[0] ?? "") === (target.machine ?? ""))
      .sort(([, a], [, b]) => a.updatedAt - b.updatedAt)
      .map(([key, entry]) => [entry.session.id, { key, entry }]));
  }

  verifiedLiveTarget(target, expectedMode = this.state.viewMode, { allowPaused = false, requirePresentation = false } = {}) {
    const state = this.state;
    const expectedBacking = liveModeOf(expectedMode);
    const currentBacking = liveModeOf(state.viewMode);
    if (!target || !expectedBacking || currentBacking !== expectedBacking ||
        (requirePresentation && state.viewMode !== expectedMode) ||
        (!allowPaused && state.livePaused) ||
        state.current?.key !== target.key || window()?.visible === false ||
        (!state.dialog && !this.p.overlay && !panelShown())) return null;
    const f = state.dialog?.focus ?? focused();
    const { agent } = pickTarget(f, agents(), f?.tab ? state.remembered[f.tab] : null);
    if (agent?.address !== target.agent.address) return null;
    const term = terminals().find((row) => row.address === agent.address) ?? null;
    const machine = spaces().find((space) => space.id === agent.space)?.machine ?? null;
    const current = { key: targetKey(machine, agent.address), agent, term, machine };
    return liveTargetId(current) === liveTargetId(target) && bindingFingerprint(term) === bindingFingerprint(target.term) ? current : null;
  }

  verifiedMermaidTarget(target) {
    return this.verifiedLiveTarget(target, "live-mermaid", { allowPaused: true, requirePresentation: true });
  }

  liveMermaidContext(target = this.state.current) {
    const verified = this.verifiedMermaidTarget(target);
    if (!verified) return null;
    const bound = this.liveBinding(verified);
    const entry = this.liveEntry(verified, "live-process");
    if (!entry || (bound && entry.session?.id !== bound)) return null;
    return {
      target: verified,
      targetId: liveTargetId(verified),
      bound,
      entry,
      graph: entry.graph ?? null,
      themeName: this.currentThemeName(),
    };
  }

  sameMermaidScope(record, ctx, { exactGraph = true } = {}) {
    return Boolean(
      record && ctx &&
      record.targetId === ctx.targetId &&
      record.bound === ctx.bound &&
      record.entry === ctx.entry &&
      record.theme === ctx.themeName &&
      (!exactGraph || record.graph === ctx.graph)
    );
  }

  syncLiveMermaidRender(cx, { force = false } = {}) {
    if (checking() || this.expanded) return;
    const state = this.state;
    if (state.viewMode !== "live-mermaid" || !state.current) return;
    const lr = state.liveRender;
    if (force) {
      lr.forceNext = true;
      lr.error = null;
    }
    if (lr.inFlight) return;

    const ctx = this.liveMermaidContext(state.current);
    if (!ctx || !ctx.graph?.nodes?.length) return;
    const useForce = lr.forceNext;

    if (!useForce && (this.sameMermaidScope(lr.result, ctx) || this.sameMermaidScope(lr.error, ctx))) {
      return;
    }

    lr.forceNext = false;
    const renderId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const scope = { targetId: ctx.targetId, bound: ctx.bound, entry: ctx.entry, graph: ctx.graph, theme: ctx.themeName };
    lr.inFlight = { id: renderId, ...scope };
    lr.revision++;
    cx.notify();

    const matchesState = () => this.sameMermaidScope(scope, this.liveMermaidContext(ctx.target));

    cx.spawn(async (cx) => {
      try {
        const res = await request("render-live", {
          graph: ctx.graph,
          theme: ctx.themeName,
          force: useForce,
        }, LIVE_RENDER_TIMEOUT, async () => matchesState());
        if (!res || !matchesState()) return;
        if (!res.ok || !res.diagram) {
          lr.error = {
            ...scope,
            message: res.error ?? "Could not render the Mermaid diagram.",
            mermaid: res.mermaid ?? null,
          };
          return;
        }
        lr.error = null;
        lr.result = {
          ...scope,
          diagram: {
            image: res.image,
            width: res.width,
            height: res.height,
            mermaid: res.mermaid,
            title: res.title,
            type: res.type ?? "flowchart",
            at: res.at ?? Date.now(),
          },
        };
      } catch (error) {
        if (matchesState()) {
          lr.error = {
            ...scope,
            message: String(error?.message ?? error),
            mermaid: null,
          };
        }
      } finally {
        if (lr.inFlight?.id === renderId) lr.inFlight = null;
        lr.revision++;
        this.syncLiveMermaidRender(cx);
        cx.notify();
      }
    });
  }

  chooseLiveSession(target, candidate, cx, mode = this.state.viewMode) {
    const liveMode = liveModeOf(mode) ?? "live";
    if (!this.verifiedLiveTarget(target, liveMode)) return;
    this.state.bindings[this.bindingKey(target)] = { id: candidate.id, fingerprint: bindingFingerprint(target.term) };
    this.state.saveBindings = true;
    this.liveStore(liveMode).selection = null;
    if (liveMode === "live-process") this.state.liveRender.revision++;
    this.refreshLive(cx, true, liveMode);
    cx.notify();
  }

  refreshLive(cx, retry = false, mode = this.state.viewMode) {
    const liveMode = liveModeOf(mode);
    const { current: target, viewMode, livePaused } = this.state;
    if (checking() || !target || !liveMode || liveModeOf(viewMode) !== liveMode || livePaused) return;
    const store = this.liveStore(liveMode);
    const cfg = LIVE_MODES[liveMode];
    const targetId = liveTargetId(target);
    if (this.expanded || store.reading) {
      if (this.expanded || retry || store.reading !== targetId) store.refresh = { targetId, retry };
      return;
    }
    store.reading = targetId;
    store.nextPollAt = Date.now() + LIVE_POLL_MS;
    cx.spawn(async (cx) => {
      const { agent, term, machine } = target;
      const provider = providerOf(agent, term);
      const bound = this.liveBinding(target);
      const stillCurrent = () => {
        const current = this.verifiedLiveTarget(target, liveMode);
        return current && this.liveBinding(current) === bound ? current : null;
      };
      try {
        if (!await this.loadLive(liveMode) || !stillCurrent()) return;
        if (this.state.viewMode === "live-mermaid") this.syncLiveMermaidRender(cx);
        if (!provider || !SUPPORTED.includes(provider)) {
          store.selection = { targetId, error: provider ? `${provider} sessions are not supported yet.` : "No supported agent session was detected." };
          return;
        }
        const liveCursors = Object.fromEntries(Array.from(this.liveSessionEntries(target, provider, liveMode), ([id, { entry }]) =>
          [id, { cursor: entry.cursor, legacy: entry.legacy, initialized: Boolean(entry.graph) }]));
        const ex = await extract({
          provider,
          sessionId: bound,
          argvSessionId: termSessionIDs(term)[0],
          pid: term?.foreground?.pid ?? null,
          titles: [term?.title || agent.title].filter(Boolean),
          cwd: term?.foreground?.cwd ?? term?.cwd ?? null,
          createdMs: term?.created_ms ?? null,
          scope: cfg.scope,
          liveCursors,
          list: false,
        }, machine);
        const current = stillCurrent();
        if (!current) return;
        if (!ex.ok || !["exact", "title", "argv"].includes(ex.match)) {
          const candidates = ex.candidates ?? [];
          store.selection = { targetId, candidates,
            error: candidates.length ? null : ex.error ?? LIMITS[ex.reason] ?? LIMITS["unverified-session"] };
          return;
        }
        store.selection = null;
        const entry = this.liveSessionEntries(current, provider, liveMode).get(ex.session.id)?.entry;
        if (entry?.cursor !== liveCursors[ex.session.id]?.cursor || entry?.legacy !== liveCursors[ex.session.id]?.legacy) {
          // A call finished during extraction. Re-read against the committed cursor.
          store.refresh = { targetId, retry };
          return;
        }
        this.acceptLiveSnapshot(current, provider, ex, cx, retry, bound, liveMode);
      } catch (error) {
        if (stillCurrent()) store.selection = { targetId, error: String(error?.message ?? error) };
      } finally {
        store.reading = null;
        store.revision++;
        if (this.state.viewMode === "live-mermaid") this.syncLiveMermaidRender(cx);
        cx.notify();
      }
    });
  }

  acceptLiveSnapshot(target, provider, ex, cx, retry = false, bound = this.liveBinding(target), mode = this.state.viewMode) {
    const liveMode = liveModeOf(mode);
    if (!liveMode) return;
    const store = this.liveStore(liveMode);
    const current = this.verifiedLiveTarget(target, liveMode);
    if (!current || this.liveBinding(current) !== bound || !ex.activity) return;
    const targetId = liveTargetId(current);
    const progressKey = this.liveSessionEntries(current, provider, liveMode).get(ex.session.id)?.key ?? `${target.key}::${provider}::${ex.session.id}`;
    const queueKey = JSON.stringify([targetId, progressKey]);
    for (const [key, queued] of store.queued) {
      if (queued.targetId === targetId && key !== queueKey) store.queued.delete(key);
    }
    retry ||= store.queued.get(queueKey)?.retry;
    const entries = store.entries;
    let entry = entries[progressKey];
    const newEntry = !entry;
    if (!entry) {
      entry = {
        variant: liveMode,
        targetKey: target.key, machine: current.machine ?? "", provider, session: ex.session, graph: null,
        costAttempts: [], updateCount: 0, error: null, updatedAt: Date.now(),
      };
      entries[progressKey] = entry;
    }
    entry.session = ex.session;
    const currentChanged = store.current[targetId] !== progressKey;
    store.current[targetId] = progressKey;
    if (newEntry || currentChanged) {
      for (const [id, key] of Object.entries(store.current)) {
        if (id !== targetId && key === progressKey) delete store.current[id];
      }
      entry.updatedAt = Date.now();
      this.persistLive(liveMode);
    }
    if (store.activeKey === progressKey) return;
    const { activity } = ex;
    if (activity.gap && !entry.historyGap) {
      entry.historyGap = true;
      this.persistLive(liveMode);
    }
    if (!activity.delta.trim()) {
      store.queued.delete(queueKey);
      store.observations.delete(progressKey);
      if (activity.cursor && (entry.legacy || JSON.stringify(activity.cursor) !== JSON.stringify(entry.cursor))) {
        entry.cursor = activity.cursor;
        delete entry.legacy;
        this.persistLive(liveMode);
      }
      return;
    }
    if ((entry.error || store.saveError) && !retry) return;
    const now = Date.now();
    if (store.observations.get(progressKey)?.id !== activity.id) {
      store.observations.set(progressKey, { id: activity.id, since: now });
    }
    if ((!activity.settled && now - store.observations.get(progressKey).since < LIVE_SETTLE_MS) ||
        (!retry && current.agent.status === "working" && now - (entry.lastCostAt ?? 0) < LIVE_WORKING_INTERVAL_MS)) {
      return;
    }
    if (this.activeLiveMode() || this.state.busy) {
      store.queued.set(queueKey, { targetId, progressKey, retry });
      // Preserve a bounded set of inactive intents; dropped intents are read
      // again on focus from the session's last committed cursor.
      if (store.queued.size > 8) store.queued.delete(store.queued.keys().next().value);
      return;
    }
    store.queued.delete(queueKey);
    this.startLiveUpdate({ mode: liveMode, target: current, bound, progressKey, entry, activity, bootstrap: !entry.graph }, cx);
  }

  startLiveUpdate(job, cx) {
    const mode = liveModeOf(job.mode) ?? "live";
    const store = this.liveStore(mode);
    const { summaryModel } = this.state;
    const { entry, progressKey, activity } = job;
    const updateId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const stagePrefix = mode === "live-process" ? "process-" : "";
    const unknown = { sessionId: null, cost: null, stage: `${stagePrefix}${job.bootstrap ? "bootstrap" : "progress"}`, model: summaryModel };
    entry.error = null;
    store.activeKey = progressKey;
    cx.spawn(async (cx) => {
      let attempts = [unknown];
      try {
        const result = await request("progress", {
          bootstrap: job.bootstrap,
          state: entry.graph,
          delta: activity.delta,
          summaryModel,
          liveMode: mode,
        }, LIVE_TIMEOUT, async () => {
          const valid = () => {
            const current = this.verifiedLiveTarget(job.target, mode);
            return current && this.liveBinding(current) === job.bound && this.liveEntry(current, mode) === entry;
          };
          if (!valid()) return false;
          entry.inFlight = { id: updateId, attempt: unknown };
          const saved = await this.persistLive(mode);
          if (saved && valid()) return true;
          delete entry.inFlight;
          if (!saved) entry.error = "The generation call could not start because its cost record could not be saved.";
          return false;
        });
        if (!result) return;
        if (Array.isArray(result.attempts) && (!result.ok || result.attempts.length)) attempts = result.attempts;
        if (!result.ok) throw new Error(result.error ?? "The progress update failed.");
        if (!result.patch?.noop || !entry.graph) entry.graph = mergeProgress(entry.graph, result.patch);
        entry.cursor = activity.cursor;
        delete entry.legacy;
        entry.updateCount = (entry.updateCount ?? 0) + 1;
        entry.lastUpdatedAt = Date.now();
      } catch (error) {
        entry.error = String(error?.message ?? error);
      } finally {
        if (entry.inFlight?.id === updateId) {
          const { added, ...costs } = addProgressAttempts(entry, attempts, updateId);
          Object.assign(entry, costs);
          if (added.length) Object.assign(entry, { lastCostAttempts: added, lastCostAt: Date.now() });
          delete entry.inFlight;
        }
        this.state.archiveStale = true;
        entry.updatedAt = Date.now();
        await this.persistLive(mode);
        store.activeKey = null;
        store.nextPollAt = 0; // Drain only the active session, via a fresh verified extraction.
        store.revision++;
        const currentMode = this.state.viewMode;
        const currentBacking = liveModeOf(currentMode);
        if (currentBacking) {
          const currentStore = this.liveStore(currentBacking);
          currentStore.nextPollAt = 0;
          if (currentBacking !== mode) {
            currentStore.revision++;
            if (!checking() && !this.expanded && !this.state.livePaused) this.refreshLive(cx, false, currentBacking);
          }
          if (!checking() && !this.expanded && currentMode === "live-mermaid") this.syncLiveMermaidRender(cx);
        } else if (!this.state.busy && this.state.queued) {
          const next = this.state.queued;
          this.state.queued = null;
          this.startWork(cx, next);
        }
        cx.notify();
      }
    });
  }

  async work(job, cx) {
    const { key, agent, term, machine } = job.target;
    const state = this.state;
    if (job.kind === "clear") {
      const result = await helper(["clear"], 30000);
      if (!result.ok) throw new Error(result.error || "Could not clear the cache.");
      state.results = {};
      state.sigs = {};
      state.lookupSigs = {};
      return;
    }
    const theme_ = isDark(theme().background) ? "dark" : "light";
    if (job.kind === "paste") {
      this.set(key, { state: "loading", step: "Drawing the pasted answer…", selection: null });
      cx.notify();
      return this.draw(key, { mode: state.mode, answer: job.text, prompt: "", context: [], source: "paste", theme: theme_, force: job.force }, null);
    }

    const provider = providerOf(agent, term);
    if (!provider || !SUPPORTED.includes(provider)) {
      this.set(key, { state: "limit", limit: "unsupported", provider: agent.program?.name ?? agent.app });
      return;
    }
    const saved = state.bindings[this.bindingKey(job.target)];
    const bound = !job.choose && saved?.fingerprint === bindingFingerprint(term) ? saved.id : null;
    const selection = job.selection !== undefined ? job.selection : state.results[key]?.selection ?? null;
    const payload = {
      provider,
      sessionId: bound,
      argvSessionId: termSessionIDs(term)[0],
      pid: job.choose ? null : term?.foreground?.pid ?? null,
      titles: [term?.title || agent.title].filter(Boolean),
      cwd: term?.foreground?.cwd ?? term?.cwd ?? null,
      createdMs: term?.created_ms ?? null,
      list: Boolean(job.choose),
      selection,
      requireSelection: Boolean(selection),
    };
    const previousState = state.results[key]?.state;
    this.set(key, { state: state.results[key]?.diagram ? previousState : "loading", step: "Reading the session…" });
    cx.notify();
    const ex = await extract(payload, machine);
    if (!ex.ok) {
      const noSession = ex.reason === "no-session" || ex.reason === "unverified-session";
      this.set(key, { state: "limit", limit: ex.reason ?? "unreadable", detail: noSession ? null : ex.error,
        ...(noSession ? { diagram: null, session: null, answerId: null, selection: null, answers: [] } : {}),
        ...(ex.reason === "answer-unavailable" ? { session: ex.session, answers: ex.answers, selection } : {}) });
      return;
    }
    if (job.choose) {
      this.set(key, { state: "confirm", candidates: ex.candidates ?? [] });
      return;
    }
    if (!["exact", "title", "argv"].includes(ex.match)) {
      this.set(key, { state: "limit", limit: "unverified-session", diagram: null, session: null, answerId: null, selection: null, answers: [], detail: null });
      return;
    }
    const scope = ex.scope === "session" ? "session" : "answer";
    this.set(key, { session: ex.session, answers: ex.answers ?? [], selection: ex.selection ?? null, scope });
    if (job.kind === "lookup") {
      if (state.results[key]?.state === "loading") this.set(key, { state: "idle" });
      return;
    }
    if (!ex.complete && scope !== "session") {
      this.set(key, { state: "limit", limit: "incomplete", session: ex.session, candidates: ex.candidates ?? [] });
      return;
    }
    const r = state.results[key];
    if (!job.force && r?.answerId === ex.answerId && (r?.scope ?? "answer") === scope && r?.mode === state.mode && r?.diagram) {
      this.set(key, { state: "ready" });
      return;
    }
    const { text, note: n } = sourceText(ex, scope, MAX_ANSWER);
    if (!text) {
      this.set(key, { state: "limit", limit: "long", detail: n });
      return;
    }
    this.set(key, { state: "loading", step: "Drawing the diagram…" });
    cx.notify();
    const source = scope === "session"
      ? `${provider}:${ex.session?.id}:session:${ex.answerId}`
      : `${provider}:${ex.session?.id}:${ex.answerId}`;
    await this.draw(key, {
      mode: state.mode,
      answer: text,
      prompt: scope === "session" ? "" : ex.prompt,
      context: scope === "session" ? [] : ex.context ?? [],
      tools: ex.tools,
      scope,
      summaryModel: scope === "session" ? state.summaryModel : undefined,
      source,
      theme: theme_,
      force: job.force,
    }, { answerId: ex.answerId, scope, mode: state.mode, session: ex.session, provider, match: ex.match, note: n, tools: ex.tools });
  }

  async draw(key, req, meta) {
    let res;
    try { res = await request("generate", req); }
    finally { if (!res?.cached) this.state.archiveStale = true; }
    if (!res.ok) {
      this.set(key, { state: "error", error: res.error ?? "Generation failed.", mermaid: res.mermaid ?? null, failedGeneration: res });
      return;
    }
    if (!res.diagram) {
      this.set(key, { state: "ready", diagram: { ...res, none: true }, ...(meta ?? { mode: req.mode }) });
      return;
    }
    this.set(key, { state: "ready", diagram: res, error: null, ...(meta ?? { answerId: null, mode: req.mode, note: "Drawn from pasted text." }) });
  }

  // ---------------------------------------------------------------------- UI

  render() {
    const t = theme();
    if (this.p.mode === "viewer") return this.renderViewer(t);
    const { current: c, reason, results, archives, viewMode, mode, livePaused, liveRender } = this.state;
    const result = results[c?.key];
    const liveRevision = isLiveView(viewMode) ? this.liveStore(viewMode).revision : null;
    const renderRevision = viewMode === "live-mermaid" ? (liveRender?.revision ?? 0) : null;
    const renderTheme = viewMode === "live-mermaid" ? this.currentThemeName() : null;
    this.rendered = {
      key: c?.key, status: c?.agent.status, reason, result, archives,
      viewMode, mode, livePaused, liveRevision, renderRevision, renderTheme,
    };
    const base = v_flex()
      .id("ad-root").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => {
        // First real layout can arrive before Herdr updates the active stack.
        if (!checking() && !this.expanded && size.width > 0 && size.height > 0) {
          if (this.tick(cx, true)) cx.notify();
          if (this.state.archiveStale && !this.state.archives.loading && !this.state.archiveAction) this.workArchives(cx);
        }
        const zoom = settings().zoom || 1;
        const width = Math.round(size.width / zoom);
        const height = Math.round(size.height / zoom);
        if (width === this.width && height === this.height) return;
        this.width = width;
        this.height = height;
        cx.notify();
      });
    const root = this.p.overlay ? base : stroke(base.rounded(RADIUS.md).overflow_hidden(), t);
    const r = c ? (result ?? { state: "idle" }) : null;
    const msg = reason === "generation-session" ? "This tab is a diagram generation session. It won't generate another diagram automatically."
      : reason === "several" ? "Several agents are in this tab. Click one to choose it."
        : "No agent in this tab. Focus an agent to explain its answer.";
    return this.overlayRoot(root
      .child(this.header(t, r))
      .child(v_flex().id("ad-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8)
        .child(this.archivePanel(t))
        .child(c ? (isLiveView(this.state.viewMode) ? this.liveBody(t, c) : this.body(t, c, r)) : note(t, msg))));
  }

  header(t, r) {
    const c = this.state.current;
    const name = c ? (c.agent.pane_name || c.agent.title || c.agent.address) : "Diagrams";
    const status = c ? (isFinished(c.agent.status) ? c.agent.status : "working…") : "";
    const busy = r?.state === "loading";
    const wholeSession = r?.selection?.scope === "session";
    const liveView = isLiveView(this.state.viewMode);
    return v_flex()
      .id("ad-header").flex_none().px(10).py(6).gap(6).border_b_1().border_color(strokeColor(t))
      .child(h_flex().id("ad-header-top").w_full().gap(6).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).truncate().child(name))
          .child(div().text_size(10.5).text_color(t.muted).truncate().child(
            [c?.agent.program?.name, c?.machine ? `on ${c.machine}` : null, status].filter(Boolean).join(" · "))))
        .when(Boolean(c), (e) => e.child(button(t, "ad-refresh", liveView
          ? !this.state.liveStarted ? "Start" : this.state.livePaused ? "Resume" : "Pause"
          : busy ? "Working…" : r?.diagram ? "Regenerate" : "Generate", (cx) => {
          if (isLiveView(this.state.viewMode)) {
            this.state.liveStarted = true;
            this.state.livePaused = !this.state.livePaused;
            if (!this.state.livePaused) this.refreshLive(cx, true, liveModeOf(this.state.viewMode));
            cx.notify();
            return;
          }
          if (!busy) { this.schedule(cx, { kind: "session", force: Boolean(r?.diagram) }); cx.notify(); }
        }, { tip: liveView
          ? !this.state.liveStarted ? "Start live updates" : this.state.livePaused ? "Resume live updates" : "Pause live updates"
          : r?.selection?.scope === "session"
            ? "Generate a diagram from the whole session; regenerate skips the cache"
            : "Generate a diagram for the selected answer; regenerate skips the cache",
          accent: liveView ? !this.state.liveStarted || !this.state.livePaused : !busy,
          primary: liveView ? !this.state.liveStarted || !this.state.livePaused : true })))
        .when(!this.p.overlay, (e) => e.child(button(t, "ad-expand", "Open full size", () => this.openFullSize(),
          { icon: "external-link", tip: "Open full size" })))
        .when(Boolean(this.p.overlay), (e) => e.child(button(t, "ad-close", "Close", () => closeOverlay(this.p.overlay)))))
      .when(Boolean(c), (e) => e.child(stroke(h_flex().id("ad-mode-group").w_full().flex_wrap().gap(4).p(2).rounded(RADIUS.md), t)
        .child(this.modeButton(t, "explain", "Explain", wholeSession ? "Draw what the session says" : "Draw what the answer says", busy))
        .child(this.modeButton(t, "process", "Process", wholeSession ? "Draw how the agent worked across the session" : "Draw how the agent worked: steps, sub-agents, handovers", busy))
        .child(this.liveModeButton(t, "live"))
        .child(this.liveModeButton(t, "live-detailed"))
        .child(this.liveModeButton(t, "live-mermaid"))));
  }

  openGenerationSession(id) {
    if (this.state.archives.loading || this.state.archiveAction?.kind === "delete") return;
    const local = spaces().filter((space) => !space.machine);
    const space = local.find((space) => space.id === focused()?.space) ?? local[0];
    const folder = appHome();
    const argv = ["node", `${folder}/mods/${MOD}/helper/diagram.mjs`, "open-session", "--session", id];
    if (space) run("tab.new", { name: "Diagram generation", space: space.id, folder, argv });
    else run("space.new", { name: "Diagrams", tab: "Diagram generation", machine: "", folder, argv });
    if (this.p.overlay) closeOverlay(this.p.overlay);
  }

  archivePanel(t) {
    const { archives, archiveAction } = this.state;
    const { sessions, loading, message, error } = archives;
    const count = sessions?.length;
    const busy = loading || Boolean(archiveAction);
    const label = count === undefined ? (error ? "Archived sessions: unavailable" : "Archived sessions: checking…") : `Archived sessions: ${count}`;
    const root = stroke(v_flex().gap(6).p(7).rounded(RADIUS.md), t)
      .child(h_flex().gap(6).items_center().justify_between().flex_wrap()
        .child(note(t, label))
        .child(button(t, "ad-archive-manage", this.showArchives ? "Hide archive" : "Manage archive", (cx) => {
          this.showArchives = !this.showArchives;
          this.confirmArchive = null;
          cx.notify();
        })));
    if (error) root.child(note(t, error, t.blocked));
    if (message) root.child(note(t, message));
    if (!this.showArchives) return root;
    const protectedSet = new Set(openSessionIDs());
    const deletable = (sessions ?? []).filter(({ id, busy }) => !busy && !protectedSet.has(id)).map(({ id }) => id);
    const confirmation = this.confirmArchive;
    if (confirmation) {
      root.child(note(t, `Permanently delete ${confirmation.length} archived generation session${confirmation.length === 1 ? "" : "s"}? Saved diagrams and source chats will stay.`, t.blocked));
      root.child(h_flex().gap(6).flex_wrap()
        .child(button(t, "ad-archive-cancel", "Cancel", (cx) => { this.confirmArchive = null; cx.notify(); }))
        .child(button(t, "ad-archive-confirm", "Confirm delete", (cx) => {
          if (busy) return;
          this.confirmArchive = null;
          this.queueArchive(cx, { kind: "delete", ids: confirmation });
        })));
      return root;
    }
    root.child(h_flex().gap(6).flex_wrap()
      .when(!busy, (e) => e.child(button(t, "ad-archive-refresh", "Refresh count", (cx) => this.queueArchive(cx, { kind: "list" }))))
      .when(!busy && deletable.length > 0, (e) => e.child(button(t, "ad-archive-delete", `Delete archived (${deletable.length})`, (cx) => {
        this.confirmArchive = deletable;
        cx.notify();
      }))));
    if (busy) return root.child(note(t, "Updating archive…"));
    for (const row of sessions ?? []) {
      const state = row.busy ? " · running" : protectedSet.has(row.id) ? " · open" : "";
      root.child(h_flex().justify_between().gap(6).items_center().flex_wrap()
        .child(note(t, `${row.at ? `${ago(row.at)} · ` : ""}${costLabel(row.cost)}${state}`))
        .when(!row.busy, (e) => e.child(button(t, `ad-archive-open-${row.id}`, "Open in tab", () => this.openGenerationSession(row.id)))));
    }
    return root;
  }

  generationDetails(t, d, suffix = "") {
    const attempts = d.attempts ?? [];
    const includesRepair = attempts.some((attempt) => attempt.stage === "repair") || (!d.summaryModel && attempts.length > 1);
    const shortModel = (model) => model?.split("/").at(-1) ?? "model";
    const breakdown = d.costBreakdown
      ? ` · Summary (${shortModel(d.summaryModel)}): ${costLabel(d.costBreakdown.summary)} · Diagram (${shortModel(d.model)}): ${costLabel(d.costBreakdown.diagram)}${attempts.some((attempt) => attempt.stage === "repair") ? ` · Repair: ${costLabel(d.costBreakdown.repair)}` : ""}`
      : "";
    const details = v_flex().gap(5).child(note(t,
      `Generation cost: ${costLabel(d.cost)}${includesRepair ? " (includes repair)" : ""}${breakdown}`)
      .id(`ad-generation-cost${suffix}`).tooltip("Combined USD estimate reported by OpenCode; provider billing may differ."));
    const sessions = [...new Map(attempts.filter(({ sessionId }) => sessionId)
      .map((attempt) => [attempt.sessionId, attempt])).values()].reverse();
    const available = this.state.archives.sessions;
    const actions = h_flex().gap(6).flex_wrap();
    for (const [i, attempt] of sessions.entries()) {
      const { sessionId: id } = attempt;
      if (available && !available.some((row) => row.id === id)) continue;
      const label = attempt.stage === "summary" ? "Open summary session"
        : attempt.stage === "diagram" ? "Open diagram session"
          : attempt.stage === "repair" ? "Open repair session"
            : i === 0 ? "Open generation session" : "Open first attempt";
      actions.child(button(t, `ad-gen-open-${i}${suffix}`, label, () => this.openGenerationSession(id),
        { tip: `Resume this OpenCode ${attempt.stage ?? "generation"} session in a new tab` }));
    }
    return details.child(actions);
  }

  liveBody(t, c) {
    const viewMode = isLiveView(this.state.viewMode) ? this.state.viewMode : "live";
    const presentation = LIVE_PRESENTATIONS[viewMode];
    const mode = presentation.backing;
    const cfg = LIVE_MODES[mode];
    const store = this.liveStore(mode);
    const { livePaused } = this.state;
    const targetId = liveTargetId(c);
    const currentKey = store.current[targetId];
    const entry = this.liveEntry(c, mode);
    const graph = entry?.graph;
    const attempts = [...(entry?.costAttempts ?? []), ...(entry?.inFlight ? [entry.inFlight.attempt] : [])];
    const latest = progressCost(entry?.inFlight ? [entry.inFlight.attempt] : entry?.lastCostAttempts);
    const total = progressCost(attempts, entry?.earlierCost);
    const costRows = progressCostRows(attempts);
    const updating = Boolean(currentKey && store.activeKey === currentKey);
    const reading = store.reading === targetId;
    const waiting = currentKey && [...store.queued.values()].some((job) => job.progressKey === currentKey);
    const source = store.selection?.targetId === targetId ? store.selection : null;
    const status = c.agent.status ?? "unknown";
    const statusColor = status === "blocked" ? t.blocked
      : status === "done" ? t.done
        : status === "idle" ? t.idle : t.working;
    const error = store.saveError || source?.error || entry?.error;
    const out = v_flex().id("ad-live-body").gap(8).text_size(12);
    const nodes = graph?.nodes ?? [];
    const goal = nodes.find((node) => node.kind === "goal");
    const focus = nodes.find((node) => node.id === graph?.currentNode);
    const blocker = nodes.findLast(isOpenProgressBlocker);

    const liveState = livePaused ? "Paused" : updating || reading ? "Updating" : waiting ? "Queued" : null;
    const statusPill = mode === "live-process"
      ? `${presentation.label} · ${liveState ?? "Live"}`
      : (liveState ? `${presentation.label} · ${liveState}` : presentation.label);

    out.child(stroke(v_flex().id("ad-live-summary").gap(5).p(9).rounded(RADIUS.md).bg(t.raised), t)
      .child(h_flex().gap(7).items_center()
        .child(div().w(7).h(7).rounded(RADIUS.sm).bg(statusColor))
        .child(div().font_semibold().text_color(statusColor).child(`Agent ${status}`))
        .child(div().flex_1())
        .child(div().text_size(10.5).text_color(t.dim).child(statusPill)))
      .child(div().text_size(14).font_semibold().child(goal ? `Goal · ${goal.title}` : graph?.topic || entry?.session?.title || "Session progress"))
      .when(Boolean(focus && focus !== goal && focus !== blocker), (el) => el.child(div().text_color(t.accent).child(`Current milestone · ${focus.title}`)))
      .when(Boolean(blocker), (el) => el.child(div().text_color(t.blocked).child(`Open blocker · ${blocker.title}`)))
      .when(!focus && !blocker, (el) => el.child(div().text_color(t.muted).child(entry ? "Waiting for meaningful new activity" : "Connecting to the active session…")))
      .when(Boolean(entry?.lastUpdatedAt), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`Diagram updated ${ago(entry.lastUpdatedAt)}`))));

    const costBox = stroke(v_flex().id("ad-live-cost").gap(3).p(8).rounded(RADIUS.md), t)
      .child(h_flex().justify_between().gap(8)
        .child(div().text_color(t.muted).child(`${cfg.label} · ${store.historyTrimmed ? "Cumulative retained cost" : "Cumulative generation cost"}`))
        .child(div().font_semibold().child(progressCostLabel(total, costLabel))))
      .child(h_flex().justify_between().gap(8)
        .child(div().text_size(10.5).text_color(t.dim).child("Latest generation call"))
        .child(div().text_size(10.5).text_color(t.dim).child(entry?.inFlight ? "In progress · cost pending"
          : latest.attempts ? progressCostLabel(latest, costLabel) : "No calls yet")))
      .when(Boolean(total.attempts), (el) => el.child(note(t,
        `${total.attempts} generation call${total.attempts === 1 ? "" : "s"} · ${total.sessions} identified background session${total.sessions === 1 ? "" : "s"}`, t.dim)))
      .when(costRows.length > 0, (el) => el.child(button(t, "ad-live-cost-details", this.showLiveCosts ? "Hide recent calls" : "Show recent calls", (cx) => {
        this.showLiveCosts = !this.showLiveCosts;
        cx.notify();
      }, { tip: "Older call details are rolled into the cumulative cost" })));
    if (this.showLiveCosts) {
      const rows = costRows.map((row, index) => h_flex().id(`ad-live-cost-${index}`).justify_between().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim)
          .tooltip(row.sessionId ?? "Session ID unavailable")
          .child(`${row.sessionId ? row.sessionId.slice(0, 12) : "Session ID unavailable"} · ${row.stages.join(" + ") || "progress"}`))
        .child(div().text_size(10).text_color(t.muted).child(progressCostLabel(row, costLabel))));
      costBox.child(v_flex().id("ad-live-cost-rows").gap(3).children(rows));
    }
    out.child(costBox);

    if (livePaused) out.child(note(t, this.state.liveStarted ? "Live updates are paused. Resume to check the session and apply new activity." : "Select Start to follow this session live."));
    if (store.historyTrimmed) out.child(note(t, `Older sessions were evicted from ${cfg.label} history. Totals cover retained history only.`));
    if (mode === "live-process" && graph?.nodesTrimmed) out.child(note(t, "Earlier steps were trimmed to stay within the 40-node graph limit.", t.dim));
    if (entry?.historyGap) out.child(note(t, "Some earlier activity could not be matched after the session history changed. Saved progress was kept."));
    if (updating || reading) {
      out.child(loadingNote(t, graph ? "Applying new session activity…" : mode === "live-process" ? "Building detailed process graph…" : "Summarizing the current session…"));
    }
    if (error) {
      out.child(stroke(v_flex().gap(5).p(8).rounded(RADIUS.md), t, "error")
        .child(note(t, error, t.blocked))
        .child(button(t, "ad-live-retry", "Retry / catch up", (cx) => {
          this.refreshLive(cx, true, mode);
          cx.notify();
        })));
    }
    const candidates = source?.candidates ?? [];
    if (candidates.length) {
      const choose = stroke(v_flex().id("ad-live-candidates").gap(5).p(8).rounded(RADIUS.md), t)
        .child(note(t, "Choose the verified session to follow:", t.muted));
      for (const [index, candidate] of candidates.entries()) {
        choose.child(h_flex().gap(6).items_center()
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().child(candidate.title || "Untitled session"))
            .child(div().text_size(10).text_color(t.dim).truncate().child([candidate.cwd, candidate.updated ? ago(candidate.updated) : null].filter(Boolean).join(" · "))))
          .child(button(t, `ad-live-use-${index}`, "Use", (cx) => this.chooseLiveSession(c, candidate, cx, mode))));
      }
      out.child(choose);
    }

    if (!nodes.length && !error) {
      out.child(v_flex().id("ad-live-empty").items_center().justify_center().gap(5).p(14).text_color(t.dim)
        .child(updating ? (mode === "live-process" ? "Building the first detailed process diagram…" : "Building the first progress diagram…")
          : "The session has not exposed a meaningful milestone yet."));
      return out;
    }

    if (viewMode === "live-mermaid" && nodes.length) {
      const lr = this.state.liveRender;
      const renderCtx = this.liveMermaidContext(c);
      const displayResult = this.sameMermaidScope(lr?.result, renderCtx, { exactGraph: false }) ? lr.result : null;
      const displayError = this.sameMermaidScope(lr?.error, renderCtx) ? lr.error : null;
      const rendering = this.sameMermaidScope(lr?.inFlight, renderCtx, { exactGraph: false });
      if (rendering) out.child(loadingNote(t, "Rendering Mermaid diagram…", "ad-live-render-loading"));
      if (displayError) {
        const errBox = stroke(v_flex().id("ad-live-render-error").gap(5).p(8).rounded(RADIUS.md), t, "error")
          .child(note(t, displayError.message, t.blocked));
        const actions = h_flex().gap(6).flex_wrap()
          .child(button(t, "ad-live-render-retry", "Retry render", (cx) => {
            lr.error = null;
            lr.forceNext = true;
            lr.revision++;
            if (!this.expanded) this.syncLiveMermaidRender(cx, { force: true });
            cx.notify();
          }, { tip: "Retry local Mermaid rendering without calling the model" }));
        if (displayError.mermaid) actions.child(this.copyMermaid(t, displayError.mermaid, "ad-live-render-copy"));
        errBox.child(actions);
        out.child(errBox);
      }
      if (displayResult) {
        if (displayResult.graph !== graph) {
          out.child(note(t, displayError ? "Showing previous rendered diagram." : "Showing previous diagram while updating…", t.dim));
        }
        const panKey = `live:${renderCtx.targetId}:${renderCtx.bound ?? ""}:${renderCtx.entry.session?.id ?? ""}:${renderCtx.themeName}`;
        out.child(this.diagram(t, { diagram: { ...displayResult.diagram, panKey, fitWidth: true } }, { live: true }));
      }
      return out;
    }

    const links = visibleProgressEdges(graph);
    for (const [index, node] of nodes.entries()) {
      if (index > 0) {
        const edge = links.find((item) => item.to === node.id && item.from === nodes[index - 1].id);
        out.child(v_flex().id(`ad-live-link-${node.id}`).items_center().gap(1)
          .child(div().w(1).h(7).bg(t.border))
          .child(div().text_size(9).text_color(t.dim).child(edge?.label || "↓"))
          .child(div().w(1).h(7).bg(t.border)));
      }
      const open = isOpenProgressBlocker(node);
      const color = open || node.status === "blocked" || node.status === "failed" ? t.blocked
        : ["done", "passed", "resolved"].includes(node.status) ? t.done
          : node.status === "active" ? t.working : t.muted;
      const kindLabel = node.kind === "turning_point" ? "Turning point" : node.kind ?? "step";
      const kindColor = {
        turning_point: t.working,
        test: color,
        blocker: color,
        result: t.done,
        review: color,
        handoff: t.working,
        subagent: t.accent,
        tool: t.muted,
      }[node.kind] || t.accent;
      const statusLabel = open ? "open" : node.status ?? "unknown";
      const related = links.filter((edge) => edge.to === node.id && edge.from !== nodes[index - 1]?.id);
      out.child(stroke(v_flex().id(`ad-live-node-${node.id}`).gap(4).p(8).rounded(RADIUS.md).bg(t.raised), t, node.id === graph.currentNode)
        .child(h_flex().gap(6).items_center()
          .child(div().text_size(9.5).font_semibold().text_color(kindColor).child(kindLabel.toUpperCase()))
          .when(node.id === graph.currentNode, (el) => el.child(div().text_size(9.5).text_color(t.accent).child("CURRENT")))
          .when(node.confidence === "inferred" || node.confidence === "proposed", (el) => el.child(div().text_size(9.5).text_color(t.muted).child(node.confidence.toUpperCase())))
          .child(div().flex_1())
          .child(div().text_size(10).text_color(color).child(statusLabel.toUpperCase())))
        .child(div().font_medium().child(node.title))
        .when(Boolean(node.check), (el) => el.child(div().text_size(10.5).text_color(t.muted).child(node.check)))
        .when(Boolean(node.detail), (el) => el.child(div().text_color(t.muted).child(node.detail)))
        .when(Boolean(node.evidence), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`Evidence · ${node.evidence}`)))
        .children(related.map((edge) => note(t, `${edge.label || "Linked from"} · ${nodes.find(({ id }) => id === edge.from).title}`, t.dim))));
    }
    return out;
  }

  modeButton(t, mode, label, tip, busy) {
    const selected = !isLiveView(this.state.viewMode) && this.state.mode === mode;
    return div().id(`ad-mode-${mode}`).flex_none().px(8).py(3).rounded(RADIUS.sm).text_size(11.5).cursor_pointer()
      .when(selected, (e) => e.bg(t.raised).text_color(t.foreground).font_semibold())
      .when(!selected, (e) => e.text_color(t.muted))
      .hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (busy || selected) return;
        this.state.viewMode = "diagram";
        this.state.liveStarted = false;
        localStorage.setItem("viewMode", "diagram");
        this.state.mode = mode;
        this.state.saveMode = true;
        if (this.state.current && this.state.results[this.state.current.key]?.diagram) {
          this.set(this.state.current.key, { state: "stale" });
        }
        cx.notify();
      })
      .child(label);
  }

  liveModeButton(t, mode = "live") {
    const cfg = LIVE_PRESENTATIONS[mode];
    const selected = this.state.viewMode === mode;
    return div().id(`ad-mode-${mode}`).flex_none().px(8).py(3).rounded(RADIUS.sm).text_size(11.5).cursor_pointer()
      .when(selected, (e) => e.bg(t.raised).text_color(t.foreground).font_semibold())
      .when(!selected, (e) => e.text_color(t.muted))
      .hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(cfg.tooltip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (selected) return;
        const wasLive = isLiveView(this.state.viewMode);
        const prevBacking = liveModeOf(this.state.viewMode);
        this.state.viewMode = mode;
        localStorage.setItem("viewMode", mode);
        if (!wasLive) {
          this.state.liveStarted = false;
          this.state.livePaused = true;
        }
        const nextBacking = liveModeOf(mode);
        if (!this.state.livePaused && prevBacking !== nextBacking) this.liveStore(nextBacking).nextPollAt = 0;
        if (mode === "live-mermaid") this.state.liveRender.revision++;
        this.tick(cx);
        cx.notify();
      })
      .child(cfg.label);
  }

  body(t, c, r) {
    const out = v_flex().gap(8);
    if (!isFinished(c.agent.status)) out.child(note(t, r.selection?.scope === "session"
      ? "The agent is working. Generate uses the whole session as it exists now."
      : "The agent is working. Generate uses the latest completed answer."));
    if (r.state === "loading") out.child(loadingNote(t, r.step ?? "Working…"));
    if (r.state === "error") {
      out.child(note(t, r.error, t.blocked));
      if (r.mermaid) out.child(this.copyMermaid(t, r.mermaid, "ad-copy-failed")).child(this.source(t, r.mermaid));
      if (r.failedGeneration?.attempts?.length) out.child(this.generationDetails(t, r.failedGeneration, "-failed"));
    }
    if (r.state === "confirm") {
      out.child(this.confirm(t, c, r));
      out.child(this.pasteBox(t));
    }
    if (r.state === "limit") {
      const msg = r.limit === "long" ? r.detail : LIMITS[r.limit] ?? LIMITS.unreadable;
      out.child(note(t, r.limit === "unsupported" && r.provider ? `${r.provider}: ${msg}` : msg, t.blocked));
      if (r.detail && r.limit !== "long") out.child(note(t, r.detail));
      if (r.limit === "no-session" || r.limit === "unverified-session") out.child(this.chooseSession(t, c, "Choose session / paste"));
      else if (r.limit !== "answer-unavailable") out.child(this.pasteBox(t));
    }
    if (r.diagram && r.state !== "ready") out.child(note(t, "Previous diagram. Select Regenerate to update it.", t.blocked));
    if (r.session) {
      out.child(note(t, `Session: ${r.session.title || r.session.id}`));
      if (r.state !== "confirm") out.child(this.chooseSession(t, c, "Change session / paste"));
      if (r.state !== "confirm") out.child(this.answerPicker(t, c, r));
      if (r.state !== "confirm" && r.selection?.scope === "session" && r.selection.sessionId === r.session.id) {
        out.child(this.summaryModelPicker(t, c, r));
      }
    }
    if (r.diagram) out.child(this.diagram(t, r));
    if (!r.diagram && r.state === "idle") out.child(note(t, "Select Generate to draw a diagram."));
    if (r.diagram && r.state !== "limit") {
      out.child(div().id("ad-paste-toggle").text_size(11).text_color(t.muted).cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.set(c.key, { state: "limit", limit: "paste", detail: null }); cx.notify(); })
        .child("Explain other text instead…"));
    }
    return out;
  }

  answerPicker(t, c, r) {
    const wholeSession = r.selection?.scope === "session";
    const sessionSelected = wholeSession && r.selection.sessionId === r.session.id;
    const selected = !wholeSession && r.selection?.sessionId === r.session.id ? r.answers?.find((answer) => answer.id === r.selection.id) : null;
    const active = this.answerPickerKey === c.key;
    const label = wholeSession ? (sessionSelected ? "Source: Whole session" : "Source: Unavailable")
      : r.selection ? (selected ? `Answer: Turn ${selected.turn}` : "Answer: Unavailable") : "Answer: Latest";
    const out = v_flex().gap(5)
      .child(button(t, "ad-answer-select", label, (cx) => {
        this.answerPickerKey = active ? null : c.key;
        cx.notify();
      }, { tip: sessionSelected ? "Use all messages in this session" : selected?.label ?? "Choose which completed answer to draw" }));
    if (!active) return out;
    const choose = (answer, cx) => {
      if (this.state.busy || r.state === "loading") return;
      this.answerPickerKey = null;
      const selection = answer === "session" ? { scope: "session", sessionId: r.session.id }
        : answer ? { id: answer.id, sessionId: r.session.id } : null;
      if (!sameSelection(selection, r.selection)) {
        this.set(c.key, { selection, scope: selection?.scope ?? "answer", state: r.diagram ? "stale" : "idle" });
      }
      cx.notify();
    };
    out.child(button(t, "ad-answer-session", "Whole session", (cx) => choose("session", cx), {
      accent: sessionSelected,
      tip: "Use all user prompts and assistant replies in this session",
    }));
    out.child(button(t, "ad-answer-latest", "Latest answer", (cx) => choose(null, cx), { accent: !r.selection }));
    const list = v_flex().id("ad-answer-list").max_h(280).overflow_y_scrollbar().gap(4);
    for (const answer of r.answers ?? []) {
      list.child(button(t, `ad-answer-${answer.turn}`, `Turn ${answer.turn} · ${answer.label}`, (cx) => choose(answer, cx),
        { accent: answer.id === selected?.id }));
    }
    return out.child(list);
  }

  summaryModelPicker(t, c, r) {
    const active = this.summaryModelPickerKey === c.key;
    const selected = this.state.summaryModel;
    const label = selected === SUMMARY_MODELS.luna.id ? SUMMARY_MODELS.luna.label : SUMMARY_MODELS.haiku.label;
    const out = v_flex().gap(5)
      .child(button(t, "ad-summary-model-select", `Summary model: ${label}`, (cx) => {
        this.summaryModelPickerKey = active ? null : c.key;
        cx.notify();
      }, { tip: "Choose the whole-session summarizer; Sonnet 5.5 still draws the diagram" }));
    if (!active) return out;
    const choose = (model, cx) => {
      if (this.state.busy || r.state === "loading") return;
      this.summaryModelPickerKey = null;
      if (selected === model) { cx.notify(); return; }
      this.state.summaryModel = model;
      this.state.saveSummaryModel = true;
      const key = this.state.current?.key ?? c.key;
      if (this.state.results[key]?.diagram) this.set(key, { state: "stale" });
      cx.notify();
    };
    return out.child(h_flex().id("ad-summary-model-options").gap(5)
      .child(button(t, "ad-summary-model-haiku", SUMMARY_MODELS.haiku.label,
        (cx) => choose(SUMMARY_MODELS.haiku.id, cx), {
          accent: selected === SUMMARY_MODELS.haiku.id,
          tip: "Summarize with Claude Haiku 4.5",
        }))
      .child(button(t, "ad-summary-model-luna", SUMMARY_MODELS.luna.label,
        (cx) => choose(SUMMARY_MODELS.luna.id, cx), {
          accent: selected === SUMMARY_MODELS.luna.id,
          tip: "Summarize with GPT-6 Luna",
        })));
  }

  chooseSession(t, c, label) {
    return button(t, "ad-change-session", label, (cx) => {
      delete this.state.bindings[this.bindingKey(c)];
      this.state.saveBindings = true;
      this.set(c.key, { state: "limit", limit: "paste", detail: null, selection: null });
      this.schedule(cx, { kind: "session", choose: true, force: false });
      cx.notify();
    });
  }

  confirm(t, c, r) {
    const list = r.candidates ?? [];
    const box = stroke(v_flex().gap(6).p(8).rounded(RADIUS.md), t)
      .child(note(t, list.length ? "Choose the session to use, or paste its answer below:" : "No sessions are available. Paste the answer below:", t.foreground));
    for (const [i, s] of list.entries()) {
      box.child(h_flex().gap(6).items_center()
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12).truncate().child(s.title))
          .child(div().text_size(10.5).text_color(t.muted).truncate().child(`${s.cwd || ""}${s.updated ? ` · ${ago(s.updated)}` : ""}`)))
        .child(button(t, `ad-use-${i}`, "Use", (cx) => {
          this.state.bindings[this.bindingKey(c)] = { id: s.id, fingerprint: bindingFingerprint(c.term) };
          this.state.saveBindings = true;
          this.set(c.key, { state: this.state.results[c.key]?.diagram ? "stale" : "idle", candidates: [], session: s, answers: [], selection: null });
          this.schedule(cx, { kind: "lookup" });
          cx.notify();
        })));
    }
    return box;
  }

  pasteBox(t) {
    const text = this.paste.value();
    return v_flex().gap(6)
      .child(Textarea.new(this.paste).w_full().min_h(90).text_size(12))
      .child(h_flex().gap(6).child(button(t, "ad-paste-go", "Generate", (cx) => {
        if (!text.trim()) return;
        if (text.length > MAX_ANSWER) { this.set(this.state.current.key, { state: "limit", limit: "long", detail: `The text is longer than ${MAX_ANSWER} characters.` }); cx.notify(); return; }
        this.schedule(cx, { kind: "paste", text, force: false });
        cx.notify();
      }, { accent: Boolean(text.trim()) })));
  }

  setZoom(value, cx) {
    const [min, max] = this.p.mode === "viewer" ? [0.25, 6] : [0.5, 4];
    const zoom = Math.max(min, Math.min(max, value));
    if (!Number.isFinite(zoom) || zoom === this.zoom) return;
    this.drag = null;
    this.zoom = zoom;
    cx.notify();
  }

  zoomControls(t) {
    return h_flex().gap(6).flex_none()
      .child(button(t, "ad-zoom-out", "−", (cx) => this.setZoom(this.zoom / ZOOM_STEP, cx), { tip: "Zoom out" }))
      .child(button(t, "ad-zoom-in", "+", (cx) => this.setZoom(this.zoom * ZOOM_STEP, cx), { tip: "Zoom in" }))
      .child(button(t, "ad-zoom-reset", `Reset · ${Math.round(this.zoom * 100)}%`, (cx) => {
        this.pan = null;
        this.drag = null;
        if (this.zoom === 1) cx.notify();
        else this.setZoom(1, cx);
      }, { tip: "Reset diagram zoom and position" }));
  }

  zoomSurface(id, diagram, frame, padding) {
    const panKey = diagram.panKey ?? diagram.image;
    const aspect = diagram.height / diagram.width;
    const fit = diagram.fitWidth
      ? Math.max(1, Math.min(diagram.width / 2, frame.width - padding * 2))
      : Math.max(1, Math.min(diagram.width / 2, frame.width - padding * 2, (frame.height - padding * 2) / aspect));
    const current = (position = this.pan?.image === panKey ? this.pan : { x: 0, y: 0 }) => {
      const width = fit * this.zoom, height = width * aspect;
      const maxX = Math.max(0, width + padding * 2 - frame.width);
      const maxY = Math.max(0, height + padding * 2 - frame.height);
      const x = Math.max(0, Math.min(maxX, position.x));
      const y = Math.max(0, Math.min(maxY, position.y));
      return { x, y, width, height, maxX, maxY };
    };
    const panTo = (x, y, cx) => {
      const next = current({ x, y });
      const prev = current();
      if (next.x === prev.x && next.y === prev.y) return false;
      this.pan = { image: panKey, x: next.x, y: next.y };
      cx.notify();
      return true;
    };
    const view = current();
    const canPan = view.maxX > 0.01 || view.maxY > 0.01;
    return div().id(id).relative().w_full().overflow_hidden()
      .when(canPan && !this.drag, (e) => e.cursor_grab())
      .when(canPan && Boolean(this.drag), (e) => e.cursor_grabbing())
      .on_pinch((event, cx) => {
        if (event.delta && event.touch_phase !== "cancelled") this.setZoom(this.zoom * (1 + event.delta), cx);
        cx.stop_propagation();
      })
      .on_scroll_wheel((event, cx) => {
        if (event.modifiers.control || event.modifiers.platform) {
          const lines = event.delta_lines?.y;
          const speed = lines == null ? event.delta.y / 180 : lines * Math.log(ZOOM_STEP);
          this.setZoom(this.zoom * Math.exp(Math.min(0.5, Math.max(-0.5, speed))), cx);
          cx.stop_propagation();
          return;
        }
        const position = current();
        const zoom = settings().zoom || 1;
        const shifted = event.modifiers.shift && !event.delta.x;
        const dx = (shifted ? event.delta.y : event.delta.x ?? 0) / zoom;
        const dy = (shifted ? 0 : event.delta.y ?? 0) / zoom;
        if (panTo(position.x - dx, position.y - dy, cx)) cx.stop_propagation();
      })
      .on_mouse_down("left", (event, cx) => {
        if (canPan || this.p.mode === "viewer") cx.stop_propagation();
        if (!canPan) return;
        this.drag = { image: panKey, point: event.position, origin: current() };
        cx.notify();
      })
      .on_window_mouse_move((event, cx) => {
        if (!this.drag) return;
        const { image: path, point, origin } = this.drag;
        if (path !== panKey || event.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
        const zoom = settings().zoom || 1;
        panTo(origin.x - (event.position.x - point.x) / zoom, origin.y - (event.position.y - point.y) / zoom, cx);
      })
      .on_window_mouse_up("left", (_event, cx) => {
        if (!this.drag) return;
        this.drag = null;
        cx.notify();
      })
      .child(image(diagram.image).absolute()
        .left(Math.max(padding, (frame.width - view.width) / 2) - view.x)
        .top(Math.max(padding, (frame.height - view.height) / 2) - view.y)
        .w(view.width).h(view.height));
  }

  measureCanvas(size, cx) {
    const zoom = settings().zoom || 1;
    const width = Math.round(size.width / zoom), height = Math.round(size.height / zoom);
    if (width <= 0 || height <= 0 || (this.canvas?.width === width && this.canvas?.height === height)) return;
    this.canvas = { width, height };
    cx.notify();
  }

  diagram(t, r, { live = false } = {}) {
    const d = r.diagram;
    const out = v_flex().gap(6);
    if (d.none) {
      return out.child(note(t, `No diagram: ${d.reason ?? "the answer has nothing to draw."}`)).child(this.generationDetails(t, d));
    }
    out.child(div().text_size(13.5).child(d.title ?? "Diagram"));
    out.child(note(t, [d.type, d.repaired ? "repaired" : null, d.at ? ago(d.at) : null, d.model].filter(Boolean).join(" · ")));
    if (d.explanation) out.child(div().text_size(12).child(d.explanation));
    if (r.note) out.child(note(t, r.note));
    const width = this.canvas?.width ?? Math.max(20, (this.width || 360) - 20);
    const height = Math.min(d.height * Math.min(0.5, (width - 8) / d.width) + 8, Math.max(160, (this.height || 780) * 0.65));
    out.child(this.zoomControls(t)).child(note(t, ZOOM_TIP));
    out.child(div().id("ad-image").w_full().flex_none()
      .child(this.zoomSurface("ad-zoom-surface", d, { width, height }, 4).h(height).rounded(RADIUS.md).bg(t.raised)
        .on_size_change((size, cx) => this.measureCanvas(size, cx))));
    if (!live) out.child(this.generationDetails(t, d));
    out.child(h_flex().gap(6).flex_wrap()
      .child(button(t, "ad-open", "Open", () => openOverlay({
        mod: MOD, kind: "window", key: "agent-diagrams-viewer", width: 0.8, height: 0.8,
        props: { mode: "viewer", image: d.image, width: d.width, height: d.height, title: d.title, ...(live || d.fitWidth ? { fitWidth: true } : {}) },
      }), { tip: "Show in a larger window" }))
      .when(Boolean(d.mermaid), (el) => el.child(this.copyMermaid(t, d.mermaid, "ad-source")))
      .when(!live, (el) => el.child(button(t, "ad-clear", "Clear cache", (cx) => {
        this.schedule(cx, { kind: "clear" });
      }, { tip: "Delete all saved diagrams" }))));
    return out;
  }

  copyMermaid(t, text, id) {
    return button(t, id, this.state.copiedMermaid === text ? "Copied" : "Copy Mermaid", (cx) => {
      cx.write_to_clipboard(text);
      this.state.copiedMermaid = text;
      cx.notify();
    }, { tip: "Copy the Mermaid source" });
  }

  source(t, text) {
    return v_flex().p(8).rounded(RADIUS.md).bg(t.raised).text_size(11).font_family("monospace").selectable(true)
      .children(String(text).split("\n").map((l) => div().child(l || " ")));
  }

  renderViewer(t) {
    const p = this.p;
    const frame = this.canvas ?? { width: 720, height: 480 };
    return this.overlayRoot(v_flex().id("ad-viewer").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().flex_none().px(10).py(6).gap(6).items_center().border_b_1().border_color(strokeColor(t))
        .child(div().flex_1().truncate().text_size(13).child(p.title ?? "Diagram"))
        .child(this.zoomControls(t))
        .child(button(t, "adv-close", "Close", () => closeOverlay(p.overlay))))
      .child(div().px(10).py(4).child(note(t, ZOOM_TIP)))
      .child(this.zoomSurface("adv-zoom-surface", p, frame, 10).flex_1().min_h(0)
        .on_size_change((size, cx) => this.measureCanvas(size, cx))));
  }
}
