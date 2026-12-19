// Derived from herdrdev/herdr-app (defaults/mods/agents), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, layoutOptions, nextCommand, checking, hc, notify } from "herdr";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

export function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}

export function saveHelperChoices(choices) {
  if (!checking()) localStorage.setItem("helpers.folded", JSON.stringify(choices));
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };

// Cluster agents that share a tab within the same group, anchored at the first
// member's position so priority and space ordering stay stable.
function clusterByTab(members) {
  const out = [];
  const placed = new Set();
  for (let i = 0; i < members.length; i++) {
    if (placed.has(i)) continue;
    const a = members[i];
    placed.add(i);
    out.push(a);
    if (!a.tab) continue;
    for (let j = i + 1; j < members.length; j++) {
      if (!placed.has(j) && members[j].tab === a.tab) {
        placed.add(j);
        out.push(members[j]);
      }
    }
  }
  return out;
}

// Split a group's members into contiguous runs of agents sharing the same tab.
function tabRuns(members) {
  const runs = [];
  for (const a of members) {
    const prev = runs.at(-1);
    if (prev && a.tab && prev.tab === a.tab) prev.items.push(a);
    else runs.push({ tab: a.tab ?? null, items: [a] });
  }
  return runs;
}
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
export function resolveHelperState(address, subs, listed, choices = helperChoices(), helpersOption = layoutOptions()?.helpers) {
  const forced = subs.some((s) => kidStatus(s.t, listed) === "blocked");
  // Until the person chooses, the layout's option decides; a helper that needs you always shows.
  const folded = (choices?.[address] ?? helpersOption === "folded") && !forced;
  return { forced, folded };
}
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    if (!checking()) localStorage.removeItem("unread");
    this.groupFolded = new Set();
    const savedIdle = localStorage.getItem("idle.open");
    this.idleOpen = savedIdle === null ? true : savedIdle === "true";
    this.known = {};
    this.asking = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    if (!checking()) {
      cx.spawn(async (cx) => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "next") this.step(1);
          else if (cmd === "prev") this.step(-1);
          cx.notify();
        }
      });
      cx.timer.every(30000, (cx) => { if (window()?.visible) cx.notify(); });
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

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    if (!checking()) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter((a) => !listed.has(a) && !(a in this.changed));
      if (stale.length) {
        for (const a of stale) delete choices[a];
        saveHelperChoices(choices);
      }
      localStorage.setItem("changed", JSON.stringify(this.changed));
    }
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(RADIUS.sm)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/herdr-plus-agents/icons/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/herdr-plus-agents/icons/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  focusAgent(agent) {
    if (agent.pinnedPane) run("pane.focus", { terminal: agent.address });
    else run("pane.focus", { pane: agent.pane });
  }

  // A parked agent is absent from agents(), but a pinned-pane terminal block
  // still gives it a visible place to focus and navigate to.
  agentsWithPinnedPane(rawList, all) {
    const pin = shared("herdr.pinnedPane");
    const address = typeof pin?.terminal === "string" ? pin.terminal : null;
    const terminal = address && all.find((item) => item.address === address && item.state === "live");
    const existing = rawList.find((agent) => agent.address === address);
    const rawStatus = existing?.status ?? terminal?.status;
    const status = rawStatus === "error" ? "blocked" : rawStatus;
    if (!terminal || !RANK[status]) return rawList;

    const sourceSpace = spaces().find((space) => space.id === (pin.space ?? existing?.space));
    const sourceTab = sourceSpace?.tabs.find((tab) => tab.id === (pin.tab ?? existing?.tab));
    const f = focused();
    const pinnedAgent = {
      ...terminal,
      ...existing,
      address,
      pane: existing?.pane ?? null,
      space: pin.space ?? existing?.space ?? "",
      space_name: sourceSpace?.name ?? existing?.space_name ?? "",
      tab: pin.tab ?? existing?.tab ?? "",
      tab_index: sourceTab?.index ?? existing?.tab_index ?? 0,
      tab_name: sourceTab?.name ?? existing?.tab_name ?? "",
      status,
      since: existing?.since ?? terminal.since ?? null,
      app: existing?.app ?? terminal.report?.app ?? terminal.app ?? null,
      program: existing?.program ?? terminal.program ?? null,
      title: existing?.title || terminal.title || "",
      pane_name: existing?.pane_name ?? null,
      seq: Number.isFinite(existing?.seq) ? existing.seq : (Number.isFinite(terminal.seq) ? terminal.seq : 0),
      pinned: existing?.pinned ?? false,
      focused: Boolean(f?.terminal === address || f?.agent === address || existing?.focused),
      pinnedPane: true,
    };

    return existing
      ? rawList.map((agent) => agent.address === address ? pinnedAgent : agent)
      : [pinnedAgent, ...rawList];
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact, indent = 39) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    const nm = k.name || k.template || k.program?.name || k.address;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(indent)
      .pr(8)
      .rounded(RADIUS.sm)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1).border_color(strokeColor(t, "field")))
        .when(l === "└" || l === "├", el => el.border_b(1).rounded_bl(RADIUS.md))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().tooltip(nm).text_color(on ? t.foreground : t.muted).child(nm))
      .child(this.status(t, { status: st }, compact, k.address));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false, address = null) {
    // Herdr reports done only for chats with a completed turn; a restored chat (turn 0) marked unread stays idle, so read the marker too.
    if (a.status === "idle" && address != null) {
      const tm = terminals().find((item) => item.address === address);
      const seen = Number.parseInt(tm?.labels?.["herdr.seen"] ?? "0", 10);
      if (tm && Number.isInteger(tm.turn) && tm.turn > (Number.isFinite(seen) ? seen : 0)) a = { ...a, status: "done" };
    }
    const color = t[a.status] ?? t.dim;
    let indicator;
    if (a.status === "working") {
      indicator = svg("mods/herdr-plus-agents/icons/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    } else if (a.status === "blocked" && compact) {
      indicator = div().size(14).flex_none().rounded(RADIUS.sm).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    } else if (a.status === "blocked") {
      indicator = div().flex_none().px(6).h(18).rounded(RADIUS.sm).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    } else if (a.status === "idle") {
      indicator = stroke(div().size(7).mx(3).flex_none().rounded(RADIUS.sm), t, "muted");
    } else {
      indicator = div().size(7).mx(3).flex_none().rounded(RADIUS.sm).bg(a.status === "done" ? color : t.dim + "00");
    }
    if (address == null) return indicator;
    return div()
      .id(`status-${address}`)
      .flex_none()
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .hover((el) => el.bg(t.hover))
      .tooltip("Mark unread")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        const terminal = terminals().find((item) => item.address === address);
        if (!terminal || !Number.isInteger(terminal.turn) || terminal.turn < 0) {
          notify({ title: "Couldn't mark agent unread", body: "This agent has no completed turn to mark unread.", level: "warning" });
          return;
        }
        cx.spawn(async (cx) => {
          try {
            const result = await hc(["label", address, `herdr.seen=${terminal.turn - 1}`]);
            if (result.code !== 0) throw new Error(result.stderr.trim() || `hc exited with code ${result.code}`);
          } catch (error) {
            notify({ title: "Couldn't mark agent unread", body: String(error), level: "error" });
          }
          cx.notify();
        });
      })
      .child(indicator);
  }

  isGroupOpen(g, byPriority) {
    if (byPriority && g.id === "sec-1") return this.idleOpen;
    return !this.groupFolded.has(g.id);
  }

  computeList(rawList = agents(), all = terminals(), options = layoutOptions(), choices = helperChoices()) {
    const collapsed = narrow();
    const sort = sortOf();
    const listed = new Map(rawList.map((a) => [a.address, a.status]));
    const pinnedPaneAddress = rawList.find((a) => a.pinnedPane)?.address;
    const helperTerminals = pinnedPaneAddress ? all.filter((t) => t.address !== pinnedPaneAddress) : all;
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it is pinned or owns the pinned pane.
    const nested = new Set(collapsed ? [] : rawList.flatMap((a) => this.tree(helperTerminals, a.address).map((s) => s.t.address)));
    let list = rawList.filter((a) => a.pinned || a.pinnedPane || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(helperTerminals, a.address).map((s) => kidRank(s.t)))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinnedPane = list.filter((a) => a.pinnedPane);
    const pinned = list.filter((a) => a.pinned && !a.pinnedPane);
    const rest = list.filter((a) => !a.pinned && !a.pinnedPane);
    list = [...pinnedPane, ...pinned, ...rest];

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinnedPane.length ? [{ id: "pinned-pane", label: "Pinned pane", status: null, members: pinnedPane }] : [];
    if (pinned.length) groups.push({ id: "pinned", label: "Pinned", status: null, members: pinned });
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }
    for (const g of groups) g.members = clusterByTab(g.members);

    const helperStates = new Map();
    for (const a of list) {
      const subs = collapsed ? [] : this.tree(helperTerminals, a.address);
      helperStates.set(a.address, { subs, ...resolveHelperState(a.address, subs, listed, choices, options?.helpers) });
    }

    const visibleOrder = [];
    const seenOrder = new Set();
    const pushOrder = (addr) => {
      if (!addr || seenOrder.has(addr)) return;
      seenOrder.add(addr);
      visibleOrder.push(addr);
    };
    if (collapsed) {
      for (const a of list) pushOrder(a.address);
    } else {
      for (const g of groups) {
        if (!this.isGroupOpen(g, byPriority)) continue;
        for (const a of g.members) {
          pushOrder(a.address);
          const st = helperStates.get(a.address);
          if (st && !st.folded) {
            for (const s of st.subs) pushOrder(s.t.address);
          }
        }
      }
    }

    return { collapsed, sort, listed, all, list, tabCounts, byPriority, groups, helperStates, visibleOrder };
  }

  step(dir) {
    const all = terminals();
    const rawList = this.agentsWithPinnedPane(agents(), all);
    const { visibleOrder } = this.computeList(rawList, all);
    if (!visibleOrder.length) return;
    const f = focused();
    const current = (f?.terminal && visibleOrder.includes(f.terminal))
      ? f.terminal
      : (f?.agent && visibleOrder.includes(f.agent) ? f.agent : null);
    const idx = current ? visibleOrder.indexOf(current) : -1;
    const target = idx < 0
      ? (dir > 0 ? visibleOrder[0] : visibleOrder[visibleOrder.length - 1])
      : visibleOrder[(idx + dir + visibleOrder.length) % visibleOrder.length];
    if (!target) return;
    const wasPeeking = f?.pane == null && Boolean(f?.terminal);
    const agent = rawList.find((a) => a.address === target);
    if (agent) {
      if (wasPeeking) run("overlay.close");
      this.focusAgent(agent);
    } else {
      this.peek(target);
    }
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const all = terminals();
    const rawList = this.agentsWithPinnedPane(agents(), all);
    this.migratePins(all);
    const f = focused();
    const shown = f?.pane == null && f?.terminal ? f.terminal : f?.agent;
    const now = Date.now();
    this.track(rawList, now);
    const { collapsed, sort, listed, list, tabCounts, byPriority, groups, helperStates, visibleOrder } = this.computeList(rawList, all);
    this.listed = listed;
    setAgentOrder(visibleOrder);

    const toggleHelpers = (a, state, cx) => {
      if (state.forced) return;
      saveHelperChoices({ ...helperChoices(), [a.address]: !state.folded });
      cx.notify();
    };

    const withKids = (a, i, bracketed = false) => {
      const state = helperStates.get(a.address) ?? { subs: [], forced: false, folded: false };
      const r = row(a, i, state, bracketed);
      if (state.folded) return [r];
      return [r, ...state.subs.map((s) => this.subRow(t, s, shown, byPriority, bracketed ? 37 : 39))];
    };

    const renderRun = (run) => {
      if (run.items.length < 2) return withKids(run.items[0], 0, false);
      const body = [];
      let tailSubs = [];
      run.items.forEach((a, idx) => {
        const state = helperStates.get(a.address) ?? { subs: [], forced: false, folded: false };
        body.push(row(a, idx, state, true));
        if (!state.folded && state.subs.length) {
          if (idx === run.items.length - 1) {
            // Sub-agents of the last peer sit below the bracket so the bottom
            // arm points straight at that peer's row.
            tailSubs = state.subs.map((s) => this.subRow(t, s, shown, byPriority, 48));
          } else {
            body.push(...state.subs.map((s) => this.subRow(t, s, shown, byPriority, 37)));
          }
        }
      });
      const bracketed = h_flex()
        .id(`tab-group-${run.tab}-${run.items[0].address}`)
        .w_full()
        .flex_none()
        .items_stretch()
        .child(
          v_flex()
            .flex_none()
            .w(9)
            .mr(2)
            .py(14)
            .child(
              div()
                .flex_1()
                .w_full()
                .border_l(1)
                .border_t(1)
                .border_b(1)
                .rounded_tl(RADIUS.md)
                .rounded_bl(RADIUS.md)
                .border_color(strokeColor(t, "field")),
            ),
        )
        .child(v_flex().flex_1().min_w(0).children(body));
      return [bracketed, ...tailSubs];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, state) => {
      const { subs, folded, forced } = state;
      const sts = subs.map((s) => kidStatus(s.t, this.listed));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !folded;
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(RADIUS.sm)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .when(!forced, (el) => el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(folded ? "Show helpers" : "Hide helpers")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            toggleHelpers(a, state, cx);
          }))
        .child(svg(`mods/herdr-plus-agents/icons/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, helperState = { subs: [], forced: false, folded: false }, bracketed = false) => {
      const subs = helperState.subs ?? [];
      const pic = icon(a.program, 16, t.foreground);
      const mch = this.machineOf(a.address);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(RADIUS.sm)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.focusAgent(a))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true, a.address)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const isPinnedPane = a.pinnedPane;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(RADIUS.sm)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/herdr-plus-agents/icons/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned || isPinnedPane;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .pl(bracketed ? 6 : 8)
        .pr(8)
        .h(30)
        .flex_none()
        .rounded(RADIUS.sm)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => this.focusAgent(a))
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0 && !helperState.forced, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            toggleHelpers(a, helperState, cx);
          })).child(pic)))
        .child(h_flex().flex_1().min_w(0).gap(5).items_center()
          .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().tooltip(this.fullTitle(name, mch, cx)).text_color(idle ? t.muted : t.foreground).child(name))
        .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().tooltip(this.fullTitle(more, mch, cx)).text_color(t.dim).child(`\u00b7 ${more}`))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, helperState)))
        .when(this.hovered === a.address && !isPinnedPane, el => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned, a.address));
    };

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const isIdle = byPriority && g.id === "sec-1";
      const open = this.isGroupOpen(g, byPriority);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          if (isIdle) {
            this.idleOpen = !open;
            if (!checking()) localStorage.setItem("idle.open", String(this.idleOpen));
          } else {
            open ? this.groupFolded.add(g.id) : this.groupFolded.delete(g.id);
          }
          cx.notify();
        })
        .child(div().truncate().tooltip(g.label).text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open || isIdle, (el) => el
          .when(!open && !byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg(`mods/herdr-plus-agents/icons/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap((a, i) => withKids(a, i, false))
      : groups.flatMap((g) => [header(g), ...(this.isGroupOpen(g, byPriority) ? tabRuns(g.members).flatMap(renderRun) : [])]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(strokeColor(t))
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "herdr-plus-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/herdr-plus-agents/icons/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .tooltip("Expand sidebar")
                .on_click(() => run("herdr-plus-tabs.toggle-sidebar"))
                .child("»"),
            ),
        ),
      );
  }
}
