// Run with: node --experimental-vm-modules --test mentions.test.mjs
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { SourceTextModule, SyntheticModule } from "node:vm";

const execFileAsync = promisify(execFile);

async function loadModules(overrides = {}) {
  const sharedStore = new Map();
  const host = Object.fromEntries(
    "agents appHome checking closeOverlay exec hc home knownAgents machines nextCommand notify openOverlay panes pickFolder props readTextFile run setShared shared spaces terminals theme writeTextFile"
      .split(" ")
      .map((k) => [k, () => undefined]),
  );
  Object.assign(host, {
    appHome: () => "/tmp/herdr-test-home",
    checking: () => false,
    closeOverlay: () => null,
    home: () => "/Users/tester",
    machines: () => [{ name: null, layout: "ready" }],
    nextCommand: () => Promise.reject(new Error("test_end")),
    openOverlay: () => null,
    panes: () => [],
    pickFolder: async () => null,
    props: () => ({ modal: "details", boardId: "personal" }),
    readTextFile: async () => null,
    run: () => null,
    setShared: (k, v) => { sharedStore.set(k, v); return null; },
    shared: (k) => sharedStore.get(k),
    spaces: () => [{ id: "sp1", name: "Proj", active: true, machine: null, folder: "/proj", tabs: [] }],
    terminals: () => [],
    theme: () => ({
      background: "#111111", surface: "#222222", canvas: "#111111", chrome: "#222222",
      popover: "#222222", raised: "#333333", hover: "#333333", selected: "#444444",
      border: "#555555", input: "#555555", foreground: "#ffffff", muted: "#aaaaaa",
      dim: "#888888", accent: "#00aaee", accent_foreground: "#ffffff",
      solid: "#00aaee", solid_foreground: "#ffffff", working: "#00aaee",
      blocked: "#ee4444", done: "#44cc88",
    }),
    writeTextFile: async () => null,
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    hc: async () => ({ code: 0, stdout: "", stderr: "" }),
    knownAgents: async () => [
      { key: "opencode", name: "OpenCode", installed: true, run: ["opencode"] },
      { key: "copilot", name: "GitHub Copilot", installed: true, run: ["copilot"] },
      { key: "claude", name: "Claude Code", installed: true, run: ["claude"] },
      { key: "codex", name: "Codex", installed: true, run: ["codex"] },
    ],
    ...overrides,
  });

  const roles = [];
  const makeEl = () => {
    const meta = { keyContext: null, actions: {} };
    const proxy = new Proxy(meta, {
      get(target, prop) {
        if (prop === "then") return undefined;
        if (prop === "_meta") return target;
        if (prop === "key_context") return (ctx) => { target.keyContext = ctx; return proxy; };
        if (prop === "on_action") return (name, fn) => { target.actions[name] = fn; return proxy; };
        if (prop === "role") return (r) => { roles.push(r); return proxy; };
        if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
        if (prop === "map") return (fn) => fn(proxy);
        return () => proxy;
      },
    });
    return proxy;
  };

  class FakeInputState {
    constructor(opts = {}) {
      this._value = opts.value ?? "";
      this._sel = { start: this._value.length, end: this._value.length };
      this._handlers = new Map();
      this.focused = false;
    }
    value() { return this._value; }
    set_value(v) { this._value = String(v ?? ""); this._sel = { start: this._value.length, end: this._value.length }; }
    selected_range() { return { ...this._sel }; }
    set_selected_range(r) { this._sel = { start: r.start, end: r.end }; }
    replace(text) {
      this._value = this._value.slice(0, this._sel.start) + text + this._value.slice(this._sel.end);
      const pos = this._sel.start + text.length;
      this._sel = { start: pos, end: pos };
    }
    on(evt, fn) {
      if (!this._handlers.has(evt)) this._handlers.set(evt, []);
      this._handlers.get(evt).push(fn);
      return true;
    }
    emit(evt, payload, cx) {
      for (const fn of this._handlers.get(evt) ?? []) fn(payload, cx);
    }
    set_auto_grow() {}
    focus() { this.focused = true; }
    blur() { this.focused = false; }
    release() { return true; }
  }

  class FakeView {}
  const gpuiKit = new SyntheticModule(["View", "div", "svg", "image"], function () {
    this.setExport("View", FakeView);
    this.setExport("div", makeEl);
    this.setExport("svg", makeEl);
    this.setExport("image", makeEl);
  });
  const gpuiBase = new SyntheticModule(
    ["v_flex", "h_flex", "Button", "Checkbox", "InputState", "Input", "TextareaState", "Textarea", "ScrollHandle", "Scrollbar", "Popup"],
    function () {
      this.setExport("v_flex", makeEl);
      this.setExport("h_flex", makeEl);
      this.setExport("Button", { new: makeEl });
      this.setExport("Checkbox", { new: makeEl });
      this.setExport("InputState", { new: (o) => new FakeInputState(o) });
      this.setExport("Input", { new: makeEl });
      this.setExport("TextareaState", { new: (o) => new FakeInputState(o) });
      this.setExport("Textarea", { new: makeEl });
      this.setExport("ScrollHandle", { new: () => ({ scroll_to_item: () => {}, release: () => true }) });
      this.setExport("Scrollbar", { vertical: makeEl });
      this.setExport("Popup", { new: makeEl });
    },
  );
  const herdr = new SyntheticModule(Object.keys(host), function () {
    for (const [k, v] of Object.entries(host)) this.setExport(k, v);
  });

  const cache = new Map();
  const load = async (file) => {
    if (cache.has(file)) return cache.get(file);
    const src = await readFile(new URL(`../mods/herdr-plus-kanban/${file}`, import.meta.url), "utf8");
    const mod = new SourceTextModule(src);
    cache.set(file, mod);
    return mod;
  };

  const launch = await load("launch.js");
  const board = await load("board.js");
  const fileSearch = await load("file-search.js");
  const mentions = await load("mentions.js");
  const readState = await load("read-state.js");
  const main = await load("main.js");
  const tokens = await load("_kit/ui-tokens.js");
  const link = (specifier) => {
    if (specifier === "herdr") return herdr;
    if (specifier === "gpui-kit") return gpuiKit;
    if (specifier === "gpui-base") return gpuiBase;
    if (specifier === "./launch.js") return launch;
    if (specifier === "./board.js") return board;
    if (specifier === "./file-search.js") return fileSearch;
    if (specifier === "./mentions.js") return mentions;
    if (specifier === "./read-state.js") return readState;
    if (specifier === "./_kit/ui-tokens.js") return tokens;
    throw new Error(`Unexpected import: ${specifier}`);
  };

  await mentions.link(link);
  await readState.link(link);
  await board.link(link);
  await main.link(link);
  await mentions.evaluate();
  await board.evaluate();
  await main.evaluate();
  return {
    mentions: mentions.namespace,
    board: board.namespace,
    launch: launch.namespace,
    KanbanBoard: main.namespace.default,
    host,
    sharedStore,
    roles,
  };
}

function makeTestCx() {
  const boundKeys = [];
  const tasks = [];
  let stopped = false;
  const cx = {
    notify: () => {},
    bind_keys: (b) => { boundKeys.push(...b); return b.length; },
    stop_propagation: () => { stopped = true; },
    focus_handle: () => ({ focus: () => {}, is_focused: () => false }),
    timer: { after: () => {} },
    sleep: async () => {},
    spawn: (fn) => {
      tasks.push(Promise.resolve().then(() => fn(cx)).catch(() => {}));
    },
    wasStopped: () => { const s = stopped; stopped = false; return s; },
    drain: async () => { while (tasks.length) await tasks.shift(); },
    boundKeys,
  };
  return cx;
}

test("trigger capabilities and skill sigil notation follow agent assignment rules", async () => {
  const { mentions } = await loadModules();
  assert.deepEqual(mentions.triggerCapabilities("opencode", "@"), { files: true, skills: true });
  assert.equal(mentions.triggerCapabilities("opencode", "/"), null);
  assert.deepEqual(mentions.triggerCapabilities("", "@"), { files: true, skills: true });
  assert.deepEqual(mentions.triggerCapabilities("", "/"), { files: false, skills: true });
  assert.equal(mentions.triggerCapabilities("", "$"), null);
  assert.deepEqual(mentions.triggerCapabilities("copilot", "@"), { files: true, skills: false });
  assert.deepEqual(mentions.triggerCapabilities("copilot", "/"), { files: false, skills: true });
  assert.deepEqual(mentions.triggerCapabilities("claude-code", "/"), { files: false, skills: true });
  assert.equal(mentions.triggerCapabilities("claude", "@"), null);
  assert.deepEqual(mentions.triggerCapabilities("codex", "$"), { files: false, skills: true });
  assert.equal(mentions.triggerCapabilities("codex", "@"), null);
  assert.equal(mentions.triggerCapabilities("codex", "/"), null);

  assert.equal(mentions.formatSkillReference("release-check", "opencode", "@"), "@release-check");
  assert.equal(mentions.formatSkillReference("release-check", "copilot", "/"), "/release-check");
  assert.equal(mentions.formatSkillReference("release-check", "claude-code", "/"), "/release-check");
  assert.equal(mentions.formatSkillReference("release-check", "codex", "$"), "$release-check");
  assert.equal(mentions.formatSkillReference("release-check", "", "@"), "@release-check");
  assert.equal(mentions.formatSkillReference("release-check", "", "/"), "/release-check");
});

test("literal lookalikes do not open the picker while valid triggers at caret do", async () => {
  const { mentions } = await loadModules();
  for (const [text, agent] of [
    ["email user@example.com", "opencode"],
    ["url https://example.com/@me", "opencode"],
    ['new line after @"docs/Release notes\n', "opencode"],
    ["path /usr/bin", "copilot"],
    ["comment /*", "claude"],
    ["price $100", "codex"],
    ["double $$var", "codex"],
    ["double @a@b", "opencode"],
  ]) {
    assert.equal(mentions.detectTriggerAtCaret(text, { start: text.length, end: text.length }, agent), null, text);
  }
  assert.equal(mentions.detectTriggerAtCaret("check @rel", { start: 6, end: 10 }, "opencode"), null);
  const paren = mentions.detectTriggerAtCaret("see (@rel", { start: 9, end: 9 }, "opencode");
  assert.deepEqual(paren, { sigil: "@", query: "rel", start: 5, end: 9, files: true, skills: true });
});

test("file and skill formatting rejects traversal/absolute paths and quotes spaces", async () => {
  const { mentions } = await loadModules();
  assert.equal(mentions.formatFileReference("src/app.ts"), "@src/app.ts");
  assert.equal(mentions.formatFileReference("docs/Release notes.md"), '@"docs/Release notes.md"');
  assert.equal(mentions.formatFileReference("docs/café/résumé.md"), "@docs/café/résumé.md");
  assert.equal(mentions.formatFileReference("docs/café résumé.md"), '@"docs/café résumé.md"');

  for (const bad of ["/etc/passwd", "../secret.txt", "a/../b", "~/ssh", "C:\\x", "file:///a", ".git/config", "a//b", "dir/"]) {
    assert.equal(mentions.isValidRelativeFilePath(bad), false, bad);
    assert.throws(() => mentions.formatFileReference(bad));
  }
  for (const badSkill of ["src/app.ts", "/release", "@foo", "$bar", "a b", "..", "a\\b"]) {
    assert.equal(mentions.isValidSkillId(badSkill), false, badSkill);
  }
});

test("replaceTextareaTrigger validates UTF-16 range and caret with surrogate pairs", async () => {
  const { mentions } = await loadModules();
  let val = "🚀 check @rel next";
  let sel = { start: 13, end: 13 };
  const ta = {
    value: () => val,
    selected_range: () => ({ ...sel }),
    set_selected_range: (r) => { sel = { ...r }; },
    replace: (txt) => {
      val = val.slice(0, sel.start) + txt + val.slice(sel.end);
      sel = { start: sel.start + txt.length, end: sel.start + txt.length };
    },
  };
  const trigger = mentions.detectTriggerAtCaret(val, sel, "opencode");
  assert.deepEqual({ start: trigger.start, end: trigger.end }, { start: 9, end: 13 });
  const res = mentions.replaceTextareaTrigger(ta, trigger, '@"docs/Release notes.md"');
  assert.equal(res.ok, true);
  assert.equal(val, '🚀 check @"docs/Release notes.md" next');
  assert.deepEqual(sel, { start: 33, end: 33 });

  // Caret moved -> refuses replacement without mutating text
  sel = { start: 0, end: 0 };
  const moved = mentions.replaceTextareaTrigger(ta, trigger, "@src/app.ts");
  assert.equal(moved.ok, false);
  assert.equal(val, '🚀 check @"docs/Release notes.md" next');

  // Same-length text changed underneath at [start, end] -> refuses replacement
  val = "🚀 check @zzz next";
  sel = { start: 13, end: 13 };
  const mismatched = mentions.replaceTextareaTrigger(ta, trigger, "@src/app.ts");
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.reason, "trigger_mismatch");
  assert.equal(val, "🚀 check @zzz next");
});

test("skill discovery handles OpenCode, Copilot, and Claude/Codex filesystem metadata", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "kanban-v4-skills-"));
  const fakeHome = path.join(tmp, "home");
  const proj = path.join(tmp, "repo");
  try {
    await mkdir(path.join(fakeHome, ".claude/skills/user-skill"), { recursive: true });
    await mkdir(path.join(proj, ".claude/skills/manual-ok"), { recursive: true });
    await mkdir(path.join(proj, ".claude/skills/hidden-skill"), { recursive: true });
    await mkdir(path.join(proj, ".codex/skills/codex-skill"), { recursive: true });
    await writeFile(path.join(fakeHome, ".claude/skills/user-skill/SKILL.md"), "---\ndescription: User home skill\n---\n");
    await writeFile(path.join(proj, ".claude/skills/manual-ok/SKILL.md"), "---\ndisable-model-invocation: true\ndescription: User invocable slash skill\n---\n");
    await writeFile(path.join(proj, ".claude/skills/hidden-skill/SKILL.md"), "---\nuser-invocable: false\ndescription: Should stay hidden\n---\n");
    await writeFile(path.join(proj, ".codex/skills/codex-skill/SKILL.md"), "---\nname: codex-named\ndescription: Codex workspace skill\n---\n");

    const { mentions } = await loadModules({
      exec: async (cmd, args, opts) => {
        if (cmd === "/bin/sh" && args.includes("api") && args.some((a) => String(a).startsWith("/api/skill"))) {
          return {
            code: 0,
            stdout: JSON.stringify({
              data: [
                { id: "release-check", name: "Release Check", description: "Check release" },
                { id: "disabled-oc", name: "Disabled", disabled: true },
              ],
            }),
          };
        }
        if (cmd === "copilot" && args[0] === "skill") {
          return {
            code: 0,
            stdout: JSON.stringify([
              { name: "deploy", description: "Deploy app", enabled: true },
              { name: "secret-disabled", description: "Disabled", enabled: false },
            ]),
          };
        }
        return execFileAsync(cmd, args, { cwd: opts?.cwd, env: { ...process.env, HOME: fakeHome } })
          .then((r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }))
          .catch((e) => ({ code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" }));
      },
    });

    const oc = await mentions.discoverSkills({ agentKey: "opencode", folder: proj });
    assert.equal(oc.ok, true);
    assert.deepEqual(oc.skills.map((s) => s.id), ["release-check"]);
    assert.equal(oc.excludedIds.has("disabled-oc"), true);

    const cp = await mentions.discoverSkills({ agentKey: "copilot", folder: proj });
    assert.equal(cp.ok, true);
    assert.deepEqual(cp.skills.map((s) => s.id), ["deploy"]);
    assert.equal(cp.excludedIds.has("secret-disabled"), true);

    const cl = await mentions.discoverSkills({ agentKey: "claude", folder: proj });
    assert.equal(cl.ok, true);
    assert.deepEqual(cl.skills.map((s) => s.id).sort(), ["manual-ok", "user-skill"]);
    assert.equal(cl.excludedIds.has("hidden-skill"), true);

    const cxRes = await mentions.discoverSkills({ agentKey: "codex", folder: proj });
    assert.equal(cxRes.ok, true);
    assert.equal(cxRes.skills.some((s) => s.id === "codex-named"), true);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("workspace file discovery prefers Git, falls back to bounded non-Git, and avoids remote-to-local fallback", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "kanban-v4-files-"));
  const nonGit = path.join(tmp, "plain");
  const gitDir = path.join(tmp, "gitrepo");
  try {
    await mkdir(path.join(nonGit, "node_modules/pkg"), { recursive: true });
    await mkdir(path.join(nonGit, "docs"), { recursive: true });
    await writeFile(path.join(nonGit, "node_modules/pkg/ignored.js"), "x");
    await writeFile(path.join(nonGit, "docs/Release notes.md"), "notes");

    await mkdir(path.join(gitDir, "src"), { recursive: true });
    await execFileAsync("git", ["init"], { cwd: gitDir });
    await writeFile(path.join(gitDir, ".gitignore"), "dist/\n");
    await mkdir(path.join(gitDir, "dist"), { recursive: true });
    await writeFile(path.join(gitDir, "dist/bundle.js"), "x");
    await writeFile(path.join(gitDir, "src/app.ts"), "export {};");

    let execCount = 0;
    const { mentions } = await loadModules({
      machines: () => [{ name: null, layout: "ready" }, { name: "remote-box", layout: "unavailable" }],
      exec: async (cmd, args, opts) => {
        execCount += 1;
        return execFileAsync(cmd, args, { cwd: opts?.cwd, encoding: "utf8" })
          .then((r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }))
          .catch((e) => ({ code: e.code ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" }));
      },
    });

    const gitFiles = await mentions.discoverWorkspaceFiles({ folder: gitDir });
    assert.equal(gitFiles.ok, true);
    assert.deepEqual(gitFiles.files, [".gitignore", "src/app.ts"]);

    const plainFiles = await mentions.discoverWorkspaceFiles({ folder: nonGit });
    assert.equal(plainFiles.ok, true);
    assert.deepEqual(plainFiles.files, ["docs/Release notes.md"]);

    const beforeOffline = execCount;
    const offline = await mentions.discoverWorkspaceFiles({ folder: "/remote/proj", machine: "remote-box" });
    assert.equal(offline.ok, false);
    assert.equal(execCount, beforeOffline);
    assert.deepEqual(mentions.effectiveDraftLocation({ spaceId: "", folder: "", machine: "remote-box" }), {
      folder: "",
      machine: "remote-box",
    });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("mixed collision items stay distinct and incomplete skill discovery allows safe exact IDs only", async () => {
  const { mentions } = await loadModules();
  const filtered = mentions.filterPickerItems(
    "release-check",
    ["release-check", "src/release-check.ts"],
    { ok: true, skills: [{ id: "release-check", name: "Release Check", description: "Run checks" }], excludedIds: new Set(["hidden"]), partial: true },
    { files: true, skills: true },
  );
  assert.equal(filtered.fileItems.length, 2);
  assert.equal(filtered.skillItems.length, 1);
  assert.equal(filtered.items.length, 3);

  const manual = mentions.filterPickerItems(
    "custom-skill",
    [],
    { ok: false, skills: [], excludedIds: new Set(["hidden"]), partial: true },
    { files: false, skills: true },
  );
  assert.equal(manual.skillItems[0]?.id, "custom-skill");
  assert.equal(manual.skillItems[0]?.custom, true);

  const blockedHidden = mentions.filterPickerItems(
    "hidden",
    [],
    { ok: true, skills: [], excludedIds: new Set(["hidden"]), partial: true },
    { files: false, skills: true },
  );
  assert.equal(blockedHidden.skillItems.length, 0);

  const blockedPath = mentions.filterPickerItems(
    "src/app.ts",
    [],
    { ok: false, skills: [], excludedIds: new Set(), partial: true },
    { files: false, skills: true },
  );
  assert.equal(blockedPath.skillItems.length, 0);
});

test("a non-Git scan keeps accessible files when a subfolder cannot be read", async () => {
  const { mentions } = await loadModules({
    exec: async (cmd) => cmd === "git"
      ? { code: 128, stdout: "", stderr: "not a Git repository" }
      : { code: 1, stdout: "./.gitconfig\0./dev/settings.json\0", stderr: "" },
  });
  const result = await mentions.discoverWorkspaceFiles({ folder: "/Users/tester" });
  assert.equal(result.ok, true);
  assert.deepEqual(result.files, [".gitconfig", "dev/settings.json"]);
});

test("a broad file query ranks a large catalog without sorting thousands of matches", async () => {
  const { mentions } = await loadModules();
  const paths = Array.from({ length: 4999 }, (_, i) => `source/part-${i}/component-${i}.txt`);
  paths.push("docs/source");
  const sort = Array.prototype.sort;
  let largestSort = 0;
  Array.prototype.sort = function (compare) {
    largestSort = Math.max(largestSort, this.length);
    return sort.call(this, compare);
  };
  let results;
  try {
    results = mentions.filterPickerItems("source", paths, [], { files: true });
    mentions.filterPickerItems("", paths, [], { files: true });
  } finally {
    Array.prototype.sort = sort;
  }
  assert.equal(results.fileItems.length, 40);
  assert.equal(results.fileItems[0].path, "docs/source");
  assert.ok(largestSort <= 40, `picker sorted ${largestSort} paths on the UI thread`);

  let pauses = 0;
  const batched = await mentions.searchWorkspaceFileCatalog(paths, "source", async () => {
    pauses += 1;
    return true;
  });
  assert.ok(pauses > 1, "large search yielded between batches");
  assert.deepEqual(batched, results.fileItems.map(({ path }) => path));
  assert.equal(await mentions.searchWorkspaceFileCatalog(paths, "source", async () => false), null);
});

test("KanbanBoard details modal supports keyboard/mouse selection, Escape dismissal, stale discard, and Save round-trip", async () => {
  let resolveOpencode;
  let resolveFiles;
  let execCalls = [];
  const { KanbanBoard, roles } = await loadModules({
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts });
      if (cmd === "git" && args[0] === "rev-parse") return { code: 0, stdout: "/proj\n" };
      if (cmd === "git" && args[0] === "ls-files") {
        if (opts.cwd === "/proj-slow") {
          return new Promise((r) => { resolveFiles = r; });
        }
        return { code: 0, stdout: "src/app.ts\0docs/Release notes.md\0" };
      }
      if (cmd === "/bin/sh" && args.includes("api") && args.some((a) => String(a).startsWith("/api/skill"))) {
        if (opts.cwd === "/proj-slow") {
          return new Promise((r) => { resolveOpencode = r; });
        }
        return { code: 0, stdout: JSON.stringify({ data: [{ id: "release-check", name: "Release Check", description: "Checks" }] }) };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  });

  const cx = makeTestCx();
  const view = new KanbanBoard();
  view.init({}, cx);
  await cx.drain();
  view.syncDraftFromCard(null, cx);
  view.draft.agentKey = "opencode";
  view.draft.folder = "/proj";

  // Verify picker keybindings are scoped to KanbanMention* contexts
  assert.ok(cx.boundKeys.some((b) => b.context === "KanbanMentionSelected > Input" && b.keystroke === "enter"));
  assert.ok(!cx.boundKeys.some((b) => b.context === "KanbanMentionOpen > Input" && b.keystroke === "enter"));
  assert.ok(cx.boundKeys.some((b) => b.context === "KanbanMentionColumns > Input" && b.keystroke === "right"));
  assert.ok(!cx.boundKeys.some((b) => b.context === "KanbanMentionOpen > Input" && b.keystroke === "right"));

  // Typing @ opens picker and loads files + skills once
  view.detailsDescInput.set_value("Check @");
  view.detailsDescInput.emit("change", {}, cx);
  await cx.drain();
  const callsAfterTrigger = execCalls.length;
  assert.ok(callsAfterTrigger >= 2);
  assert.equal(view.mentionHighlightKey, null);

  // Typing filter characters filters loaded items without re-running commands
  view.detailsDescInput.set_value("Check @rel");
  view.detailsDescInput.emit("change", {}, cx);
  assert.equal(execCalls.length, callsAfterTrigger);

  // Rendering the open picker uses valid GPUI accessibility roles (list_box / list_box_option)
  roles.length = 0;
  view.render(cx);
  assert.ok(roles.includes("list_box"));
  assert.ok(roles.includes("list_box_option"));

  // Enter does nothing when nothing is highlighted
  view.confirmHighlightedMention(cx);
  assert.equal(view.detailsDescInput.value(), "Check @rel");

  // Down highlights item 0 ("docs/Release notes.md"), Enter confirms it with quotes
  view.moveMentionHighlight(1, cx);
  assert.equal(view.mentionHighlightKey, "file:docs/Release notes.md");
  view.confirmHighlightedMention(cx);
  assert.equal(view.detailsDescInput.value(), 'Check @"docs/Release notes.md"');
  assert.equal(view.mentionTrigger, null);

  // If text changes underneath at same caret/offsets before confirmation, confirmation is rejected
  view.detailsDescInput.set_value("Check @rel");
  view.detailsDescInput.emit("change", {}, cx);
  view.moveMentionHighlight(1, cx);
  view.detailsDescInput.set_value("Check @zzz");
  view.confirmHighlightedMention(cx);
  assert.equal(view.detailsDescInput.value(), "Check @zzz");

  // Escape dismisses picker and stays dismissed while editing the dismissed token, reopening only on a new query
  view.detailsDescInput.set_value('Check @"docs/Release notes.md" @r');
  view.detailsDescInput.emit("change", {}, cx);
  assert.ok(view.mentionTrigger);
  view.dismissMentionPicker(cx);
  assert.equal(view.mentionTrigger, null);
  assert.equal(cx.wasStopped(), true);

  view.detailsDescInput.set_value('Check @"docs/Release notes.md" @re');
  view.detailsDescInput.emit("change", {}, cx);
  assert.equal(view.mentionTrigger, null);

  view.detailsDescInput.set_value('Check @"docs/Release notes.md" @re /');
  view.detailsDescInput.emit("change", {}, cx);
  // OpenCode does not trigger on /, switch to unassigned and trigger @release
  view.draft.agentKey = "";
  view.detailsDescInput.set_value('Check @"docs/Release notes.md" @re @release');
  view.detailsDescInput.emit("change", {}, cx);
  await cx.drain();
  assert.ok(view.mentionTrigger);

  // Stale results from /proj-slow are discarded after folder changes back to /proj
  view.draft.folder = "/proj-slow";
  view.refreshMentionTrigger(cx, { resetHighlight: true });
  await new Promise((r) => setTimeout(r, 10));
  view.draft.folder = "/proj";
  view.refreshMentionTrigger(cx, { resetHighlight: true });
  resolveFiles?.({ code: 0, stdout: "stale/file.ts\0" });
  resolveOpencode?.({ code: 0, stdout: JSON.stringify({ data: [{ id: "stale-skill" }] }) });
  await cx.drain();
  const pickerView = view.getMentionPickerView();
  assert.ok(!pickerView.fileItems.some((f) => f.path === "stale/file.ts"));
  assert.ok(!pickerView.skillItems.some((s) => s.id === "stale-skill"));

  // Confirm skill for unassigned retains typed sigil, then changing agent later preserves text
  view.moveMentionHighlight(1, cx);
  view.moveMentionHighlight(1, cx, "column");
  assert.equal(view.mentionHighlightKey, "skill:release-check");
  view.confirmHighlightedMention(cx);
  assert.equal(view.detailsDescInput.value(), 'Check @"docs/Release notes.md" @re @release-check');
  view.draft.agentKey = "copilot";

  // Save and reopen preserves plain text exactly
  view.detailsTitleInput.set_value("Plain ref task");
  view.saveTaskModal(cx);
  await cx.drain();
  const savedCard = view.activeBoard().cards.find((c) => c.title === "Plain ref task");
  assert.equal(savedCard.description, 'Check @"docs/Release notes.md" @re @release-check');
  assert.equal("references" in savedCard, false);
  view.syncDraftFromCard(savedCard, cx);
  assert.equal(view.detailsDescInput.value(), 'Check @"docs/Release notes.md" @re @release-check');
});

test("async file resolution does not shift an already highlighted skill", async () => {
  let resolveSlowFiles;
  let resolveSlowSkills;
  let slowSkills;
  const { KanbanBoard } = await loadModules({
    exec: async (cmd, args) => {
      if (cmd === "git" && args[0] === "rev-parse") return { code: 0, stdout: "/proj\n" };
      if (cmd === "git" && args[0] === "ls-files") {
        return new Promise((r) => { resolveSlowFiles = r; });
      }
      if (cmd === "/bin/sh" && args.includes("api") && args.some((a) => String(a).startsWith("/api/skill"))) {
        return slowSkills ??= new Promise((r) => { resolveSlowSkills = r; });
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  });

  const cx = makeTestCx();
  const view = new KanbanBoard();
  view.init({}, cx);
  await cx.drain();
  view.syncDraftFromCard(null, cx);
  view.draft.agentKey = "opencode";
  view.draft.folder = "/proj-race";

  view.detailsDescInput.set_value("Run @rel");
  view.detailsDescInput.emit("change", {}, cx);
  await new Promise((r) => setTimeout(r, 10));
  // Skills resolve first; user highlights the skill
  resolveSlowSkills({ code: 0, stdout: JSON.stringify({ data: [{ id: "release-check", name: "Release Check" }] }) });
  await new Promise((r) => setTimeout(r, 10));
  view.moveMentionHighlight(1, cx);
  assert.equal(view.mentionHighlightKey, "skill:release-check");

  // Files resolve afterwards and change the keyboard order.
  resolveSlowFiles({ code: 0, stdout: "docs/release-notes.md\0src/release.ts\0" });
  await cx.drain();
  assert.equal(view.mentionHighlightKey, "skill:release-check");
  view.confirmHighlightedMention(cx);
  assert.equal(view.detailsDescInput.value(), "Run @release-check");
});

test("OpenCode @plan recovers from an empty startup catalog and keeps both lists visible", async () => {
  let skillRequests = 0;
  const { KanbanBoard } = await loadModules({
    exec: async (cmd, args) => {
      if (cmd === "git" && args[0] === "rev-parse") return { code: 0, stdout: "/proj\n" };
      if (cmd === "git" && args[0] === "ls-files") {
        return { code: 0, stdout: Array.from({ length: 22 }, (_, i) => `plans/plan-${i}.md\0`).join("") };
      }
      if (cmd === "/bin/sh" && args.includes("api") && args.some((a) => String(a).startsWith("/api/skill"))) {
        skillRequests += 1;
        const data = skillRequests === 1 ? [] : [
          { id: "plan-and-implement", autoinvoke: false }, { id: "planning-notes" },
        ];
        return { code: 0, stdout: JSON.stringify({ data }) };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  });
  const cx = makeTestCx();
  const board = new KanbanBoard();
  board.init({}, cx);
  await cx.drain();
  board.syncDraftFromCard(null, cx);
  board.draft.agentKey = "opencode";
  board.draft.folder = "/proj";

  board.detailsDescInput.set_value("@plan");
  board.detailsDescInput.emit("change", {}, cx);
  await cx.drain();

  assert.equal(skillRequests, 2);
  const view = board.getMentionPickerView();
  assert.equal(view.fileItems.length, 22);
  assert.deepEqual(view.skillItems.map((item) => item.id), ["plan-and-implement", "planning-notes"]);
  const lists = board.buildMentionListSpec(view);
  assert.deepEqual(lists.groups.map((group) => group.label), ["Files", "Skills"]);

  board.moveMentionHighlight(1, cx);
  assert.equal(board.mentionHighlightKey, view.fileItems[0].key);
  board.moveMentionHighlight(1, cx);
  assert.equal(board.mentionHighlightKey, view.fileItems[1].key);
  board.moveMentionHighlight(1, cx, "column");
  assert.equal(board.mentionHighlightKey, "skill:planning-notes");
  board.moveMentionHighlight(-1, cx);
  assert.equal(board.mentionHighlightKey, "skill:plan-and-implement");
  board.moveMentionHighlight(1, cx);
  assert.equal(board.mentionHighlightKey, "skill:planning-notes");
  board.moveMentionHighlight(-1, cx, "column");
  assert.equal(board.mentionHighlightKey, view.fileItems[1].key);

  const unmatched = board.buildMentionListSpec({ ...view, skillItems: [] });
  assert.equal(unmatched.groups[1].status, "No matching skills.");
});

test("@ browses hidden folders like Quick Open and inserts the selected file as text", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "kanban-quick-open-"));
  const subfolder = ".agents/skills/Release review";
  const file = `${subfolder}/SKILL.md`;
  try {
    await mkdir(path.join(root, subfolder), { recursive: true });
    await writeFile(path.join(root, file), "fixture");
    const { KanbanBoard, mentions } = await loadModules({
      exec: async (cmd, args, opts) => {
        if (cmd === "python3") {
          const result = await execFileAsync(cmd, args, { cwd: opts.cwd });
          return { code: 0, stdout: result.stdout };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });
    const results = await mentions.searchWorkspacePaths({ folder: root, query: ".agents/skills/release/skl.md" });
    assert.deepEqual(results.items.map((item) => item.path), [file]);
    const outside = await mentions.searchWorkspacePaths({ folder: root, query: "../" });
    assert.match(outside.error, /task folder/);

    const cx = makeTestCx();
    cx.timer.after = (delay, callback) => { if (delay === 250) cx.spawn(async () => callback(cx)); };
    const board = new KanbanBoard();
    board.init({}, cx);
    await cx.drain();
    board.syncDraftFromCard(null, cx);
    board.draft.agentKey = "copilot";
    board.draft.folder = root;
    board.detailsDescInput.set_value("Read @.agents/skills");
    board.detailsDescInput.emit("change", {}, cx);
    await cx.drain();

    assert.deepEqual(board.getMentionPickerView().fileItems, [
      { kind: "file", key: `folder:${subfolder}`, path: subfolder, folder: true },
    ]);
    board.moveMentionHighlight(1, cx);
    board.moveDetailsFocus(false, false, cx);
    assert.equal(board.detailsDescInput.value(), `Read @"${subfolder}/`);
    await cx.drain();
    assert.deepEqual(board.getMentionPickerView().fileItems.map((item) => item.path), [file]);
    board.moveMentionHighlight(1, cx);
    board.confirmHighlightedMention(cx);
    assert.equal(board.detailsDescInput.value(), `Read @"${file}"`);
    assert.equal(board.mentionTrigger, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
