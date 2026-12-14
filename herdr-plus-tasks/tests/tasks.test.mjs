// Run with: node --experimental-vm-modules --test mods/herdr-plus-tasks/tasks.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SourceTextModule, SyntheticModule } from "node:vm";
import { test } from "node:test";

const source = readFileSync(new URL("../mods/herdr-plus-tasks/main.js", import.meta.url), "utf8");

function makeMockElement(kind) {
  const el = { kind, idValue: null, props: {}, handlers: {}, _children: [] };
  const proxy = new Proxy(el, {
    get(target, prop) {
      if (prop === "id") return (v) => { target.idValue = v; return proxy; };
      if (prop === "child") return (c) => { if (c !== undefined && c !== null && c !== false) target._children.push(c); return proxy; };
      if (prop === "children") return (arr) => { for (const c of arr ?? []) if (c !== undefined && c !== null && c !== false) target._children.push(c); return proxy; };
      if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (prop === "tooltip") return (text) => { target.props.tooltip = text; return proxy; };
      if (prop in target) return target[prop];
      return (...args) => {
        target.props[String(prop)] = args.length <= 1 ? args[0] : args;
        return proxy;
      };
    },
  });
  return proxy;
}

function findById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.idValue === id) return node;
  for (const child of node._children ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function collectText(node, out = []) {
  if (typeof node === "string") { out.push(node); return out; }
  if (!node || typeof node !== "object") return out;
  if (node.kind === "svg" && typeof node.props?.src === "string") out.push(`[svg:${node.props.src}]`);
  for (const child of node._children ?? []) collectText(child, out);
  return out;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// Mirrors herdr-plus.json: the panel holds a stack whose block id ("agent-tasks") differs from the mod id.
const panelLayout = ({ hidden = false, active = "agent-tasks" } = {}) => ({
  id: "root",
  children: [{
    id: "panel", hidden, children: [{
      id: "panel-body", type: "stack", active, children: [
        { id: "files", type: "block", content: { mod: "herdr-plus-files" } },
        { id: "agent-tasks", type: "block", content: { mod: "herdr-plus-tasks" } },
      ],
    }],
  }],
});

async function loadTasksHarness(options = {}) {
  const state = {
    checking: options.checking ?? false,
    window: options.window ?? { visible: true },
    layout: options.layout ?? panelLayout(),
    focused: options.focused ?? { tab: "tb1", space: "sp1", terminal: "t1", agent: null },
    agents: options.agents ?? [{ address: "t1", tab: "tb1", space: "sp1", app: "opencode", title: "Session 1", program: { key: "opencode", name: "OpenCode", agent: true } }],
    terminals: options.terminals ?? [{ address: "t1", app: "opencode", title: "Session 1", cwd: "/repo", program: { key: "opencode", name: "OpenCode", agent: true } }],
    spaces: options.spaces ?? [{ id: "sp1", machine: null }],
  };

  const hcCalls = [];
  const execCalls = [];
  const readCalls = [];
  const timers = [];
  const spawned = [];
  let notifyCount = 0;

  const gpuiKit = new SyntheticModule(["View", "div", "svg"], function () {
    this.setExport("View", class View {});
    this.setExport("div", () => makeMockElement("div"));
    this.setExport("svg", (src) => {
      const el = makeMockElement("svg");
      el.props.src = src;
      return el;
    });
  });

  const gpuiBase = new SyntheticModule(["h_flex", "v_flex"], function () {
    this.setExport("h_flex", () => makeMockElement("h_flex"));
    this.setExport("v_flex", () => makeMockElement("v_flex"));
  });

  const herdrExports = {
    agents: () => state.agents,
    appHome: () => "/mock/herdr-app",
    checking: () => state.checking,
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts });
      if (options.execHandler) return options.execHandler(cmd, args, opts);
      return { code: 0, stdout: JSON.stringify({ ok: true, tasks: [], session: { id: "s1", title: "S1" }, configState: "enabled" }), stderr: "" };
    },
    focused: () => state.focused,
    hc: async (args) => {
      hcCalls.push(args);
      if (options.hcHandler) return options.hcHandler(args);
      return { code: 0, stdout: JSON.stringify({ foreground: { pid: 101, argv: ["opencode"], cwd: "/repo" }, records: {} }), stderr: "" };
    },
    layout: () => state.layout,
    props: () => options.props ?? {},
    readTextFile: async (path) => {
      readCalls.push(path);
      return `# ${path}`;
    },
    spaces: () => state.spaces,
    terminals: () => state.terminals,
    theme: () => ({
      chrome: "#111", border: "#222", raised: "#333", surface: "#181818",
      foreground: "#fff", muted: "#aaa", dim: "#777", accent: "#abc", working: "#0f0", blocked: "#f00", done: "#0ff",
    }),
    window: () => state.window,
  };

  const herdrMod = new SyntheticModule(Object.keys(herdrExports), function () {
    for (const [k, v] of Object.entries(herdrExports)) this.setExport(k, v);
  });

  const mod = new SourceTextModule(source);
  await mod.link((specifier) => {
    if (specifier === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-tasks/_kit/ui-tokens.js", import.meta.url), "utf8"));
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "herdr") return herdrMod;
    throw new Error(`Unexpected import: ${specifier}`);
  });
  await mod.evaluate();

  const AgentTasks = mod.namespace.default;
  const view = new AgentTasks();
  const cx = {
    notify() { notifyCount++; },
    timer: { every(ms, fn) { timers.push({ ms, fn }); } },
    spawn(fn) {
      const p = Promise.resolve().then(() => fn(cx));
      spawned.push(p);
      return p;
    },
  };
  view.init({}, cx);

  return {
    view, cx, state, hcCalls, execCalls, readCalls, timers,
    module: mod.namespace,
    getNotifyCount: () => notifyCount,
    async drain() {
      for (let i = 0; i < spawned.length; i++) await spawned[i];
    },
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

test("renders with empty props and refreshes a standalone overlay", async () => {
  const empty = await loadTasksHarness({ checking: true, props: {}, layout: { id: "root" } });
  assert.ok(empty.view.render(empty.cx));
  const overlay = await loadTasksHarness({ props: { overlay: "dialog" }, layout: { id: "root" } });
  assert.ok(overlay.view.render(overlay.cx));
  assert.equal(overlay.view.shown(), true);
  await overlay.drain();
  assert.ok(overlay.hcCalls.length > 0);
});

test("target resolution isolates focused unsupported agent and only falls back to sole supported live agent", async () => {
  const h = await loadTasksHarness({ checking: true });

  // Focused unsupported agent (codex) must NOT fall back to a copilot agent in the same tab
  h.state.agents = [
    { address: "t1", tab: "tb1", space: "sp1", app: "codex", title: "Codex", program: { key: "codex", name: "Codex", agent: true } },
    { address: "t2", tab: "tb1", space: "sp1", app: "copilot", title: "Copilot", program: { key: "copilot", name: "Copilot", agent: true } },
  ];
  h.state.terminals = [
    { address: "t1", app: "codex", title: "Codex", program: { key: "codex", name: "Codex", agent: true } },
    { address: "t2", app: "copilot", title: "Copilot", program: { key: "copilot", name: "Copilot", agent: true } },
  ];
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t1", agent: null };
  assert.equal(h.view.target().provider, null);
  assert.ok(collectText(h.view.render(h.cx)).join(" ").includes("supports OpenCode, Claude Code, and GitHub Copilot"));

  // Plain shell focused -> falls back to sole supported live agent t2
  h.state.terminals.push({ address: "t3", app: null, title: "zsh", program: { key: "shell", name: "zsh", shell: true, agent: false } });
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t3", agent: null };
  assert.equal(h.view.target().address, "t2");
  assert.equal(h.view.target().provider, "copilot");

  // Multiple supported agents in tab with shell focused -> refuses to pick arbitrarily
  h.state.agents[0] = { address: "t1", tab: "tb1", space: "sp1", app: "claude-code", title: "Claude", program: { key: "claude", name: "Claude", agent: true } };
  h.state.terminals[0] = { address: "t1", app: "claude-code", title: "Claude", program: { key: "claude", name: "Claude", agent: true } };
  assert.equal(h.view.target(), null);
  assert.ok(collectText(h.view.render(h.cx)).join(" ").includes("Focus an agent"));
});

test("checking() and hidden panel/window suppress all I/O", async () => {
  const checked = await loadTasksHarness({ checking: true });
  checked.view.render(checked.cx);
  await checked.drain();
  assert.equal(checked.hcCalls.length, 0);
  assert.equal(checked.execCalls.length, 0);

  const hiddenPanel = await loadTasksHarness({
    checking: false,
    layout: panelLayout({ hidden: true }),
  });
  hiddenPanel.view.render(hiddenPanel.cx);
  await hiddenPanel.drain();
  assert.equal(hiddenPanel.hcCalls.length, 0);

  const inactiveTab = await loadTasksHarness({
    checking: false,
    layout: panelLayout({ active: "files" }),
  });
  inactiveTab.timers[0].fn(inactiveTab.cx);
  await inactiveTab.drain();
  assert.equal(inactiveTab.hcCalls.length, 0);
});

test("the panel counts as shown when its block id differs from the mod id", async () => {
  const shown = await loadTasksHarness();
  assert.equal(shown.view.shown(), true);
  shown.view.render(shown.cx);
  await shown.drain();
  assert.ok(shown.hcCalls.length > 0, "a shown panel must refresh");
  assert.equal((await loadTasksHarness({ layout: panelLayout({ active: "files" }) })).view.shown(), false);
  assert.equal((await loadTasksHarness({ layout: panelLayout({ hidden: true }) })).view.shown(), false);
  assert.equal((await loadTasksHarness({ layout: { id: "root", children: [] } })).view.shown(), false);
});

test("async stale response from earlier terminal never leaks after focus changes", async () => {
  const gate1 = deferred();
  const gate2 = deferred();
  let call = 0;

  const h = await loadTasksHarness({
    checking: false,
    execHandler: async () => {
      call++;
      if (call === 1) return gate1.promise;
      return gate2.promise;
    },
  });

  // First terminal t1 starts loading
  await h.flush();
  assert.equal(h.execCalls.length, 1);

  // Focus switches to t2 before t1 finishes
  h.state.agents = [{ address: "t2", tab: "tb1", space: "sp1", app: "copilot", title: "Session 2", program: { key: "copilot", name: "Copilot", agent: true } }];
  h.state.terminals = [{ address: "t2", app: "copilot", title: "Session 2", cwd: "/repo2", program: { key: "copilot", name: "Copilot", agent: true } }];
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t2", agent: null };

  // Rendering immediately clears t1 and queues follow-up without starting a second concurrent exec
  let tree = h.view.render(h.cx);
  assert.ok(collectText(tree).join(" ").includes("Loading tasks"));
  assert.equal(h.execCalls.length, 1);

  // Stale response for t1 resolves late — must be discarded and NOT rendered
  gate1.resolve({
    code: 0,
    stdout: JSON.stringify({
      ok: true,
      session: { id: "ses_old", title: "Old" },
      tasks: [{ id: "1", title: "STALE_TASK_FROM_T1", status: "completed" }],
      summary: { total: 1, completed: 1, remaining: 0, percent: 100 },
    }),
    stderr: "",
  });
  await h.flush();

  tree = h.view.render(h.cx);
  assert.ok(!collectText(tree).join(" ").includes("STALE_TASK_FROM_T1"));
  assert.equal(h.execCalls.length, 2);

  // Follow-up request for t2 resolves
  gate2.resolve({
    code: 0,
    stdout: JSON.stringify({
      ok: true,
      session: { id: "uuid-t2", title: "Session 2" },
      tasks: [
        { id: "1", title: "Active task A", status: "completed" },
        { id: "2", title: "Active task B", status: "blocked" },
      ],
      summary: { total: 2, completed: 1, remaining: 1, percent: 50 },
    }),
    stderr: "",
  });
  await h.drain();

  tree = h.view.render(h.cx);
  const text = collectText(tree).join(" ");
  assert.ok(text.includes("Active task A"));
  assert.ok(text.includes("Active task B"));
  assert.ok(!text.includes("STALE_TASK_FROM_T1"));
  assert.equal(findById(tree, "at-progress-fill").props.w, "50%");
});

test("empty state hides progress; chat fallback is labeled until native tasks take over", async () => {
  const snapshots = [
    {
      ok: true,
      session: { id: "ses_1", title: "Probe" },
      configState: "off",
      tasks: [],
      summary: { total: 0, completed: 0, remaining: 0, percent: null },
    },
    {
      ok: true,
      session: { id: "ses_1", title: "Probe" },
      configState: "not_checked",
      source: "chat",
      tasks: [
        { id: "1", title: "Step 1", status: "completed" },
        { id: "2", title: "Step 2", status: "in_progress" },
      ],
      summary: { total: 2, completed: 1, remaining: 1, percent: 50 },
    },
    {
      ok: true,
      session: { id: "ses_1", title: "Probe" },
      configState: "not_checked",
      tasks: [
        { id: "1", title: "Step 1", status: "completed" },
        { id: "2", title: "Step 2", status: "completed" },
      ],
      summary: { total: 2, completed: 2, remaining: 0, percent: 100 },
    },
  ];
  let idx = 0;

  const h = await loadTasksHarness({
    checking: false,
    execHandler: async () => ({ code: 0, stdout: JSON.stringify(snapshots[idx++]), stderr: "" }),
  });
  await h.drain();

  // Snapshot 1: empty OpenCode with configState === "off", NO percentage shown
  let tree = h.view.render(h.cx);
  let text = collectText(tree).join(" ");
  assert.ok(text.includes("No checklist found"));
  assert.ok(!text.includes("0/0"));
  assert.ok(!text.includes("%"));
  assert.equal(findById(tree, "at-progress-fill"), null);
  assert.ok(text.includes("OpenCode task tracking is off"));

  // Poll again while empty -> configCache supplies "off" and sets skipConfigLookup: true
  h.view.loadedAt = 0;
  h.view.refresh(h.cx, true);
  await h.drain();
  const secondPayload = JSON.parse(h.execCalls[1].args[2]);
  assert.equal(secondPayload.skipConfigLookup, true);

  // Snapshot 2 (index 1 was consumed above -> 1/2 completed, 50%)
  tree = h.view.render(h.cx);
  assert.equal(findById(tree, "at-progress-fill").props.w, "50%");
  text = collectText(tree).join(" ");
  assert.ok(text.includes("From chat"));
  assert.ok(text.includes("1/2 completed"));
  assert.ok(text.includes("1 remaining · 50%"));

  // Poll again -> Snapshot 3 (2/2 completed, 100%)
  h.view.loadedAt = 0;
  h.view.refresh(h.cx, true);
  await h.drain();
  tree = h.view.render(h.cx);
  assert.equal(findById(tree, "at-progress-fill").props.w, "100%");
  text = collectText(tree).join(" ");
  assert.ok(!text.includes("From chat"));
  assert.ok(text.includes("2/2 completed"));
  assert.ok(text.includes("0 remaining · 100%"));
  assert.ok(text.includes("Done"));

  // Claude empty hint & unavailable source error
  h.state.agents = [{ address: "t9", tab: "tb1", space: "sp1", app: "claude-code", title: "Claude", program: { key: "claude", name: "Claude", agent: true } }];
  h.state.terminals = [{ address: "t9", app: "claude-code", title: "Claude", cwd: "/repo", program: { key: "claude", name: "Claude", agent: true } }];
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t9", agent: null };
  assert.ok(h.module.emptyMessage("claude", "unknown").includes("CLAUDE_CODE_ENABLE_TODO_TOOLS=1"));
  assert.ok(h.module.emptyMessage("opencode", "unknown").includes("If task tracking is disabled"));

  h.view.error = "Source database unavailable";
  h.view.requestedKey = h.view.target().key;
  tree = h.view.render(h.cx);
  assert.ok(collectText(findById(tree, "at-message")).join(" ").includes("Source database unavailable"));
});

test("remote terminal executes bootstrap with prompts.py and tasks.py as separate argv", async () => {
  const h = await loadTasksHarness({
    checking: false,
    spaces: [{ id: "sp1", machine: "devbox" }],
    agents: [{ address: "devbox/t1", tab: "tb1", space: "sp1", app: "copilot", title: "Remote Copilot", program: { key: "copilot", name: "Copilot", agent: true } }],
    terminals: [{ address: "devbox/t1", app: "copilot", title: "Remote Copilot", cwd: "/srv/app", program: { key: "copilot", name: "Copilot", agent: true } }],
    focused: { tab: "tb1", space: "sp1", terminal: "devbox/t1", agent: null },
  });
  await h.drain();

  assert.deepEqual(h.hcCalls[0], ["get", "devbox/t1", "--json"]);
  assert.deepEqual(h.readCalls, ["/mock/herdr-app/mods/herdr-plus-prompts/prompts.py", "/mock/herdr-app/mods/herdr-plus-tasks/tasks.py"]);
  assert.equal(h.execCalls.length, 1);
  assert.equal(h.execCalls[0].cmd, "python3");
  assert.equal(h.execCalls[0].opts.on, "devbox");
  assert.deepEqual(h.execCalls[0].args.slice(0, 5), [
    "-B",
    "-c",
    h.module.REMOTE_BOOTSTRAP,
    "# /mock/herdr-app/mods/herdr-plus-prompts/prompts.py",
    "# /mock/herdr-app/mods/herdr-plus-tasks/tasks.py",
  ]);
  assert.equal(JSON.parse(h.execCalls[0].args[5]).provider, "copilot");
});

test("A->B->A rapid focus race reloads immediately on completion without waiting for timer", async () => {
  const gate1 = deferred();
  const gate2 = deferred();
  let call = 0;

  const h = await loadTasksHarness({
    checking: false,
    execHandler: async () => {
      call++;
      if (call === 1) return gate1.promise;
      return gate2.promise;
    },
  });

  await h.flush();
  assert.equal(h.execCalls.length, 1);

  // Switch A -> B while A is still in-flight
  h.state.agents = [{ address: "t2", tab: "tb1", space: "sp1", app: "copilot", title: "Session 2", program: { key: "copilot", name: "Copilot", agent: true } }];
  h.state.terminals = [{ address: "t2", app: "copilot", title: "Session 2", cwd: "/repo2", program: { key: "copilot", name: "Copilot", agent: true } }];
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t2", agent: null };
  h.view.render(h.cx);

  // Switch B -> A before A's initial request completes
  h.state.agents = [{ address: "t1", tab: "tb1", space: "sp1", app: "opencode", title: "Session 1", program: { key: "opencode", name: "OpenCode", agent: true } }];
  h.state.terminals = [{ address: "t1", app: "opencode", title: "Session 1", cwd: "/repo", program: { key: "opencode", name: "OpenCode", agent: true } }];
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t1", agent: null };
  h.view.render(h.cx);

  // Resolve stale first A request -> must discard it AND immediately trigger fresh request 2 for A
  gate1.resolve({
    code: 0,
    stdout: JSON.stringify({ ok: true, session: { id: "ses_1", title: "Session 1" }, tasks: [{ id: "1", title: "STALE_A", status: "pending" }], summary: { total: 1, completed: 0, remaining: 1, percent: 0 } }),
    stderr: "",
  });
  await h.flush();
  assert.equal(h.execCalls.length, 2);

  gate2.resolve({
    code: 0,
    stdout: JSON.stringify({ ok: true, session: { id: "ses_1", title: "Session 1" }, tasks: [{ id: "1", title: "FRESH_A", status: "completed" }], summary: { total: 1, completed: 1, remaining: 0, percent: 100 } }),
    stderr: "",
  });
  await h.drain();

  const text = collectText(h.view.render(h.cx)).join(" ");
  assert.ok(text.includes("FRESH_A"));
  assert.ok(!text.includes("STALE_A"));
});

test("standalone or custom OpenCode server does not reuse cached shared-service config state", async () => {
  let argv = ["opencode"];
  const h = await loadTasksHarness({
    checking: false,
    hcHandler: async () => ({
      code: 0,
      stdout: JSON.stringify({ foreground: { pid: 101, argv, cwd: "/repo" }, records: {} }),
      stderr: "",
    }),
    execHandler: async (_cmd, args) => {
      const req = JSON.parse(args[2]);
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          session: { id: "ses_1", title: "Session 1", directory: "/repo" },
          configState: req.argv.includes("--standalone") ? "unknown" : "off",
          tasks: [],
          summary: { total: 0, completed: 0, remaining: 0, percent: null },
        }),
        stderr: "",
      };
    },
  });
  await h.drain();
  assert.ok(collectText(h.view.render(h.cx)).join(" ").includes("OpenCode task tracking is off"));

  // Switch to a standalone OpenCode terminal in the same /repo folder
  argv = ["opencode", "--standalone"];
  h.state.agents = [{ address: "t2", tab: "tb1", space: "sp1", app: "opencode", title: "Standalone", program: { key: "opencode", name: "OpenCode", agent: true } }];
  h.state.terminals = [{ address: "t2", app: "opencode", title: "Standalone", cwd: "/repo", program: { key: "opencode", name: "OpenCode", agent: true } }];
  h.state.focused = { tab: "tb1", space: "sp1", terminal: "t2", agent: null };
  h.view.render(h.cx);
  await h.drain();

  const req2 = JSON.parse(h.execCalls[1].args[2]);
  assert.equal(req2.skipConfigLookup, false);
  const text2 = collectText(h.view.render(h.cx)).join(" ");
  assert.ok(!text2.includes("OpenCode task tracking is off"));
  assert.ok(text2.includes("If task tracking is disabled"));
});

test("199/200 completed floors to 99%, uses accent color, and recomputes from tasks", async () => {
  const tasks = [
    ...Array.from({ length: 199 }, (_, i) => ({ id: String(i + 1), title: `Done ${i + 1}`, status: "completed" })),
    { id: "200", title: "Last task", status: "pending" },
  ];
  const h = await loadTasksHarness({
    checking: false,
    execHandler: async () => ({
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        session: { id: "ses_199", title: "Almost done" },
        configState: "enabled",
        tasks,
        // Intentionally wrong summary from upstream to confirm view recomputes from tasks
        summary: { total: 200, completed: 199, remaining: 1, percent: 100 },
      }),
      stderr: "",
    }),
  });
  await h.drain();

  const tree = h.view.render(h.cx);
  const fill = findById(tree, "at-progress-fill");
  assert.equal(fill.props.w, "99%");
  assert.equal(fill.props.bg, "#abc");
  assert.notEqual(fill.props.bg, "#0ff");
  const text = collectText(tree).join(" ");
  assert.ok(text.includes("199/200 · 99%"));
  assert.ok(text.includes("1 remaining · 99%"));
});
