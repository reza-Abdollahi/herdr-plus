import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, home, layout, machines, nextCommand, notify, openOverlay, panes, props, readTextFile, run, setShared, settings, shared, spaces, terminals, theme, window } from "herdr";
import { applySearchResponse, buildStarredByMachine, filterSessions, finishSearchBatch, mergeAllSessions, parseSearchQuery, resetSearchState, sessionKey } from "./search-logic.js";
import { WORKSPACE_KEY, WorkspaceSnapshots, restoreWorkspace } from "./workspace.js";

const PROVIDERS = {
  opencode: { key: "opencode", label: "OpenCode", icon: "icons/opencode.svg", tint: true },
  copilot: { key: "copilot", label: "Copilot", icon: "icons/copilot.svg", tint: true },
  claude: { key: "claude", label: "Claude", icon: "icons/claude.svg", tint: false },
  antigravity: { key: "antigravity", label: "Antigravity", icon: "icons/antigravity.svg", tint: false },
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PROVIDER_FILTER_KEY = "herdr-plus-sessions.provider";
const PROVIDER_BUTTONS_MIN_WIDTH = 350;
const pad2 = (n) => String(n).padStart(2, "0");

function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function dayLabel(ms, todayKey, yesterdayKey) {
  const key = dayKey(ms);
  if (key === todayKey) return "Today";
  if (key === yesterdayKey) return "Yesterday";
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}`;
}

function timeLabel(ms) {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function fullTimeLabel(ms) {
  const d = new Date(ms);
  return `${DAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()} ${timeLabel(ms)}`;
}

function shortFolder(cwd, machine = null) {
  if (!cwd) return "";
  if (!machine) {
    const h = home();
    const rel = cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
    if (rel === "~") return "~";
    return rel.split(/[\\/]/).filter(Boolean).pop() || rel;
  }
  return cwd.split(/[\\/]/).filter(Boolean).pop() || cwd;
}

function fullShortPath(cwd, machine = null) {
  if (!cwd) return "";
  if (!machine) {
    const h = home();
    return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
  }
  return cwd;
}

function providerIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).size(size).flex_none();
}

function paneProvider(pane, term) {
  const normalize = (value) => value === "agy" ? "antigravity" : value;
  const k = normalize(pane?.program?.key);
  if (k === "opencode" || k === "copilot" || k === "claude" || k === "antigravity") return k;
  const app = normalize(term?.status?.app || pane?.app || term?.foreground?.name);
  if (app === "opencode" || app === "copilot") return app;
  if (app === "claude" || app === "claude-code") return "claude";
  if (app === "antigravity") return "antigravity";
  return null;
}

function argvHasId(argv, id) {
  if (!Array.isArray(argv) || !id) return false;
  for (const arg of argv) {
    if (typeof arg !== "string") continue;
    if (arg === id || arg.endsWith("=" + id) || arg.includes(id)) return true;
  }
  return false;
}

function cleanLiveTitle(provider, raw) {
  let s = (raw ?? "").trim();
  if (!s) return "";
  if (provider === "opencode") {
    s = s.replace(/^OC\s*\|\s*/i, "");
  } else if (provider === "copilot") {
    s = s.replace(/\s*-\s*GitHub Copilot$/i, "");
  }
  s = s.replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
  return s;
}

function titleMatches(session, pane, term) {
  const candidates = [pane?.title, term?.title, term?.status?.title].filter(Boolean);
  const target = (session.title ?? "").trim();
  if (!target || target === "Untitled session") return false;
  const targetLower = target.toLowerCase();
  for (const raw of candidates) {
    const cleaned = cleanLiveTitle(session.provider, raw);
    if (!cleaned) continue;
    const truncated = /(…|\.\.\.)$/.test(cleaned);
    const body = cleaned.replace(/(…|\.\.\.)$/, "").trim().toLowerCase();
    if (!body) continue;
    if (body === targetLower) return true;
    if (truncated && body.length >= 8 && targetLower.startsWith(body)) return true;
  }
  return false;
}

function buildOpenIndex(sessionList) {
  const tabSpace = new Map();
  const spaceById = new Map();
  for (const sp of spaces()) {
    spaceById.set(sp.id, sp);
    for (const tb of sp.tabs ?? []) tabSpace.set(tb.id, { space: sp, tab: tb });
  }
  const termByAddr = new Map();
  for (const tm of terminals()) termByAddr.set(tm.address, tm);

  const openPanes = [];
  for (const p of panes()) {
    if (!p.terminal) continue;
    const owner = tabSpace.get(p.tab);
    if (!owner) continue;
    const term = termByAddr.get(p.terminal) ?? null;
    const fg = term?.foreground?.name;
    if (p.program?.shell || (fg && SHELLS.has(fg))) continue;
    openPanes.push({
      pane: p,
      term,
      space: owner.space,
      tab: owner.tab,
      provider: paneProvider(p, term),
    });
  }

  const matchedBySession = new Map();
  const usedPanes = new Set();

  // Pass 1: exact session ID match via records or argv
  for (const s of sessionList) {
    const key = sessionKey(s);
    const sMachine = s.machine ?? null;
    for (const entry of openPanes) {
      if (usedPanes.has(entry.pane.pane)) continue;
      if ((entry.space.machine ?? null) !== sMachine) continue;
      if (entry.provider !== s.provider) continue;
      const t = entry.term;
      const hasRecord = Boolean(t?.records && Object.prototype.hasOwnProperty.call(t.records, s.id));
      const hasArg = argvHasId(t?.argv, s.id) || argvHasId(t?.foreground?.argv, s.id);
      if (hasRecord || hasArg) {
        matchedBySession.set(key, entry);
        usedPanes.add(entry.pane.pane);
        break;
      }
    }
  }

  // Pass 2: fallback live title + cwd + provider match (prefer most recently updated session)
  const byUpdated = [...sessionList].sort((a, b) => (b.updated_ms || b.created_ms) - (a.updated_ms || a.created_ms));
  for (const s of byUpdated) {
    const key = sessionKey(s);
    if (matchedBySession.has(key)) continue;
    const sMachine = s.machine ?? null;
    for (const entry of openPanes) {
      if (usedPanes.has(entry.pane.pane)) continue;
      if ((entry.space.machine ?? null) !== sMachine) continue;
      if (entry.provider !== s.provider) continue;
      const paneCwd = entry.pane.cwd || entry.term?.cwd || "";
      if (s.cwd && paneCwd && paneCwd !== s.cwd) continue;
      if (titleMatches(s, entry.pane, entry.term)) {
        matchedBySession.set(key, entry);
        usedPanes.add(entry.pane.pane);
        break;
      }
    }
  }

  return matchedBySession;
}

const STARRED_KEY = "herdr-plus-sessions.starred";
const VISIBILITY_KEY = "herdr-plus-sessions.visibilityEpoch";
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "dash", "ksh", "nu", "pwsh", "powershell"]);

function getStarredMap() {
  const raw = shared(STARRED_KEY);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
}

function isModVisible(node, modId = "herdr-plus-sessions") {
  if (!node || node.hidden) return false;
  if (node.content?.mod === modId) return true;
  if (node.type === "stack") {
    const visible = (node.children ?? []).filter((c) => !c.hidden);
    const active = visible.find((c) => c.id === node.active) ?? visible[0];
    return active ? isModVisible(active, modId) : false;
  }
  for (const child of node.children ?? []) {
    if (isModVisible(child, modId)) return true;
  }
  return false;
}

export default class Sessions extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay;
    this.headless = Boolean(props()?.headless);
    this.providerMenu = Boolean(props()?.providerMenu);
    this.restoring = false;
    if (this.providerMenu) return;
    if (this.headless) {
      this.visibilityId = `${Date.now()}-${Math.random()}`;
      this.visibilitySeq = 0;
      this.visibilitySignature = null;
      this.visibilityTask = null;
      this.workspace = new WorkspaceSnapshots();
      this.workspace.init(cx);
      return;
    }
    this.handle = cx.focus_handle();
    this.sessions = [];
    this.loading = false;
    this.error = null;
    this.provider = shared(PROVIDER_FILTER_KEY) ?? "all";
    this.panelWidth = null;
    this.onlyOpen = false;
    this.onlyRemote = false;
    this.onlyStarred = false;
    this.onlySpace = false;
    this.query = "";
    this.typing = false;
    this.extendedSearch = false;
    this.contentMatches = new Map();
    this.contentMatchedSessions = [];
    this.contentSearchedQuery = "";
    this.searchingContent = false;
    this.searchSeq = 0;
    this.searchInFlight = false;
    this.pendingSearch = null;
    this.debounceTask = null;
    this.lastFetchAt = 0;
    this.lastTopology = "";
    this.wasVisible = false;
    this.pollTask = null;
    this.pollCycle = 0;
    this.pollSpace = focused()?.space ?? null;
    this.visibilityEpoch = shared(VISIBILITY_KEY) ?? null;
    this.countdownTask = null;
    this.countdownStarted = false;
    this.countdownDuration = 30000;

    this.searchInput = InputState.new({ placeholder: "Filter sessions…" });
    this.searchInput.on("change", (_e, cx) => {
      this.query = this.searchInput.value();
      this.scheduleContentSearch(cx);
    });
    this.searchInput.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.searchInput.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });

    if (checking()) return;

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.handle.focus();
        cx.notify();
      }
    });
  }

  async close() {
    this.stopPolling();
    this.visibilityTask?.cancel();
    if (this.headless) await this.workspace.close();
  }

  observeVisibility(cx) {
    if (checking()) return;
    const w = window();
    const signature = JSON.stringify([focused()?.space ?? null, Boolean(w?.visible), Boolean(w?.active), isModVisible(layout(), "herdr-plus-sessions")]);
    if (signature === this.visibilitySignature) return;
    this.visibilitySignature = signature;
    this.visibilitySeq++;
    const epoch = `${this.visibilityId}:${this.visibilitySeq}`;
    this.visibilityTask?.cancel();
    // Shared state cannot be changed during render. The headless copy observes
    // transitions even when the panel copy itself is not being rendered.
    this.visibilityTask = cx.timer.after(1, () => {
      this.visibilityTask = null;
      setShared(VISIBILITY_KEY, epoch);
    });
  }

  stopPolling() {
    this.pollTask?.cancel();
    this.pollTask = null;
    this.countdownTask?.cancel();
    this.countdownTask = null;
    this.countdownStarted = false;
  }

  canPoll() {
    const w = window();
    return !this.headless && !checking() && Boolean(w?.visible && w.active) && Boolean(this.overlay || isModVisible(layout(), "herdr-plus-sessions"));
  }

  syncPolling(cx) {
    const space = focused()?.space ?? null;
    const epoch = shared(VISIBILITY_KEY) ?? null;
    if (space !== this.pollSpace || epoch !== this.visibilityEpoch) {
      this.pollSpace = space;
      this.visibilityEpoch = epoch;
      this.stopPolling();
      this.wasVisible = false;
    }
    // Hidden mod copies stay alive, so re-check visibility on every tick too.
    if (!this.canPoll()) {
      this.stopPolling();
      this.wasVisible = false;
      return;
    }
    if (this.fetching) {
      this.stopPolling();
      return;
    }
    if (this.pollTask) return;
    this.pollCycle++;
    const dueAt = Date.now() + 30000;
    this.countdownStarted = false;
    // Give the empty circle one frame before changing the native transition target.
    this.countdownTask = cx.timer.after(50, (cx) => {
      this.countdownTask = null;
      if ((focused()?.space ?? null) !== this.pollSpace || (shared(VISIBILITY_KEY) ?? null) !== this.visibilityEpoch) {
        this.syncPolling(cx);
        cx.notify();
        return;
      }
      if (!this.pollTask || this.fetching || !this.canPoll()) return;
      this.countdownDuration = Math.max(1, dueAt - Date.now());
      this.countdownStarted = true;
      cx.notify();
    });
    this.pollTask = cx.timer.every(30000, (cx) => {
      if ((focused()?.space ?? null) !== this.pollSpace || (shared(VISIBILITY_KEY) ?? null) !== this.visibilityEpoch) {
        this.syncPolling(cx);
        cx.notify();
        return;
      }
      if (!this.canPoll()) {
        this.stopPolling();
        this.wasVisible = false;
        return;
      }
      this.refresh(cx);
      cx.notify();
    });
  }

  restore(cx) {
    if (this.restoring) return;
    this.restoring = true;
    cx.spawn(async (cx) => {
      try {
        await restoreWorkspace(cx);
      } catch (error) {
        notify({ title: "Cannot restore workspace", body: String(error), level: "warning" });
      } finally {
        this.restoring = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  scheduleContentSearch(cx, immediate = false, force = false) {
    this.debounceTask?.cancel?.();
    this.debounceTask = null;
    const { q } = parseSearchQuery(this.query);
    if (!this.extendedSearch || !q) {
      resetSearchState(this);
      cx.notify();
      return;
    }
    if (!force && this.contentSearchedQuery === q && !this.searchingContent && !this.searchInFlight) {
      cx.notify();
      return;
    }
    this.searchSeq++;
    const seq = this.searchSeq;
    this.searchingContent = true;
    cx.notify();
    if (immediate) {
      this.startOrQueueSearch(cx, q, seq);
    } else {
      this.debounceTask = cx.timer.after(220, (cx) => {
        this.debounceTask = null;
        if (this.searchSeq === seq && this.extendedSearch) {
          this.startOrQueueSearch(cx, q, seq);
        }
      });
    }
  }

  startOrQueueSearch(cx, q, seq) {
    if (!this.canPoll()) {
      this.pendingSearch = null;
      this.searchingContent = false;
      cx.notify();
      return;
    }
    if (this.searchInFlight) {
      this.pendingSearch = { q, seq };
      return;
    }
    this.searchInFlight = true;
    this.pendingSearch = null;

    const scriptPath = `${appHome()}/mods/herdr-plus-sessions/fetch_sessions.py`;
    const targets = [null];
    const seenMachines = new Set();
    for (const m of machines()) {
      if (m?.name && m.layout !== "unavailable" && !seenMachines.has(m.name)) {
        seenMachines.add(m.name);
        targets.push(m.name);
      }
    }
    const starredByMachine = buildStarredByMachine(getStarredMap());

    cx.spawn(async (cx) => {
      try {
        if (!this.scriptSource && targets.length > 1) {
          this.scriptSource = await readTextFile(scriptPath).catch(() => null);
        }
        if (!this.canPoll()) return;
        const results = await Promise.allSettled(targets.map(async (m) => {
          const starredJson = JSON.stringify(starredByMachine.get(m) ?? []);
          const r = m
            ? (this.scriptSource
              ? await exec("python3", ["-c", this.scriptSource, "30", "--search", q, "--starred", starredJson], { on: m, timeout: 20000 })
              : { code: 1, stdout: "", stderr: "" })
            : await exec("python3", [scriptPath, "30", "--search", q, "--starred", starredJson], { timeout: 20000 });
          if (r.code !== 0) throw new Error(r.stderr?.trim() || "Failed to search sessions");
          const parsed = JSON.parse(r.stdout || "{}");
          const rawMatches = parsed.matches && typeof parsed.matches === "object" ? parsed.matches : {};
          const rawSessions = Array.isArray(parsed.sessions) ? parsed.sessions : [];
          return {
            machine: m ?? null,
            matches: rawMatches,
            sessions: rawSessions.map((s) => ({ ...s, machine: m ?? null })),
          };
        }));

        const mergedMatches = new Map();
        const mergedSessions = [];
        let anyFulfilled = false;
        for (const res of results) {
          if (res.status !== "fulfilled") continue;
          anyFulfilled = true;
          const prefix = `${res.value.machine ?? ""}:`;
          for (const [k, snippet] of Object.entries(res.value.matches)) {
            if (typeof snippet === "string" && snippet) {
              mergedMatches.set(`${prefix}${k}`, snippet);
            }
          }
          mergedSessions.push(...res.value.sessions);
        }

        if (anyFulfilled) {
          applySearchResponse(this, {
            seq,
            query: q,
            matches: mergedMatches,
            matchedSessions: mergedSessions,
          });
        } else if (this.searchSeq === seq) {
          this.contentMatches = new Map();
          this.contentMatchedSessions = [];
          this.contentSearchedQuery = "";
        }
      } catch (_e) {
        // Clear stale content matches if the active search batch fails
        if (this.searchSeq === seq) {
          this.contentMatches = new Map();
          this.contentMatchedSessions = [];
          this.contentSearchedQuery = "";
        }
      } finally {
        const next = finishSearchBatch(this, seq);
        if (next) {
          this.startOrQueueSearch(cx, next.q, next.seq);
        }
        cx.notify();
      }
    });
  }

  refresh(cx, force = false) {
    if (!this.canPoll() || this.fetching) return;
    const now = Date.now();
    if (!force && now - this.lastFetchAt < 1500) return;
    this.fetching = true;
    this.stopPolling();
    this.lastFetchAt = now;
    if (!this.sessions.length) this.loading = true;
    const refreshContent = force && this.extendedSearch && Boolean(parseSearchQuery(this.query).q);

    const scriptPath = `${appHome()}/mods/herdr-plus-sessions/fetch_sessions.py`;
    const targets = [null];
    const seenMachines = new Set();
    for (const m of machines()) {
      if (m?.name && m.layout !== "unavailable" && !seenMachines.has(m.name)) {
        seenMachines.add(m.name);
        targets.push(m.name);
      }
    }

    cx.spawn(async (cx) => {
      try {
        if (!this.scriptSource && targets.length > 1) {
          this.scriptSource = await readTextFile(scriptPath).catch(() => null);
        }
        if (!this.canPoll()) return;
        const results = await Promise.allSettled(targets.map(async (m) => {
          const r = m
            ? (this.scriptSource
              ? await exec("python3", ["-c", this.scriptSource, "30"], { on: m, timeout: 15000 })
              : { code: 1, stdout: "", stderr: "" })
            : await exec("python3", [scriptPath, "30"], { timeout: 15000 });
          if (r.code !== 0) throw new Error(r.stderr?.trim() || "Failed to load sessions");
          const parsed = JSON.parse(r.stdout || "{}");
          const list = Array.isArray(parsed.sessions) ? parsed.sessions : [];
          return list.map((s) => ({ ...s, machine: m ?? null }));
        }));

        if (refreshContent && this.canPoll() && this.extendedSearch && parseSearchQuery(this.query).q) {
          this.scheduleContentSearch(cx, true, true);
        }
        const merged = [];
        let localErr = null;
        for (let i = 0; i < results.length; i++) {
          const res = results[i];
          if (res.status === "fulfilled") {
            merged.push(...res.value);
          } else if (targets[i] === null) {
            localErr = String(res.reason);
          }
        }
        if (merged.length > 0 || !localErr) {
          merged.sort((a, b) => (b.created_ms || 0) - (a.created_ms || 0));
          this.sessions = merged;
          this.error = null;
        } else {
          this.error = localErr;
        }
      } catch (e) {
        this.error = String(e);
      } finally {
        this.fetching = false;
        this.loading = false;
        // Start a fresh visual countdown only after this fetch has finished.
        this.syncPolling(cx);
        cx.notify();
      }
    });
  }

  toggleStar(s, cx) {
    const key = sessionKey(s);
    const next = { ...getStarredMap() };
    if (next[key]) {
      delete next[key];
    } else {
      next[key] = {
        id: s.id,
        provider: s.provider,
        machine: s.machine ?? null,
        title: s.title,
        cwd: s.cwd,
        cwd_exists: s.cwd_exists,
        created_ms: s.created_ms,
        updated_ms: s.updated_ms,
      };
    }
    setShared(STARRED_KEY, next);
    cx.notify();
  }

  openSession(s, match) {
    if (match) {
      run("space.select", { id: match.space.id });
      run("tab.select", { id: match.tab.id });
      run("pane.focus", { pane: match.pane.pane });
      return;
    }

    const targetMachine = s.machine ?? null;
    const allSpaces = spaces();
    const machineSpaces = allSpaces.filter((sp) => (sp.machine ?? null) === targetMachine);
    const paneCwdsBySpace = new Map();
    const tabSpace = new Map();
    for (const sp of machineSpaces) {
      paneCwdsBySpace.set(sp.id, new Set());
      for (const tb of sp.tabs ?? []) tabSpace.set(tb.id, sp.id);
    }
    for (const p of panes()) {
      const sid = tabSpace.get(p.tab);
      if (sid && p.cwd) paneCwdsBySpace.get(sid)?.add(p.cwd);
    }

    const activeOnMachine = machineSpaces.find((sp) => sp.active);
    const matchingFolder = s.cwd ? machineSpaces.find((sp) => sp.folder === s.cwd || paneCwdsBySpace.get(sp.id)?.has(s.cwd)) : null;
    const targetSpace = matchingFolder ?? activeOnMachine ?? machineSpaces[0] ?? null;

    const folder = s.cwd_exists && s.cwd ? s.cwd : (targetMachine ? null : home());
    const argv = s.provider === "opencode"
      ? ["opencode", "-s", s.id]
      : s.provider === "copilot"
        ? ["copilot", `--resume=${s.id}`]
        : s.provider === "antigravity"
          ? ["agy", "--resume", s.id]
          : ["claude", "--resume", s.id];
    if (targetSpace) {
      const name = s.provider === "claude" ? "Claude Code" : (PROVIDERS[s.provider]?.label ?? s.provider);
      const args = { name, space: targetSpace.id, argv };
      if (folder) args.folder = folder;
      run("tab.new", args);
    } else {
      const args = { argv, machine: targetMachine ?? "" };
      if (folder) args.folder = folder;
      run("space.new", args);
    }
  }

  refreshIndicator(t) {
    if (this.fetching && this.canPoll()) {
      return div()
        .id("sessions-refresh-loading")
        .size(18)
        .rounded(9)
        .bg(t.accent)
        .flex()
        .items_center()
        .justify_center()
        .child(svg("mods/herdr-plus-sessions/icons/spinner.svg").size(14).text_color(t.accent_foreground).spin(900));
    }
    return div()
      .id(`sessions-refresh-countdown-${this.pollCycle}`)
      .size(18)
      .relative()
      .rounded(9)
      .border_1()
      .border_color(t.accent)
      .overflow_hidden()
      .when(Boolean(this.pollTask), (el) => el.child(
        div()
          .id(`sessions-refresh-fill-${this.pollCycle}`)
          .absolute()
          .left(0)
          .bottom(0)
          .w_full()
          .h(this.countdownStarted ? 18 : 0)
          .rounded(9)
          .bg(t.accent)
          .transition("height", { duration: this.countdownDuration, easing: "linear" })
      ));
  }

  showProviderButtons(starredCount = 0) {
    const zoom = Math.max(settings().zoom ?? 1, 0.01);
    const extraCountWidth = starredCount > 0 ? Math.max(0, String(starredCount).length - 1) * 6 : 0;
    return Number.isFinite(this.panelWidth)
      && this.panelWidth / zoom >= PROVIDER_BUTTONS_MIN_WIDTH + extraCountWidth;
  }

  setProvider(provider, cx) {
    const next = provider === "all" || PROVIDERS[provider] ? provider : "all";
    this.provider = next;
    setShared(PROVIDER_FILTER_KEY, next);
    cx.notify();
  }

  providerMenuView(t) {
    const selected = shared(PROVIDER_FILTER_KEY) ?? props()?.provider ?? "all";
    const choices = [
      { key: "all", label: "All" },
      ...Object.values(PROVIDERS),
    ];
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.5)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Filter by provider"))
      .children(choices.map((provider) => h_flex()
        .id(`provider-${provider.key}`)
        .h(30)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => {
          this.setProvider(provider.key, cx);
          closeOverlay(props()?.overlay);
        })
        .child(provider.key === "all"
          ? div().size(14).flex_none()
          : providerIcon(provider, 14, t.muted))
        .child(div().flex_1().child(provider.label ?? "All"))
        .when(provider.key === selected, (el) => el.child(svg("mods/herdr-plus-sessions/icons/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  compactProviderFilter(t, provider) {
    const selected = PROVIDERS[provider];
    return h_flex()
      .id("f-provider-menu")
      .h(22)
      .px(6)
      .gap(4)
      .items_center()
      .flex_none()
      .rounded(6)
      .cursor_pointer()
      .tooltip(`Filter by provider: ${selected?.label ?? "All"}`)
      .bg(t.raised)
      .border_1()
      .border_color(t.border)
      .hover((el) => el.bg(t.hover))
      .on_click(() => openOverlay({
        mod: "herdr-plus-sessions",
        kind: "popup",
        width: 190,
        height: 190,
        props: { providerMenu: true, provider },
      }))
      .when(selected, (el) => el.child(providerIcon(selected, 13, t.muted)))
      .when(!selected, (el) => el.child(div().text_size(11).child("All")))
      .child(svg("mods/herdr-plus-sessions/icons/chevron-down.svg").size(10).flex_none().text_color(t.dim));
  }

  statusDot(t, match) {
    if (!match) return null;
    const st = match.pane.status ?? "idle";
    if (st === "working") {
      return svg("mods/herdr-plus-sessions/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    }
    if (st === "blocked" || st === "done") {
      return div().size(7).flex_none().rounded(4).bg(t[st]);
    }
    return div().size(7).flex_none().rounded(4).bg(t.ansi2 ?? t.accent);
  }

  render(cx) {
    if (this.providerMenu) return this.providerMenuView(theme());
    if (this.headless) {
      this.observeVisibility(cx);
      this.workspace.sync(cx);
      return div();
    }
    const isCheck = checking();
    this.syncPolling(cx);
    const visible = !isCheck && (this.overlay || isModVisible(layout(), "herdr-plus-sessions"));
    if (!isCheck && !visible) {
      this.wasVisible = false;
      return div();
    }
    if (!isCheck && this.canPoll()) {
      const topology = `${terminals().length}:${panes().length}`;
      if (!this.wasVisible) {
        this.wasVisible = true;
        this.lastTopology = topology;
        this.refresh(cx, true);
      } else if (topology !== this.lastTopology) {
        this.lastTopology = topology;
        this.refresh(cx, false);
      }
    }

    const t = theme();
    const mono = settings().font_family ?? "JetBrains Mono";
    const storedProvider = shared(PROVIDER_FILTER_KEY);
    const provider = storedProvider === "all" || PROVIDERS[storedProvider] ? storedProvider : this.provider;
    const starredMap = getStarredMap();
    const workspace = shared(WORKSPACE_KEY);

    const { q } = parseSearchQuery(this.query);
    const includeContentMatched = this.extendedSearch && Boolean(q) && this.contentSearchedQuery === q;
    const allSessions = mergeAllSessions(
      this.sessions,
      this.contentMatchedSessions,
      starredMap,
      includeContentMatched
    );

    const openMap = buildOpenIndex(allSessions);
    const f = focused();

    const activeSpace = this.onlySpace ? spaces().find((sp) => sp.active) : null;
    const spaceCwds = new Set();
    if (activeSpace) {
      const tabIds = new Set((activeSpace.tabs ?? []).map((tb) => tb.id));
      for (const p of panes()) {
        if (tabIds.has(p.tab) && p.cwd) spaceCwds.add(p.cwd);
      }
    }

    let openCount = 0;
    let starredCount = 0;
    for (const s of allSessions) {
      const k = sessionKey(s);
      if (openMap.has(k)) openCount++;
      if (starredMap[k]) starredCount++;
    }
    const showProviderButtons = this.showProviderButtons(starredCount);

    const providerLabels = Object.fromEntries(
      Object.entries(PROVIDERS).map(([k, v]) => [k, v.label])
    );
    const filtered = filterSessions(allSessions, {
      provider,
      onlyRemote: this.onlyRemote,
      onlyStarred: this.onlyStarred,
      onlySpace: this.onlySpace,
      onlyOpen: this.onlyOpen,
      query: this.query,
      extendedSearch: this.extendedSearch,
      contentSearchedQuery: this.contentSearchedQuery,
      contentMatches: includeContentMatched ? this.contentMatches : null,
    }, {
      starredMap,
      openMap,
      activeSpace,
      spaceCwds,
      providerLabels,
    });

    const nowMs = Date.now();
    const todayKey = dayKey(nowMs);
    const yesterdayKey = dayKey(nowMs - 86400000);

    const groups = [];
    for (const s of filtered) {
      const dk = dayKey(s.created_ms);
      if (groups.at(-1)?.key === dk) groups.at(-1).items.push(s);
      else groups.push({ key: dk, label: dayLabel(s.created_ms, todayKey, yesterdayKey), items: [s] });
    }

    const iconChip = (id, prov, active, onClick) => h_flex()
      .id(id)
      .h(22)
      .px(6)
      .items_center()
      .justify_center()
      .rounded(6)
      .cursor_pointer()
      .tooltip(prov.label)
      .bg(active ? t.selected : t.raised)
      .border_1()
      .border_color(active ? t.accent : t.border)
      .hover((el) => el.bg(t.hover))
      .on_click(onClick)
      .child(providerIcon(prov, 13, active ? t.foreground : t.muted));

    const chip = (id, label, active, onClick) => div()
      .id(id)
      .h(22)
      .px(7)
      .flex()
      .items_center()
      .rounded(6)
      .text_size(11)
      .cursor_pointer()
      .bg(active ? t.selected : t.raised)
      .border_1()
      .border_color(active ? t.accent : t.border)
      .text_color(active ? t.foreground : t.muted)
      .hover((el) => el.bg(t.hover))
      .on_click(onClick)
      .child(label);

    const rows = [];
    for (const g of groups) {
      rows.push(
        div()
          .id(`day-${g.key}`)
          .px(8)
          .pt(10)
          .pb(4)
          .text_size(11.5)
          .font_semibold()
          .text_color(t.accent)
          .child(g.label)
      );
      for (const s of g.items) {
        const key = sessionKey(s);
        const match = openMap.get(key) ?? null;
        const starred = Boolean(starredMap[key]);
        const prov = PROVIDERS[s.provider] ?? { label: s.provider, icon: null, tint: true };
        const isFocused = Boolean(match && f?.pane && f.pane === match.pane.pane);
        const folder = shortFolder(s.cwd, s.machine);
        const subText = [s.machine, folder].filter(Boolean).join(" · ");
        const timeStr = timeLabel(s.created_ms);
        const snippet = includeContentMatched ? (this.contentMatches.get(key) ?? "") : "";
        const tip = (match
          ? `Open in ${match.space.name} / ${match.tab.name} — Click to navigate\n${fullShortPath(s.cwd, s.machine)}\nCreated ${fullTimeLabel(s.created_ms)}`
          : `Closed — Click to continue in ${prov.label}${s.machine ? ` on ${s.machine}` : ""}\n${fullShortPath(s.cwd, s.machine)}\nCreated ${fullTimeLabel(s.created_ms)}`)
          + (snippet ? `\nMatch: ${snippet}` : "");

        rows.push(
          h_flex()
            .id(`ses-${key}`)
            .w_full()
            .px(8)
            .py(6)
            .gap(8)
            .items_start()
            .rounded(7)
            .cursor_pointer()
            .tooltip(tip)
            .when(isFocused, (el) => el.bg(t.selected))
            .when(!isFocused && Boolean(match), (el) => el.bg(t.raised))
            .hover((el) => el.bg(t.hover))
            .on_click(() => this.openSession(s, match))
            .child(
              div()
                .w(54)
                .pt(2)
                .flex_none()
                .font_family(mono)
                .text_size(10.8)
                .text_color(t.dim)
                .child(timeStr)
            )
            .child(
              div()
                .pt(2)
                .flex_none()
                .child(providerIcon(prov, 14, match ? t.foreground : t.muted))
            )
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(2)
                .child(
                  h_flex()
                    .w_full()
                    .min_w(0)
                    .gap(6)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .truncate()
                        .text_size(12.6)
                        .text_color(match || isFocused ? t.foreground : t.muted)
                        .child(s.title)
                    )
                    .when(Boolean(match), (el) => el.child(this.statusDot(t, match)))
                    .child(
                      div()
                        .id(`star-${key}`)
                        .p(2)
                        .rounded(4)
                        .flex_none()
                        .cursor_pointer()
                        .text_color(starred ? (t.ansi3 ?? t.blocked) : t.dim)
                        .hover((el) => el.bg(t.hover).text_color(starred ? (t.ansi3 ?? t.blocked) : t.foreground))
                        .tooltip(starred ? "Unstar session" : "Star session")
                        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          this.toggleStar(s, cx);
                        })
                        .child(svg(`mods/herdr-plus-sessions/${starred ? "star-filled" : "star"}.svg`).size(12))
                    )
                )
                .when(Boolean(subText), (el) =>
                  el.child(
                    h_flex()
                      .w_full()
                      .min_w(0)
                      .gap(6)
                      .items_center()
                      .text_size(11)
                      .text_color(t.dim)
                      .child(div().flex_1().min_w(0).truncate().child(subText))
                  )
                )
                .when(Boolean(snippet), (el) =>
                  el.child(
                    div()
                      .w_full()
                      .min_w(0)
                      .truncate()
                      .text_size(10.5)
                      .text_color(t.muted)
                      .child(snippet)
                  )
                )
            )
        );
      }
    }

    return v_flex()
      .id("sessions")
      .size_full()
      .min_h(0)
      .on_size_change(({ width }, cx) => {
        if (this.panelWidth === width) return;
        this.panelWidth = width;
        cx.notify();
      })
      .rounded(10)
      .overflow_hidden()
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) {
          if (this.query) {
            this.query = "";
            this.searchInput.set_value("");
            resetSearchState(this);
          } else {
            this.typing = false;
            this.handle.focus();
          }
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(
        h_flex()
          .h(42)
          .flex_none()
          .px(14)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().font_semibold().child("Sessions"))
          .child(
            div()
              .px(6)
              .py(1)
              .rounded(4)
              .border_1()
              .border_color(t.border)
              .text_size(10.5)
              .text_color(t.muted)
              .child(`${filtered.length}`)
          )
          .child(div().flex_1())
          .child(
            div()
              .id("sessions-restore")
              .px(8)
              .py(4)
              .rounded(6)
              .text_size(11)
              .text_color(workspace?.at ? t.accent : t.dim)
              .when(Boolean(workspace?.at) && !this.restoring, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
              .tooltip(workspace?.at
                ? `Restore ${workspace.spaces} spaces and ${workspace.agents} agents saved ${fullTimeLabel(workspace.at)}.\nKeeps current work.${workspace.warnings?.length ? "\n" + workspace.warnings.join("\n") : ""}`
                : "No previous workspace snapshot yet. A snapshot is saved when Herdr closes.")
              .on_click((_e, cx) => { if (workspace?.at) this.restore(cx); })
              .child(this.restoring ? "Restoring..." : "Restore")
          )
          .child(
            div()
              .id("sessions-refresh")
              .px(6)
              .py(3)
              .rounded(6)
              .cursor_pointer()
              .text_size(12)
              .text_color(t.dim)
              .hover((el) => el.bg(t.hover).text_color(t.foreground))
              .tooltip(this.fetching ? "Refreshing sessions…" : "Refresh sessions now · circle fills over 30 seconds until the next refresh")
              .on_click((_e, cx) => { this.refresh(cx, true); cx.notify(); })
              .child(this.refreshIndicator(t))
          )
      )
      .child(
        v_flex()
          .flex_none()
          .px(10)
          .py(8)
          .gap(7)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .id("sessions-search-box")
              .h(30)
              .px(9)
              .gap(6)
              .items_center()
              .rounded(7)
              .border_1()
              .border_color(this.typing ? t.accent : t.border)
              .cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(svg("mods/herdr-plus-sessions/icons/search.svg").size(13).flex_none().text_color(t.dim))
              .child(Input.new(this.searchInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
              .when(this.extendedSearch && this.searchingContent, (el) =>
                el.child(svg("mods/herdr-plus-sessions/icons/spinner.svg").size(12).flex_none().text_color(t.accent).spin(900))
              )
              .when(Boolean(this.query), (el) =>
                el.child(
                  div()
                    .id("sessions-clear")
                    .px(4)
                    .rounded(4)
                    .cursor_pointer()
                    .text_size(12)
                    .text_color(t.dim)
                    .hover((s) => s.text_color(t.foreground))
                    .on_click((_e, cx) => {
                      this.query = "";
                      this.searchInput.set_value("");
                      resetSearchState(this);
                      cx.notify();
                    })
                    .child("×")
                )
              )
              .child(
                h_flex()
                  .id("sessions-extended-search")
                  .h(20)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(5)
                  .flex_none()
                  .cursor_pointer()
                  .tooltip(this.extendedSearch ? "Extended search: searching inside session contents" : "Extended search: also search inside session contents")
                  .bg(this.extendedSearch ? t.selected : t.raised)
                  .border_1()
                  .border_color(this.extendedSearch ? t.accent : t.border)
                  .text_color(this.extendedSearch ? t.foreground : t.muted)
                  .text_size(10.5)
                  .hover((el) => el.bg(t.hover))
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.extendedSearch = !this.extendedSearch;
                    if (this.extendedSearch) {
                      this.scheduleContentSearch(cx, true);
                    } else {
                      resetSearchState(this);
                      cx.notify();
                    }
                  })
                  .child(svg("mods/herdr-plus-sessions/icons/file-text.svg").size(11).flex_none().text_color(this.extendedSearch ? t.foreground : t.muted))
                  .child("Extended")
              )
          )
          .child(
            h_flex()
              .id("sessions-filter-row")
              .gap(4)
              .items_center()
              .flex_none()
              .child(
                h_flex()
                  .id("sessions-provider-filters")
                  .gap(4)
                  .items_center()
                  .flex_none()
                  .when(showProviderButtons, (el) => el
                    .child(chip("f-all", "All", provider === "all", (_e, cx) => this.setProvider("all", cx)))
                    .child(iconChip("f-oc", PROVIDERS.opencode, provider === "opencode", (_e, cx) => this.setProvider(provider === "opencode" ? "all" : "opencode", cx)))
                    .child(iconChip("f-cp", PROVIDERS.copilot, provider === "copilot", (_e, cx) => this.setProvider(provider === "copilot" ? "all" : "copilot", cx)))
                    .child(iconChip("f-cl", PROVIDERS.claude, provider === "claude", (_e, cx) => this.setProvider(provider === "claude" ? "all" : "claude", cx)))
                    .child(iconChip("f-ag", PROVIDERS.antigravity, provider === "antigravity", (_e, cx) => this.setProvider(provider === "antigravity" ? "all" : "antigravity", cx))))
                  .when(!showProviderButtons, (el) => el.child(this.compactProviderFilter(t, provider)))
              )
              .child(div().flex_1())
              .child(
                h_flex()
                  .id("sessions-other-filters")
                  .gap(4)
                  .items_center()
                  .flex_none()
              .child(
                h_flex()
                  .id("f-starred")
                  .h(22)
                  .px(6)
                  .gap(4)
                  .items_center()
                  .rounded(6)
                  .text_size(11)
                  .cursor_pointer()
                  .tooltip("Starred sessions")
                  .bg(this.onlyStarred ? t.selected : t.raised)
                  .border_1()
                  .border_color(this.onlyStarred ? t.accent : t.border)
                  .text_color(this.onlyStarred ? t.foreground : t.muted)
                  .hover((el) => el.bg(t.hover))
                  .on_click((_e, cx) => { this.onlyStarred = !this.onlyStarred; cx.notify(); })
                  .child(svg(`mods/herdr-plus-sessions/${this.onlyStarred ? "star-filled" : "star"}.svg`).size(12).text_color(this.onlyStarred ? (t.ansi3 ?? t.blocked) : t.muted))
                  .when(starredCount > 0, (el) => el.child(`${starredCount}`))
              )
              .child(
                h_flex()
                  .id("f-space")
                  .h(22)
                  .px(6)
                  .items_center()
                  .justify_center()
                  .rounded(6)
                  .cursor_pointer()
                  .tooltip("Only sessions in the active space")
                  .bg(this.onlySpace ? t.selected : t.raised)
                  .border_1()
                  .border_color(this.onlySpace ? t.accent : t.border)
                  .hover((el) => el.bg(t.hover))
                  .on_click((_e, cx) => { this.onlySpace = !this.onlySpace; cx.notify(); })
                  .child(svg("mods/herdr-plus-sessions/icons/folder.svg").size(13).text_color(this.onlySpace ? t.foreground : t.muted))
              )
              .child(chip("f-remote", `Remote`, this.onlyRemote, (_e, cx) => { this.onlyRemote = !this.onlyRemote; cx.notify(); }))
              .child(chip("f-open", `Open`, this.onlyOpen, (_e, cx) => { this.onlyOpen = !this.onlyOpen; cx.notify(); }))
              )
          )
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("sessions-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(6)
              .gap(1)
              .children(rows)
              .when(!rows.length, (el) =>
                el.child(
                  div()
                    .p(12)
                    .text_size(12)
                    .text_color(t.dim)
                    .child(this.error || (this.loading ? "Loading sessions…" : "No matching sessions"))
                )
              )
          )
          .child(Scrollbar.vertical("sessions-list").absolute().inset_0())
      );
  }
}
