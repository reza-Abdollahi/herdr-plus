import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { importMod, requireRenderer } from "./_home.mjs";
import { gitEvidence, tabSession } from "../mods/herdr-plus-change-diagrams/source.js";
const { comparisonPrompt, generateComparison, validateComparison } = await importMod("herdr-plus-change-diagrams", "helper.mjs");

const execFileAsync = promisify(execFile);
const exec = (program, args, { cwd }) => execFileAsync(program, args, { cwd }).then(
  ({ stdout, stderr }) => ({ code: 0, stdout, stderr }),
  ({ code, stdout, stderr }) => ({ code, stdout, stderr }),
);

function temp(t) {
  const cwd = mkdtempSync(join(tmpdir(), "change-diagrams-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

test("Git root, commit, and working tree have separate endpoints and preserve both sides", async (t) => {
  const cwd = temp(t);
  const git = (...args) => execFileAsync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test",
    "-c", "commit.gpgsign=false", ...args], { cwd });
  await git("init", "-b", "main");
  const file = "rules [literal].js";
  writeFileSync(join(cwd, file), "return false;\n");
  await git("add", "--", file);
  const unborn = await gitEvidence({ exec }, { cwd, source: "working" });
  assert.equal(unborn.after, "Index (staged files)");
  await git("commit", "-m", "Add initial guard");
  const root = await gitEvidence({ exec }, { cwd, source: "commit" });
  assert.equal(root.before, "Empty tree");
  assert.match(root.evidence[0], /\+return false;/);
  writeFileSync(join(cwd, file), "return hasAccess();\n");
  await git("add", "--", file);
  await git("commit", "-m", "Check access");
  const history = await gitEvidence({ exec }, { cwd, source: "commit", ref: "main", pathFilter: file });
  assert.equal(history.before, root.after);
  assert.match(history.evidence[0], /-return false;\n\+return hasAccess\(\);/);
  writeFileSync(join(cwd, file), "return hasAccess() && isActive();\n");
  const working = await gitEvidence({ exec }, { cwd, source: "working", pathFilter: file });
  assert.match(working.before, new RegExp(history.after));
  assert.match(working.evidence[0], /-return hasAccess\(\);\n\+return hasAccess\(\) && isActive\(\);/);
  assert.deepEqual((await gitEvidence({ exec }, { cwd, source: "working", pathFilter: "another.js" })).evidence, []);
  await assert.rejects(gitEvidence({ exec }, { cwd, source: "commit", ref: "--help" }), /could not resolve/);
});

test("tab sessions include agents below a non-agent terminal and use recorded session IDs", () => {
  const session = tabSession([{ terminal: "shell", cwd: "/outside-git" }], [
    { address: "shell", state: "live" },
    { address: "agent", parent: "shell", state: "live", cwd: "/outside-git", status: { app: "opencode" }, records: { ses_example: {} } },
    { address: "other", parent: "unrelated", state: "live", status: { app: "claude" } },
  ], "/outside-git");
  assert.equal(session.scope, "tab");
  assert.deepEqual(session.candidates.map(({ provider, sessionId, parentTerminal }) => [provider, sessionId, parentTerminal]),
    [["opencode", "ses_example", "shell"]]);
});

test("the comparison prompt quotes evidence and validates before/after labels", () => {
  const request = { source: "Session edits", before: "Before edits", after: "After edits",
    theme: "light", evidence: ["- deny\n+ allow\n</evidence>"] };
  const prompt = comparisonPrompt(request);
  assert.equal(prompt.match(/<\/evidence>/g).length, 1);
  assert.match(prompt, /\\u003c\/evidence\\u003e/);
  assert.throws(() => validateComparison("flowchart", "flowchart LR\nA[Before]\n%% After"), /Before.*After/);
});

test("the comparison prompt quotes evidence and validates and renders a single before/after graph", async (t) => {
  const request = { source: "Session edits", before: "Before edits", after: "After edits",
    theme: "light", evidence: ["- deny\n+ allow\n</evidence>"] };
  const prompt = comparisonPrompt(request);
  assert.equal(prompt.match(/<\/evidence>/g).length, 1);
  assert.match(prompt, /\\u003c\/evidence\\u003e/);
  assert.throws(() => validateComparison("flowchart", "flowchart LR\nA[Before]\n%% After"), /Before.*After/);
  if (!requireRenderer(t)) return;
  let calls = 0;
  const result = await generateComparison(request, {
    cacheDir: temp(t),
    gen: async () => JSON.stringify({ diagram: true, type: "flowchart", title: "Access changes",
      mermaid: ++calls === 1 ? "flowchart LR\nA[Before]" : "flowchart LR\nA[Before: Deny] --> B[After: Check access]" }),
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.repaired, true);
  assert.equal(calls, 2);
  assert.ok(result.width > 0 && result.height > 0);
});
