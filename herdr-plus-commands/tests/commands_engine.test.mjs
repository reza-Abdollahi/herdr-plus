import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CommandList,
  commandFirstLine,
  costSummary,
  displayPath,
  formatBytes,
  formatCost,
  formatDuration,
  latestCommandRow,
  statusMeta,
} from "../mods/herdr-plus-commands/model.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXTRACTOR = path.join(HERE, "../mods/herdr-plus-commands/extract_session_commands.py");

function runExtract(payload) {
  const stdout = execFileSync("python3", [EXTRACTOR, "-"], {
    input: JSON.stringify(payload),
    encoding: "utf-8",
  });
  return JSON.parse(stdout);
}

function makeTempFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scmd-test-"));
  const opencodeDb = path.join(root, "opencode.db");
  const copilotDir = path.join(root, "copilot");
  const claudeProjectsDir = path.join(root, "claude-projects");
  const claudeHistory = path.join(root, "claude-history.jsonl");
  const workDir = path.join(root, "work");
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.mkdirSync(claudeProjectsDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  execFileSync("python3", [
    "-c",
    `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.executescript("""
CREATE TABLE session_v2 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL DEFAULT 'p1',
  parent_id TEXT,
  slug TEXT NOT NULL DEFAULT 's',
  directory TEXT NOT NULL,
  title TEXT,
  version TEXT NOT NULL DEFAULT '1',
  time_created INTEGER NOT NULL,
  time_updated INTEGER NOT NULL,
  time_archived INTEGER
);
CREATE TABLE session_message (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  type TEXT NOT NULL,
  seq INTEGER NOT NULL,
  time_created INTEGER NOT NULL,
  time_updated INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE session_part (
  message_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  type TEXT NOT NULL,
  call_id TEXT,
  time_created INTEGER NOT NULL,
  time_updated INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE job (
  notification_id TEXT PRIMARY KEY,
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  child_session_id TEXT,
  kind TEXT NOT NULL DEFAULT 'subagent',
  title TEXT,
  status TEXT NOT NULL DEFAULT 'completed'
);
""")
conn.commit()
conn.close()
`,
    opencodeDb,
  ]);

  return {
    root,
    workDir,
    storeRoots: { opencodeDb, copilotDir, claudeProjectsDir, claudeHistory },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function insertOpenCodeSession(dbPath, { id, parentId = null, directory, title, createdMs, updatedMs }) {
  execFileSync("python3", [
    "-c",
    `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute(
  "INSERT INTO session_v2 (id, parent_id, directory, title, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?)",
  (sys.argv[2], sys.argv[3] or None, sys.argv[4], sys.argv[5], int(sys.argv[6]), int(sys.argv[7]))
)
conn.commit()
conn.close()
`,
    dbPath,
    id,
    parentId ?? "",
    directory,
    title,
    String(createdMs),
    String(updatedMs ?? createdMs),
  ]);
}

function insertOpenCodeMessage(dbPath, { id, sessionId, type, seq, ts, model = "gemini-4-hydrogen", content, extra }) {
  const payload = JSON.stringify({ role: type, modelID: model, time: { created: ts }, content, ...extra });
  execFileSync("python3", [
    "-c",
    `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute(
  "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
  (sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), int(sys.argv[6]), int(sys.argv[6]), sys.argv[7])
)
conn.commit()
conn.close()
`,
    dbPath,
    id,
    sessionId,
    type,
    String(seq),
    String(ts),
    payload,
  ]);
}

test("OpenCode shell commands extracted in chronological order across parent and sub-agent", () => {
  const fix = makeTempFixture();
  try {
    const db = fix.storeRoots.opencodeDb;
    const t0 = 1795000000000;
    insertOpenCodeSession(db, {
      id: "ses_parent",
      directory: fix.workDir,
      title: "Build command pane",
      createdMs: t0,
      updatedMs: t0 + 15000,
    });
    insertOpenCodeSession(db, {
      id: "ses_child",
      parentId: "ses_parent",
      directory: fix.workDir,
      title: "Child explorer",
      createdMs: t0 + 2000,
      updatedMs: t0 + 5000,
    });

    insertOpenCodeMessage(db, {
      id: "u1", sessionId: "ses_parent", type: "user", seq: 1, ts: t0 + 500,
      content: [{ type: "text", text: "First prompt" }],
    });
    insertOpenCodeMessage(db, {
      id: "m1",
      sessionId: "ses_parent",
      type: "assistant",
      seq: 2,
      ts: t0 + 1000,
      content: [
        {
          type: "tool",
          id: "call_1",
          name: "shell",
          time: { created: t0 + 1000, ran: t0 + 1010, completed: t0 + 1250 },
          state: {
            status: "completed",
            input: { command: "ls -la", workdir: fix.workDir },
            content: [{ type: "text", text: "total 0\nfile.txt\n" }],
            metadata: { exit: 0, pid: 101, shellID: "sh_1", truncated: false },
          },
        },
        {
          type: "tool",
          id: "call_read",
          name: "read",
          state: { status: "completed", input: { path: "file.txt" }, content: [{ type: "text", text: "hello" }] },
        },
      ],
    });

    insertOpenCodeMessage(db, {
      id: "cu1", sessionId: "ses_child", type: "user", seq: 1, ts: t0 + 2500,
      content: [{ type: "text", text: "Child prompt" }],
    });
    insertOpenCodeMessage(db, {
      id: "mc1",
      sessionId: "ses_child",
      type: "assistant",
      seq: 2,
      ts: t0 + 3000,
      content: [
        {
          type: "tool",
          id: "call_2",
          name: "bash",
          time: { created: t0 + 3000, ran: t0 + 3000, completed: t0 + 3500 },
          state: {
            status: "completed",
            input: { command: "false && echo nope", description: "Failing check" },
            content: [
              { type: "text", text: "error line\n" },
              { type: "text", text: "Exit code: 1" },
            ],
            metadata: { exit: 1, truncated: false },
          },
        },
      ],
    });

    insertOpenCodeMessage(db, {
      id: "u2", sessionId: "ses_parent", type: "user", seq: 3, ts: t0 + 5500,
      content: [{ type: "text", text: "Second prompt" }],
    });
    insertOpenCodeMessage(db, {
      id: "m2",
      sessionId: "ses_parent",
      type: "assistant",
      seq: 4,
      ts: t0 + 6000,
      content: [
        {
          type: "tool",
          id: "call_3",
          name: "shell",
          time: { created: t0 + 6000, ran: t0 + 6020 },
          state: {
            status: "running",
            input: { command: "npm test" },
            metadata: {},
          },
        },
      ],
    });

    const res = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_parent", cwd: fix.workDir }],
      preferredTerminal: "t1",
      scope: "focused",
      storeRoots: fix.storeRoots,
    });

    assert.equal(res.commands.length, 3);
    assert.deepEqual(
      res.commands.map((c) => [c.index, c.command, c.exitCode, c.status, c.failed, c.isSubagent, c.turnId]),
      [
        [1, "ls -la", 0, "completed", false, false, "1"],
        [2, "false && echo nope", 1, "completed", true, true, "1"],
        [3, "npm test", null, "running", false, false, "2"],
      ],
    );
    assert.equal(res.commands[0].durationMs, 240);
    assert.equal(res.commands[0].pid, 101);
    assert.equal(res.commands[0].shellId, "sh_1");
    assert.equal(res.commands[0].model, "gemini-4-hydrogen");
    // List mode strips full output
    assert.equal(res.commands[0].output, undefined);
    assert.equal(res.commands[0].outputPreview, "total 0");
    // Detail mode strips redundant trailing "Exit code: 1"
    const detail2 = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_parent", cwd: fix.workDir }],
      preferredTerminal: "t1",
      scope: "focused",
      onlyCommand: res.commands[1].id,
      storeRoots: fix.storeRoots,
    });
    assert.equal(detail2.command.output, "error line\n");
    assert.equal(detail2.command.description, "Failing check");
    assert.equal(detail2.command.exitCode, 1);
  } finally {
    fix.cleanup();
  }
});

test("OpenCode background handoff stays pending until the same shell's result arrives", (t) => {
  const fix = makeTempFixture();
  t.after(() => fix.cleanup());
  const db = fix.storeRoots.opencodeDb;
  const ts = 1795000000000;
  const sessionId = "ses_background";
  insertOpenCodeSession(db, { id: sessionId, directory: fix.workDir, title: "Background command", createdMs: ts });
  insertOpenCodeMessage(db, {
    id: "m1", sessionId, type: "assistant", seq: 1, ts,
    content: [{
      type: "tool", id: "call_bg", name: "shell", time: { created: ts, ran: ts + 10, completed: ts + 20 },
      state: {
        status: "completed", input: { command: "printf hello" },
        content: [{ type: "text", text: "Command moved to the background" }],
        metadata: { status: "running", shellID: "sh_target", pid: 123 },
      },
    }],
  });
  function recordResult(shellID, seq, text, exit) {
    insertOpenCodeMessage(db, {
      id: `m${seq}`, sessionId, type: "synthetic", seq, ts: ts + seq * 100,
      extra: {
        metadata: { source: "shell", shellID, jobID: shellID, state: "completed", truncated: false, exit },
        text: `<background-result kind="shell" id="${shellID}" state="completed">\n${text}\n</background-result>`,
      },
    });
  }
  recordResult("sh_unrelated", 2, "unrelated output", 0);
  const payload = { candidates: [{ terminal: "t1", provider: "opencode", sessionId }], storeRoots: fix.storeRoots };
  const pending = runExtract(payload).command;
  assert.equal(pending.command, "printf hello");
  assert.equal(pending.background, true);
  assert.equal(pending.status, "running");
  assert.equal(pending.exitCode, null);
  assert.equal(pending.endTs, null);
  assert.equal(pending.output, "");
  assert.equal(statusMeta(pending).running, true);

  recordResult("sh_target", 3, "test output\nExit code: 7", 7);
  const done = runExtract({ ...payload, onlyCommand: pending.id }).command;
  assert.equal(done.id, pending.id);
  assert.equal(done.status, "completed");
  assert.equal(done.exitCode, 7);
  assert.equal(done.durationMs, 290);
  assert.equal(done.output, "test output");
  assert.equal(statusMeta(done).failed, true);
  assert.notEqual(done.rev, pending.rev);
});

test("Copilot CLI and Claude Code commands with inline subagents, exit codes, and paths", () => {
  const fix = makeTempFixture();
  try {
    // Copilot fixture
    const cpSessionDir = path.join(fix.storeRoots.copilotDir, "cp-1");
    fs.mkdirSync(cpSessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(cpSessionDir, "workspace.yaml"),
      `id: cp-1\nname: Copilot commands\ncwd: ${fix.workDir}\ncreated_at: 2026-11-24T01:00:00Z\nupdated_at: 2026-11-24T01:05:00Z\n`,
    );
    fs.writeFileSync(
      path.join(cpSessionDir, "events.jsonl"),
      [
        JSON.stringify({
          type: "tool.execution_start",
          timestamp: "2026-11-24T01:00:10.000Z",
          data: {
            toolCallId: "tc1",
            toolName: "bash",
            model: "gpt-6.1-sol",
            turnId: "1",
            arguments: { command: "echo hi", description: "Say hi" },
            shellToolInfo: { possiblePaths: ["src/index.ts"] },
          },
        }),
        JSON.stringify({
          type: "tool.execution_complete",
          timestamp: "2026-11-24T01:00:11.200Z",
          data: {
            toolCallId: "tc1",
            success: true,
            shellExecution: { exitCode: 0 },
            result: { content: "hi\n" },
          },
        }),
        JSON.stringify({
          type: "subagent.started",
          timestamp: "2026-11-24T01:01:00.000Z",
          agentId: "ag1",
          data: { toolCallId: "sub1" },
        }),
        JSON.stringify({
          type: "tool.execution_start",
          timestamp: "2026-11-24T01:01:05.000Z",
          data: {
            toolCallId: "tc2",
            toolName: "bash",
            arguments: { command: "cat missing" },
          },
        }),
        JSON.stringify({
          type: "tool.execution_complete",
          timestamp: "2026-11-24T01:01:05.100Z",
          data: {
            toolCallId: "tc2",
            success: true,
            shellExecution: { exitCode: 1 },
            result: { content: "cat: missing: No such file" },
          },
        }),
      ].join("\n") + "\n",
    );

    const cpRes = runExtract({
      candidates: [{ terminal: "t2", provider: "copilot", sessionId: "cp-1", cwd: fix.workDir }],
      preferredTerminal: "t2",
      scope: "focused",
      storeRoots: fix.storeRoots,
    });
    assert.equal(cpRes.commands.length, 2);
    assert.equal(cpRes.commands[0].durationMs, 1200);
    assert.deepEqual(cpRes.commands[0].possiblePaths, ["src/index.ts"]);
    assert.equal(cpRes.commands[0].turnId, "1");
    assert.equal(cpRes.commands[1].isSubagent, true);
    assert.equal(cpRes.commands[1].subagentSource, "copilot-inline");
    assert.equal(cpRes.commands[1].failed, true);
    assert.equal(cpRes.commands[1].exitCode, 1);

    // Claude fixture
    const clProj = path.join(fix.storeRoots.claudeProjectsDir, "proj-a");
    fs.mkdirSync(clProj, { recursive: true });
    fs.writeFileSync(
      path.join(clProj, "cl-1.jsonl"),
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-11-24T01:59:59.000Z",
          message: { content: [{ type: "text", text: "First prompt" }] },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-11-24T02:00:00.000Z",
          cwd: fix.workDir,
          message: {
            model: "claude-opus",
            content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "pwd", description: "Check dir" } }],
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-11-24T02:00:00.400Z",
          toolUseResult: { stdout: `${fix.workDir}\n`, stderr: "", interrupted: false },
          message: {
            content: [{ type: "tool_result", tool_use_id: "tu1", content: fix.workDir, is_error: false }],
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-11-24T02:00:30.000Z",
          message: { content: [{ type: "text", text: "Second prompt" }] },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-11-24T02:01:00.000Z",
          message: {
            content: [{ type: "tool_use", id: "tu2", name: "Bash", input: { command: "sleep 60" } }],
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-11-24T02:01:02.000Z",
          toolUseResult: { stdout: "", stderr: "killed", interrupted: true },
          message: {
            content: [{ type: "tool_result", tool_use_id: "tu2", content: "killed", is_error: true }],
          },
        }),
      ].join("\n") + "\n",
    );

    const clRes = runExtract({
      candidates: [{ terminal: "t3", provider: "claude", sessionId: "cl-1", cwd: fix.workDir }],
      preferredTerminal: "t3",
      scope: "focused",
      storeRoots: fix.storeRoots,
    });
    assert.equal(clRes.commands.length, 2);
    assert.equal(clRes.commands[0].exitCode, 0);
    assert.equal(clRes.commands[0].durationMs, 400);
    assert.equal(clRes.commands[0].model, "claude-opus");
    assert.equal(clRes.commands[0].turnId, "1");
    assert.equal(clRes.commands[1].status, "cancelled");
    assert.equal(clRes.commands[1].failed, true);
    assert.equal(clRes.commands[1].turnId, "2");
  } finally {
    fix.cleanup();
  }
});

test("model.js CommandList filtering, reverse order, selection, and formatters", () => {
  assert.equal(formatDuration(450), "450ms");
  assert.equal(formatDuration(2450), "2.5s");
  assert.equal(formatDuration(75000), "1m 15s");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(2048), "2.0 KB");
  assert.equal(formatCost(null), "$0");
  assert.equal(formatCost(undefined), "$0");
  assert.equal(formatCost(NaN), "$0");
  assert.equal(formatCost(-0.5), "$0");
  assert.equal(formatCost(0), "$0");
  assert.equal(formatCost(0.00019165), "$0.0002");
  assert.equal(formatCost(0.00999), "$0.0100");
  assert.equal(formatCost(0.0099999), "$0.0100");
  assert.equal(formatCost(0.01), "$0.010");
  assert.equal(formatCost(0.143), "$0.143");
  assert.equal(formatCost(0.9999), "$1.000");
  assert.equal(formatCost(1.234), "$1.23");
  assert.equal(costSummary(null), null);
  assert.equal(costSummary({ goals: { calls: 0, cost: 0 }, explain: { calls: 0, cost: 0 } }), null);
  assert.equal(
    costSummary({ goals: { calls: 1, cost: 0.001 }, explain: { calls: 0, cost: 0 } }),
    "AI cost $0.0010 · 1 call",
  );
  assert.equal(
    costSummary({ goals: { calls: 10, cost: 0.0015 }, explain: { calls: 2, cost: 0.0004 } }),
    "AI cost $0.0019 · 12 calls\ngoals $0.0015 (10) · explain $0.0004 (2)",
  );
  const b = (gc, g, ec, e) => ({ goals: { calls: gc, cost: g }, explain: { calls: ec, cost: e } });
  const store = { ...b(11, 0.0019, 2, 0.0004), tabs: { t1: b(10, 0.0015, 2, 0.0004), t2: b(1, 0.0004, 0, 0) } };
  assert.equal(
    costSummary(store, "t1"),
    "This chat: $0.0019 · 12 calls\ngoals $0.0015 (10) · explain $0.0004 (2)\nAll chats: $0.0023 · 13 calls",
  );
  assert.equal(costSummary(store, "t2"), "This chat: $0.0004 · 1 call\nAll chats: $0.0023 · 13 calls");
  assert.equal(costSummary(store, "t3"), "This chat: no AI calls yet\nAll chats: $0.0023 · 13 calls");
  assert.equal(costSummary({ ...b(1, 0.001, 0, 0), tabs: { t1: b(1, 0.001, 0, 0) } }, "t1"), "This chat: $0.0010 · 1 call");
  assert.equal(costSummary({ ...b(0, 0, 0, 0), tabs: {} }, "t1"), null);
  assert.equal(commandFirstLine("echo a\necho b"), "echo a ↵");
  assert.equal(displayPath("/a/b/c", "/a/b", "/a"), "c");
  assert.equal(displayPath("/a/b", "/a/b", "/a"), ".");

  const cmds = [
    { id: "c1", index: 1, command: "git status", status: "completed", exitCode: 0, outputPreview: "clean" },
    { id: "c2", index: 2, command: "npm test", status: "completed", exitCode: 1, outputPreview: "1 failed", failed: true },
    { id: "c3", index: 3, command: "echo done", status: "running", exitCode: null, outputPreview: "" },
  ];
  assert.equal(statusMeta(cmds[0]).glyph, "✓");
  assert.equal(statusMeta(cmds[1]).glyph, "✗");
  assert.equal(statusMeta(cmds[2]).running, true);
  assert.equal(statusMeta({ status: "pending", exitCode: null }).running, true);
  assert.equal(statusMeta({ status: "in_progress", exitCode: null }).running, true);

  const list = new CommandList(cmds);
  assert.equal(list.totalCount(), 3);
  assert.equal(list.failedCount(), 1);
  assert.equal(list.runningCount(), 1);
  assert.equal(list.rows.map((r) => r.key).join(","), "c1,c2,c3");
  assert.equal(latestCommandRow(list).key, "c3");

  list.rebuild("", true, false);
  assert.deepEqual(list.rows.map((r) => r.key), ["c2"]);

  list.rebuild("npm", false, false);
  assert.deepEqual(list.rows.map((r) => r.key), ["c2"]);

  list.setGoals({ c1: "Check repository working tree status" });
  list.rebuild("working tree", false, false);
  assert.deepEqual(list.rows.map((r) => r.key), ["c1"]);
  list.setGoals({ c1: "Check repository working tree status", c3: "Finish the working tree check" });
  assert.deepEqual(list.rows.map((r) => r.key), ["c1", "c3"]);

  list.rebuild("", false, true);
  assert.deepEqual(list.rows.map((r) => r.key), ["c3", "c2", "c1"]);
  assert.equal(latestCommandRow(list, true).key, "c3");

  const promptList = new CommandList([
    { id: "p1-a", index: 1, provider: "opencode", sessionId: "s1", turnId: "1", command: "echo a" },
    { id: "p1-b", index: 2, provider: "opencode", sessionId: "s1", turnId: "1", command: "echo b" },
    { id: "p2-a", index: 3, provider: "opencode", sessionId: "s1", turnId: "2", command: "echo c" },
    { id: "other-session", index: 4, provider: "opencode", sessionId: "s2", turnId: "1", command: "echo d" },
  ]);
  assert.deepEqual(
    promptList.rows.map((r) => [r.promptLabel, r.showPromptDivider]),
    [["Prompt 1", true], ["Prompt 1", false], ["Prompt 2", true], ["Prompt 1", true]],
  );
  promptList.rebuild("", false, true);
  assert.deepEqual(
    promptList.rows.map((r) => [r.key, r.promptLabel, r.showPromptDivider]),
    [["other-session", "Prompt 1", true], ["p2-a", "Prompt 2", true], ["p1-b", "Prompt 1", true], ["p1-a", "Prompt 1", false]],
  );
});

// ---------------------------------------------------------------------------
// Antigravity (agy)
// ---------------------------------------------------------------------------

const AG_BUILDER = `
import json, os, sqlite3, sys

def varint(n):
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)

def vfield(fn, n):
    return varint(fn << 3) + varint(n)

def lfield(fn, data):
    if isinstance(data, str):
        data = data.encode()
    return varint((fn << 3) | 2) + varint(len(data)) + data

def ts(ms):
    return vfield(1, ms // 1000) + vfield(2, (ms % 1000) * 1_000_000)

def user_step(text):
    return vfield(1, 14) + lfield(19, lfield(2, text))

def tool_step(call_id, tool, args, start, end=None, result=None):
    call = lfield(1, call_id) + lfield(2, tool) + lfield(3, json.dumps(args))
    body = lfield(1, ts(start)) + lfield(4, call) + lfield(6, ts(start))
    if end is not None:
        body += lfield(8, ts(end))
    out = vfield(1, 132) + lfield(5, body)
    if result is not None:
        code, text, cwd = result
        detail = lfield(1, args.get("CommandLine", "")) + lfield(2, cwd)
        if code is not None:
            detail += vfield(3, code)
        detail += lfield(4, text.replace("\\n", "\\r\\n"))
        header = ("Command exited with code %d.\\n\\nCommand output:\\n" % code if code is not None else "") + text
        res = lfield(1, header) + lfield(3, lfield(10, lfield(3, detail)))
        out += lfield(140, lfield(2, res))
    return out

def make_conv(ag_dir, sid, steps):
    os.makedirs(os.path.join(ag_dir, "conversations"), exist_ok=True)
    conn = sqlite3.connect(os.path.join(ag_dir, "conversations", sid + ".db"))
    conn.execute("CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob, permissions blob, task_details blob, render_info blob, step_payload blob, step_format integer NOT NULL DEFAULT 0, PRIMARY KEY (idx))")
    for i, (stype, status, payload) in enumerate(steps):
        conn.execute("INSERT INTO steps (idx, step_type, status, step_payload) VALUES (?,?,?,?)", (i, stype, status, payload))
    conn.commit()
    conn.close()

def make_summaries(ag_dir, rows):
    conn = sqlite3.connect(os.path.join(ag_dir, "conversation_summaries.db"))
    conn.execute("CREATE TABLE conversation_summaries (conversation_id text, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '', step_count integer NOT NULL DEFAULT 0, last_modified_time datetime NOT NULL, workspace_uris text NOT NULL, last_user_input_time datetime NOT NULL, parent_conversation_id text NOT NULL DEFAULT '', nesting_depth integer NOT NULL DEFAULT 0, raw_summary blob, PRIMARY KEY (conversation_id))")
    conn.execute("CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL) WITHOUT ROWID")
    for r in rows:
        conn.execute("INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, last_user_input_time, parent_conversation_id, nesting_depth, raw_summary) VALUES (?,?,?,?,?,?,?,?)",
                     (r["id"], r["title"], r["updated"], json.dumps(["file://" + r["cwd"]]), r["updated"], r.get("parent", ""), 1 if r.get("parent") else 0, lfield(7, ts(r["created_ms"]))))
        if r.get("parent"):
            conn.execute("INSERT INTO conversation_parents VALUES (?,?)", (r["id"], r["parent"]))
    conn.commit()
    conn.close()
`;

function makeAntigravityFixture(root) {
  const agDir = path.join(root, "antigravity-cli");
  fs.mkdirSync(agDir, { recursive: true });
  const cwd = path.join(root, "agy-work");
  fs.mkdirSync(cwd, { recursive: true });
  const rootId = "11111111-aaaa-4aaa-8aaa-111111111111";
  const childId = "22222222-bbbb-4bbb-8bbb-222222222222";
  const otherId = "33333333-cccc-4ccc-8ccc-333333333333";
  execFileSync("python3", [
    "-c",
    `${AG_BUILDER}
ag, cwd, root_id, child_id, other_id = sys.argv[1:6]
B = 1_800_000_000_000
make_conv(ag, root_id, [
    (14, 3, user_step("first prompt")),
    (132, 3, tool_step("call_ls", "run_command", {"CommandLine": "ls -la", "toolSummary": "List files", "WaitMsBeforeAsync": 5000}, B + 1000, B + 1750, (0, "total 0\\nfile-a", cwd))),
    (132, 3, tool_step("call_read", "read_file", {"AbsolutePath": "/x"}, B + 1800, B + 1900)),
    (14, 3, user_step("second prompt")),
    (132, 3, tool_step("call_fail", "run_command", {"CommandLine": "false", "toolSummary": "Fail"}, B + 3000, B + 3100, (1, "boom", cwd))),
    (132, 6, tool_step("call_no", "run_command", {"CommandLine": "rm -rf /tmp/x"}, B + 4000, B + 4500)),
    (132, 2, tool_step("call_run", "run_command", {"CommandLine": "sleep 100"}, B + 5000)),
    (132, 7, tool_step("call_weird", "run_command", {"CommandLine": "mystery"}, B + 6000, B + 6100)),
])
make_conv(ag, child_id, [
    (14, 3, user_step("child prompt")),
    (132, 3, tool_step("call_child", "run_command", {"CommandLine": "echo child"}, B + 3500, B + 3600, (0, "child", cwd))),
])
make_conv(ag, other_id, [(14, 3, user_step("other"))])
make_summaries(ag, [
    {"id": root_id, "title": "Agy root session", "cwd": cwd, "updated": "2027-01-15 08:00:00.123+00:00", "created_ms": B},
    {"id": child_id, "title": "Agy child", "cwd": cwd, "updated": "2027-01-15 08:00:05+00:00", "created_ms": B + 3000, "parent": root_id},
    {"id": other_id, "title": "Elsewhere", "cwd": "/nowhere", "updated": "2027-01-15 07:00:00+00:00", "created_ms": B - 100000},
])
`,
    agDir, cwd, rootId, childId, otherId,
  ]);
  return { agDir, cwd, rootId, childId, otherId, base: 1_800_000_000_000 };
}

test("Antigravity run_command steps are extracted with turns, statuses, exit codes, and sub-agents", () => {
  const fix = makeTempFixture();
  try {
    const ag = makeAntigravityFixture(fix.root);
    const res = runExtract({
      candidates: [{ terminal: "t9", provider: "antigravity", sessionId: ag.rootId }],
      preferredTerminal: "t9",
      storeRoots: { ...fix.storeRoots, antigravityDir: ag.agDir },
    });
    assert.deepEqual(
      res.resolvedSessions.map((s) => [s.provider, s.id, s.isSubagent, s.subagentSource]),
      [["antigravity", ag.rootId, false, null], ["antigravity", ag.childId, true, "antigravity-parent"]],
    );
    assert.equal(res.resolvedSessions[0].title, "Agy root session");
    assert.equal(res.resolvedSessions[0].cwd, ag.cwd);

    const cmds = res.commands;
    assert.deepEqual(cmds.map((c) => c.command), ["ls -la", "false", "echo child", "rm -rf /tmp/x", "sleep 100", "mystery"]);
    const by = Object.fromEntries(cmds.map((c) => [c.command, c]));

    const ls = by["ls -la"];
    assert.equal(ls.id, `antigravity:${ag.rootId}:call_ls`);
    assert.equal(ls.provider, "antigravity");
    assert.equal(ls.toolName, "run_command");
    assert.equal(ls.description, "List files");
    assert.equal(ls.status, "completed");
    assert.equal(ls.exitCode, 0);
    assert.equal(ls.failed, false);
    assert.equal(ls.ts, ag.base + 1000);
    assert.equal(ls.endTs, ag.base + 1750);
    assert.equal(ls.durationMs, 750);
    assert.equal(ls.turnId, "1");
    assert.equal(ls.cwd, ag.cwd);
    assert.equal(ls.terminal, "t9");
    assert.equal(ls.sessionTitle, "Agy root session");
    assert.equal(ls.outputPreview, "total 0");
    assert.equal(ls.outputLines, 2);

    assert.equal(by["false"].turnId, "2");
    assert.equal(by["false"].exitCode, 1);
    assert.equal(by["false"].failed, true);
    assert.equal(by["false"].outputPreview, "boom");

    assert.equal(by["echo child"].isSubagent, true);
    assert.equal(by["echo child"].subagentSource, "antigravity-parent");
    assert.equal(by["echo child"].turnId, "1");

    assert.equal(by["rm -rf /tmp/x"].status, "rejected");
    assert.equal(by["rm -rf /tmp/x"].failed, true);
    assert.equal(by["rm -rf /tmp/x"].endTs, null);
    assert.equal(by["sleep 100"].status, "running");
    assert.equal(by["sleep 100"].endTs, null);
    assert.equal(by["sleep 100"].exitCode, null);
    assert.equal(by["mystery"].status, "error");
    assert.equal(by["mystery"].failed, true);
    assert.match(by["mystery"].error, /status 7/);

    const full = runExtract({
      candidates: [{ terminal: "t9", provider: "antigravity", sessionId: ag.rootId }],
      onlyCommand: ls.id,
      storeRoots: { ...fix.storeRoots, antigravityDir: ag.agDir },
    });
    assert.equal(full.command.output, "total 0\nfile-a");

    const scoped = runExtract({
      candidates: [],
      scope: `session:antigravity:${ag.childId}`,
      storeRoots: { ...fix.storeRoots, antigravityDir: ag.agDir },
    });
    assert.deepEqual(scoped.commands.map((c) => c.command), ["echo child"]);
  } finally {
    fs.rmSync(fix.root, { recursive: true, force: true });
  }
});

test("Antigravity candidates bind to the conversation the live process has open (pid), not a stale id", async () => {
  const fix = makeTempFixture();
  let holder = null;
  try {
    const ag = makeAntigravityFixture(fix.root);
    const roots = { ...fix.storeRoots, antigravityDir: ag.agDir };
    holder = spawn("python3", [
      "-c",
      "import sys,time\nf=open(sys.argv[1],'rb')\nprint('ready',flush=True)\ntime.sleep(60)",
      path.join(ag.agDir, "conversations", `${ag.otherId}.db`),
    ], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise((resolve) => holder.stdout.once("data", resolve));
    {
      const viaPid = runExtract({
        candidates: [{ terminal: "t9", provider: "antigravity", pid: holder.pid, cwd: "", titles: [] }],
        preferredTerminal: "t9",
        storeRoots: roots,
      });
      assert.deepEqual(viaPid.resolvedSessions.map((s) => s.id), [ag.otherId]);

      const pidBeatsStaleId = runExtract({
        candidates: [{ terminal: "t9", provider: "antigravity", pid: holder.pid, sessionId: ag.rootId }],
        preferredTerminal: "t9",
        storeRoots: roots,
      });
      assert.deepEqual(pidBeatsStaleId.resolvedSessions.map((s) => s.id), [ag.otherId]);

      const deadPid = runExtract({
        candidates: [{ terminal: "t9", provider: "antigravity", pid: 2147480000, cwd: "", titles: [] }],
        preferredTerminal: "t9",
        storeRoots: roots,
      });
      assert.deepEqual(deadPid.resolvedSessions, []);
      assert.deepEqual(deadPid.commands ?? [], []);

      const idWhenPidUnknown = runExtract({
        candidates: [{ terminal: "t9", provider: "antigravity", pid: 2147480000, sessionId: ag.rootId }],
        preferredTerminal: "t9",
        storeRoots: roots,
      });
      assert.equal(idWhenPidUnknown.resolvedSessions[0].id, ag.rootId);

      const heuristic = runExtract({
        candidates: [{ terminal: "t9", provider: "antigravity", cwd: ag.cwd, titles: ["Agy root session"] }],
        preferredTerminal: "t9",
        storeRoots: roots,
      });
      assert.equal(heuristic.resolvedSessions[0].id, ag.rootId);
    }
  } finally {
    holder?.kill();
    fs.rmSync(fix.root, { recursive: true, force: true });
  }
});
