// Maintained regression suite for session-commands Focus-mode focus and detail retention.
// Run with:
//   node --experimental-vm-modules --test focus.test.mjs

import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeElement(kind = "div") {
  const node = { kind, props: {}, items: [] };
  const builder = new Proxy(node, {
    get(target, name) {
      if (name in target) return target[name];
      if (name === "when") return (on, fn) => (on ? fn(builder) : builder);
      if (name === "child") return (item) => { node.items.push(item); return builder; };
      if (name === "children") return (items) => { node.items.push(...items); return builder; };
      if (name === "on_mouse_down") {
        return (button, fn) => {
          if (typeof button === "function") node.props.on_mouse_down = button;
          else if (button === "left" && typeof fn === "function") node.props.on_mouse_down = fn;
          return builder;
        };
      }
      return (arg) => { node.props[name] = arg; return builder; };
    },
  });
  return builder;
}

function findNode(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (predicate(node)) return node;
  for (const child of node.items ?? []) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
}

function collectText(node, out = []) {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  for (const child of node.items ?? []) collectText(child, out);
  return out;
}

function makeCmd(id, index, sid, terminal, command, output, ts = index * 1000) {
  return {
    id,
    index,
    ts,
    endTs: ts + 100,
    durationMs: 100,
    provider: "opencode",
    sessionId: sid,
    sessionTitle: `Session ${sid}`,
    terminal,
    toolName: "shell",
    command,
    output,
    outputPreview: output,
    outputLines: 1,
    outputBytes: output.length,
    status: "completed",
    exitCode: 0,
    cwd: "/repo",
  };
}

function createHarness({
  commandsBySession,
  initialFocusedPane = "pane-1",
  initialFocusedState = null, // optional custom starting focused() (e.g. layout terminal block)
  preexistingDetailAt = null, // null | "right" | "between-1-2" | "last-in-list"
  screenOrder = null, // optional on-screen left-to-right pane IDs when different from panes() order
  screenGrid = null, // optional 2D rows of pane IDs for nested splits
  fullHeightDetails = false,
  splitDelayMs = 10,
  maxSleepMs = 5,
  runDelayMs = 0, // number or (name, args) => ms for asynchronous FIFO run("pane.focus"|"pane.go")
  sidebarKeepsPane = false, // true simulates block focus keeping last focused().pane instead of null
  splitFocusesNewPane = false, // true simulates pane.split moving focus onto the new detail pane
  dropPaneGoPredicate = null, // optional (entry, attempt) => boolean to simulate ignored pane.go
  throwOnRun = null, // optional (name, args) => Error | null
  onCommand = null,
  paneOverrides = null, // optional { [paneId]: partial pane } merged into the default panes
  terminalOverrides = null, // optional { [address]: partial terminal } merged into the default terminals
} = {}) {
  const copyAls = new AsyncLocalStorage();
  const sharedState = {
    layout: "herdr-plus",
  };
  const space = {
    id: "space-1",
    active: true,
    folder: "/repo",
    machine: null,
    tabs: [{ id: "tab-1", active: true }],
  };

  let paneList = [
    { pane: "pane-1", tab: "tab-1", terminal: "term-1", mod: null, program: { key: "opencode" }, cwd: "/repo", title: "Agent 1" },
    { pane: "pane-2", tab: "tab-1", terminal: "term-2", mod: null, program: { key: "opencode" }, cwd: "/repo", title: "Agent 2" },
    { pane: "pane-3", tab: "tab-1", terminal: "term-3", mod: null, program: { key: "opencode" }, cwd: "/repo", title: "Agent 3" },
  ];
  if (preexistingDetailAt === "right") {
    paneList.push({
      pane: "pane-detail",
      tab: "tab-1",
      terminal: null,
      mod: "herdr-plus-commands",
      cwd: "/repo",
      title: "session-commands",
    });
  } else if (preexistingDetailAt === "between-1-2") {
    paneList.splice(1, 0, {
      pane: "pane-detail",
      tab: "tab-1",
      terminal: null,
      mod: "herdr-plus-commands",
      cwd: "/repo",
      title: "session-commands",
    });
  } else if (preexistingDetailAt === "last-in-list") {
    paneList.push({
      pane: "pane-detail",
      tab: "tab-1",
      terminal: null,
      mod: "herdr-plus-commands",
      cwd: "/repo",
      title: "session-commands",
    });
  }

  const terminalList = [
    { address: "term-1", state: "live", cwd: "/repo", argv: ["opencode", "--session", "ses-1"], title: "Agent 1" },
    { address: "term-2", state: "live", cwd: "/repo", argv: ["opencode", "--session", "ses-2"], title: "Agent 2" },
    { address: "term-3", state: "live", cwd: "/repo", argv: ["opencode", "--session", "ses-3"], title: "Agent 3" },
  ].map((term) => ({ ...term, ...(terminalOverrides?.[term.address] ?? {}) }));
  paneList = paneList.map((pane) => ({ ...pane, ...(paneOverrides?.[pane.pane] ?? {}) }));

  const startPane = paneList.find((p) => p.pane === initialFocusedPane) ?? paneList[0];
  let focusedState = initialFocusedState
    ? { ...initialFocusedState }
    : {
        space: "space-1",
        tab: "tab-1",
        pane: startPane.pane,
        terminal: startPane.terminal ?? null,
        shown: null,
        agent: null,
        cwd: startPane.cwd ?? null,
      };

  // Distinct focus states:
  // - sidebarHandleFocused: GPUI focus handle on sidebar only (handle.focus() never changes focusedState)
  // - detailHandleFocused: GPUI focus handle on detail pane
  // - appFocusedBlock: "sidebar" only when app-level pane navigation lands on the focusable sidebar block
  let sidebarHandleFocused = false;
  let detailHandleFocused = false;
  let appFocusedBlock = null;

  let sidebarView = null;
  let detailView = null;
  let sidebarNextCmdResolve = null;
  let detailNextCmdResolve = null;
  const runLog = [];
  const focusTrace = [
    {
      kind: "init",
      pane: focusedState.pane,
      terminal: focusedState.terminal,
      appBlock: appFocusedBlock,
      sidebarHandle: sidebarHandleFocused,
    },
  ];
  const extractorCalls = [];
  const terminalWrites = [];
  const timers = [];
  let paneGoAttempts = 0;
  let closed = false;

  const layoutTree = fullHeightDetails ? JSON.parse(readFileSync(new URL("./fixtures/layout.json", import.meta.url), "utf8")) : {
    id: "root",
    type: "row",
    children: [
      { id: "main", type: "block", content: { tab: "active" } },
      {
        id: "panel",
        type: "column",
        hidden: false,
        children: [
          {
            id: "panel-body",
            type: "stack",
            active: "session-commands",
            children: [
              { id: "session-commands", type: "block", content: { mod: "herdr-plus-commands" } },
            ],
          },
        ],
      },
    ],
  };
  const workBody = layoutTree.children.find((node) => node.id === "work")?.children.find((node) => node.id === "work-body");
  const detailBlock = workBody?.children.find((node) => node.id === "session-command-detail");
  const panel = (workBody ?? layoutTree).children.find((node) => node.id === "panel");
  panel.hidden = false;
  panel.children[0].active = "session-commands";

  let MainClass = null;
  let sidebarTree = null;
  let detailTree = null;
  let renderScheduled = false;
  let duringRender = false;

  function recordTrace(kind, extra = {}) {
    focusTrace.push({
      kind,
      pane: focusedState.pane,
      terminal: focusedState.terminal,
      appBlock: appFocusedBlock,
      sidebarHandle: sidebarHandleFocused,
      ...extra,
    });
  }

  function makeCx(label, onNotify) {
    const cx = {
      focus_handle: () => ({
        focus: () => {
          // Calling handle.focus() ONLY sets the GPUI element handle focus;
          // it never moves app-level pane/block focus (focusedState).
          if (label === "sidebar") {
            sidebarHandleFocused = true;
            detailHandleFocused = false;
          } else if (label === "detail") {
            detailHandleFocused = true;
            sidebarHandleFocused = false;
          }
          recordTrace("handle.focus", { label });
        },
        is_focused: () => (label === "sidebar" ? sidebarHandleFocused : label === "detail" ? detailHandleFocused : false),
      }),
      notify: () => {
        onNotify?.();
      },
      spawn: (fn) => copyAls.run(label, () => Promise.resolve().then(() => copyAls.run(label, () => fn(cx)))),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, maxSleepMs))),
      stop_propagation: () => {},
      write_to_clipboard: () => {},
      timer: {
        every: (ms, fn) => {
          const id = setInterval(() => {
            if (!closed) copyAls.run(label, () => fn(cx));
          }, Math.min(ms, 25));
          timers.push(id);
        },
      },
    };
    return cx;
  }

  function renderAll() {
    duringRender = true;
    try {
      if (sidebarView) {
        sidebarTree = copyAls.run("sidebar", () => sidebarView.render(sidebarView._cx));
      }
      if (detailView && (!detailBlock || !detailBlock.hidden || detailView.mode === "detail")) {
        detailTree = copyAls.run("detail", () => detailView.render(detailView._cx));
      } else {
        detailTree = null;
      }
    } finally {
      duringRender = false;
    }
  }

  function scheduleRender() {
    if (renderScheduled || closed) return;
    renderScheduled = true;
    queueMicrotask(() => {
      renderScheduled = false;
      if (!closed) renderAll();
    });
  }

  function deliverFocusToSidebar() {
    appFocusedBlock = "sidebar";
    detailHandleFocused = false;
    if (!sidebarKeepsPane) {
      focusedState = {
        space: "space-1",
        tab: "tab-1",
        pane: null,
        terminal: null,
        shown: null,
        agent: null,
        cwd: null,
      };
    }
    recordTrace("app.focus.sidebar");
    if (sidebarNextCmdResolve) {
      const r = sidebarNextCmdResolve;
      sidebarNextCmdResolve = null;
      r("focus");
    }
    scheduleRender();
  }

  function mountDetailPane() {
    detailView = new MainClass();
    detailView._cx = makeCx("detail", scheduleRender);
    copyAls.run("detail", () => detailView.init(null, detailView._cx));
    scheduleRender();
  }

  // Strict FIFO asynchronous runner: never drops queued commands when newer commands arrive.
  let fifoChain = Promise.resolve();
  function runMaybeAsync(fn, name, args) {
    const delay = typeof runDelayMs === "function" ? runDelayMs(name, args) : runDelayMs;
    if (delay > 0) {
      fifoChain = fifoChain.then(
        () =>
          new Promise((resolve) => {
            setTimeout(() => {
              if (!closed) fn();
              resolve();
            }, delay);
          }),
      );
    } else {
      fn();
    }
  }

  function nextRightPaneOnScreen(currentPaneId) {
    const tabPanes = paneList.filter((p) => p.tab === "tab-1");
    if (screenGrid) {
      for (const row of screenGrid) {
        const activeRow = row.filter((id) => tabPanes.some((p) => p.pane === id));
        const idx = activeRow.indexOf(currentPaneId);
        if (idx >= 0) {
          return idx + 1 < activeRow.length
            ? tabPanes.find((p) => p.pane === activeRow[idx + 1]) ?? null
            : null;
        }
      }
    }
    if (screenOrder) {
      const activeOrder = screenOrder.filter((id) => tabPanes.some((p) => p.pane === id));
      const idx = activeOrder.indexOf(currentPaneId);
      if (idx >= 0) {
        return idx + 1 < activeOrder.length
          ? tabPanes.find((p) => p.pane === activeOrder[idx + 1]) ?? null
          : null;
      }
    }
    const idx = tabPanes.findIndex((p) => p.pane === currentPaneId);
    return idx >= 0 && idx + 1 < tabPanes.length ? tabPanes[idx + 1] : null;
  }

  function applyPaneFocus(args) {
    if (args?.pane) {
      const target = paneList.find((p) => p.pane === args.pane);
      if (!target) return;
      appFocusedBlock = null;
      sidebarHandleFocused = false;
      detailHandleFocused = false;
      focusedState = {
        space: "space-1",
        tab: "tab-1",
        pane: target.pane,
        terminal: target.terminal ?? null,
        shown: null,
        agent: null,
        cwd: target.cwd ?? null,
      };
      recordTrace("pane.focus", { target: target.pane });
      if (target.mod === "herdr-plus-commands" && detailNextCmdResolve) {
        const r = detailNextCmdResolve;
        detailNextCmdResolve = null;
        r("focus");
      }
      scheduleRender();
      return;
    }
    if (args?.terminal) {
      const tm = terminalList.find((t) => t.address === args.terminal);
      if (!tm) return;
      appFocusedBlock = null;
      sidebarHandleFocused = false;
      detailHandleFocused = false;
      focusedState = {
        space: "space-1",
        tab: "tab-1",
        pane: null,
        terminal: tm.address,
        shown: null,
        agent: null,
        cwd: tm.cwd ?? null,
      };
      recordTrace("pane.focus.terminal", { target: tm.address });
      scheduleRender();
    }
  }

  function dispatchCommand(name, args, { forceSync = false } = {}) {
    assert.equal(duringRender, false, `host command ${name} must not be called during render`);
    if (throwOnRun) {
      const err = throwOnRun(name, args);
      if (err) throw err;
    }
    const entry = {
      name,
      args,
      fromPane: focusedState.pane,
      fromTerminal: focusedState.terminal,
      fromAppBlock: appFocusedBlock,
    };
    runLog.push(entry);
    onCommand?.(entry, api);

    const execFn = forceSync ? (f) => f() : (f) => runMaybeAsync(f, name, args);

    if (name === "layout.show" && args?.id === detailBlock?.id) {
      detailBlock.hidden = false;
      if (detailView?.mode !== "layout-detail") mountDetailPane();
      scheduleRender();
      return;
    }

    if (name === "layout.hide" && args?.id === detailBlock?.id) {
      detailBlock.hidden = true;
      scheduleRender();
      return;
    }

    if (name === "pane.focus") {
      execFn(() => applyPaneFocus(args));
      return;
    }

    if (name === "pane.go" && args?.direction === "right") {
      const attempt = ++paneGoAttempts;
      execFn(() => {
        if (dropPaneGoPredicate?.(entry, attempt)) {
          recordTrace("pane.go:dropped", { from: focusedState.pane, attempt });
          return;
        }
        if (appFocusedBlock === "sidebar") return;
        const nextPane = nextRightPaneOnScreen(focusedState.pane);
        if (nextPane) {
          appFocusedBlock = null;
          sidebarHandleFocused = false;
          detailHandleFocused = false;
          focusedState = {
            space: "space-1",
            tab: "tab-1",
            pane: nextPane.pane,
            terminal: nextPane.terminal ?? null,
            shown: null,
            agent: null,
            cwd: nextPane.cwd ?? null,
          };
          recordTrace("pane.go:right->pane", { from: entry.fromPane, to: nextPane.pane });
          scheduleRender();
        } else {
          recordTrace("pane.go:right->sidebar", { from: entry.fromPane });
          deliverFocusToSidebar();
        }
      });
      return;
    }

    if (name === "pane.go" && args?.direction === "left") {
      execFn(() => {
        const tabPanes = paneList.filter((p) => p.tab === "tab-1");
        if (appFocusedBlock === "sidebar" && tabPanes.length > 0) {
          const nextPane = tabPanes[tabPanes.length - 1];
          appFocusedBlock = null;
          sidebarHandleFocused = false;
          focusedState = {
            space: "space-1",
            tab: "tab-1",
            pane: nextPane.pane,
            terminal: nextPane.terminal ?? null,
            shown: null,
            agent: null,
            cwd: nextPane.cwd ?? null,
          };
          recordTrace("pane.go:left->pane", { from: "sidebar", to: nextPane.pane });
          scheduleRender();
          return;
        }
        const idx = tabPanes.findIndex((p) => p.pane === focusedState.pane);
        if (idx > 0) {
          const prevPane = tabPanes[idx - 1];
          appFocusedBlock = null;
          sidebarHandleFocused = false;
          focusedState = {
            space: "space-1",
            tab: "tab-1",
            pane: prevPane.pane,
            terminal: prevPane.terminal ?? null,
            shown: null,
            agent: null,
            cwd: prevPane.cwd ?? null,
          };
          recordTrace("pane.go:left->pane", { from: entry.fromPane, to: prevPane.pane });
          scheduleRender();
        }
      });
      return;
    }

    if (name === "pane.close") {
      paneList = paneList.filter((p) => p.pane !== args?.pane);
      if (args?.pane === "pane-detail" && detailView?.mode === "detail") {
        detailView = null;
        detailTree = null;
        detailHandleFocused = false;
        if (focusedState.pane === "pane-detail") {
          const fallback = paneList.at(-1);
          focusedState = fallback
            ? {
                space: "space-1",
                tab: "tab-1",
                pane: fallback.pane,
                terminal: fallback.terminal ?? null,
                shown: null,
                agent: null,
                cwd: fallback.cwd ?? null,
              }
            : { space: "space-1", tab: "tab-1", pane: null, terminal: null, shown: null, agent: null, cwd: null };
        }
      }
      scheduleRender();
      return;
    }

    if (name === "pane.split" && args?.mod === "herdr-plus-commands") {
      setTimeout(() => {
        if (closed) return;
        const anchorIdx = paneList.findIndex((p) => p.pane === args.pane);
        const detailPaneObj = {
          pane: "pane-detail",
          tab: "tab-1",
          terminal: null,
          mod: "herdr-plus-commands",
          cwd: "/repo",
          title: "session-commands",
        };
        if (anchorIdx >= 0) paneList.splice(anchorIdx + 1, 0, detailPaneObj);
        else paneList.push(detailPaneObj);
        if (splitFocusesNewPane) {
          applyPaneFocus({ pane: "pane-detail" });
        }
        mountDetailPane();
      }, splitDelayMs);
    }
  }

  const modules = new Map();
  function mock(name, exports) {
    modules.set(
      name,
      new SyntheticModule(Object.keys(exports), function () {
        for (const [k, v] of Object.entries(exports)) this.setExport(k, v);
      }),
    );
  }

  mock("gpui-kit", {
    View: class {},
    div: () => makeElement("div"),
    svg: () => makeElement("svg"),
    image: () => makeElement("image"),
  });
  mock("gpui-base", {
    h_flex: () => makeElement("h_flex"),
    v_flex: () => makeElement("v_flex"),
    Input: { new: () => makeElement("input") },
    InputState: {
      new: () => ({
        on: () => {},
        value: () => "",
        set_value: () => {},
        focus: () => {},
      }),
    },
    EditorState: {
      new: ({ value }) => ({
        value: () => value,
        set_value: () => {},
        release: () => {},
      }),
    },
    Editor: {
      new: (state) => makeElement("editor").child(state.value()),
    },
  });
  mock("herdr", {
    appHome: () => "/fixture",
    checking: () => false,
    closeOverlay: () => {},
    exec: async (cmd, args) => {
      if (cmd === "node") {
        return {
          code: 0,
          stdout: `${JSON.stringify({ ok: true, goals: {}, archived: true })}\n`,
          stderr: "",
        };
      }
      if (cmd !== "python3") return { code: 0, stdout: "", stderr: "" };
      const payload = JSON.parse(args[1]);
      extractorCalls.push(payload);
      const pref = payload.preferredTerminal ?? payload.candidates?.[0]?.terminal;
      const tabSessions = Object.entries(commandsBySession).map(([id]) => ({
        key: `opencode:${id}`,
        provider: "opencode",
        id,
        title: `Session ${id}`,
        cwd: "/repo",
      }));

      if (payload.onlyCommand) {
        const all = Object.values(commandsBySession).flat();
        const match = all.find((c) => c.id === payload.onlyCommand) ?? null;
        const sid = match?.sessionId ?? "ses-unknown";
        return {
          code: 0,
          stdout: JSON.stringify({
            resolvedSessions: [{ key: `opencode:${sid}`, provider: "opencode", id: sid, title: `Session ${sid}`, cwd: "/repo" }],
            tabSessions,
            command: match,
          }),
          stderr: "",
        };
      }

      if (payload.scope === "tab") {
        const cmds = Object.values(commandsBySession)
          .flat()
          .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0));
        const cand = (payload.candidates ?? []).find((c) => c.terminal === pref) ?? payload.candidates?.[0];
        const sid = cand?.sessionId ?? "ses-1";
        return {
          code: 0,
          stdout: JSON.stringify({
            resolvedSessions: [{ key: `opencode:${sid}`, provider: "opencode", id: sid, title: `Session ${sid}`, cwd: "/repo" }],
            tabSessions,
            commands: cmds.map(({ output, ...rest }) => rest),
          }),
          stderr: "",
        };
      }

      const cand = (payload.candidates ?? []).find((c) => c.terminal === pref) ?? payload.candidates?.[0];
      const sid = cand?.sessionId ?? "ses-unknown";
      const cmds = commandsBySession[sid] ?? [];
      return {
        code: 0,
        stdout: JSON.stringify({
          resolvedSessions: [{ key: `opencode:${sid}`, provider: "opencode", id: sid, title: `Session ${sid}`, cwd: "/repo" }],
          tabSessions,
          commands: cmds.map(({ output, ...rest }) => rest),
        }),
        stderr: "",
      };
    },
    focused: () => focusedState,
    home: () => "/home",
    layout: () => layoutTree,
    nextCommand: () =>
      new Promise((resolve) => {
        const who = copyAls.getStore();
        if (who === "detail") detailNextCmdResolve = resolve;
        else sidebarNextCmdResolve = resolve;
      }),
    openOverlay: () => {},
    panes: () => paneList,
    props: () => copyAls.getStore() === "detail"
      ? (!detailBlock || detailBlock.hidden ? { mode: "detail", tab: "tab-1" } : detailBlock.content.props)
      : {},
    readTextFile: async () => "",
    run: (name, args) => dispatchCommand(name, args),
    setShared: (k, v) => {
      sharedState[k] = v;
      scheduleRender();
    },
    settings: () => ({ font_size: 14, font_family: "JetBrains Mono" }),
    shared: (k) => sharedState[k] ?? null,
    spaces: () => [space],
    terminals: () => terminalList,
    theme: () => ({ background: "#151515", foreground: "#eeeeee", muted: "#999999", dim: "#666666", border: "#333333", accent: "#4f86f7" }),
    writeTextFile: async () => null,
  });

  const load = (spec) => {
    if (!modules.has(spec)) {
      const fileUrl = new URL(spec, new URL("../mods/herdr-plus-commands/", import.meta.url));
      modules.set(spec, new SourceTextModule(readFileSync(fileUrl, "utf8")));
    }
    return modules.get(spec);
  };

  const api = {
    async start() {
      const mainMod = load("./main.js");
      await mainMod.link(load);
      await mainMod.evaluate();
      MainClass = mainMod.namespace.default;

      sidebarView = new MainClass();
      sidebarView._cx = makeCx("sidebar", scheduleRender);
      copyAls.run("sidebar", () => sidebarView.init(null, sidebarView._cx));

      if (preexistingDetailAt) {
        mountDetailPane();
      }
      await this.settle(50);
      renderAll();
    },
    async clickCommand(commandId, { settleMs = 80, clickGapMs = 0 } = {}) {
      renderAll();
      const root = findNode(sidebarTree, (n) => n?.props?.id === "session-commands");
      assert.ok(root, "sidebar root must be rendered");
      const rowWrap = findNode(sidebarTree, (n) => n?.props?.id === commandId);
      assert.ok(rowWrap, `command row ${commandId} must be rendered`);
      const clickable = findNode(rowWrap, (n) => typeof n?.props?.on_click === "function");
      assert.ok(clickable, `command row ${commandId} must have on_click`);
      assert.equal(typeof root.props.on_mouse_down, "function", "sidebar root must have left on_mouse_down");

      copyAls.run("sidebar", () => {
        root.props.on_mouse_down({ button: "left" }, sidebarView._cx);
      });
      if (clickGapMs > 0) {
        await sleep(clickGapMs);
        renderAll();
      }
      copyAls.run("sidebar", () => {
        clickable.props.on_click({ button: "left" }, sidebarView._cx);
      });
      await this.settle(settleMs);
      renderAll();
    },
    async clickSidebarBackground({ settleMs = 80 } = {}) {
      renderAll();
      const root = findNode(sidebarTree, (n) => n?.props?.id === "session-commands");
      assert.ok(root, "sidebar root must be rendered");
      assert.equal(typeof root.props.on_mouse_down, "function", "sidebar root must have left on_mouse_down");
      copyAls.run("sidebar", () => {
        root.props.on_mouse_down({ button: "left" }, sidebarView._cx);
      });
      await this.settle(settleMs);
      renderAll();
    },
    async cycleScope({ settleMs = 50 } = {}) {
      copyAls.run("sidebar", () => sidebarView.cycleScope(sidebarView._cx));
      await this.settle(settleMs);
      renderAll();
    },
    async focusPane(paneId, { settleMs = 60, sync = false } = {}) {
      dispatchCommand("pane.focus", { pane: paneId }, { forceSync: sync });
      await this.settle(settleMs);
      renderAll();
    },
    async selectPanel(id) {
      panel.children[0].active = id;
      scheduleRender();
      await this.settle(80);
    },
    async switchTab(tab) {
      focusedState = { ...focusedState, tab, pane: null, terminal: null };
      scheduleRender();
      await this.settle(80);
    },
    async keyboardPaneGoRight({ settleMs = 60 } = {}) {
      dispatchCommand("pane.go", { direction: "right" });
      await this.settle(settleMs);
      renderAll();
    },
    async sendSidebarKey(key, { settleMs = 60 } = {}) {
      if (appFocusedBlock === "sidebar" && sidebarNextCmdResolve) {
        const r = sidebarNextCmdResolve;
        sidebarNextCmdResolve = null;
        r(`key:${key}`);
      } else if (focusedState.terminal) {
        terminalWrites.push({ terminal: focusedState.terminal, key });
      }
      await this.settle(settleMs);
      renderAll();
    },
    async settle(ms = 80) {
      await sleep(ms);
      renderAll();
    },
    cleanup() {
      closed = true;
      for (const id of timers) clearInterval(id);
    },
    get state() {
      return {
        focused: focusedState,
        panes: paneList,
        sidebarView,
        detailView,
        sidebarTree,
        detailTree,
        sidebarHandleFocused,
        appFocusedBlock,
        sharedState,
        workBody,
        panel,
        detailBlock,
        runLog,
        focusTrace,
        extractorCalls,
        terminalWrites,
        detailText: detailTree ? collectText(detailTree).join(" | ") : "",
      };
    },
  };
  return api;
}

function assertFullAppFocus(state, { expectNullPane = true } = {}) {
  if (expectNullPane) {
    assert.equal(state.focused.pane, null, `expected focused().pane === null, got ${state.focused.pane}`);
  }
  assert.equal(state.sidebarHandleFocused, true, "expected sidebar GPUI handle to be focused");
  assert.equal(state.sidebarView.viaApp, true, "expected sidebarView.viaApp === true");
  assert.equal(state.sidebarView.showsFocus(), true, "expected sidebarView.showsFocus() === true");
  assert.equal(state.appFocusedBlock, "sidebar", "expected app-level sidebar focus");
}

function assertNoAgentPaneGo(state) {
  const agentPaneGo = state.runLog.filter(
    (c) => c.name === "pane.go" && ["pane-1", "pane-2", "pane-3"].includes(c.fromPane),
  );
  assert.deepEqual(
    agentPaneGo,
    [],
    `expected zero pane.go calls from agent panes, got ${JSON.stringify(agentPaneGo)}`,
  );
}

function assertNeverVisited(state, forbiddenPanes) {
  const visited = state.focusTrace.filter((e) => forbiddenPanes.includes(e.pane));
  assert.deepEqual(
    visited,
    [],
    `expected focus trace never to visit ${forbiddenPanes.join("/")}, got ${JSON.stringify(visited)}`,
  );
}

test("default view renders with empty props and overlay remains visible without its layout panel", async (t) => {
  const harness = createHarness({ commandsBySession: { "ses-1": [] } });
  t.after(() => harness.cleanup());
  await harness.start();
  const state = harness.state;
  assert.ok(state.sidebarTree);
  state.panel.hidden = true;
  assert.equal(state.sidebarView.panelShown(), false);
  state.sidebarView.overlay = "dialog";
  assert.equal(state.sidebarView.panelShown(), true);
});

test("1. new detail pane from left agent with empty sibling histories retains context, detail, and full app focus", async (t) => {
  const harness = createHarness({
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo from-pane-1", "pane-1 output line")],
      "ses-2": [],
      "ses-3": [],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  assert.equal(harness.state.sidebarView.ctx.preferredTerminal, "term-1");

  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s = harness.state;
  assert.ok(s.detailView, "detail pane should mount");
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /pane-1 output line/);
});

test("2. new detail pane from left agent with distinct sibling commands does not jump to sibling commands", async (t) => {
  const harness = createHarness({
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 distinct output")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 distinct output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 distinct output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s = harness.state;
  assert.ok(s.detailView, "detail pane should mount");
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /pane-1 distinct output/);
});

test("3. existing right-edge detail pane retains context and attains full app focus without visiting agent panes", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "right",
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 existing detail")],
      "ses-2": [],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 existing detail")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s = harness.state;
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 1, "single click must issue only one pane.go");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /pane-1 existing detail/);
});

test("4. detail pane not at the right edge probes at most once, restores origin, caches fallback, and avoids repeat visits", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "between-1-2",
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 middle detail")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s1 = harness.state;
  assertNoAgentPaneGo(s1);
  assertNeverVisited(s1, ["pane-3"]);
  const pane2VisitsAfterFirstClick = s1.focusTrace.filter((e) => e.pane === "pane-2").length;
  assert.equal(
    pane2VisitsAfterFirstClick,
    1,
    `expected at most 1 probe visit to pane-2 on first click, got ${pane2VisitsAfterFirstClick}: ${JSON.stringify(s1.focusTrace)}`,
  );
  assert.equal(s1.runLog.filter((c) => c.name === "pane.go").length, 1, "first click must issue only 1 pane.go");
  assert.equal(s1.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s1.sidebarView.lastAgentByTab["tab-1"], "term-1");
  assert.equal(s1.detailView.view?.id, "cmd-1a");
  assert.match(s1.detailText, /pane-1 middle detail/);
  assert.equal(s1.focused.pane, "pane-1", "origin pane-1 should be restored when detail is not at right edge");
  assert.equal(s1.sidebarView.viaApp, false);

  // Subsequent click with same non-right-edge detail pane uses cached provisionalFocus() with 0 visits to pane-2.
  const goCountBeforeSecond = s1.runLog.filter((c) => c.name === "pane.go").length;
  await harness.clickCommand("cmd-1a", { settleMs: 80 });
  const s2 = harness.state;
  assert.equal(s2.runLog.filter((c) => c.name === "pane.go").length, goCountBeforeSecond);
  assert.equal(s2.focusTrace.filter((e) => e.pane === "pane-2").length, pane2VisitsAfterFirstClick);
  assert.equal(s2.focused.pane, "pane-1");
});

test("5. non-row click with no detail pane uses provisional handle focus without pane.go or context change", async (t) => {
  const harness = createHarness({
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 bg")],
      "ses-2": [],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 bg")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickSidebarBackground({ settleMs: 80 });
  await harness.settle(80);

  const s = harness.state;
  assert.deepEqual(s.runLog.filter((c) => c.name === "pane.go"), []);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.sidebarHandleFocused, true);
  assert.equal(s.focused.pane, "pane-1");
  assert.equal(s.sidebarView.viaApp, false);
});

test("6a. repeated clicks while sidebar already has app focus issue zero pane.go calls", async (t) => {
  const harness = createHarness({
    commandsBySession: {
      "ses-1": [
        makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo first", "first output", 1000),
        makeCmd("cmd-1b", 2, "ses-1", "term-1", "echo second", "second output", 2000),
      ],
      "ses-2": [],
      "ses-3": [],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  assertFullAppFocus(harness.state);

  const paneGoBefore = harness.state.runLog.filter((c) => c.name === "pane.go").length;
  await harness.clickCommand("cmd-1b", { settleMs: 80 });
  await harness.clickCommand("cmd-1a", { settleMs: 80 });
  await harness.settle(80);

  const s = harness.state;
  const paneGoAfter = s.runLog.filter((c) => c.name === "pane.go").length;
  assert.equal(paneGoAfter, paneGoBefore, "repeated clicks must not issue additional pane.go calls");
  assertFullAppFocus(s);
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /first output/);
});

test("6b. rapid double click cancels stale focus attempts and settles on latest clicked row", async (t) => {
  const harness = createHarness({
    splitDelayMs: 20,
    commandsBySession: {
      "ses-1": [
        makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo first", "first rapid output", 1000),
        makeCmd("cmd-1b", 2, "ses-1", "term-1", "echo second", "second rapid output", 2000),
      ],
      "ses-2": [],
      "ses-3": [],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 5 });
  await harness.clickCommand("cmd-1b", { settleMs: 120 });
  await harness.settle(80);

  const s = harness.state;
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 1);
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1b");
  assert.match(s.detailText, /second rapid output/);
});

test("7. All scope keeps non-latest clicked command selected without jumping to latest", async (t) => {
  const harness = createHarness({
    commandsBySession: {
      "ses-1": [
        makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo old-p1", "old pane-1 output", 1000),
        makeCmd("cmd-1b", 2, "ses-1", "term-1", "echo new-p1", "new pane-1 output", 2000),
      ],
      "ses-2": [],
      "ses-3": [makeCmd("cmd-3a", 3, "ses-3", "term-3", "echo newest-p3", "newest pane-3 output", 3000)],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.cycleScope({ settleMs: 60 });
  assert.equal(harness.state.sidebarView.ctx.scope, "tab");

  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s = harness.state;
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.sidebarView.ctx.scope, "tab");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /old pane-1 output/);
});

test("7b. an agent title update and new command do not replace the command being read", async (t) => {
  const commandsBySession = {
    "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo selected", "selected output", 1000)],
    "ses-2": [],
    "ses-3": [],
  };
  const harness = createHarness({ commandsBySession });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  assert.equal(harness.state.detailView?.view?.id, "cmd-1a");

  commandsBySession["ses-1"].push(
    makeCmd("cmd-1b", 2, "ses-1", "term-1", "echo newly arrived", "new output", 2000),
  );
  harness.state.panes.find((pane) => pane.terminal === "term-1").title = "Agent 1 — running";
  await harness.settle(120);

  const s = harness.state;
  assert.equal(s.sidebarView.cmdList.shownCommand()?.cmd?.id, "cmd-1a");
  assert.equal(s.detailView?.view?.id, "cmd-1a");
  assert.match(s.detailText, /selected output/);
});

test("8a. deliberate user switch to pane-2 after click settles updates context immediately", async (t) => {
  const harness = createHarness({
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  assertFullAppFocus(harness.state);

  await harness.focusPane("pane-2", { settleMs: 80 });
  await harness.settle(80);

  const s = harness.state;
  assert.equal(s.focused.pane, "pane-2");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-2");
  assert.equal(s.sidebarView.lastAgentByTab["tab-1"], "term-2");
  assert.equal(s.sidebarView.showsFocus(), false);
  assert.equal(s.detailView.view?.id, "cmd-2a");
  assert.match(s.detailText, /pane-2 output/);
});

test("8b. stale focus event arriving after deliberate user switch to pane-2 is rejected", async (t) => {
  let switchedAfterDetailFocus = false;
  const harness = createHarness({
    splitDelayMs: 15,
    maxSleepMs: 15,
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
    onCommand: (entry, api) => {
      if (!switchedAfterDetailFocus && entry.name === "pane.focus" && entry.args?.pane === "pane-detail") {
        switchedAfterDetailFocus = true;
        queueMicrotask(() => api.focusPane("pane-2", { settleMs: 0 }));
      }
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 160 });
  await harness.settle(120);

  const s = harness.state;
  assert.equal(switchedAfterDetailFocus, true);
  assert.equal(s.focused.pane, "pane-2", "stale focus must not override deliberate user switch to pane-2");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-2");
  assert.equal(s.sidebarView.lastAgentByTab["tab-1"], "term-2");
  assert.equal(s.sidebarView.showsFocus(), false);
  assert.equal(s.detailView.view?.id, "cmd-2a");
  assert.match(s.detailText, /pane-2 output/);
});

test("8c. deliberate user switch to pane-2 while detail pane split is in-flight is not stolen", async (t) => {
  let switchedDuringSplit = false;
  const harness = createHarness({
    splitDelayMs: 30,
    maxSleepMs: 10,
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
    onCommand: (entry, api) => {
      if (!switchedDuringSplit && entry.name === "pane.split" && entry.args?.mod === "herdr-plus-commands") {
        switchedDuringSplit = true;
        setTimeout(() => api.focusPane("pane-2", { settleMs: 0 }), 10);
      }
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 160 });
  await harness.settle(120);

  const s = harness.state;
  assert.equal(switchedDuringSplit, true);
  assert.equal(s.focused.pane, "pane-2", "deliberate user switch during split must remain on pane-2");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-2");
  assert.equal(s.sidebarView.lastAgentByTab["tab-1"], "term-2");
  assert.equal(s.sidebarView.showsFocus(), false);
  assert.equal(s.detailView.view?.id, "cmd-2a");
  assert.match(s.detailText, /pane-2 output/);
});

test("9. keyboard pane.go right from rightmost agent focuses sidebar and j/k move selection without terminal leaks", async (t) => {
  const harness = createHarness({
    initialFocusedPane: "pane-3",
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
      "ses-2": [],
      "ses-3": [
        makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3a", "pane-3 first output", 1000),
        makeCmd("cmd-3b", 2, "ses-3", "term-3", "echo p3b", "pane-3 second output", 2000),
      ],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  assert.equal(harness.state.sidebarView.ctx.preferredTerminal, "term-3");

  await harness.keyboardPaneGoRight({ settleMs: 80 });
  assertFullAppFocus(harness.state);
  assert.equal(harness.state.sidebarView.cmdList.shownCommand()?.cmd?.id, "cmd-3b");

  await harness.sendSidebarKey("k", { settleMs: 80 });
  assert.equal(harness.state.sidebarView.cmdList.shownCommand()?.cmd?.id, "cmd-3a");
  assert.equal(harness.state.detailView?.view?.id, "cmd-3a");
  assert.match(harness.state.detailText, /pane-3 first output/);

  await harness.sendSidebarKey("j", { settleMs: 80 });
  assert.equal(harness.state.sidebarView.cmdList.shownCommand()?.cmd?.id, "cmd-3b");
  assert.equal(harness.state.detailView?.view?.id, "cmd-3b");
  assert.match(harness.state.detailText, /pane-3 second output/);

  assert.deepEqual(harness.state.terminalWrites, []);
});

test("10. async run(): new and existing right-edge detail panes attain full app focus without spurious retries", async (t) => {
  for (const preexistingDetailAt of [null, "right"]) {
    const harness = createHarness({
      preexistingDetailAt,
      runDelayMs: 6,
      maxSleepMs: 12,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo async", `async detail (${preexistingDetailAt ?? "new"})`)],
        "ses-2": [],
        "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.clickCommand("cmd-1a", { settleMs: 140 });
    await harness.settle(100);

    const s = harness.state;
    assertFullAppFocus(s);
    assertNoAgentPaneGo(s);
    assertNeverVisited(s, ["pane-2", "pane-3"]);
    assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 1);
    assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
    assert.equal(s.detailView.view?.id, "cmd-1a");
    assert.match(s.detailText, new RegExp(`async detail \\(${preexistingDetailAt ?? "new"}\\)`));
  }
});

test("11. async run(): non-right-edge detail pane restores origin pane-1, guards transient context, and caches fallback", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "between-1-2",
    runDelayMs: 6,
    maxSleepMs: 12,
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "async middle detail")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 150 });
  await harness.settle(100);

  const s1 = harness.state;
  assertNoAgentPaneGo(s1);
  assertNeverVisited(s1, ["pane-3"]);
  assert.equal(s1.focusTrace.filter((e) => e.pane === "pane-2" && e.kind !== "handle.focus").length, 1);
  assert.equal(s1.runLog.filter((c) => c.name === "pane.go").length, 1);
  assert.equal(s1.focused.pane, "pane-1");
  assert.equal(s1.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s1.sidebarView.lastAgentByTab["tab-1"], "term-1");
  assert.equal(s1.detailView.view?.id, "cmd-1a");
  assert.match(s1.detailText, /async middle detail/);

  await harness.clickCommand("cmd-1a", { settleMs: 80 });
  const s2 = harness.state;
  assert.equal(s2.runLog.filter((c) => c.name === "pane.go").length, 1);
  assert.equal(s2.focusTrace.filter((e) => e.pane === "pane-2" && e.kind !== "handle.focus").length, 1);
});

test("12. sidebar keeping last focused().pane still takes app focus on keyboard and click, and clears on pane switch", async (t) => {
  // 12a. Keyboard pane.go from pane-3 while host keeps focused().pane === "pane-3"
  {
    const harness = createHarness({
      initialFocusedPane: "pane-3",
      sidebarKeepsPane: true,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
        "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
        "ses-3": [
          makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3a", "pane-3 first", 1000),
          makeCmd("cmd-3b", 2, "ses-3", "term-3", "echo p3b", "pane-3 second", 2000),
        ],
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.keyboardPaneGoRight({ settleMs: 80 });
    assertFullAppFocus(harness.state, { expectNullPane: false });
    assert.equal(harness.state.focused.pane, "pane-3");

    await harness.sendSidebarKey("k", { settleMs: 80 });
    assert.equal(harness.state.detailView?.view?.id, "cmd-3a");
    assert.match(harness.state.detailText, /pane-3 first/);

    await harness.focusPane("pane-2", { settleMs: 80 });
    assert.equal(harness.state.sidebarView.showsFocus(), false);
    assert.equal(harness.state.sidebarView.ctx.preferredTerminal, "term-2");
  }

  // 12b. Row click from pane-1 with right-edge detail pane while host keeps focused().pane === "pane-detail"
  {
    const harness = createHarness({
      sidebarKeepsPane: true,
      runDelayMs: 4,
      maxSleepMs: 12,
      commandsBySession: {
        "ses-1": [
          makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo first", "kept-pane output 1", 1000),
          makeCmd("cmd-1b", 2, "ses-1", "term-1", "echo second", "kept-pane output 2", 2000),
        ],
        "ses-2": [],
        "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.clickCommand("cmd-1a", { settleMs: 150 });
    await harness.settle(100);

    const s1 = harness.state;
    assertFullAppFocus(s1, { expectNullPane: false });
    assertNoAgentPaneGo(s1);
    assertNeverVisited(s1, ["pane-2", "pane-3"]);
    assert.equal(s1.runLog.filter((c) => c.name === "pane.go").length, 1);
    assert.equal(s1.sidebarView.ctx.preferredTerminal, "term-1");
    assert.equal(s1.detailView.view?.id, "cmd-1a");

    // Repeated click while already app-focused issues 0 pane.go calls.
    await harness.clickCommand("cmd-1b", { settleMs: 80 });
    assert.equal(harness.state.runLog.filter((c) => c.name === "pane.go").length, 1);
    assertFullAppFocus(harness.state, { expectNullPane: false });
    assert.equal(harness.state.detailView.view?.id, "cmd-1b");
  }
});

test("13. deliberate user switches during delayed transit and retry windows are never undone", async (t) => {
  // 13a. User switches to pane-2 while async pane.focus(dp) is in flight (before pane.go runs)
  {
    let switchedDuringAsyncFocus = false;
    const harness = createHarness({
      preexistingDetailAt: "right",
      runDelayMs: 12,
      maxSleepMs: 10,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
        "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
        "ses-3": [],
      },
      onCommand: (entry, api) => {
        if (!switchedDuringAsyncFocus && entry.name === "pane.focus" && entry.args?.pane === "pane-detail") {
          switchedDuringAsyncFocus = true;
          setTimeout(() => api.focusPane("pane-2", { settleMs: 0, sync: true }), 4);
        }
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.clickCommand("cmd-1a", { settleMs: 160 });
    await harness.settle(120);

    const s = harness.state;
    assert.equal(switchedDuringAsyncFocus, true);
    assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 0, "aborted before pane.go");
    assert.equal(s.focused.pane, "pane-2");
    assert.equal(s.sidebarView.ctx.preferredTerminal, "term-2");
    assert.equal(s.sidebarView.showsFocus(), false);
  }

  // 13b. User switches to pane-2 after awaitingGo window expires while FIFO-queued pane.go(right) is still in flight
  {
    let switchedDuringAsyncGo = false;
    const harness = createHarness({
      preexistingDetailAt: "right",
      runDelayMs: (name) => (name === "pane.go" ? 90 : 0),
      maxSleepMs: 45,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
        "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
        "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
      },
      onCommand: (entry, api) => {
        if (!switchedDuringAsyncGo && entry.name === "pane.go") {
          switchedDuringAsyncGo = true;
          // Fire after awaitingGo (60ms when pane.focus is fast) expires, while FIFO pane.go (90ms) is still queued.
          setTimeout(() => api.focusPane("pane-2", { settleMs: 0, sync: true }), 72);
        }
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.clickCommand("cmd-1a", { settleMs: 260 });
    await harness.settle(160);

    const s = harness.state;
    assert.equal(switchedDuringAsyncGo, true);
    assert.equal(s.focused.pane, "pane-2", "FIFO queued pane.go must not leave focus on pane-3 after deliberate switch");
    assert.equal(s.sidebarView.ctx.preferredTerminal, "term-2");
    assert.equal(s.sidebarView.lastAgentByTab["tab-1"], "term-2");
    assert.equal(s.sidebarView.showsFocus(), false);
    assert.equal(s.detailView.view?.id, "cmd-2a");
  }

  // 13d. Documented B1/V2 window: a click on a terminal during awaitingGo restores origin AND leaves NO lasting false cache
  for (const maxSleepMs of [10, 1000]) {
    let clickedInProbeWindow = false;
    const harness = createHarness({
      preexistingDetailAt: "right",
      runDelayMs: 15,
      maxSleepMs,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
        "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
        "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
      },
      onCommand: (entry, api) => {
        if (!clickedInProbeWindow && entry.name === "pane.go") {
          clickedInProbeWindow = true;
          setTimeout(() => api.focusPane("pane-2", { settleMs: 0, sync: true }), 5);
        }
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.clickCommand("cmd-1a", { settleMs: 180 });
    await harness.settle(120);

    const s1 = harness.state;
    assert.equal(clickedInProbeWindow, true);
    assert.equal(s1.focused.pane, "pane-1", `terminal landing during awaitingGo restores origin pane-1 (maxSleepMs=${maxSleepMs})`);
    assert.equal(s1.sidebarView.ctx.preferredTerminal, "term-1");
    assert.equal(s1.sidebarView.lastAgentByTab["tab-1"], "term-1");
    assert.equal(s1.detailView.view?.id, "cmd-1a");

    // V2: no lasting false cache; the very next row click must attain full app focus on the sidebar.
    await harness.clickCommand("cmd-1a", { settleMs: 180 });
    await harness.settle(120);
    const s2 = harness.state;
    assertFullAppFocus(s2);
    assert.equal(s2.sidebarView.ctx.preferredTerminal, "term-1");
    assert.equal(s2.detailView.view?.id, "cmd-1a");
  }

  // 13c. User switches to pane-2 during retry sleep after first pane.go was dropped
  {
    let switchedDuringRetrySleep = false;
    const harness = createHarness({
      preexistingDetailAt: "right",
      runDelayMs: 5,
      maxSleepMs: 45,
      dropPaneGoPredicate: (_entry, attempt) => attempt === 1,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
        "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
        "ses-3": [],
      },
      onCommand: (entry, api) => {
        if (!switchedDuringRetrySleep && entry.name === "pane.go") {
          switchedDuringRetrySleep = true;
          // Fire after awaitingGo (~60ms) expires, while in 150ms (45ms capped) retry sleep.
          setTimeout(() => api.focusPane("pane-2", { settleMs: 0, sync: true }), 90);
        }
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    await harness.clickCommand("cmd-1a", { settleMs: 180 });
    await harness.settle(120);

    const s = harness.state;
    assert.equal(switchedDuringRetrySleep, true);
    assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 1, "retry must cancel instead of firing second pane.go");
    assert.equal(s.focused.pane, "pane-2");
    assert.equal(s.sidebarView.ctx.preferredTerminal, "term-2");
    assert.equal(s.sidebarView.showsFocus(), false);
  }
});

test("14. split auto-focusing detail pane and delayed mouse-up click still hand off once to sidebar", async (t) => {
  const harness = createHarness({
    splitFocusesNewPane: true,
    runDelayMs: 4,
    maxSleepMs: 10,
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo split-focus", "split focus output")],
      "ses-2": [],
      "ses-3": [],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { clickGapMs: 25, settleMs: 160 });
  await harness.settle(100);

  const s = harness.state;
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 1);
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /split focus output/);
});

test("15. synchronous run() exception during focus does not drop row selection or detail update", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "right",
    throwOnRun: (name, args) => (name === "pane.focus" && args?.pane === "pane-detail" ? new Error("stale pane") : null),
    commandsBySession: {
      "ses-1": [
        makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo first", "first output", 1000),
        makeCmd("cmd-1b", 2, "ses-1", "term-1", "echo second", "second output", 2000),
      ],
      "ses-2": [],
      "ses-3": [],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 80 });

  const s = harness.state;
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.sidebarView.cmdList.shownCommand()?.cmd?.id, "cmd-1a");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /first output/);
  assert.equal(s.sidebarHandleFocused, true);
});

test("16. late retry succeeds under delayed focus when first pane.go is dropped by host", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "right",
    runDelayMs: 5,
    maxSleepMs: 12,
    dropPaneGoPredicate: (_entry, attempt) => attempt === 1,
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo retry", "retry success output")],
      "ses-2": [],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 180 });
  await harness.settle(120);

  const s = harness.state;
  assertFullAppFocus(s);
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-2", "pane-3"]);
  assert.equal(s.runLog.filter((c) => c.name === "pane.go").length, 2, "expected 1 dropped + 1 successful retry");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /retry success output/);
});

test("17. non-right-edge detail pane with creation-order panes() list restores origin at 0/5/70/90ms real-sleep latencies", async (t) => {
  for (const [runDelayMs, maxSleepMs] of [[0, 12], [5, 12], [70, 1000], [90, 1000]]) {
    const harness = createHarness({
      preexistingDetailAt: "last-in-list", // panes() lists detail last, while screenOrder places it between pane-1 and pane-2
      screenOrder: ["pane-1", "pane-detail", "pane-2", "pane-3"],
      runDelayMs,
      maxSleepMs,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", `creation-order origin (${runDelayMs})`)],
        "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
        "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    const waitMs = runDelayMs >= 50 ? 450 : 150;
    await harness.clickCommand("cmd-1a", { settleMs: waitMs });
    await harness.settle(runDelayMs >= 50 ? 250 : 100);

    const s1 = harness.state;
    assertNoAgentPaneGo(s1);
    assertNeverVisited(s1, ["pane-3"]);
    assert.equal(s1.focusTrace.filter((e) => e.pane === "pane-2" && e.kind !== "handle.focus").length, 1);
    assert.equal(s1.runLog.filter((c) => c.name === "pane.go").length, 1);
    assert.equal(s1.focused.pane, "pane-1");
    assert.equal(s1.sidebarView.ctx.preferredTerminal, "term-1");
    assert.equal(s1.sidebarView.lastAgentByTab["tab-1"], "term-1");
    assert.equal(s1.detailView.view?.id, "cmd-1a");
    assert.match(s1.detailText, new RegExp(`creation-order origin \\(${runDelayMs}\\)`));

    await harness.clickCommand("cmd-1a", { settleMs: 80 });
    const s2 = harness.state;
    assert.equal(s2.runLog.filter((c) => c.name === "pane.go").length, 1);
    assert.equal(s2.focusTrace.filter((e) => e.pane === "pane-2" && e.kind !== "handle.focus").length, 1);
  }
});

test("18. nested 2D layout row[col[pane-1, pane-detail], col[pane-2, pane-3]] restores origin when pane.go lands on pane-3", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "between-1-2", // panes() has [pane-1, pane-detail, pane-2, pane-3], but screenGrid puts pane-3 right of pane-detail
    screenGrid: [
      ["pane-1", "pane-2"],
      ["pane-detail", "pane-3"],
    ],
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "nested layout origin")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s1 = harness.state;
  assertNoAgentPaneGo(s1);
  assertNeverVisited(s1, ["pane-2"]);
  assert.equal(s1.focusTrace.filter((e) => e.pane === "pane-3" && e.kind !== "handle.focus").length, 1);
  assert.equal(s1.runLog.filter((c) => c.name === "pane.go").length, 1);
  assert.equal(s1.focused.pane, "pane-1");
  assert.equal(s1.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s1.sidebarView.lastAgentByTab["tab-1"], "term-1");
  assert.equal(s1.detailView.view?.id, "cmd-1a");
  assert.match(s1.detailText, /nested layout origin/);

  await harness.clickCommand("cmd-1a", { settleMs: 80 });
  const s2 = harness.state;
  assert.equal(s2.runLog.filter((c) => c.name === "pane.go").length, 1);
  assert.equal(s2.focusTrace.filter((e) => e.pane === "pane-3" && e.kind !== "handle.focus").length, 1);
});

test("19. layout terminal block origin (pane: null, terminal: term-1) is restored when detail is not at right edge", async (t) => {
  const harness = createHarness({
    preexistingDetailAt: "last-in-list",
    screenOrder: ["pane-1", "pane-detail", "pane-2", "pane-3"],
    initialFocusedState: {
      space: "space-1",
      tab: "tab-1",
      pane: null,
      terminal: "term-1",
      shown: null,
      agent: null,
      cwd: "/repo",
    },
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo block", "layout block detail")],
      "ses-2": [makeCmd("cmd-2a", 1, "ses-2", "term-2", "echo p2", "pane-2 output")],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 120 });
  await harness.settle(80);

  const s = harness.state;
  assertNoAgentPaneGo(s);
  assertNeverVisited(s, ["pane-3"]);
  assert.equal(s.focused.pane, null);
  assert.equal(s.focused.terminal, "term-1");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-1");
  assert.equal(s.detailView.view?.id, "cmd-1a");
  assert.match(s.detailText, /layout block detail/);
});

test("20. FIFO async queue: switching to rightmost pane-3 while pane.go is in flight rejects stale sidebar focus and restores pane-3", async (t) => {
  let switchedDuringGo = false;
  const harness = createHarness({
    preexistingDetailAt: "right",
    runDelayMs: (name) => (name === "pane.go" ? 90 : 0),
    maxSleepMs: 45,
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1a", 1, "ses-1", "term-1", "echo p1", "pane-1 output")],
      "ses-2": [],
      "ses-3": [makeCmd("cmd-3a", 1, "ses-3", "term-3", "echo p3", "pane-3 output")],
    },
    onCommand: (entry, api) => {
      if (!switchedDuringGo && entry.name === "pane.go") {
        switchedDuringGo = true;
        setTimeout(() => api.focusPane("pane-3", { settleMs: 0, sync: true }), 72);
      }
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1a", { settleMs: 260 });
  await harness.settle(160);

  const s = harness.state;
  assert.equal(switchedDuringGo, true);
  assert.equal(s.focused.pane, "pane-3");
  assert.equal(s.sidebarView.ctx.preferredTerminal, "term-3");
  assert.equal(s.sidebarView.lastAgentByTab["tab-1"], "term-3");
  assert.equal(s.sidebarView.showsFocus(), false);
  assert.equal(s.detailView.view?.id, "cmd-3a");
  assert.match(s.detailText, /pane-3 output/);
});

test("21. details open beside the whole terminal area in both three-pane arrangements", async (t) => {
  for (const [screenGrid, initialFocusedPane] of [
    [[["pane-1", "pane-1"], ["pane-2", "pane-3"]], "pane-2"],
    [[["pane-1", "pane-2"], ["pane-1", "pane-3"]], "pane-1"],
  ]) {
    const harness = createHarness({
      fullHeightDetails: true,
      initialFocusedPane,
      screenGrid,
      commandsBySession: {
        "ses-1": [makeCmd("cmd-1", 1, "ses-1", "term-1", "echo left", "first agent output")],
        "ses-2": [makeCmd("cmd-2", 1, "ses-2", "term-2", "echo bottom", "second agent output")],
        "ses-3": [],
      },
    });
    t.after(() => harness.cleanup());

    await harness.start();
    const initialPanes = harness.state.panes;
    const { workBody, detailBlock, panel } = harness.state;
    assert.equal(workBody.type, "row");
    const detailIndex = workBody.children.indexOf(detailBlock);
    assert.ok(workBody.children.slice(0, detailIndex).some((node) => node.content?.tab === "active"));
    assert.equal(workBody.children[detailIndex + 1], panel);
    assert.equal(detailBlock.hidden, true);

    const commandId = initialFocusedPane === "pane-1" ? "cmd-1" : "cmd-2";
    await harness.clickCommand(commandId);

    const state = harness.state;
    assert.equal(detailBlock.hidden, false);
    assert.equal(state.detailView.view.id, commandId);
    assert.equal(state.detailTree.props.id, "session-commands-detail");
    assert.ok("size_full" in state.detailTree.props);
    assert.match(state.detailText, /agent output/);
    assert.deepEqual(state.panes, initialPanes);
    assert.equal(state.focused.pane, initialFocusedPane);
    assert.equal(state.sidebarHandleFocused, true);
    assert.equal(state.runLog.some((entry) => entry.name.startsWith("pane.")), false);
  }
});

test("22. the full-height panel replaces old detail splits and closes with Escape or when leaving Commands", async (t) => {
  const harness = createHarness({
    fullHeightDetails: true,
    preexistingDetailAt: "right",
    commandsBySession: {
      "ses-1": [makeCmd("cmd-1", 1, "ses-1", "term-1", "echo details", "command output")],
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  await harness.clickCommand("cmd-1");
  const { detailBlock, detailView } = harness.state;
  assert.equal(harness.state.panes.some((pane) => pane.mod === "herdr-plus-commands"), false);
  assert.equal(detailView.handleDetailKey({ key: "escape" }, detailView._cx), true);
  assert.equal(detailBlock.hidden, true);

  await harness.clickCommand("cmd-1");
  await harness.selectPanel("files");
  assert.equal(detailBlock.hidden, true);
  await harness.selectPanel("session-commands");
  assert.equal(detailBlock.hidden, true);

  await harness.clickCommand("cmd-1");
  await harness.switchTab("tab-2");
  assert.equal(detailBlock.hidden, true);
  assert.equal(harness.state.detailTree, null);
});

test("Antigravity (agy) terminals become candidates with provider, pid and conversation id", async (t) => {
  const harness = createHarness({
    commandsBySession: { "ses-1": [], "ses-2": [], "ses-3": [] },
    paneOverrides: { "pane-1": { program: { key: "agy" } }, "pane-2": { program: { key: "other" } } },
    terminalOverrides: {
      "term-1": { argv: ["agy", "--conversation=conv-1"], foreground: { pid: 4242, argv: ["/opt/antigravity"] }, status: { app: "antigravity" } },
      "term-2": { argv: ["zsh"], foreground: { pid: 4343, argv: ["/opt/homebrew/bin/agy", "-r", "conv-2"] } },
    },
  });
  t.after(() => harness.cleanup());

  await harness.start();
  const calls = harness.state.extractorCalls;
  assert.ok(calls.length > 0, "extractor should be called");
  const byTerm = Object.fromEntries(calls[0].candidates.map((c) => [c.terminal, c]));
  assert.equal(byTerm["term-1"].provider, "antigravity");
  assert.equal(byTerm["term-1"].pid, 4242);
  assert.equal(byTerm["term-1"].sessionId, "conv-1");
  assert.equal(byTerm["term-2"].provider, "antigravity");
  assert.equal(byTerm["term-2"].pid, 4343);
  assert.equal(byTerm["term-2"].sessionId, "conv-2");
  assert.equal(byTerm["term-3"].provider, "opencode");
  assert.equal(byTerm["term-3"].sessionId, "ses-3");
  assert.equal(byTerm["term-3"].pid, null);
});
