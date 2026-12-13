// Derived from herdrdev/herdr-app (defaults/mods/pane), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "herdr-plus-pane" } } } }
// Shows the program's icon (the app's program table), the pane's terminal
// address, the agent's name or the terminal's title, the folder, and the agent's
// status; buttons split, zoom and close this pane. Props from the app:
// { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import { appHome, panes, props, run, theme, home, layout, layoutOptions, exec, hc, notify, nextCommand, readTextFile, shared, setShared, checking, window, spaces, terminals, openOverlay, closeOverlay } from "herdr";

// The tab bar names a tab Herdr named after its live agent title, and keeps a
// name the person gave. Mirror it so the picker lists tabs exactly as the bar
// shows them. Kept in step with herdr-tabs-plus's label().
const cleanTitle = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

export function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = cleanTitle(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export function programInk(baseTheme, background) {
  if (typeof background !== "string" || !/^#[0-9a-f]{6}$/i.test(background)) return baseTheme;
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...baseTheme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

const AGENT_ARGV = {
  opencode: ["opencode"],
  copilot: ["copilot"],
  claude: ["claude"],
  "claude-code": ["claude"],
  codex: ["codex", "--no-daemon"],
  pi: ["pi"],
  amp: ["amp"],
  gemini: ["gemini"],
  grok: ["grok"],
  cursor: ["agent"],
};

function shellLaunchArgv(argv) {
  if (window()?.platform === "windows") return argv;
  return [
    "/bin/sh",
    "-c",
    'exec "${SHELL:-/bin/sh}" -lic \'"$@"; exec "$0" -li\' "${SHELL:-/bin/sh}" "$@"',
    "sh",
    ...argv,
  ];
}

function toHcKeys(text) {
  const keys = [];
  for (const ch of text) {
    if (ch === " ") keys.push("space");
    else if (/^[A-Z]$/.test(ch)) keys.push(`shift+${ch.toLowerCase()}`);
    else if (/^[a-z0-9\[\].,/=-]$/.test(ch)) keys.push(ch);
    else throw new Error("The parent reference contains a character this Herdr version cannot type.");
  }
  return keys;
}

function sideProvider(pane, argv) {
  const names = [pane.program?.key, pane.app, ...argv];
  if (names.includes("copilot")) return "copilot";
  if (names.includes("claude") || names.includes("claude-code")) return "claude";
  if (names.includes("opencode")) return "opencode";
  return null;
}

async function parentSessionId(terminal, provider, machine) {
  if (!provider) return null;
  try {
    const info = await hc(["get", terminal, "--json"]);
    if (info.code !== 0) return null;
    const term = JSON.parse(info.stdout);
    const pid = term.foreground?.pid;
    if (provider === "opencode") {
      const title = term.status?.title;
      const matches = Object.entries(term.records ?? {}).filter(([id, record]) =>
        /^ses_[a-z\d]+$/i.test(id) && record.app === "opencode" && title && record.title === title);
      if (matches.length === 1) return matches[0][0];
    } else if (!pid) return null;
    const path = `${appHome()}/mods/herdr-plus-prompts/prompts.py`;
    const request = JSON.stringify({ provider, pid, sessionIdOnly: true,
      titles: [term.status?.title, term.title], cwd: term.foreground?.cwd ?? term.cwd });
    const args = machine ? ["-c", await readTextFile(path), request] : [path, request];
    if (!args[1]) return null;
    const result = await exec("python3", args, { on: machine, timeout: 5000 });
    if (result.code !== 0) return null;
    const { sessionId } = JSON.parse(result.stdout);
    if (provider === "opencode") return typeof sessionId === "string" && /^ses_[a-z\d]+$/i.test(sessionId) ? sessionId : null;
    return typeof sessionId === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(sessionId)
      ? sessionId.toLowerCase() : null;
  } catch {
    return null;
  }
}

async function prefillOpenCode(terminal, note) {
  const result = await exec("python3", [`${appHome()}/mods/herdr-plus-pane/side-readiness.py`, terminal, "opencode", "prefill", note],
    { timeout: 10000 });
  return result.code === 0 && result.stdout.trim() !== "error";
}

async function sideReadiness(terminal, provider, phase, seconds) {
  const result = await exec("python3", [`${appHome()}/mods/herdr-plus-pane/side-readiness.py`, terminal, provider, phase, String(seconds)],
    { timeout: (seconds + 15) * 1000 });
  return result.code === 0 ? result.stdout.trim() : "error";
}

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

const PINNED_KEY = "herdr.pinnedPane";
const PINNED_DOCK_ID = "pinned-dock";
const PINNED_HEAD_ID = "pinned-pane-head";
const PINNED_TERM_ID = "pinned-pane-term";
const PIN_PLACEHOLDER_MOD = "pin-pane-placeholder";

function findNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  for (const child of node.floating ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function cloneLayoutTree(value) {
  return JSON.parse(JSON.stringify(value));
}

function pinnedPaneState() {
  const p = shared(PINNED_KEY);
  return p && typeof p === "object" && typeof p.terminal === "string" ? p : null;
}

function pinnedDockNode(state) {
  return {
    id: PINNED_DOCK_ID,
    type: "column",
    size: { px: 360 },
    min: 220,
    max: 900,
    background: "background",
    border: { width: 1, color: "border" },
    focus: { border: { width: 1, color: "accent" } },
    radius: 10,
    children: [
      {
        id: PINNED_HEAD_ID,
        type: "block",
        size: { px: 30 },
        content: { mod: "herdr-plus-pane", props: { pinned: true, terminal: state.terminal, pane: state.pane ?? null } },
      },
      {
        id: PINNED_TERM_ID,
        type: "block",
        content: { terminal: state.terminal },
        border: { width: 1, color: "border" },
        radius: 10,
        focus: { border: { width: 1, color: "accent" } },
      },
    ],
  };
}

export default class Pane extends View {
  init(given, cx) {
    this.hovered = false;
    this.openingSide = false;
    this.pinBusy = false;
    this.known = {};
    this.asking = new Set();
    // The same mod draws the "Move to tab…" popup: it is opened with props.part.
    const p = (given && Object.keys(given).length ? given : props()) || {};
    this.part = p.part ?? null;
    this.overlay = p.overlay ?? props()?.overlay ?? null;
    if (this.part === "move-menu") {
      this.moving = false;
      this.moveIndex = 0;
      this.moveError = null;
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "side") {
            const p = this.me();
            if (p?.focused) this.openSide(p, cx);
          } else if (cmd === "move") {
            const p = this.me();
            if (p?.focused) this.openMoveMenu(p);
          } else if (cmd === "pin") {
            const p = this.me();
            if (p?.focused && p.terminal) this.togglePin(p, cx);
          } else if (cmd === "unpin") {
            this.unpinPane(cx);
          }
        }
      });
    }
  }

  // opencode cuts the OSC title it sets with an ellipsis; the full session
  // title lives in its own database on that machine. One lookup per title.
  machineOf(term) { const i = (term ?? "").indexOf("/"); return i > 0 ? term.slice(0, i) : null; }
  fullTitle(name, machine, cx) {
    if (!/(…|\.\.\.)$/.test(name)) return name;
    const key = `${machine ?? ""}|${name}`;
    const got = this.known[key];
    if (got !== undefined) return got || name;
    if (!this.asking.has(key)) {
      this.asking.add(key);
      const head = name.trim().replace(/(…|\.\.\.)$/, "");
      const m = head.match(/^(\S{1,16}\s\|\s*)(.*)$/);
      const pre = m ? m[1] : "";
      const prefix = (m ? m[2] : head).trim();
      const script = [
        "import sys, os, sqlite3",
        "p = sys.argv[1]",
        "home = os.path.expanduser('~')",
        "cands = [home + '/.local/share/opencode/opencode.db',",
        "         home + '/Library/Application Support/opencode/opencode.db']",
        "path = next((x for x in cands if os.path.exists(x)), None)",
        "if not path: sys.exit(3)",
        "title = None",
        "try:",
        "    db = sqlite3.connect('file:' + path + '?mode=ro', uri=True)",
        "    for table in ('session_v2', 'session'):",
        "        try:",
        "            row = db.execute('select title from ' + table +",
        "                ' where title is not null and substr(title, 1, ?) = ?' +",
        "                ' order by time_updated desc limit 1', (len(p), p)).fetchone()",
        "        except Exception:",
        "            row = None",
        "        if row and row[0]:",
        "            title = row[0]",
        "            break",
        "except Exception:",
        "    sys.exit(4)",
        "if not title: sys.exit(5)",
        "print(title)",
      ].join("\n");
      cx.spawn(async (cx) => {
        let title = null;
        try {
          const r = await exec("python3", ["-c", script, prefix],
            machine ? { on: machine, timeout: 15000 } : { timeout: 15000 });
          title = r.code === 0 ? r.stdout.trim() : null;
        } catch {}
        this.known[key] = title ? pre + title : false;
        this.asking.delete(key);
        cx.notify();
      });
    }
    return name;
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  resolveAgentArgv(p) {
    if (!p?.program?.agent && p?.status === null) return null;
    const key = p.program?.key;
    const app = p.app;
    const machine = this.machineOf(p.terminal) ?? "";
    const known = shared("new-menu.agents")?.[machine] ?? [];
    const match = known.find((a) => a.key === key || a.key === app || (app === "claude-code" && a.key === "claude"));
    if (Array.isArray(match?.run) && match.run.length > 0) return match.run;
    return AGENT_ARGV[key] ?? AGENT_ARGV[app] ?? null;
  }

  openSide(p, cx) {
    if (this.openingSide) return;
    const argv = this.resolveAgentArgv(p);
    if (!argv) {
      notify({
        title: "Side chat",
        body: "Focused pane is not running a supported agent.",
        level: "warning",
      });
      return;
    }
    const parentPane = p.pane;
    const parentTerminal = p.terminal;
    if (!parentPane || !parentTerminal) return;

    this.openingSide = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const provider = sideProvider(p, argv);
        const session = parentSessionId(parentTerminal, provider, this.machineOf(parentTerminal));
        const args = ["do", "pane.split", JSON.stringify({ direction: "right", pane: parentPane, argv: shellLaunchArgv(argv) })];
        const split = window()?.platform === "windows"
          ? await exec("herdr-app", args)
          : await exec("/usr/bin/env", [`HERDR_APP_HOME=${appHome()}`, "herdr-app", ...args]);
        if (split.code !== 0) throw new Error(split.stderr.trim() || "Could not split the pane.");
        const { terminal, pane } = JSON.parse(split.stdout);
        if (!terminal || !pane) throw new Error("Herdr did not return the new side pane.");
        const action = { name: "pane.focus", args: { pane } };

        const sessionId = await session;
        if (provider) {
          let state = await sideReadiness(terminal, provider, "startup", 60);
          if (state === "ready") state = await sideReadiness(terminal, provider, "inspect", 0);
          if (state === "approval") {
            notify({ title: "Side chat needs input", body: "Once you answer the startup prompt, Herdr can fill in the parent reference.", action });
            state = await sideReadiness(terminal, provider, "after-approval", 300);
          }
          if (state === "closed" || state === "draft") return;
          if (state !== "ready") throw new Error(`Could not find the side chat's empty composer (${state}).`);
        } else {
          const waited = await hc(["wait", terminal, "--timeout", "60", "--json"]);
          const state = waited.code === 0 ? JSON.parse(waited.stdout).status : null;
          if (state !== "idle" && state !== "done") return;
          const screen = await hc(["read", terminal, "--lines", "0"]);
          if (screen.code !== 0 || /trust the files in this folder|wants elevated permissions|↑\/↓ to navigate · enter to select/i.test(screen.stdout)) return;
        }

        const note = `[parent terminal = ${parentTerminal}, pane = ${parentPane}${sessionId ? `, session id = ${sessionId}` : ""}]`;
        const handled = provider === "opencode"
          ? await prefillOpenCode(terminal, note)
          : (await hc(["keys", terminal, "--json", "shift+enter", "shift+enter", ...toHcKeys(note), "up", "up"])).code === 0;
        if (!handled) {
          notify({ title: "Side chat delivery failed", body: "Could not insert the parent reference into the draft.", level: "warning", action });
        }
      } catch (e) {
        notify({ title: "Side chat failed", body: String(e?.message || e), level: "error" });
      } finally {
        this.openingSide = false;
        cx.notify();
      }
    });
  }

  pinState() {
    return pinnedPaneState();
  }

  isPinnedTerminal(terminal) {
    return Boolean(terminal) && this.pinState()?.terminal === terminal;
  }

  syncPinnedDock(cx) {
    const state = this.pinState();
    const root = layout();
    if (!root || typeof root !== "object") return;
    const hasDock = Boolean(findNode(root, PINNED_DOCK_ID));
    if (!state) {
      if (hasDock) this.removePinnedDock();
      return;
    }
    const live = terminals().some((t) => t.address === state.terminal && t.state !== "exited");
    if (!live) {
      const placeholder = state.placeholderPane;
      setShared(PINNED_KEY, null);
      if (hasDock) this.removePinnedDock();
      if (placeholder && panes().some((p) => p.pane === placeholder)) run("pane.close", { pane: placeholder });
      return;
    }
    if (state.phase === "unpinning") return;
    if (!hasDock) this.ensurePinnedDock(state);
  }

  ensurePinnedDock(state) {
    const root = layout();
    if (!root || typeof root !== "object") return;
    if (findNode(root, PINNED_DOCK_ID)) return;
    const tree = cloneLayoutTree(root);
    const workBody = findNode(tree, "work-body");
    if (!workBody || !Array.isArray(workBody.children)) {
      notify({ title: "Pin pane", body: "Could not find work-body in the current layout.", level: "warning" });
      return;
    }
    const dock = pinnedDockNode(state);
    const panelIndex = workBody.children.findIndex((c) => c?.id === "panel");
    if (panelIndex >= 0) workBody.children.splice(panelIndex, 0, dock);
    else workBody.children.push(dock);
    run("layout.set", { layout: tree });
  }

  removePinnedDock() {
    const root = layout();
    if (!root || typeof root !== "object") return;
    if (!findNode(root, PINNED_DOCK_ID)) return;
    const tree = cloneLayoutTree(root);
    const workBody = findNode(tree, "work-body");
    if (!workBody || !Array.isArray(workBody.children)) return;
    workBody.children = workBody.children.filter((c) => c?.id !== PINNED_DOCK_ID);
    run("layout.set", { layout: tree });
  }

  togglePin(p, cx) {
    if (this.isPinnedTerminal(p?.terminal)) this.unpinPane(cx);
    else this.pinPane(p, cx);
  }

  pinPane(p, cx) {
    if (!p?.terminal || this.pinBusy) return;
    if (this.isPinnedTerminal(p.terminal)) return;
    const existing = this.pinState();
    if (existing) {
      if (existing.terminal === p.terminal) this.unpinPane();
      else notify({ title: "Pin pane", body: "Unpin the current pane before pinning another.", level: "warning" });
      return;
    }
    if (panes().some((x) => x.tab === p.tab && x.mod === PIN_PLACEHOLDER_MOD)) {
      notify({ title: "Pin pane", body: "A pinned-pane placeholder is already in this tab.", level: "warning" });
      return;
    }
    const restorePane = panes().find((x) => x.tab === p.tab && x.pane !== p.pane)?.pane ?? null;
    const pinnedAt = Date.now();
    const state = {
      terminal: p.terminal,
      pane: p.pane ?? null,
      tab: p.tab ?? null,
      space: spaces().find((s) => s.tabs.some((tab) => tab.id === p.tab))?.id ?? p.space ?? null,
      restorePane,
      placeholderPane: null,
      phase: "pinning",
      swapRequested: false,
      parkRequested: false,
      pendingUnpin: false,
      pinId: `${p.terminal}:${p.pane ?? "pane"}:${pinnedAt}`,
      pinnedAt,
    };
    setShared(PINNED_KEY, state);
    this.ensurePinnedDock(state);
    run("pane.split", {
      direction: "right",
      // Split a sibling, then trade the new placeholder into the source slot.
      // Parking the source pane can then collapse only this temporary split.
      pane: restorePane ?? p.pane,
      mod: PIN_PLACEHOLDER_MOD,
      props: { terminal: p.terminal, pinId: state.pinId },
    });

    // This short-lived watcher detects a failed split only. The placeholder
    // mod owns parking and unpinning because its pane survives both operations.
    if (!cx?.timer?.every) return;
    this.pinBusy = true;
    const started = Date.now();
    const timer = cx.timer.every(80, (cx) => {
      const current = this.pinState();
      if (!current || current.pinId !== state.pinId || current.phase !== "pinning") {
        timer.cancel();
        this.pinBusy = false;
        return;
      }
      const all = panes();
      const placeholder = all.find((x) => x.tab === state.tab && x.mod === PIN_PLACEHOLDER_MOD);
      if (placeholder) {
        if (current.placeholderPane !== placeholder.pane) {
          setShared(PINNED_KEY, { ...current, placeholderPane: placeholder.pane });
        }
        timer.cancel();
        this.pinBusy = false;
        cx.notify();
        return;
      }
      if (Date.now() - started > 12000) {
        if (all.some((x) => x.terminal === state.terminal)) {
          setShared(PINNED_KEY, null);
          this.removePinnedDock();
          notify({ title: "Pin pane", body: "Could not create the placeholder pane.", level: "warning" });
        }
        timer.cancel();
        this.pinBusy = false;
        cx.notify();
      }
    });
  }

  unpinPane(cx = null) {
    const state = this.pinState();
    if (!state) return;
    if (state.phase === "unpinning") return;
    if (state.phase === "pinning") {
      setShared(PINNED_KEY, { ...state, pendingUnpin: true });
      return;
    }

    const all = panes();
    if (all.some((x) => x.terminal === state.terminal)) {
      // The pin operation never detached this terminal; clear only the dock and
      // any placeholder that was created, without keeping a second pane.
      setShared(PINNED_KEY, null);
      this.removePinnedDock();
      for (const p of all.filter((x) => x.mod === PIN_PLACEHOLDER_MOD && x.tab === state.tab)) {
        run("pane.close", { pane: p.pane });
      }
      return;
    }

    const placeholder = all.find((x) => x.pane === state.placeholderPane)
      ?? all.find((x) => x.tab === state.tab && x.mod === PIN_PLACEHOLDER_MOD);
    if (!placeholder) {
      notify({ title: "Unpin pane", body: "The pinned placeholder is missing; the terminal was left unchanged.", level: "warning" });
      return;
    }

    const locatePinnedTab = () => {
      const allSpaces = spaces();
      const space = allSpaces.find((item) => item.id === state.space)
        ?? allSpaces.find((item) => item.tabs.some((tab) => tab.id === state.tab));
      return { space, tab: space?.tabs.find((item) => item.id === state.tab) };
    };
    const { space, tab } = locatePinnedTab();
    if (space?.active && tab?.active) {
      run("pin-pane-placeholder.unpin");
      return;
    }
    if (this.unpinRouting) return;
    if (!cx?.timer?.every) {
      notify({ title: "Unpin pane", body: "Could not switch to the pinned tab to unpin it.", level: "warning" });
      return;
    }

    const route = {
      pinId: state.pinId,
      spaceId: space?.id ?? state.space ?? null,
      startedAt: Date.now(),
      requestedSpace: false,
      requestedTab: false,
    };
    this.unpinRouting = route;
    const requestSelection = () => {
      const target = locatePinnedTab();
      if (!target.space) {
        if (route.spaceId && !route.requestedSpace) {
          route.requestedSpace = true;
          run("space.select", { id: route.spaceId });
        }
      } else if (!target.space.active && !route.requestedSpace) {
        route.requestedSpace = true;
        run("space.select", { id: target.space.id });
      } else if (target.space.active && target.tab && !target.tab.active && !route.requestedTab) {
        route.requestedTab = true;
        run("tab.select", { id: state.tab });
      } else if (target.space.active && target.tab?.active) {
        return true;
      }
      return false;
    };
    requestSelection();
    const timer = cx.timer.every(80, (cx) => {
      const current = this.pinState();
      if (!current || current.pinId !== route.pinId || current.phase === "unpinning") {
        timer.cancel();
        this.unpinRouting = null;
        return;
      }
      if (Date.now() - route.startedAt > 12000) {
        timer.cancel();
        this.unpinRouting = null;
        notify({ title: "Unpin pane", body: "Could not reach the pinned tab. The pin is still active.", level: "warning" });
        cx.notify();
        return;
      }
      if (requestSelection()) {
        timer.cancel();
        this.unpinRouting = null;
        run("pin-pane-placeholder.unpin");
        cx.notify();
      }
    });
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(RADIUS.sm)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/herdr-plus-pane/${icon}.svg`).size(14));
  }

  sideButton(t, p) {
    const pane = p.pane;
    return div()
      .id(`ph-side-${pane}`)
      .p(3)
      .rounded(RADIUS.sm)
      .text_color(this.openingSide ? t.accent : t.dim)
      .tooltip(this.openingSide ? "Opening side chat…" : "Open side chat (⌘⌥S)")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.openSide(p, cx);
      })
      .child(this.openingSide
        ? svg("mods/herdr-plus-pane/icons/spinner.svg").size(14).spin(900)
        : svg("mods/herdr-plus-pane/side.svg").size(14));
  }

  // The tabs this pane can move to: its own space's, except the tab it is in.
  moveTargets(p) {
    const all = spaces();
    const space = all.find((s) => s.id === p.space)
      ?? all.find((s) => s.tabs.some((tab) => tab.id === p.tab))
      ?? all.find((s) => s.active);
    return (space?.tabs ?? []).filter((tab) => tab.id !== p.tab);
  }

  moveMenuHeight(p) {
    const rows = this.moveTargets(p).length + (this.canMoveAway(p) ? 1 : 0);
    return 10 + 24 + Math.max(1, Math.min(rows, 10)) * 31;
  }

  // Parking the only pane of a space's only tab ends that tab and the space,
  // so the pane would come back in whatever space is shown next.
  canMoveAway(p) {
    const space = spaces().find((s) => s.tabs.some((tab) => tab.id === p.tab));
    const tab = space?.tabs.find((t) => t.id === p.tab);
    return !(space && tab && space.tabs.length === 1 && tab.panes <= 1);
  }

  openMoveMenu(p) {
    if (!p?.terminal) return;
    const all = spaces();
    const space = all.find((s) => s.tabs.some((tab) => tab.id === p.tab)) ?? all.find((s) => s.active);
    openOverlay({
      mod: "herdr-plus-pane",
      kind: "popup",
      width: 236,
      height: this.moveMenuHeight({ ...p, space: space?.id }),
      props: { part: "move-menu", pane: p.pane, terminal: p.terminal, tab: p.tab, space: space?.id ?? null },
    });
  }

  moveButton(t, p) {
    return div()
      .id(`ph-move-${p.pane}`)
      .p(3)
      .rounded(RADIUS.sm)
      .text_color(t.dim)
      .tooltip("Move to tab…")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.openMoveMenu(p);
      })
      .child(svg("mods/herdr-plus-pane/move-tab.svg").size(14));
  }

  pinButton(t, p, pinned) {
    const id = `ph-pin-${p.pane ?? p.terminal ?? "pinned"}`;
    return div()
      .id(id)
      .p(3)
      .rounded(RADIUS.sm)
      .text_color(pinned ? t.accent : t.dim)
      .tooltip(pinned ? "Unpin pane" : "Pin pane to right side")
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.togglePin(p, cx);
      })
      .child(svg(`mods/herdr-plus-pane/icons/${pinned ? "pin-off" : "pin"}.svg`).size(14));
  }

  moveMenu() {
    const t = theme();
    const p = props();
    const targets = this.moveTargets(p);
    const canNew = this.canMoveAway(p);
    const rows = targets.length + (canNew ? 1 : 0);
    const selected = Math.min(this.moveIndex, Math.max(0, rows - 1));
    // `cx` must come from the callback that selects a row: a render context is
    // stale once render returns, so work started with it silently does nothing.
    const choose = (i, cx) => {
      if (this.moving || i < 0 || i >= rows) return;
      this.beginMove(p, i >= targets.length ? null : targets[i].id, cx);
    };
    const row = (i, icon, label, hint, enabled = true) => {
      const on = i === selected && enabled;
      return stroke(h_flex().id(`pane-move-${i}`).h(31).px(9).gap(9).flex_none().items_center().rounded(RADIUS.sm), t, on)
        .text_color(enabled ? t.foreground : t.dim).cursor_pointer()
        .tooltip(label)
        .when(on, (el) => el.bg(t.selected))
        .when(enabled, (el) => el.hover((s) => s.bg(t.hover)))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          if (enabled) choose(i, cx);
        })
        .child(icon)
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(div().text_size(11).text_color(t.dim).child(hint));
    };
    const entries = targets.map((tab, i) => {
      const lead = panes().find((x) => x.tab === tab.id && x.program?.agent) ?? panes().find((x) => x.tab === tab.id);
      const icon = lead?.program?.icon
        ? (lead.program.tint
          ? svg(lead.program.icon).size(14).flex_none().text_color(t.muted)
          : image(lead.program.icon).size(14).flex_none())
        : div().w(14).flex_none();
      return row(i, icon, tabLabel(tab, lead), `${tab.panes} pane${tab.panes === 1 ? "" : "s"}`);
    });
    return v_flex().id("pane-move-menu").w_full().h_full().p(5).bg(t.popover).text_size(12.8)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        const key = e.keystroke;
        if (key === "escape") {
          cx.stop_propagation();
          closeOverlay(this.overlay);
        } else if (key === "up" || key === "down") {
          cx.stop_propagation();
          if (rows > 0) {
            this.moveIndex = (selected + (key === "up" ? -1 : 1) + rows) % rows;
            cx.notify();
          }
        } else if (key === "enter") {
          cx.stop_propagation();
          choose(selected, cx);
        }
      })
      .child(h_flex().h(24).px(8).flex_none().items_center().text_size(11).font_semibold().text_color(t.dim)
        .child("Move pane to"))
      .when(this.moving, (el) => el.child(h_flex().h(31).px(8).flex_none().items_center().gap(7).text_color(t.muted)
        .child(svg("mods/herdr-plus-pane/icons/spinner.svg").size(12).spin(900))
        .child(this.step === "placing" ? "Placing the pane…" : "Detaching the pane…")))
      .when(!this.moving, (el) => el.child(
        v_flex().flex_1().min_h(0).overflow_y_scrollbar().children(entries)
          .when(canNew, (list) => list.child(row(targets.length, div().w(14).flex_none().child("+"), "New tab", "")))
          .when(!canNew, (list) => list.child(div().px(8).py(6).text_size(11).text_color(t.dim)
            .child("This is the space's only pane, so it has no other tab to move to.")))))
      .when(Boolean(this.moveError), (el) => el.child(div().px(8).pb(4).flex_none().text_size(11).text_color(t.blocked).child(this.moveError)));
  }

  // terminal.park finishes after the core replies, so wait until the pane is
  // gone before keeping the terminal in its new tab, and until it is back
  // before closing the tab it left empty.
  beginMove(p, targetTab, cx) {
    if (this.moving || !p?.terminal) return;
    this.moving = true;
    this.moveError = null;
    this.step = "parking";
    cx.notify();
    run("terminal.park", { terminal: p.terminal });
    const started = Date.now();
    const timer = cx.timer.every(80, (cx) => {
      if (Date.now() - started > 10000) {
        timer.cancel();
        this.moving = false;
        this.moveError = "Could not move the pane in time.";
        notify({ title: "Move pane", body: this.moveError, level: "warning" });
        cx.notify();
        return;
      }
      if (this.step === "parking") {
        if (panes().some((x) => x.terminal === p.terminal)) return;
        this.step = "placing";
        if (targetTab) {
          run("tab.select", { id: targetTab });
          run("terminal.keep", { terminal: p.terminal, place: "right" });
        } else {
          run("terminal.keep", { terminal: p.terminal, place: "tab" });
        }
        cx.notify();
        return;
      }
      if (!panes().some((x) => x.terminal === p.terminal)) return;
      timer.cancel();
      this.moving = false;
      this.closeEmptySource(p);
      closeOverlay(this.overlay);
    });
  }

  closeEmptySource(p) {
    const space = spaces().find((s) => s.tabs.some((tab) => tab.id === p.tab));
    // Closing the only tab would close the space; leave that empty tab alone.
    if (!space || space.tabs.length <= 1) return;
    if (panes().some((x) => x.tab === p.tab)) return;
    run("tab.close", { id: p.tab, confirmed: true });
  }

  render(cx) {
    if (this.part === "move-menu") return this.moveMenu();
    this.syncPinnedDock(cx);
    const base = theme();
    const all = panes();
    const pinnedMode = props()?.pinned === true;
    const pane = props()?.pane;
    let p = all.find((x) => x.pane === pane);
    const pinnedState = this.pinState();
    if (!p && pinnedMode && pinnedState?.terminal) {
      const term = terminals().find((t) => t.address === pinnedState.terminal);
      const program = term?.program ?? { agent: false, shell: false, name: "shell", key: "shell", icon: null };
      p = {
        pane: pane ?? PINNED_HEAD_ID,
        terminal: pinnedState.terminal,
        tab: pinnedState.tab,
        title: term?.name ?? term?.title ?? "Pinned pane",
        name: null,
        cwd: term?.cwd ?? null,
        branch: null,
        status: term?.status ?? null,
        app: term?.report?.app ?? null,
        program,
        focused: false,
        zoomed: false,
        program_background: null,
      };
    }
    if (!p) return div();
    const background = typeof p.program_background === "string" && /^#[0-9a-f]{6}$/i.test(p.program_background)
      ? p.program_background
      : null;
    const joined = layoutOptions()?.joined_panes === true;
    const t = background ? programInk(base, background) : base;
    const live = (p.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "").trim();
    const isPath = /^[~/]|^[A-Za-z]:\\/.test(live);
    const session = live && live !== p.program?.name && !isPath && !live.includes("@") && live.toLowerCase() !== p.program?.key
      ? live
      : null;
    const name = p.name || session || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, p.focused || background ? t.foreground : t.dim);
    const dir = folder(p.cwd);
    const dirLabel = p.branch ? (dir ? `${dir} · ${p.branch}` : p.branch) : dir;
    const st = p.status;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const canSide = !pinnedMode && Boolean(this.resolveAgentArgv(p));
    const isPinned = this.isPinnedTerminal(p.terminal);
    return h_flex()
      .id(`pane-head-${pane ?? p.terminal ?? "pinned"}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .when(!background && !joined, el => el
        .when(bottom, e => e.border_t(1))
        .when(!bottom, e => e.border_b(1))
        .border_color(strokeColor(t)))
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => { if (p.terminal) run("pane.focus", { terminal: p.terminal }); else if (p.pane) run("pane.focus", { pane: p.pane }); })
      .when(Boolean(pic), (el) => el.child(pic))
      .when(pinnedMode, el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(RADIUS.sm).bg(t.accent + "20").text_size(10.5).font_semibold().text_color(t.accent).child("Pinned")))
      .when(Boolean(p.terminal) && name !== p.terminal, (el) => el.child(div().flex_none().text_color(t.dim).child(p.terminal)))
      .child(div().flex_none().truncate().max_w(260).tooltip(this.fullTitle(name, this.machineOf(p.terminal), cx)).font_medium().text_color(p.focused || background || pinnedMode ? t.foreground : t.muted).child(name))
      .when(!pinnedMode && p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(RADIUS.sm)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/herdr-plus-pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().tooltip(dirLabel).text_color(t.dim).child(dirLabel))
      .when(st === "working", el => el.child(svg("mods/herdr-plus-pane/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(RADIUS.sm).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(RADIUS.sm).bg(t.done)))
      .when(Boolean(p.terminal) && (this.hovered || pinnedMode || isPinned), el => el.child(this.pinButton(t, p, pinnedMode || isPinned)))
      .when(this.hovered, el => el
        .when(canSide, e => e.child(this.sideButton(t, p)))
        .when(!pinnedMode && Boolean(p.terminal), e => e.child(this.moveButton(t, p)))
        .when(!pinnedMode, e => e
          .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
          .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
          .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
          .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane }))));
  }
}
