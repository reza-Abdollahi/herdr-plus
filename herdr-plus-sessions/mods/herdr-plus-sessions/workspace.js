import { appHome, checking, exec, focused, machines, notify, panes, run, setShared, spaces, terminals } from "herdr";

export const WORKSPACE_KEY = "herdr-plus-sessions.workspace";

function payload() {
  const ready = machines().filter((m) => m.layout === "ready").map((m) => m.name);
  const f = focused();
  return {
    at: Date.now(),
    machines: ready,
    terminals: terminals().filter((t) => panes().some((p) => p.terminal === t.address)).map((t) => ({
      address: t.address, program: t.program, report: t.report, status: t.status,
      cwd: t.cwd, pid: t.pid, created_ms: t.created_ms, title: t.title,
      argv: t.argv, foreground: t.foreground, records: t.records,
    })),
    view: {
      space: f?.space, tab: f?.tab, pane: f?.pane,
      activeTabs: spaces().map((s) => s.tabs.find((t) => t.active)?.id).filter(Boolean),
      settled: spaces().flatMap((s) => s.tabs.filter((t) => t.settled).map((t) => t.id)),
      zoomed: panes().filter((p) => p.zoomed).map((p) => p.pane),
    },
  };
}

async function helper(action, extra = []) {
  const r = await exec("python3", [
    "-B",
    `${appHome()}/mods/herdr-plus-sessions/workspace_snapshot.py`, action,
    "--file", `${appHome()}/data/herdr-plus-sessions-workspace.json`, ...extra,
  ], { timeout: 120000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Workspace snapshot failed.");
  return JSON.parse(r.stdout);
}

export class WorkspaceSnapshots {
  init(cx) {
    this.busy = false;
    this.signature = "";
    this.dirty = false;
    this.pending = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        setShared(WORKSPACE_KEY, await helper("read"));
      } catch (error) {
        notify({ title: "Cannot read workspace snapshot", body: String(error), level: "warning" });
      }
      cx.notify();
    });
    cx.timer.every(30000, (cx) => this.capture(cx));
  }

  sync(cx) {
    if (checking()) return;
    const current = payload();
    if (!current.machines.includes(null)) return;
    const signature = JSON.stringify({ ...current, at: 0 });
    if (signature === this.signature) return;
    this.signature = signature;
    this.dirty = true;
    if (this.pending || this.busy) return;
    this.pending = cx.timer.after(750, (cx) => {
      this.pending = null;
      this.capture(cx);
    });
  }

  capture(cx) {
    if (checking() || this.busy || !payload().machines.includes(null)) return;
    this.busy = true;
    this.dirty = false;
    cx.spawn(async (cx) => {
      try {
        setShared(WORKSPACE_KEY, await helper("capture", ["--payload", JSON.stringify(payload())]));
      } catch (error) {
        notify({ title: "Cannot save workspace snapshot", body: String(error), level: "warning" });
      } finally {
        this.busy = false;
        if (this.dirty) this.capture(cx);
        cx.notify();
      }
    });
  }

  async close() {
    if (checking() || !payload().machines.includes(null)) return;
    // Start a fresh helper inside close. It can finish after the 250 ms quit budget.
    const r = await helper("capture", ["--payload", JSON.stringify(payload()), "--close"]);
    setShared(WORKSPACE_KEY, r);
  }
}

export async function restoreWorkspace(cx) {
  const result = await helper("restore", ["--payload", JSON.stringify(payload())]);
  const view = result.view;
  const allTabs = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)));
  for (const id of view.activeTabs ?? []) {
    if (allTabs.has(id)) run("tab.select", { id });
  }
  for (const id of view.settled ?? []) {
    if (allTabs.has(id)) run("tab.settle", { id });
  }
  for (const id of view.zoomed ?? []) {
    const pane = panes().find((p) => p.pane === id);
    if (pane && !pane.zoomed) run("pane.zoom", { pane: id });
  }
  if (spaces().some((s) => s.id === view.space)) run("space.select", { id: view.space });
  if (allTabs.has(view.tab)) run("tab.select", { id: view.tab });
  if (panes().some((p) => p.pane === view.pane)) run("pane.focus", { pane: view.pane });
  notify({
    title: result.errors.length ? "Workspace restored with warnings" : "Workspace restored",
    body: `${result.resumed} conversations resumed.${result.errors.length ? "\n" + result.errors.join("\n") : ""}`,
    level: result.errors.length ? "warning" : "info",
  });
  cx.notify();
}
