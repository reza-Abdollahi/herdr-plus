// Run with: node --experimental-vm-modules --test reopen.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

const sessionId = "ses_existing123";

test("session lookup is unavailable quietly when the sessions mod is missing", async () => {
  let executions = 0;
  const host = Object.fromEntries("appHome checking exec focused machines notify panes readTextFile run spaces terminals window"
    .split(" ").map((key) => [key, () => undefined]));
  Object.assign(host, {
    appHome: () => "/missing-home",
    checking: () => true,
    readTextFile: async () => { throw new Error("missing"); },
    exec: async () => { executions++; throw new Error("should not execute"); },
  });
  const herdr = new SyntheticModule(Object.keys(host), function () {
    for (const [name, value] of Object.entries(host)) this.setExport(name, value);
  });
  const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-tabs/reopen.js", import.meta.url), "utf8"));
  await mod.link(() => herdr);
  await mod.evaluate();
  const reopener = new mod.namespace.TabReopener();
  assert.deepEqual(await reopener.fetchSessionsForMachine(null), []);
  assert.deepEqual(await reopener.fetchSessionsForMachine("remote"), []);
  assert.equal(executions, 0);
});

test("reopens a shell and its OpenCode split using the login PATH", { skip: process.platform !== "darwin" }, async (t) => {
  const hc = execFileSync("/usr/bin/which", ["hc"], { encoding: "utf8" }).trim();
  const root = mkdtempSync(join(tmpdir(), "herdr-reopen-"));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(HC_|XDG_|SSH_)/.test(k)));
  Object.assign(env, {
    HC_SESSION: `herdr-reopen-${process.pid}`,
    HC_SOCKET: join(root, "s"),
    XDG_CONFIG_HOME: join(root, "config"),
    XDG_STATE_HOME: join(root, "state"),
    XDG_RUNTIME_DIR: join(root, "runtime"),
    SSH_CONNECTION: "isolated local test", // Start this core directly, not through launchd.
    SHELL: "/bin/zsh", ZDOTDIR: root, PATH: "/usr/bin:/bin",
    REOPEN_PROBE: join(root, "resumed"),
  });
  const core = (args) => spawnSync(hc, args, { env, encoding: "utf8", timeout: 8000 });
  t.after(() => {
    core(["server", "stop"]);
    rmSync(root, { recursive: true, force: true });
  });
  mkdirSync(env.XDG_RUNTIME_DIR, { mode: 0o700 });
  const shellDir = join(realpathSync(root), "shell folder");
  const agentDir = join(realpathSync(root), "agent folder");
  mkdirSync(shellDir);
  mkdirSync(agentDir);
  writeFileSync(join(root, ".zshrc"), 'export PATH="$ZDOTDIR:$PATH"\n');
  writeFileSync(join(root, "opencode"), '#!/bin/sh\nprintf "%s\\n" "$PWD" "$@" > "$REOPEN_PROBE"\n', { mode: 0o700 });

  // Explicit server startup preserves ZDOTDIR and REOPEN_PROBE under core 0.1.23+ implicit-start env filtering.
  assert.equal(core(["server", "start"]).status, 0);
  for (const [command, cwd] of [["pane.split", shellDir], ["terminal.open", agentDir]]) {
    await t.test(command, async () => {
      rmSync(env.REOPEN_PROBE, { force: true });
      const space = { id: "space", machine: null, tabs: [] };
      const paneList = [];
      const launches = [];
      let focus;
      const host = Object.fromEntries("appHome checking exec focused machines notify panes readTextFile run spaces terminals window"
        .split(" ").map((key) => [key, () => undefined]));
      Object.assign(host, {
        checking: () => true,
        window: () => ({ platform: "macos" }),
        machines: () => [{ name: null, layout: "ready" }],
        panes: () => paneList,
        spaces: () => [space],
        focused: () => focus,
        exec: async (program, argv) => ({ code: spawnSync(program, argv, { env }).status }),
        run: (name, args) => {
          if (name === "tab.new") {
            assert.equal(args.argv, undefined, "left pane should be an ordinary shell");
            space.tabs.push({ id: "new-tab" });
            focus = { pane: "left", tab: "new-tab", cwd: args.folder };
            paneList.push(focus);
          } else if (name === "pane.split" || name === "terminal.open") {
            const place = args.direction ?? args.place;
            const folder = args.folder ?? paneList.find((p) => p.pane === args.pane)?.cwd;
            launches.push({ name, place, folder });
            const result = core(["run", "--rm", "--no-parent", "--no-notify", "--cwd", folder, "--timeout", "3", "--", ...args.argv]);
            launches.at(-1).error = result.error?.message || result.stderr.trim();
            if (result.status === 0) paneList.push({ pane: "right", tab: "new-tab", cwd: folder });
          } else if (name === "pane.focus") {
            focus = paneList.find((p) => p.pane === args.pane);
          }
        },
      });
      const herdr = new SyntheticModule(Object.keys(host), function () {
        for (const [name, value] of Object.entries(host)) this.setExport(name, value);
      });
      const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-tabs/reopen.js", import.meta.url), "utf8"));
      await mod.link(() => herdr);
      await mod.evaluate();
      const reopener = new mod.namespace.TabReopener();
      reopener.closedTabs.push({ spaceId: "space", panes: [
        { cwd: shellDir },
        { cwd, provider: "opencode", sessionId, focused: true },
      ] });

      await reopener.reopen({ timer: { after: (_ms, callback) => callback() } });

      assert.deepEqual(launches, [{ name: command, place: "right", folder: cwd, error: "" }]);
      assert.deepEqual(paneList.map((p) => p.pane), ["left", "right"]);
      assert.equal(focus?.pane, "right");
      assert.equal(readFileSync(env.REOPEN_PROBE, "utf8"), `${cwd}\n-s\n${sessionId}\n`);
    });
  }
});

test("restores recently closed panes and tabs in close order", async () => {
  let checking = true;
  let nextTab = 1;
  let nextPane = 1;
  let focused;
  const space = { id: "space", machine: null, tabs: [{ id: "tab", active: true }] };
  const paneList = [
    { pane: "shell", terminal: "shell-terminal", tab: "tab", cwd: "/repo", program: { shell: true }, focused: false },
    { pane: "agent", terminal: "agent-terminal", tab: "tab", cwd: "/repo", program: { key: "opencode" }, focused: true },
  ];
  const launches = [];
  const host = Object.fromEntries("appHome checking exec focused machines notify panes readTextFile run spaces terminals window"
    .split(" ").map((key) => [key, () => undefined]));
  Object.assign(host, {
    checking: () => checking,
    window: () => ({ platform: "macos" }),
    machines: () => [{ name: null, layout: "ready" }],
    panes: () => paneList,
    spaces: () => [space],
    terminals: () => paneList.filter((p) => p.program?.key === "opencode").map((p) => ({
      address: p.terminal,
      argv: ["opencode", "-s", sessionId],
      foreground: { argv: ["opencode", "-s", sessionId] },
      created_ms: Date.now(),
    })),
    focused: () => focused,
    exec: async () => ({ code: 0 }),
    run: (name, args) => {
      launches.push({ name, args });
      if (name === "tab.new") {
        const tab = { id: `restored-tab-${nextTab++}`, active: true };
        space.tabs.push(tab);
        const pane = { pane: `restored-shell-${nextPane++}`, terminal: "restored-shell", tab: tab.id, cwd: args.folder, program: { shell: true }, focused: true };
        paneList.push(pane);
        focused = pane;
      } else if (name === "pane.split" || name === "terminal.open") {
        const anchor = paneList.find((p) => p.pane === args.pane) ?? focused;
        const pane = {
          pane: `restored-agent-${nextPane++}`,
          terminal: "restored-agent",
          tab: anchor.tab,
          cwd: anchor.cwd,
          program: { key: "opencode" },
          focused: true,
        };
        paneList.push(pane);
        focused = pane;
      } else if (name === "pane.focus") {
        focused = paneList.find((p) => p.pane === args.pane) ?? focused;
      }
    },
  });
  const herdr = new SyntheticModule(Object.keys(host), function () {
    for (const [name, value] of Object.entries(host)) this.setExport(name, value);
  });
  const mod = new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-tabs/reopen.js", import.meta.url), "utf8"));
  await mod.link(() => herdr);
  await mod.evaluate();
  const reopener = new mod.namespace.TabReopener();
  const cx = { timer: { after: (_ms, callback) => callback() } };

  checking = false;
  reopener.sync(cx);

  // A pane close is the newest item and restores into its still-open tab.
  paneList.splice(paneList.findIndex((p) => p.pane === "agent"), 1);
  reopener.sync(cx);
  assert.equal(reopener.closedTabs.at(-1).kind, "pane");
  await reopener.reopen(cx);
  const firstPaneRestore = launches.filter((call) => call.name === "pane.split").at(-1);
  assert.ok(firstPaneRestore);
  assert.deepEqual(firstPaneRestore.args.argv, ["/bin/sh", "-c", firstPaneRestore.args.argv[2], "sh", "opencode", "-s", sessionId]);
  assert.equal(paneList.filter((p) => p.tab === "tab").length, 2);

  // Once that pane has been restored, closing its tab makes the tab the next restore.
  reopener.sync(cx);
  space.tabs.splice(space.tabs.findIndex((t) => t.id === "tab"), 1);
  for (let i = paneList.length - 1; i >= 0; i--) if (paneList[i].tab === "tab") paneList.splice(i, 1);
  reopener.sync(cx);
  assert.equal(reopener.closedTabs.at(-1).kind, "tab");
  await reopener.reopen(cx);
  assert.equal(space.tabs.length, 1);
  assert.equal(space.tabs[0].id, "restored-tab-1");

  // If both are closed before invoking the shortcut, restore the tab first and
  // rebind the older pane entry so the following invocation restores that pane.
  reopener.sync(cx);
  const restoredTab = space.tabs[0];
  const restoredAgent = paneList.find((p) => p.tab === restoredTab.id && p.terminal === "restored-agent");
  paneList.splice(paneList.indexOf(restoredAgent), 1);
  reopener.sync(cx);
  space.tabs.length = 0;
  paneList.length = 0;
  reopener.sync(cx);
  assert.deepEqual(reopener.closedTabs.slice(-2).map((item) => item.kind), ["pane", "tab"]);

  await reopener.reopen(cx);
  const secondRestoredTab = space.tabs[0];
  assert.equal(secondRestoredTab.id, "restored-tab-2");
  assert.equal(reopener.closedTabs.at(-1).targetTabId, secondRestoredTab.id);
  await reopener.reopen(cx);
  assert.ok(launches.filter((call) => call.name === "pane.split").length >= 2);
  assert.equal(paneList.filter((p) => p.tab === secondRestoredTab.id).length, 2);
});
