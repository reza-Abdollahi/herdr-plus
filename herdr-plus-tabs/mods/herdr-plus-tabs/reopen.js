// Derived from herdrdev/herdr-app (defaults/mods/tabs), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
import { appHome, checking, exec, focused, machines, notify, panes, readTextFile, run, spaces, terminals, window } from "herdr";

const CLOSED_TABS_KEY = "herdr.closedTabs";
const MAX_CLOSED = 25;
const SHELLS = new Set(["zsh", "bash", "sh", "fish", "dash", "ksh", "nu", "pwsh", "powershell"]);

function cleanLiveTitle(provider, raw) {
  let s = (raw ?? "").trim();
  if (!s) return "";
  if (provider === "opencode") s = s.replace(/^OC\s*\|\s*/i, "");
  else if (provider === "copilot") s = s.replace(/\s*-\s*GitHub Copilot$/i, "");
  return s.replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
}

function titleMatches(session, titles) {
  const target = (session?.title ?? "").trim();
  if (!target || target === "Untitled session") return false;
  const targetLower = target.toLowerCase();
  for (const raw of titles ?? []) {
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

function paneProvider(pane, term) {
  const k = pane?.program?.key;
  if (k === "opencode" || k === "copilot" || k === "claude") return k;
  const app = term?.status?.app || pane?.app;
  if (app === "opencode" || app === "copilot") return app;
  if (app === "claude" || app === "claude-code") return "claude";
  return null;
}

function isShellPane(pane, term) {
  const fg = term?.foreground?.name;
  return Boolean(pane?.program?.shell || (fg && SHELLS.has(fg)));
}

function extractIdFromRecords(term, provider, titles) {
  const records = term?.records;
  if (!records || typeof records !== "object") return null;
  const entries = Object.entries(records).filter(([id, rec]) => {
    if (!id) return false;
    const app = rec?.app;
    if (!app) return true;
    if (provider === "claude") return app === "claude" || app === "claude-code";
    return app === provider;
  });
  if (!entries.length) return null;
  if (entries.length === 1) return entries[0][0];
  for (const [id, rec] of entries) {
    if (rec?.title && titleMatches({ provider, title: rec.title }, titles)) return id;
  }
  return entries[entries.length - 1][0];
}

function extractIdFromArgv(argv, provider) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== "string") continue;
    if (provider === "opencode") {
      if ((arg === "-s" || arg === "--session") && typeof argv[i + 1] === "string" && argv[i + 1]) return argv[i + 1];
      if (arg.startsWith("--session=")) return arg.slice("--session=".length) || null;
    } else if (provider === "claude") {
      if ((arg === "--resume" || arg === "-r") && typeof argv[i + 1] === "string" && argv[i + 1]) return argv[i + 1];
      if (arg.startsWith("--resume=")) return arg.slice("--resume=".length) || null;
    } else if (provider === "copilot") {
      if (arg === "--resume" && typeof argv[i + 1] === "string" && argv[i + 1]) return argv[i + 1];
      if (arg.startsWith("--resume=")) return arg.slice("--resume=".length) || null;
    }
  }
  return null;
}

async function dirExists(dir, machine) {
  if (!dir) return false;
  try {
    const r = await exec("test", ["-d", dir], machine ? { on: machine, timeout: 3000 } : { timeout: 3000 });
    return r.code === 0;
  } catch {
    return false;
  }
}

function buildArgv(p) {
  if (p.provider === "opencode") {
    return p.sessionId ? ["opencode", "-s", p.sessionId] : (p.foregroundArgv ?? ["opencode"]);
  }
  if (p.provider === "copilot") {
    return p.sessionId ? ["copilot", `--resume=${p.sessionId}`] : (p.foregroundArgv ?? ["copilot"]);
  }
  if (p.provider === "claude") {
    return p.sessionId ? ["claude", "--resume", p.sessionId] : (p.foregroundArgv ?? ["claude"]);
  }
  if (Array.isArray(p.foregroundArgv) && p.foregroundArgv.length) return p.foregroundArgv;
  return undefined;
}

function buildSplitArgv(p, machine) {
  const argv = buildArgv(p);
  if (!argv || !p.provider || machine || window()?.platform !== "macos") return argv;

  // Unlike tab.new, split launches can execute argv directly with the core's
  // PATH. Load the login environment without interpolating the resume arguments.
  return ["/bin/sh", "-c", `
shell=\${SHELL:-/bin/zsh}
case "\${shell##*/}" in
  bash|zsh|sh|dash|ksh) exec "$shell" -lic 'exec "$@"' "$shell" "$@" ;;
  fish) exec "$shell" -lic 'exec $argv' -- "$@" ;;
  *) exec "$@" ;;
esac`, "sh", ...argv];
}

async function seen(cx, look, timeoutMs = 3000) {
  const steps = Math.max(1, Math.ceil(timeoutMs / 25));
  for (let i = 0; i < steps; i++) {
    const found = look();
    if (found) return found;
    await new Promise((resolve) => cx.timer.after(25, () => resolve(undefined)));
  }
  return null;
}

export class TabReopener {
  constructor() {
    this.initialized = false;
    this.reopening = false;
    this.liveTabs = new Map();
    this.prevReady = new Map();
    this.closedTabs = [];
    this.scriptSource = null;
    this.resolvingMachines = new Set();
    this.lastMachineFetch = new Map();
    this.pendingResolvePromises = new Map();

    if (!checking()) {
      try {
        const raw = JSON.parse(localStorage.getItem(CLOSED_TABS_KEY) ?? "[]");
        if (Array.isArray(raw)) this.closedTabs = raw.slice(-MAX_CLOSED);
      } catch {
        this.closedTabs = [];
      }
    }
  }

  saveClosed() {
    if (this.closedTabs.length > MAX_CLOSED) {
      this.closedTabs = this.closedTabs.slice(-MAX_CLOSED);
    }
    try {
      localStorage.setItem(CLOSED_TABS_KEY, JSON.stringify(this.closedTabs));
    } catch {}
  }

  async fetchSessionsForMachine(machine, days = 7) {
    const scriptPath = `${appHome()}/mods/herdr-plus-sessions/fetch_sessions.py`;
    try {
      if (!this.scriptSource) this.scriptSource = await readTextFile(scriptPath).catch(() => null);
      if (!this.scriptSource) return [];
      const r = machine
        ? await exec("python3", ["-c", this.scriptSource, String(days)], { on: machine, timeout: 15000 })
        : await exec("python3", [scriptPath, String(days)], { timeout: 15000 });
      if (r.code !== 0) return [];
      const parsed = JSON.parse(r.stdout || "{}");
      const list = Array.isArray(parsed.sessions) ? parsed.sessions : [];
      return list.map((s) => ({ ...s, machine: machine ?? null }));
    } catch {
      return [];
    }
  }

  collectOpenSessionIds(machine) {
    const used = new Set();
    const m = machine ?? null;
    for (const snap of this.liveTabs.values()) {
      if ((snap.machine ?? null) !== m) continue;
      for (const p of snap.panes) {
        if (p.sessionId) used.add(`${p.provider}:${p.sessionId}`);
      }
    }
    const termByAddr = new Map();
    for (const tm of terminals()) termByAddr.set(tm.address, tm);
    for (const p of panes()) {
      if (!p.terminal) continue;
      const t = termByAddr.get(p.terminal);
      if (!t) continue;
      if (t.records && typeof t.records === "object") {
        for (const [id, rec] of Object.entries(t.records)) {
          if (id) used.add(`${rec?.app === "claude-code" ? "claude" : (rec?.app ?? "")}:${id}`);
        }
      }
      const prov = paneProvider(p, t);
      if (prov) {
        const id = extractIdFromArgv(t.foreground?.argv, prov) || extractIdFromArgv(t.argv, prov);
        if (id) used.add(`${prov}:${id}`);
      }
    }
    return used;
  }

  matchPaneToSession(paneSnap, sessionList, usedIds, upperBoundMs) {
    const candidates = sessionList.filter((s) => {
      if (s.provider !== paneSnap.provider) return false;
      if ((s.machine ?? null) !== (paneSnap.machine ?? null)) return false;
      if (usedIds.has(`${s.provider}:${s.id}`)) return false;
      if (paneSnap.cwd && s.cwd && s.cwd !== paneSnap.cwd) return false;
      return true;
    });
    if (!candidates.length) return null;

    // Prefer exact/prefix title match (most recently updated first)
    const byUpdated = [...candidates].sort((a, b) => (b.updated_ms || b.created_ms) - (a.updated_ms || a.created_ms));
    for (const s of byUpdated) {
      if (titleMatches(s, paneSnap.titles)) return s;
    }

    // Fallback: closest creation timestamp to the terminal's creation time
    const created = paneSnap.createdMs || upperBoundMs || Date.now();
    const limit = (upperBoundMs || Date.now()) + 15000;
    const near = candidates
      .filter((s) => (s.created_ms || 0) <= limit)
      .sort((a, b) => Math.abs((a.created_ms || 0) - created) - Math.abs((b.created_ms || 0) - created));

    if (near.length && Math.abs((near[0].created_ms || 0) - created) <= 120000) {
      return near[0];
    }
    // If only one session exists for this cwd+provider updated around this pane's lifetime, take it
    const activeWindow = byUpdated.filter((s) => (s.updated_ms || s.created_ms || 0) >= created - 60000);
    if (activeWindow.length === 1) return activeWindow[0];
    return null;
  }

  applyResolvedSessions(machine, sessionList, targetPanes = null, upperBoundMs = null) {
    const usedIds = this.collectOpenSessionIds(machine);
    const m = machine ?? null;
    let changed = false;

    const listToCheck = targetPanes
      ? targetPanes
      : [...this.liveTabs.values()].filter((t) => (t.machine ?? null) === m).flatMap((t) => t.panes);

    for (const p of listToCheck) {
      if (!p.provider || p.sessionId) continue;
      const match = this.matchPaneToSession(p, sessionList, usedIds, upperBoundMs);
      if (match) {
        p.sessionId = match.id;
        usedIds.add(`${p.provider}:${match.id}`);
        changed = true;
      }
    }

    // Also backfill any closedTabs entries from the same machine that were still unresolved
    for (const entry of this.closedTabs) {
      if ((entry.machine ?? null) !== m) continue;
      for (const p of entry.panes) {
        if (!p.provider || p.sessionId) continue;
        const match = this.matchPaneToSession(p, sessionList, usedIds, entry.closedAt);
        if (match) {
          p.sessionId = match.id;
          usedIds.add(`${p.provider}:${match.id}`);
          changed = true;
        }
      }
    }
    if (changed) this.saveClosed();
  }

  scheduleLiveResolve(machine, cx) {
    const key = machine ?? "__local__";
    const now = Date.now();
    if (this.resolvingMachines.has(key)) return;
    if (now - (this.lastMachineFetch.get(key) ?? 0) < 3500) return;
    this.resolvingMachines.add(key);
    this.lastMachineFetch.set(key, now);

    cx.spawn(async () => {
      try {
        const list = await this.fetchSessionsForMachine(machine, 7);
        if (list.length) this.applyResolvedSessions(machine, list);
      } catch {}
      finally {
        this.resolvingMachines.delete(key);
      }
    });
  }

  scheduleClosedResolve(entry, cx) {
    const promise = (async () => {
      try {
        const list = await this.fetchSessionsForMachine(entry.machine ?? null, 30);
        if (list.length) this.applyResolvedSessions(entry.machine ?? null, list, entry.panes, entry.closedAt);
      } catch {}
      finally {
        this.pendingResolvePromises.delete(entry);
      }
    })();
    this.pendingResolvePromises.set(entry, promise);
    cx.spawn(async () => { await promise; });
  }

  sync(cx) {
    if (checking()) return;

    const allMachines = machines();
    const readyMap = new Map();
    for (const m of allMachines) readyMap.set(m.name ?? null, m.layout === "ready");

    const allSpaces = spaces();
    const allPanes = panes();
    const allTerms = terminals();

    const termByAddr = new Map();
    for (const tm of allTerms) termByAddr.set(tm.address, tm);

    const panesByTab = new Map();
    for (const p of allPanes) {
      let arr = panesByTab.get(p.tab);
      if (!arr) { arr = []; panesByTab.set(p.tab, arr); }
      arr.push(p);
    }

    const nextLiveTabs = new Map();
    const unresolvedMachines = new Set();

    for (const sp of allSpaces) {
      const m = sp.machine ?? null;
      for (const tb of sp.tabs ?? []) {
        const prevTab = this.liveTabs.get(tb.id);
        const prevByPaneId = new Map((prevTab?.panes ?? []).map((pp) => [pp.paneId, pp]));
        const tabPanes = panesByTab.get(tb.id) ?? [];

        const paneSnaps = tabPanes.map((p) => {
          const term = p.terminal ? termByAddr.get(p.terminal) ?? null : null;
          const shell = p.mod ? false : isShellPane(p, term);
          const provider = p.mod || shell ? null : paneProvider(p, term);
          const titles = [p.title, term?.title, term?.status?.title].filter(Boolean);
          const prevPane = prevByPaneId.get(p.pane);

          let sessionId = null;
          if (provider) {
            sessionId =
              extractIdFromRecords(term, provider, titles) ||
              extractIdFromArgv(term?.foreground?.argv, provider) ||
              extractIdFromArgv(term?.argv, provider);
            if (!sessionId && prevPane && prevPane.provider === provider && prevPane.terminal === p.terminal) {
              sessionId = prevPane.sessionId ?? null;
            }
            if (!sessionId) unresolvedMachines.add(m);
          }

          const fgArgv = !p.mod && !shell && Array.isArray(term?.foreground?.argv) && term.foreground.argv.length
            ? [...term.foreground.argv]
            : null;

          return {
            paneId: p.pane,
            terminal: p.terminal ?? null,
            mod: p.mod ?? null,
            provider,
            sessionId,
            cwd: p.cwd || term?.cwd || sp.folder || "",
            machine: m,
            titles,
            createdMs: term?.created_ms ?? prevPane?.createdMs ?? Date.now(),
            focused: Boolean(p.focused),
            foregroundArgv: fgArgv,
          };
        });

        nextLiveTabs.set(tb.id, {
          tabId: tb.id,
          tabName: tb.name,
          tabNamed: Boolean(tb.named),
          wasActive: Boolean(tb.active),
          spaceId: sp.id,
          spaceName: sp.name,
          spaceNamed: Boolean(sp.named),
          spaceFolder: sp.folder || "",
          machine: m,
          panes: paneSnaps,
        });
      }
    }

    if (this.initialized) {
      const newlyClosed = [];
      const newlyClosedPanes = [];
      for (const [tabId, prevSnap] of this.liveTabs) {
        const m = prevSnap.machine ?? null;
        if (this.prevReady.get(m) !== true || readyMap.get(m) !== true) continue;

        const nextSnap = nextLiveTabs.get(tabId);
        if (!nextSnap) {
          newlyClosed.push({ ...prevSnap, kind: "tab", closedAt: Date.now() });
          continue;
        }

        const currentPaneIds = new Set(nextSnap.panes.map((p) => p.paneId));
        for (let i = 0; i < prevSnap.panes.length; i++) {
          const pane = prevSnap.panes[i];
          if (currentPaneIds.has(pane.paneId)) continue;

          const anchor =
            [...prevSnap.panes.slice(0, i)].reverse().find((p) => currentPaneIds.has(p.paneId)) ??
            prevSnap.panes.slice(i + 1).find((p) => currentPaneIds.has(p.paneId)) ??
            nextSnap.panes[0] ??
            null;
          newlyClosedPanes.push({
            ...prevSnap,
            kind: "pane",
            targetTabId: tabId,
            targetSpaceId: prevSnap.spaceId,
            anchorPaneId: anchor?.paneId ?? null,
            direction: "right",
            panes: [pane],
            closedAt: Date.now(),
          });
        }
      }
      if (newlyClosed.length || newlyClosedPanes.length) {
        // If multiple tabs closed together (e.g. space.close), keep the previously active tab last so Cmd+Shift+T restores it first
        newlyClosed.sort((a, b) => Number(a.wasActive) - Number(b.wasActive));
        newlyClosedPanes.sort((a, b) => Number(a.panes[0].focused) - Number(b.panes[0].focused));
        for (const entry of [...newlyClosedPanes, ...newlyClosed]) {
          this.closedTabs.push(entry);
          if (entry.panes.some((p) => p.provider && !p.sessionId)) {
            this.scheduleClosedResolve(entry, cx);
          }
        }
        this.saveClosed();
      }
    }

    this.liveTabs = nextLiveTabs;
    this.prevReady = readyMap;
    this.initialized = true;

    for (const m of unresolvedMachines) {
      if (readyMap.get(m) === true) this.scheduleLiveResolve(m, cx);
    }
  }

  async reopen(cx) {
    if (this.reopening) return;
    if (!this.closedTabs.length) {
      notify({ title: "No recently closed panes or tabs", level: "info", timeout: 2000 });
      return;
    }

    this.reopening = true;
    try {
      const entry = this.closedTabs.pop();
      this.saveClosed();

      if (entry.kind === "pane") {
        await this.reopenPane(entry, cx);
        return;
      }

      const m = entry.machine ?? null;
      const mState = machines().find((x) => (x.name ?? null) === m);
      if (mState && mState.layout === "unavailable") {
        this.closedTabs.push(entry);
        this.saveClosed();
        notify({ title: "Cannot reopen tab", body: `Machine ${m} is unavailable.`, level: "warning" });
        return;
      }

      // Wait for any in-flight resolution or run on-demand resolution if needed
      const pending = this.pendingResolvePromises.get(entry);
      if (pending) await pending;
      if (entry.panes.some((p) => p.provider && !p.sessionId)) {
        try {
          const list = await this.fetchSessionsForMachine(m, 30);
          if (list.length) this.applyResolvedSessions(m, list, entry.panes, entry.closedAt);
        } catch {}
      }

      const panesToOpen = entry.panes.length
        ? entry.panes
        : [{ cwd: entry.spaceFolder, mod: null, provider: null, focused: true }];
      const first = panesToOpen[0];

      const existingSpace = spaces().find((s) => s.id === entry.spaceId);
      let targetSpaceId = existingSpace?.id ?? null;
      let newTab = null;
      let firstPane = null;

      if (targetSpaceId) {
        const beforeTabs = new Set((existingSpace.tabs ?? []).map((t) => t.id));
        const args = { space: targetSpaceId };
        if (entry.tabNamed && entry.tabName) args.name = entry.tabName;
        if (first.mod) {
          args.mod = first.mod;
        } else {
          if (first.cwd && await dirExists(first.cwd, m)) args.folder = first.cwd;
          const argv = buildArgv(first);
          if (argv) args.argv = argv;
        }
        run("tab.new", args);

        const found = await seen(cx, () => {
          const sp = spaces().find((s) => s.id === targetSpaceId);
          const tb = (sp?.tabs ?? []).find((t) => !beforeTabs.has(t.id));
          if (!tb) return null;
          const p0 = panes().find((p) => p.tab === tb.id);
          return p0 ? { tb, p0 } : null;
        });
        if (!found) {
          notify({ title: "Could not reopen tab", level: "warning" });
          return;
        }
        newTab = found.tb;
        firstPane = found.p0;
      } else {
        const beforeSpaces = new Set(spaces().map((s) => s.id));
        const args = { machine: m ?? "" };
        if (entry.spaceNamed && entry.spaceName) args.name = entry.spaceName;
        if (!first.mod && entry.tabNamed && entry.tabName) args.tab = entry.tabName;
        const folder = (first.cwd && await dirExists(first.cwd, m))
          ? first.cwd
          : ((entry.spaceFolder && await dirExists(entry.spaceFolder, m)) ? entry.spaceFolder : null);
        if (folder) args.folder = folder;
        if (!first.mod) {
          const argv = buildArgv(first);
          if (argv) args.argv = argv;
        }
        run("space.new", args);

        const found = await seen(cx, () => {
          const sp = spaces().find((s) => !beforeSpaces.has(s.id) && (s.machine ?? null) === m);
          const tb = sp?.tabs?.[0];
          if (!tb) return null;
          const p0 = panes().find((p) => p.tab === tb.id);
          return p0 ? { sp, tb, p0 } : null;
        });
        if (!found) {
          notify({ title: "Could not reopen tab", level: "warning" });
          return;
        }
        targetSpaceId = found.sp.id;
        newTab = found.tb;
        firstPane = found.p0;

        if (first.mod) {
          const beforeTabs = new Set([newTab.id]);
          const tabArgs = { space: targetSpaceId, mod: first.mod };
          if (entry.tabNamed && entry.tabName) tabArgs.name = entry.tabName;
          run("tab.new", tabArgs);
          const modFound = await seen(cx, () => {
            const sp = spaces().find((s) => s.id === targetSpaceId);
            const tb = (sp?.tabs ?? []).find((t) => !beforeTabs.has(t.id));
            if (!tb) return null;
            const p0 = panes().find((p) => p.tab === tb.id);
            return p0 ? { tb, p0 } : null;
          });
          if (modFound) {
            const oldId = newTab.id;
            newTab = modFound.tb;
            firstPane = modFound.p0;
            run("tab.close", { id: oldId, confirmed: true });
          }
        }
      }

      const createdPanes = [firstPane];
      const restoredPaneIds = new Map();
      if (panesToOpen[0]?.paneId) restoredPaneIds.set(panesToOpen[0].paneId, firstPane);
      for (let i = 1; i < panesToOpen.length; i++) {
        const p = panesToOpen[i];
        const anchor = createdPanes[i - 1] ?? firstPane;
        const direction = i % 2 === 1 ? "right" : "down";
        const beforePaneIds = new Set(panes().filter((x) => x.tab === newTab.id).map((x) => x.pane));

        if (p.mod) {
          run("pane.split", { direction, pane: anchor.pane, mod: p.mod });
        } else {
          const argv = buildSplitArgv(p, m);
          if (p.cwd && p.cwd !== anchor.cwd && await dirExists(p.cwd, m)) {
            if (focused()?.pane !== anchor.pane) {
              run("pane.focus", { pane: anchor.pane });
              await seen(cx, () => focused()?.pane === anchor.pane, 1000);
            }
            const openArgs = { place: direction, folder: p.cwd };
            if (argv) openArgs.argv = argv;
            run("terminal.open", openArgs);
          } else {
            const splitArgs = { direction, pane: anchor.pane };
            if (argv) splitArgs.argv = argv;
            run("pane.split", splitArgs);
          }
        }

        const added = await seen(cx, () => panes().find((x) => x.tab === newTab.id && !beforePaneIds.has(x.pane)), 3000);
        if (added) {
          createdPanes.push(added);
          if (p.paneId) restoredPaneIds.set(p.paneId, added);
        }
      }

      const focusIdx = panesToOpen.findIndex((p) => p.focused);
      if (focusIdx >= 0 && createdPanes[focusIdx]) {
        run("pane.focus", { pane: createdPanes[focusIdx].pane });
      }

      // Older pane-close entries can outlive a tab-close entry. Rebind them to
      // the recreated tab and pane IDs so the next Cmd+Shift+T restores them there.
      let remapped = false;
      for (const closed of this.closedTabs) {
        if (closed.kind !== "pane" || closed.targetTabId !== entry.tabId) continue;
        closed.targetTabId = newTab.id;
        closed.targetSpaceId = targetSpaceId;
        closed.spaceId = targetSpaceId;
        closed.anchorPaneId =
          restoredPaneIds.get(closed.anchorPaneId)?.pane ??
          createdPanes[0]?.pane ??
          null;
        remapped = true;
      }
      if (remapped) this.saveClosed();
    } finally {
      this.reopening = false;
    }
  }

  async reopenPane(entry, cx) {
    const paneSnap = entry.panes?.[0];
    const machine = entry.machine ?? null;
    const machineState = machines().find((x) => (x.name ?? null) === machine);
    const keepForLater = (title, body) => {
      this.closedTabs.push(entry);
      this.saveClosed();
      notify({ title, body, level: "warning" });
    };

    if (!paneSnap) return;
    if (machineState && machineState.layout === "unavailable") {
      keepForLater("Cannot reopen pane", `Machine ${machine} is unavailable.`);
      return;
    }

    const pending = this.pendingResolvePromises.get(entry);
    if (pending) await pending;
    if (paneSnap.provider && !paneSnap.sessionId) {
      try {
        const list = await this.fetchSessionsForMachine(machine, 30);
        if (list.length) this.applyResolvedSessions(machine, list, entry.panes, entry.closedAt);
      } catch {}
    }

    const targetSpaceId = entry.targetSpaceId ?? entry.spaceId;
    const space = spaces().find((s) => s.id === targetSpaceId);
    const tab = space?.tabs?.find((t) => t.id === entry.targetTabId);
    if (!space || !tab) {
      keepForLater("Cannot reopen pane", "Its original tab is no longer available.");
      return;
    }

    const tabPanes = panes().filter((p) => p.tab === tab.id);
    const anchor =
      tabPanes.find((p) => p.pane === entry.anchorPaneId) ??
      tabPanes.find((p) => p.focused) ??
      tabPanes[0] ??
      null;
    if (!anchor) {
      keepForLater("Cannot reopen pane", "The original tab has no pane to split beside.");
      return;
    }

    const previousFocus = tabPanes.find((p) => p.focused);
    const beforePaneIds = new Set(tabPanes.map((p) => p.pane));
    const direction = entry.direction === "down" ? "down" : "right";
    if (paneSnap.mod) {
      const args = { direction, pane: anchor.pane, mod: paneSnap.mod };
      if (paneSnap.props != null) args.props = paneSnap.props;
      run("pane.split", args);
    } else {
      const argv = buildSplitArgv(paneSnap, machine);
      if (paneSnap.cwd && paneSnap.cwd !== anchor.cwd && await dirExists(paneSnap.cwd, machine)) {
        if (focused()?.pane !== anchor.pane) {
          run("pane.focus", { pane: anchor.pane });
          await seen(cx, () => focused()?.pane === anchor.pane, 1000);
        }
        const openArgs = { place: direction, folder: paneSnap.cwd };
        if (argv) openArgs.argv = argv;
        run("terminal.open", openArgs);
      } else {
        const splitArgs = { direction, pane: anchor.pane };
        if (argv) splitArgs.argv = argv;
        run("pane.split", splitArgs);
      }
    }

    const restored = await seen(cx, () => panes().find((p) => p.tab === tab.id && !beforePaneIds.has(p.pane)));
    if (!restored) {
      keepForLater("Could not reopen pane");
      return;
    }
    if (paneSnap.focused) {
      run("pane.focus", { pane: restored.pane });
    } else if (previousFocus) {
      run("pane.focus", { pane: previousFocus.pane });
    }

    let remapped = false;
    for (const closed of this.closedTabs) {
      if (closed.kind !== "pane" || closed.targetTabId !== tab.id) continue;
      if (closed.anchorPaneId === paneSnap.paneId) {
        closed.anchorPaneId = restored.pane;
        remapped = true;
      }
    }
    if (remapped) this.saveClosed();
  }
}
