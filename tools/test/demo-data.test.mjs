import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const generator = path.join(root, "tools/demo/make-demo-data.mjs");
const scripts = {
  sessions: "herdr-plus-sessions/mods/herdr-plus-sessions/fetch_sessions.py",
  edits: "herdr-plus-edits/mods/herdr-plus-edits/extract_session_changes.py",
  commands: "herdr-plus-commands/mods/herdr-plus-commands/extract_session_commands.py",
  prompts: "herdr-plus-prompts/mods/herdr-plus-prompts/prompts.py",
  tasks: "herdr-plus-tasks/mods/herdr-plus-tasks/tasks.py",
  answer: "herdr-plus-diagrams/mods/herdr-plus-diagrams/extract_answer.py",
};
function safeEnv(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && !["HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "COPILOT_HOME", "CLAUDE_CONFIG_DIR", "HERDR_SESSIONS_HOME", "HERDR_PLUS_AUDIT", "PYTHONPATH"].includes(key)));
  return { ...env, HOME: home, XDG_DATA_HOME: path.join(home, ".local/share"), XDG_CONFIG_HOME: path.join(home, ".config"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", PYTHONDONTWRITEBYTECODE: "1" };
}
function run(home, args = []) {
  return spawnSync(process.execPath, [generator, "--home", home, ...args], { encoding: "utf8", env: safeEnv(home) });
}
function extract(home, name, payload) {
  const args = ["-B", path.join(root, scripts[name])];
  if (payload !== undefined) args.push(name === "sessions" ? String(payload) : JSON.stringify(payload));
  const env = { ...safeEnv(home), PYTHONPATH: path.dirname(path.join(root, scripts.prompts)) };
  return JSON.parse(execFileSync("python3", args, { env, encoding: "utf8" }));
}
function git(home, repo, ...args) {
  return execFileSync("git", ["-C", path.join(home, "code", repo), ...args], { env: safeEnv(home), encoding: "utf8" }).trimEnd();
}
function walk(rootDir, rel = "") {
  const files = [];
  for (const entry of fs.readdirSync(path.join(rootDir, rel), { withFileTypes: true })) {
    const name = path.join(rel, entry.name);
    if (entry.isDirectory()) files.push(...walk(rootDir, name));
    else if (entry.isFile()) files.push(name);
  }
  return files;
}

test("fictional demo data works with every provider and extractor", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-demo-test-"));
  const home = path.join(scratch, "home");
  const other = path.join(scratch, "other");
  try {
    const generated = run(home);
    assert.equal(generated.status, 0, generated.stderr);
    const manifest = JSON.parse(fs.readFileSync(path.join(home, ".demo-data.json"), "utf8"));
    assert.equal(manifest.sessions.length, 4);
    for (const repo of ["acme-shop", "notes-app", "docs-site"]) {
      assert.equal(git(home, repo, "rev-parse", "--is-inside-work-tree"), "true");
      const count = Number(git(home, repo, "rev-list", "--count", "HEAD"));
      assert.ok(count >= 4 && count <= 8);
      assert.equal(git(home, repo, "remote"), "");
      const commits = git(home, repo, "log", "--format=%an <%ae>|%cn <%ce>|%ct").split("\n");
      for (const commit of commits) {
        const [author, committer, timestamp] = commit.split("|");
        assert.equal(author, "Demo User <demo@example.com>");
        assert.equal(committer, author);
        assert.ok(Date.now() - Number(timestamp) * 1000 < 21 * 86400000);
      }
      if (repo !== "docs-site") {
        const status = git(home, repo, "status", "--porcelain");
        assert.match(status, / M src\/app\.js/);
        assert.match(status, / D legacy\.txt/);
        assert.match(status, /\?\? src\/feature\.js/);
      }
    }
    const listed = extract(home, "sessions", 7).sessions;
    const counts = { sessions: 0, edits: 0, commands: 0, prompts: 0, tasks: 0, answers: 0 };
    for (const provider of ["claude", "copilot", "opencode"]) {
      const found = listed.filter((s) => s.provider === provider);
      assert.equal(found.length, 4, provider);
      counts.sessions += found.length;
      for (const session of found) {
        assert.ok(session.cwd_exists);
        assert.ok(Date.now() - session.created_ms < 7 * 86400000);
        assert.ok(manifest.sessions.some((s) => s[provider] === session.id && s.title === session.title));
        const candidates = [{ provider, sessionId: session.id }];
        const edits = extract(home, "edits", { candidates });
        assert.ok(edits.files.some((f) => f.path === path.join(session.cwd, "src/app.js") && f.add > 0 && f.del > 0), JSON.stringify(edits));
        counts.edits += edits.files.length;
        if (provider === "opencode" && session.cwd.endsWith(`${path.sep}docs-site`)) {
          const activity = extract(home, "edits", { mode: "fileActivity", scope: "focused", candidates, groupBy: "folders" });
          const byPath = new Map(activity.files.map((file) => [file.path, file]));
          const both = byPath.get(path.join(session.cwd, "src/app.js"));
          const readOnly = byPath.get(path.join(session.cwd, "tests/search.test.js"));
          const changedOnly = byPath.get(path.join(session.cwd, "src/pricing/tax.js"));
          const deleted = byPath.get(path.join(session.cwd, "src/legacy/cache.js"));
          assert.ok(both?.reads > 0 && both.edits > 0, JSON.stringify(activity));
          assert.ok(readOnly?.reads > 0 && readOnly.edits === 0, JSON.stringify(activity));
          assert.ok(changedOnly?.reads === 0 && changedOnly.edits > 0, JSON.stringify(activity));
          assert.equal(deleted?.deleted, true, JSON.stringify(activity));
        }
        const commands = extract(home, "commands", { candidates });
        assert.deepEqual(commands.commands.map((c) => c.command), ["npm test", "git status"]);
        assert.ok(commands.commands.every((c) => c.exitCode === 0));
        assert.match(commands.command.output, /passed/);
        counts.commands += commands.commands.length;
        const argv = provider === "opencode" ? ["--session", session.id] : ["--resume", session.id];
        const payload = { provider, sessionId: session.id, argv, pid: 0, cwd: session.cwd, titles: [session.title], skipConfigLookup: true };
        const prompts = extract(home, "prompts", payload);
        assert.equal(prompts.ok, true, JSON.stringify(prompts));
        assert.equal(prompts.prompts.length, 2);
        assert.match(prompts.prompts[0].text, /fictional Acme/);
        counts.prompts += prompts.prompts.length;
        const tasks = extract(home, "tasks", payload);
        assert.equal(tasks.ok, true, JSON.stringify(tasks));
        assert.equal(tasks.summary.completed, 1);
        assert.equal(tasks.summary.remaining, 1);
        counts.tasks += tasks.tasks.length;
        const answer = extract(home, "answer", { provider, sessionId: session.id });
        assert.equal(answer.ok, true, JSON.stringify(answer));
        assert.equal(answer.complete, true);
        assert.match(answer.answer, /fictional/);
        counts.answers++;
      }
    }
    for (const file of walk(home)) {
      const content = fs.readFileSync(path.join(home, file));
      assert.equal(content.includes(Buffer.from(os.homedir())), false, `${file} contains the test runner home`);
    }
    assert.notEqual(run(home).status, 0, "non-empty home must be refused");
    assert.equal(run(other).status, 0);
    const structure = (dir) => walk(dir).filter((file) => !file.includes(`${path.sep}.git${path.sep}`)).map((file) => file.replace(dir.replace(/[^A-Za-z0-9]/g, "-"), "HOME")).sort();
    assert.deepEqual(structure(home), structure(other));
    const forced = run(home, ["--force"]);
    assert.equal(forced.status, 0, forced.stderr);
    assert.ok(fs.existsSync(path.join(home, ".herdr-plus/backup/demo-0/.demo-data.json")));
    assert.equal(extract(home, "sessions", 7).sessions.length, 12);
    console.log(`Extractor counts: ${JSON.stringify(counts)}`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test("refuses a symlinked backup directory in a scratch home", () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-demo-safety-"));
  try {
    const home = path.join(scratch, "home"), outside = path.join(scratch, "outside");
    fs.mkdirSync(home); fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(home, ".herdr-plus"));
    const result = run(home, ["--force"]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unsafe/);
    assert.deepEqual(fs.readdirSync(outside), []);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
