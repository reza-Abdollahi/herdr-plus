// Unit: node --experimental-vm-modules --test navigation.test.mjs
// Real TUI: PROMPTS_TEST_TERMINAL=<our fixture terminal> [PROMPTS_TEST_PROVIDER=copilot] node --experimental-vm-modules --test navigation.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { SourceTextModule, SyntheticModule } from "node:vm";
import { test } from "node:test";

const terminal = process.env.PROMPTS_TEST_TERMINAL;
const provider = process.env.PROMPTS_TEST_PROVIDER ?? "opencode";
const appHome = "/mock/herdr-app";
const config = JSON.parse(readFileSync(new URL("./fixtures/cli.json", import.meta.url), "utf8"));
const source = readFileSync(new URL("../mods/herdr-plus-prompts/main.js", import.meta.url), "utf8");

async function viewHarness({ fakeHc, execCalls = [], live = false } = {}) {
  const tasks = [];
  const calls = [];
  const module = new SourceTextModule(source);
  const mocks = {
    "gpui-kit": { View: class {}, div: () => ({}) },
    "gpui-base": { h_flex: () => ({}), v_flex: () => ({}) },
    herdr: Object.fromEntries([...new Set([...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*["']herdr["']/g)].flatMap(m => m[1].split(",").map(x => x.trim())))].map(name => [name, () => null])),
  };
  Object.assign(mocks.herdr, {
    checking: () => !live,
    agents: () => [],
    terminals: () => [],
    spaces: () => [],
    readTextFile: async () => "SCRIPT",
    exec: async (cmd, args, options) => {
      execCalls.push({ cmd, args, options });
      return { code: 0, stdout: JSON.stringify({ ok: true, session: { id: "s" }, prompts: [] }), stderr: "" };
    },
    appHome: () => appHome,
    run: () => null,
    focused: () => ({ tab: "tab", terminal: terminal ?? "fixture" }),
    hc: async (args) => {
      calls.push(args);
      if (fakeHc) return fakeHc(args);
      if (!terminal) return { code: 0, stdout: "{}", stderr: "" };
      try { return { code: 0, stdout: execFileSync("hc", args, { encoding: "utf8" }), stderr: "" }; }
      catch (error) { return { code: error.status, stdout: error.stdout, stderr: error.stderr }; }
    },
  });
  await module.link((name) => {
    if (name === "./_kit/ui-tokens.js") return new SourceTextModule(readFileSync(new URL("../mods/herdr-plus-prompts/_kit/ui-tokens.js", import.meta.url), "utf8"));
    const values = mocks[name];
    return new SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    });
  });
  await module.evaluate();
  const view = new module.namespace.default();
  const cx = {
    notify() {},
    sleep(ms) { return terminal ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve(); },
    stop_propagation() {},
    timer: { every() {}, after(ms, callback) { tasks.push(new Promise(resolve => setTimeout(() => { callback(cx); resolve(); }, ms))); } },
    spawn(callback) { tasks.push(Promise.resolve().then(() => callback(cx))); },
  };
  view.init({}, cx);
  const target = { key: "fixture", address: terminal ?? "fixture", machine: null, provider, tab: "tab" };
  view.target = () => target;
  view.data = { key: "fixture", session: { id: "fixture-session" }, prompts: Array.from({ length: Number(process.env.PROMPTS_TEST_COUNT) || 3 }, (_, i) => ({ id: `p${i + 1}`, text: `PROMPT_${i + 1}_REGRESSION` })) };
  return { view, cx, calls, target, module: module.namespace, async drain() { for (let i = 0; i < tasks.length; i++) await tasks[i]; } };
}

test("bindings are in the active OpenCode V2 cli config", () => {
  assert.equal(config.keybinds?.["session.message.user.previous"], "ctrl+alt+p");
  assert.equal(config.keybinds?.["session.message.user.next"], "ctrl+alt+n");
});

test("jump selects the requested prompt using navigation only, never submission or prompt text", async () => {
  const h = await viewHarness({ fakeHc: () => ({ code: 0, stdout: "{}", stderr: "" }) });
  h.target.provider = "opencode";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.view.error, null);
  assert.deepEqual(h.calls.filter(args => args[0] === "keys"), [
    ["keys", h.target.address, "alt+end"],
    ...Array.from({ length: h.view.data.prompts.length - 1 }, () => ["keys", h.target.address, "ctrl+alt+p"]),
  ]);
});

test("a stale row click cannot navigate after focus changes to another agent", async () => {
  const h = await viewHarness();
  h.view.target = () => ({ ...h.target, key: "other-agent", address: "other-terminal" });
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.calls.length, 0);
});

test("Prompts exists only in the existing Agent menu panel stack", () => {
  const tree = JSON.parse(readFileSync(new URL("./fixtures/layout.json", import.meta.url), "utf8"));
  const paths = [];
  function walk(node, trail = []) {
    const path = [...trail, node.id];
    if (node.content?.mod === "herdr-plus-prompts") paths.push(path);
    for (const child of node.children ?? []) walk(child, path);
  }
  walk(tree);
  assert.deepEqual(paths, [["root", "work", "work-body", "panel", "panel-body", "agent-prompts"]]);
});

const claudeScreen = (...rows) => rows.join("\n");
const copilotScreen = (...rows) => rows.map((row) => `  ❯ ${row}`).join("\n");

test("Claude Code is recognised by its program name or its executable", async () => {
  const { providerOf } = (await viewHarness()).module;
  assert.equal(providerOf({ app: "claude-code" }, null), "claude");
  assert.equal(providerOf(null, { argv: ["claude"] }), "claude");
  assert.equal(providerOf({ app: "opencode" }, null), "opencode");
  assert.equal(providerOf({ app: "bash" }, null), null);
});

test("Claude prompt rows match the ❯ and ! markers only", async () => {
  const { claudePromptVisible } = (await viewHarness()).module;
  assert.ok(claudePromptVisible(
    "❯ walk me through the README, the structure and the main flows…",
    "walk me through the README, the structure and the main flows, and help",
  ));
  assert.ok(claudePromptVisible("! export ANTHROPIC_API_KEY=sk-1", "! export ANTHROPIC_API_KEY=sk-123"));
  assert.ok(!claudePromptVisible("› Message from @Explore (ctrl+o to expand)", "Message from @Explore"));
  assert.ok(!claudePromptVisible("  ⎿  Login interrupted", "Login interrupted"));
});

test("Claude jump scrolls to the bottom, then pages up until the prompt has context", async () => {
  const screens = [claudeScreen("❯ latest"), claudeScreen("❯ middle"), claudeScreen("Earlier reply", "❯ PROMPT_1 target")];
  let page = 0;
  const h = await viewHarness({ fakeHc: (args) => {
    if (args[0] === "keys" && args[2] === "pageup") page++;
    return { code: 0, stdout: args[0] === "read" ? screens[page] : "{}", stderr: "" };
  } });
  h.target.provider = "claude";
  h.view.data.prompts[0].text = "PROMPT_1 target\nsecond line";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.view.error, null);
  assert.deepEqual(h.calls.filter((args) => args[0] === "keys").map((args) => args[2]), ["ctrl+end", "pageup", "pageup"]);
});

for (const { provider, screen } of [
  { provider: "claude", screen: (...rows) => claudeScreen(...rows.map((row) => `❯ ${row}`)) },
  { provider: "copilot", screen: copilotScreen },
]) {
  test(`${provider} keeps paging when the selected prompt is only pinned at the top`, async () => {
    const screens = [
      screen("PROMPT_1 target", "latest transcript"),
      screen("PROMPT_1 target", "Recent reply", "latest transcript"),
      screen("PROMPT_1 target", "Earlier reply", "PROMPT_1 target", "Assistant response"),
    ];
    let page = 0;
    const h = await viewHarness({ fakeHc: (args) => {
      if (args[0] === "keys" && args[2] === "pageup") page++;
      return { code: 0, stdout: args[0] === "read" ? screens[page] : "{}", stderr: "" };
    } });
    h.target.provider = provider;
    h.view.data.prompts[0].text = "PROMPT_1 target\nsecond line";
    h.view.jump(h.target, 0, h.cx);
    await h.drain();
    assert.equal(h.view.error, null);
    assert.equal(h.calls.filter((args) => args[0] === "keys" && args[2] === "pageup").length, 2);
  });
}

test("a first prompt is accepted after paging reaches the top of the transcript", async () => {
  const screen = copilotScreen("PROMPT_1 target");
  const h = await viewHarness({ fakeHc: (args) => ({ code: 0, stdout: args[0] === "read" ? screen : "{}", stderr: "" }) });
  h.target.provider = "copilot";
  h.view.data.prompts[0].text = "PROMPT_1 target";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.view.error, null);
  assert.deepEqual(h.calls.filter((args) => args[0] === "keys").map((args) => args[2]), ["end", "end", "pageup"]);
});

test("the page limit is not mistaken for reaching the top", async () => {
  let page = 0;
  const h = await viewHarness({ fakeHc: (args) => {
    if (args[0] === "keys" && args[2] === "pageup") page++;
    return { code: 0, stdout: args[0] === "read" ? copilotScreen("PROMPT_1 target", `transcript page ${page}`) : "{}", stderr: "" };
  } });
  h.target.provider = "copilot";
  h.view.data.prompts[0].text = "PROMPT_1 target";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.calls.filter((args) => args[0] === "keys" && args[2] === "pageup").length, 300);
  assert.match(h.view.error, /not found/);
});

test("a remote Claude agent's session is read on its own machine with its process ID", async () => {
  const execCalls = [];
  const h = await viewHarness({ live: true, execCalls, fakeHc: () => ({ code: 0, stdout: JSON.stringify({ foreground: { pid: 4242, argv: ["claude"] } }), stderr: "" }) });
  h.view.target = () => ({ key: "remote", address: "vm/t7", machine: "vm", provider: "claude", titles: [], argv: [], cwd: "/work" });
  h.view.refresh(h.cx);
  await h.drain();
  assert.deepEqual(h.calls[0], ["get", "vm/t7"]);
  assert.equal(execCalls[0].options.on, "vm");
  assert.deepEqual(JSON.parse(execCalls[0].args[2]), { provider: "claude", pid: 4242, argv: ["claude"], cwd: "/work" });
});

test("Copilot prompt rows match wrapped prefixes but not prompts that share a tag", async () => {
  const { copilotPromptVisible } = (await viewHarness()).module;
  const screen = '  ❯ <hc from="t1fx">PROMPT_2_REGRESSION: reply with the  ┃\n ❯ Thought for 1s';
  assert.ok(copilotPromptVisible(screen, '<hc from="t1fx">PROMPT_2_REGRESSION: reply with the single word ok'));
  assert.ok(!copilotPromptVisible(screen, '<hc from="t1fx">PROMPT_1_REGRESSION: reply with the single word ok'));
  assert.ok(!copilotPromptVisible(screen, "Thought about it"));
});

test("Copilot prompt rows match when a time is drawn on the right", async () => {
  const { copilotPromptVisible } = (await viewHarness()).module;
  const screen = "  ❯ Read ~/.config/herdr-app/AGENTS.md, then tell me what you can change in     23:48   ┃";
  assert.ok(copilotPromptVisible(screen, "Read ~/.config/herdr-app/AGENTS.md, then tell me what you can change in Herdr."));
  assert.ok(copilotPromptVisible("  ❯ what populates this value     11:05 PM", "what populates this value"));
});

test("Copilot jump scrolls to the bottom, then pages up until the prompt has context", async () => {
  const screens = [copilotScreen("latest"), copilotScreen("middle"), copilotScreen("Earlier reply", "PROMPT_1 target")];
  let page = 0;
  const h = await viewHarness({ fakeHc: (args) => {
    if (args[0] === "keys" && args[2] === "pageup") page++;
    return { code: 0, stdout: args[0] === "read" ? screens[page] : "{}", stderr: "" };
  } });
  h.target.provider = "copilot";
  h.view.data.prompts[0].text = "PROMPT_1 target\nsecond line";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.view.error, null);
  assert.deepEqual(h.calls.filter((args) => args[0] === "keys").map((args) => args[2]), ["end", "end", "pageup", "pageup"]);
});

test("Copilot jump reports a prompt that is not in the timeline", async () => {
  const h = await viewHarness({ fakeHc: (args) => ({ code: 0, stdout: args[0] === "read" ? copilotScreen("other") : "{}", stderr: "" }) });
  h.target.provider = "copilot";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.match(h.view.error, /not found/);
});

test("navigation stops sending keys when focus moves to another agent mid-jump", async () => {
  const h = await viewHarness({ fakeHc: (args) => {
    if (args[0] === "keys") h.view.target = () => ({ ...h.target, key: "other-agent" });
    return { code: 0, stdout: args[0] === "read" ? copilotScreen("other") : "{}", stderr: "" };
  } });
  h.target.provider = "copilot";
  h.view.jump(h.target, 0, h.cx);
  await h.drain();
  assert.equal(h.calls.filter((args) => args[0] === "keys").length, 1);
  assert.match(h.view.error, /Focus changed/);
});

test("a remote Copilot agent's session is read on its own machine with its process ID", async () => {
  const execCalls = [];
  const h = await viewHarness({ live: true, execCalls, fakeHc: () => ({ code: 0, stdout: JSON.stringify({ foreground: { pid: 4242, argv: ["copilot"] } }), stderr: "" }) });
  h.view.target = () => ({ key: "remote", address: "vm/t7", machine: "vm", provider: "copilot", titles: [], argv: [] });
  h.view.refresh(h.cx);
  await h.drain();
  assert.deepEqual(h.calls[0], ["get", "vm/t7"]);
  assert.equal(execCalls.length, 1);
  assert.equal(execCalls[0].options.on, "vm");
  assert.deepEqual(execCalls[0].args.slice(0, 2), ["-c", "SCRIPT"]);
  assert.deepEqual(JSON.parse(execCalls[0].args[2]), { provider: "copilot", pid: 4242, argv: ["copilot"] });
});

test("Copilot: jumping to an off-screen prompt pages up in a real TUI", { skip: !terminal || provider !== "copilot" }, async () => {
  const pid = JSON.parse(execFileSync("hc", ["get", terminal], { encoding: "utf8" })).foreground.pid;
  const result = JSON.parse(execFileSync("python3", [new URL("../mods/herdr-plus-prompts/prompts.py", import.meta.url).pathname, JSON.stringify({ provider: "copilot", pid })], { encoding: "utf8" }));
  assert.ok(result.ok, result.error);
  const index = result.prompts.findIndex((prompt) => prompt.text.includes("PROMPT_1_REGRESSION"));
  assert.ok(index >= 0, "fixture must contain PROMPT_1_REGRESSION");
  const h = await viewHarness();
  h.view.data.prompts = result.prompts;
  h.view.jump(h.target, index, h.cx);
  await h.drain();
  assert.equal(h.view.error, null);
  const pages = h.calls.filter((args) => args[0] === "keys" && args[2] === "pageup").length;
  assert.ok(pages >= 1, "PROMPT_1 must start off-screen so that PageUp is exercised");
  const screen = execFileSync("hc", ["read", terminal], { encoding: "utf8" });
  assert.ok(h.module.copilotPromptVisible(screen, result.prompts[index].text), `PROMPT_1 row not visible:\n${screen}`);
  console.log(`Real Copilot TUI: ${pages} PageUp step(s), PROMPT_1 visible`);
});

test("selecting prompt 1, 2, 3 and 1 again lands on those prompts in a real TUI", { skip: !terminal || provider !== "opencode" }, async () => {
  const h = await viewHarness();
  for (const n of [1, 2, 3, 1]) {
    h.view.jump(h.target, n - 1, h.cx);
    await h.drain();
    assert.equal(h.view.error, null);
    const screen = execFileSync("hc", ["read", terminal, "--lines", "0"], { encoding: "utf8" });
    const top = screen.split("\n").slice(0, 12).join("\n");
    assert.ok(top.includes(`PROMPT_${n}_REGRESSION`), `Selected prompt ${n}, but top of transcript was:\n${top}`);
    console.log(`Real TUI: selected prompt ${n}, visible prompt ${n}`);
  }
});
