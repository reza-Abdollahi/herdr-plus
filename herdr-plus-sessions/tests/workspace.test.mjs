import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

async function fixture({ checking = false } = {}) {
  const calls = [];
  const timers = [];
  const tasks = [];
  const shared = new Map();
  const context = vm.createContext({ JSON, Date, Error, Boolean });
  const api = {
    appHome: () => "/home/herdr", checking: () => checking,
    focused: () => ({ space: "sp1", tab: "tb1", pane: "p1" }),
    machines: () => [{ name: null, layout: "ready" }],
    panes: () => [{ pane: "p1", terminal: "t1" }],
    spaces: () => [{ id: "sp1", tabs: [{ id: "tb1", active: true }] }],
    terminals: () => [{ address: "t1", argv: ["zsh"], program: { key: "shell" } }],
    notify: (p) => calls.push(["notify", p]),
    run: (name, args) => calls.push(["run", name, args]),
    setShared: (key, value) => shared.set(key, value),
    exec: async (command, args) => {
      calls.push(["exec", command, args]);
      return { code: 0, stdout: JSON.stringify(args.includes("restore")
        ? { resumed: 0, errors: [], view: {} } : { at: 100, agents: 1, spaces: 1, warnings: [] }) };
    },
  };
  const herdr = new vm.SyntheticModule(Object.keys(api), function () {
    for (const [name, value] of Object.entries(api)) this.setExport(name, value);
  }, { context });
  const mod = new vm.SourceTextModule(fs.readFileSync(new URL("../mods/herdr-plus-sessions/workspace.js", import.meta.url), "utf8"), { context });
  await mod.link(() => herdr);
  await mod.evaluate();
  const cx = {
    notify() {},
    spawn(fn) { const task = fn(cx); tasks.push(task); return task; },
    timer: {
      every(ms, fn) { timers.push({ ms, fn, repeat: true }); },
      after(ms, fn) { const timer = { ms, fn, cancel() {} }; timers.push(timer); return timer; },
    },
  };
  return { api, calls, timers, tasks, shared, cx, mod: mod.namespace };
}

test("check mode neither reads nor writes snapshots", async () => {
  const f = await fixture({ checking: true });
  const engine = new f.mod.WorkspaceSnapshots();
  engine.init(f.cx);
  engine.sync(f.cx);
  await engine.close();
  assert.equal(f.calls.length, 0);
  assert.equal(f.timers.length, 0);
});

test("hidden engine captures changes and begins final save inside close", async () => {
  const f = await fixture();
  const engine = new f.mod.WorkspaceSnapshots();
  engine.init(f.cx);
  await Promise.all(f.tasks);
  engine.sync(f.cx);
  engine.sync(f.cx);
  const debounce = f.timers.filter((t) => !t.repeat);
  assert.equal(debounce.length, 1);
  debounce[0].fn(f.cx);
  await Promise.all(f.tasks);
  assert.equal(f.calls.filter((c) => c[0] === "exec" && c[2].includes("capture")).length, 1);
  const before = f.calls.length;
  const final = engine.close();
  assert.equal(f.calls.length, before + 1);
  assert.ok(f.calls.at(-1)[2].includes("--close"));
  await final;
});

test("restore passes current work and reports failures", async () => {
  const f = await fixture();
  await f.mod.restoreWorkspace(f.cx);
  const args = f.calls.find((c) => c[0] === "exec")[2];
  assert.equal(args[args.indexOf("--file") + 1], "/home/herdr/data/herdr-plus-sessions-workspace.json");
  const payload = JSON.parse(args[args.indexOf("--payload") + 1]);
  assert.equal(payload.terminals[0].address, "t1");
  assert.equal(f.calls.at(-1)[1].title, "Workspace restored");
});
