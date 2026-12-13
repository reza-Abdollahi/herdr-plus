import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { FileList, displayPath, listRows } from "../mods/herdr-plus-edits/model.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXTRACTOR = path.join(HERE, "../mods/herdr-plus-edits/extract_session_changes.py");

function runExtract(payload) {
  const stdout = execFileSync("python3", ["-B", EXTRACTOR, "-"], {
    input: JSON.stringify(payload),
    encoding: "utf-8",
  });
  return JSON.parse(stdout);
}

function makeTempFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sc-test-"));
  const opencodeDb = path.join(root, "opencode.db");
  const copilotDir = path.join(root, "copilot");
  const claudeProjectsDir = path.join(root, "claude-projects");
  const claudeHistory = path.join(root, "claude-history.jsonl");
  const workDir = path.join(root, "work");
  const extraDir = path.join(root, "outside");
  fs.mkdirSync(copilotDir, { recursive: true });
  fs.mkdirSync(claudeProjectsDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(extraDir, { recursive: true });

  // Create OpenCode SQLite schema via python3 sqlite3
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
    extraDir,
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

function insertOpenCodeMessage(dbPath, { id, sessionId, type, seq, ts, content }) {
  const payload = JSON.stringify({ role: type, time: { created: ts }, content });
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

function insertOpenCodeJob(dbPath, { notifId, id, sessionId, childSessionId }) {
  execFileSync("python3", [
    "-c",
    `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute(
  "INSERT INTO job (notification_id, id, session_id, child_session_id) VALUES (?, ?, ?, ?)",
  (sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5])
)
conn.commit()
conn.close()
`,
    dbPath,
    notifId,
    id,
    sessionId,
    childSessionId,
  ]);
}

test("AC1 & AC2(a,c,d,e,f): cumulative net diffs across non-git cross-folder ops", () => {
  const fix = makeTempFixture();
  try {
    const db = fix.storeRoots.opencodeDb;
    const fA = path.join(fix.workDir, "alpha.txt");
    const fC = path.join(fix.extraDir, "patch_target.txt");
    const fD = path.join(fix.workDir, "overwrite.txt");
    const fE = path.join(fix.workDir, "ephemeral.txt");
    const fF = path.join(fix.workDir, "sub", "rel.txt");

    // Pre-existing files on disk (for read->write and relative/abs edits)
    fs.mkdirSync(path.dirname(fF), { recursive: true });
    fs.writeFileSync(fD, "before line 1\nbefore line 2\n", "utf-8");
    fs.writeFileSync(fF, "one\ntwo\nthree\n", "utf-8");

    // Final disk states matching session end (except fE which is deleted)
    fs.writeFileSync(fA, "line 1\nline 2 edited\nline 3 final\n", "utf-8");
    fs.writeFileSync(fC, "first\nsecond patched\nthird edited\n", "utf-8");

    const t0 = 1795000000000;
    insertOpenCodeSession(db, {
      id: "ses_root_1",
      directory: fix.workDir,
      title: "Cross-folder test session",
      createdMs: t0,
      updatedMs: t0 + 10000,
    });

    insertOpenCodeMessage(db, {
      id: "m1",
      sessionId: "ses_root_1",
      type: "assistant",
      seq: 1,
      ts: t0 + 100,
      content: [
        // (a) write (create) -> edit -> edit
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 101 },
          state: {
            status: "completed",
            input: { path: fA, content: "line 1\nline 2\nline 3\n" },
            content: [{ type: "text", text: `Created file successfully: ${fA}` }],
          },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 102 },
          state: {
            status: "completed",
            input: { path: fA, oldString: "line 2", newString: "line 2 edited" },
            metadata: {},
          },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 103 },
          state: {
            status: "completed",
            input: { path: fA, oldString: "line 3", newString: "line 3 final" },
            metadata: {},
          },
        },
        // (c) create -> apply_patch -> edit (in outsideDir, non-git)
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 104 },
          state: {
            status: "completed",
            input: { path: fC, content: "first\nsecond\nthird\n" },
            content: [{ type: "text", text: `Created file successfully: ${fC}` }],
          },
        },
        {
          type: "tool",
          name: "apply_patch",
          time: { created: t0 + 105 },
          state: {
            status: "completed",
            input: {
              patchText: `*** Begin Patch\n*** Update File: ${fC}\n@@\n first\n-second\n+second patched\n third\n*** End Patch`,
            },
            metadata: {},
          },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 106 },
          state: {
            status: "completed",
            input: { path: fC, oldString: "third", newString: "third edited" },
            metadata: {},
          },
        },
        // (d) read -> write overwrite
        {
          type: "tool",
          name: "read",
          time: { created: t0 + 107 },
          state: {
            status: "completed",
            input: { path: fD },
            metadata: { truncated: false },
            content: [{ type: "text", text: `Read file ${fD}, lines 1-2\n1: before line 1\n2: before line 2` }],
          },
        },
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 108 },
          state: {
            status: "completed",
            input: { path: fD, content: "before line 1\nafter line 2\n" },
            content: [{ type: "text", text: `Overwrote file ${fD}` }],
          },
        },
        // (e) create -> delete (transient: true)
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 109 },
          state: {
            status: "completed",
            input: { path: fE, content: "temp one\ntemp two\n" },
            content: [{ type: "text", text: `Created file successfully: ${fE}` }],
          },
        },
        {
          type: "tool",
          name: "patch",
          time: { created: t0 + 110 },
          state: {
            status: "completed",
            input: { patchText: `*** Begin Patch\n*** Delete File: ${fE}\n*** End Patch` },
            metadata: {},
          },
        },
        // (f) relative vs absolute path deduplication
        {
          type: "tool",
          name: "read",
          time: { created: t0 + 111 },
          state: {
            status: "completed",
            input: { path: "sub/rel.txt" },
            metadata: { truncated: false },
            content: [{ type: "text", text: `Read file ${fF}, lines 1-3\n1: one\n2: two\n3: three` }],
          },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 112 },
          state: {
            status: "completed",
            input: { path: "sub/rel.txt", oldString: "two", newString: "TWO" },
            metadata: {},
          },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 113 },
          state: {
            status: "completed",
            input: { path: fF, oldString: "three", newString: "THREE" },
            metadata: {},
          },
        },
      ],
    });

    // Update disk for fD and fF to match S_k
    fs.writeFileSync(fD, "before line 1\nafter line 2\n", "utf-8");
    fs.writeFileSync(fF, "one\nTWO\nTHREE\n", "utf-8");

    const res = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", titles: ["OC | Cross-folder test session"], cwd: fix.workDir, createdMs: t0 }],
      preferredTerminal: "t1",
      scope: "focused",
      selectedFile: fA,
      storeRoots: fix.storeRoots,
      homeDir: fix.root,
    });

    assert.equal(res.files.length, 5);
    const byPath = Object.fromEntries(res.files.map((f) => [f.path, f]));

    // (a)
    assert.equal(byPath[fA].status, "A");
    assert.equal(byPath[fA].edits, 3);
    assert.equal(byPath[fA].add, 3);
    assert.equal(byPath[fA].del, 0);
    assert.equal(byPath[fA].diskModified, false);
    assert.deepEqual(
      res.diff.rows.map((r) => r.m),
      ["+line 1", "+line 2 edited", "+line 3 final"],
    );

    // (c) outsideDir
    assert.equal(byPath[fC].status, "A");
    assert.equal(byPath[fC].edits, 3);
    const dC = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_root_1", cwd: fix.workDir }],
      onlyFile: fC,
      storeRoots: fix.storeRoots,
    });
    assert.deepEqual(dC.diff.rows.map((r) => r.m), ["+first", "+second patched", "+third edited"]);

    // (d) read -> write
    assert.equal(byPath[fD].status, "M");
    assert.equal(byPath[fD].edits, 1);
    assert.equal(byPath[fD].add, 1);
    assert.equal(byPath[fD].del, 1);
    const dD = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_root_1", cwd: fix.workDir }],
      onlyFile: fD,
      storeRoots: fix.storeRoots,
    });
    assert.deepEqual(
      dD.diff.rows.map((r) => r.m),
      [" before line 1", "-before line 2", "+after line 2"],
    );

    // (e) transient created-then-deleted
    assert.equal(byPath[fE].status, "D");
    assert.equal(byPath[fE].transient, true);
    assert.equal(byPath[fE].edits, 2);
    assert.equal(byPath[fE].del, 2);
    const dE = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_root_1", cwd: fix.workDir }],
      onlyFile: fE,
      storeRoots: fix.storeRoots,
    });
    assert.deepEqual(dE.diff.rows.map((r) => r.m), ["-temp one", "-temp two"]);

    // (f) relative + absolute dedup
    assert.equal(byPath[fF].status, "M");
    assert.equal(byPath[fF].edits, 2);
    const dF = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_root_1", cwd: fix.workDir }],
      onlyFile: fF,
      storeRoots: fix.storeRoots,
    });
    assert.deepEqual(
      dF.diff.rows.map((r) => r.m),
      [" one", "-two", "-three", "+TWO", "+THREE"],
    );
  } finally {
    fix.cleanup();
  }
});

test("AC2(b) & AC2(g): Mode 2 sparse line buffer sequential hunks + post-session disk drift isolation", () => {
  const fix = makeTempFixture();
  try {
    const db = fix.storeRoots.opencodeDb;
    const f = path.join(fix.workDir, "sparse.py");
    // Original file had 20 lines (line 1..20), NOT read in session.
    // Disk LATER has a post-session user edit (line 10 changed outside session).
    const diskLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    diskLines[2] = "line 3a\nline 3b\nline 3c"; // 3 lines replacing 1 (+2 delta)
    diskLines[9] = "POST-SESSION USER EDIT";
    diskLines[14] = "line 15 session-edited";
    fs.writeFileSync(f, diskLines.join("\n") + "\n", "utf-8");

    const t0 = 1795000000000;
    insertOpenCodeSession(db, {
      id: "ses_sparse",
      directory: fix.workDir,
      title: "Sparse buffer test",
      createdMs: t0,
    });

    // Op 1: edit line 3 (replacing 1 line with 3 lines, shifting subsequent lines by +2)
    const patch1 = [
      `--- ${f}`,
      `+++ ${f}`,
      "@@ -1,5 +1,7 @@",
      " line 1",
      " line 2",
      "-line 3",
      "+line 3a",
      "+line 3b",
      "+line 3c",
      " line 4",
      " line 5",
    ].join("\n");

    // Op 2: edit what is now line 17 (was original line 15 before Op 1 added +2 lines)
    // AND touch line 4 ("line 3b" -> "line 3b-v2") in the same patch or next edit
    const patch2 = [
      `--- ${f}`,
      `+++ ${f}`,
      "@@ -15,5 +15,5 @@",
      " line 13",
      " line 14",
      "-line 15",
      "+line 15 session-edited",
      " line 16",
      " line 17",
    ].join("\n");

    const patch3 = [
      `--- ${f}`,
      `+++ ${f}`,
      "@@ -2,5 +2,5 @@",
      " line 2",
      " line 3a",
      "-line 3b",
      "+line 3b-v2",
      " line 3c",
      " line 4",
    ].join("\n");

    insertOpenCodeMessage(db, {
      id: "ms1",
      sessionId: "ses_sparse",
      type: "assistant",
      seq: 1,
      ts: t0 + 100,
      content: [
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 101 },
          state: { status: "completed", input: { path: f }, metadata: { files: [{ file: f, patch: patch1 }] } },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 102 },
          state: { status: "completed", input: { path: f }, metadata: { files: [{ file: f, patch: patch2 }] } },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 103 },
          state: { status: "completed", input: { path: f }, metadata: { files: [{ file: f, patch: patch3 }] } },
        },
      ],
    });

    const res = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_sparse", cwd: fix.workDir }],
      storeRoots: fix.storeRoots,
    });

    assert.equal(res.files.length, 1);
    const file = res.files[0];
    assert.equal(file.edits, 3);
    assert.equal(file.status, "M");
    assert.equal(file.partial, false);
    // Regression (g): post-session user edit on line 10 sets diskModified=true,
    // and NEVER appears in diff.rows!
    assert.equal(file.diskModified, true);
    const allM = res.diff.rows.map((r) => r.m);
    assert.ok(!allM.some((m) => m.includes("POST-SESSION USER EDIT")), "post-session edit leaked into diff");
    assert.deepEqual(allM, [
      " line 1",
      " line 2",
      "-line 3",
      "+line 3a",
      "+line 3b-v2",
      "+line 3c",
      " line 4",
      " line 5",
      "", // fold for untouched lines 6..12
      " line 13",
      " line 14",
      "-line 15",
      "+line 15 session-edited",
      " line 16",
      " line 17",
    ]);
    // Verify line numbers on second hunk reflect cumulative +2 offset on new side!
    const add15 = res.diff.rows.find((r) => r.m === "+line 15 session-edited");
    assert.equal(add15.n, 17);
  } finally {
    fix.cleanup();
  }
});

test("Conditions 1, 2 & 3: filediff.before Mode 1, unnumbered Mode 2 (no invented lines), and hunk mismatch partial flag", () => {
  const fix = makeTempFixture();
  try {
    const db = fix.storeRoots.opencodeDb;
    const f1 = path.join(fix.workDir, "cond1.txt");
    const f2 = path.join(fix.workDir, "cond2.txt");
    const f3 = path.join(fix.workDir, "cond3.txt");
    const t0 = 1795000000000;

    insertOpenCodeSession(db, { id: "ses_cond", directory: fix.workDir, title: "Conditions test", createdMs: t0 });
    insertOpenCodeMessage(db, {
      id: "mc1",
      sessionId: "ses_cond",
      type: "assistant",
      seq: 1,
      ts: t0 + 100,
      content: [
        // Condition 1: OpenCode filediff.before gives S_0 without prior read
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 101 },
          state: {
            status: "completed",
            input: { path: f1, oldString: "b", newString: "B" },
            metadata: { filediff: { before: "a\nb\nc\nd\ne\nf\ng", after: "a\nB\nc\nd\ne\nf\ng" } },
          },
        },
        // Condition 2: Mode 2 old_str edit with NO line numbers and NO filediff
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 102 },
          state: {
            status: "completed",
            input: { path: f2, oldString: "oldVal", newString: "newVal" },
            metadata: {},
          },
        },
        // Condition 3: Mode 1 hunk context verification failure (must NOT drop edit; partial: true)
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 103 },
          state: {
            status: "completed",
            input: { path: f3, content: "x\ny\nz\n" },
            content: [{ type: "text", text: `Created file successfully: ${f3}` }],
          },
        },
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 104 },
          state: {
            status: "completed",
            input: { path: f3 },
            metadata: {
              files: [{
                file: f3,
                patch: `--- ${f3}\n+++ ${f3}\n@@ -1,3 +1,3 @@\n x\n-DOES_NOT_MATCH\n+y2\n z\n`,
              }],
            },
          },
        },
      ],
    });

    // Condition 1 check (including unfold: true showing full file context!)
    const r1 = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_cond", cwd: fix.workDir }],
      onlyFile: f1,
      unfold: true,
      storeRoots: fix.storeRoots,
    });
    assert.equal(r1.file.partial, false);
    assert.deepEqual(r1.diff.rows.map((r) => r.m), [" a", "-b", "+B", " c", " d", " e", " f", " g"]);

    // Condition 2 check: partial: true and NO invented line numbers (o === null && n === null)
    const r2 = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_cond", cwd: fix.workDir }],
      onlyFile: f2,
      storeRoots: fix.storeRoots,
    });
    assert.equal(r2.file.partial, true);
    assert.ok(r2.diff.rows.some((r) => r.m === "-oldVal"));
    assert.ok(r2.diff.rows.some((r) => r.m === "+newVal"));
    for (const row of r2.diff.rows) {
      assert.equal(row.o, null);
      assert.equal(row.n, null);
    }

    // Condition 3 check: partial: true on hunk context mismatch
    const r3 = runExtract({
      candidates: [{ terminal: "t1", provider: "opencode", sessionId: "ses_cond", cwd: fix.workDir }],
      onlyFile: f3,
      storeRoots: fix.storeRoots,
    });
    assert.equal(r3.file.partial, true);
  } finally {
    fix.cleanup();
  }
});

test("AC2(h) & AC3: OpenCode parent_id + job + subagent tool + strict hc-prompt vs side-chat exclusion", () => {
  const fix = makeTempFixture();
  try {
    const db = fix.storeRoots.opencodeDb;
    const sharedFile = path.join(fix.workDir, "shared.js");
    const hcFile = path.join(fix.workDir, "hc_child.js");
    const sideFile = path.join(fix.workDir, "side_chat_unrelated.js");
    const t0 = 1795000000000;

    insertOpenCodeSession(db, {
      id: "ses_parent",
      directory: fix.workDir,
      title: "Parent investigation",
      createdMs: t0,
      updatedMs: t0 + 10000,
    });
    insertOpenCodeSession(db, {
      id: "ses_child_pid",
      parentId: "ses_parent",
      directory: fix.workDir,
      title: "Native parent_id subagent",
      createdMs: t0 + 100,
      updatedMs: t0 + 2000,
    });
    insertOpenCodeSession(db, {
      id: "ses_child_job",
      directory: fix.workDir,
      title: "Job subagent",
      createdMs: t0 + 200,
      updatedMs: t0 + 3000,
    });
    insertOpenCodeJob(db, { notifId: "n1", id: "j1", sessionId: "ses_parent", childSessionId: "ses_child_job" });

    insertOpenCodeSession(db, {
      id: "ses_hc_child",
      directory: fix.workDir,
      title: "HC worker",
      createdMs: t0 + 500,
      updatedMs: t0 + 4000,
    });
    insertOpenCodeSession(db, {
      id: "ses_side_chat",
      directory: fix.workDir,
      title: "User side chat",
      createdMs: t0 + 600,
      updatedMs: t0 + 5000,
    });

    // Parent creates sharedFile and runs `hc run`
    insertOpenCodeMessage(db, {
      id: "mp1",
      sessionId: "ses_parent",
      type: "assistant",
      seq: 1,
      ts: t0 + 50,
      content: [
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 51 },
          state: {
            status: "completed",
            input: { path: sharedFile, content: "const x = 1;\n" },
            content: [{ type: "text", text: `Created file successfully: ${sharedFile}` }],
          },
        },
        {
          type: "tool",
          name: "shell",
          time: { created: t0 + 60 },
          state: { status: "completed", input: { command: "hc run --label k=v -- opencode" } },
        },
      ],
    });

    // Native parent_id subagent edits sharedFile
    insertOpenCodeMessage(db, {
      id: "mc_pid",
      sessionId: "ses_child_pid",
      type: "assistant",
      seq: 1,
      ts: t0 + 150,
      content: [
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 151 },
          state: {
            status: "completed",
            input: { path: sharedFile, oldString: "const x = 1;", newString: "const x = 2;" },
            metadata: {},
          },
        },
      ],
    });

    // Job child edits sharedFile too
    insertOpenCodeMessage(db, {
      id: "mc_job",
      sessionId: "ses_child_job",
      type: "assistant",
      seq: 1,
      ts: t0 + 250,
      content: [
        {
          type: "tool",
          name: "edit",
          time: { created: t0 + 251 },
          state: {
            status: "completed",
            input: { path: sharedFile, oldString: "const x = 2;", newString: "const x = 3;" },
            metadata: {},
          },
        },
      ],
    });

    // hc-prompt child has `hc send t10` in first user message and creates hcFile
    insertOpenCodeMessage(db, {
      id: "mhc_u",
      sessionId: "ses_hc_child",
      type: "user",
      seq: 1,
      ts: t0 + 501,
      content: [{ type: "text", text: "Do task and report via hc send t10" }],
    });
    insertOpenCodeMessage(db, {
      id: "mhc_a",
      sessionId: "ses_hc_child",
      type: "assistant",
      seq: 2,
      ts: t0 + 550,
      content: [
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 551 },
          state: {
            status: "completed",
            input: { path: hcFile, content: "export const ok = true;\n" },
            content: [{ type: "text", text: `Created file successfully: ${hcFile}` }],
          },
        },
      ],
    });

    // Side-chat has `[Parent terminal = t10]` and MUST BE EXCLUDED
    insertOpenCodeMessage(db, {
      id: "mside_u",
      sessionId: "ses_side_chat",
      type: "user",
      seq: 1,
      ts: t0 + 601,
      content: [{ type: "text", text: "[Parent terminal = t10]\nAlso mention hc send t10" }],
    });
    insertOpenCodeMessage(db, {
      id: "mside_a",
      sessionId: "ses_side_chat",
      type: "assistant",
      seq: 2,
      ts: t0 + 650,
      content: [
        {
          type: "tool",
          name: "write",
          time: { created: t0 + 651 },
          state: {
            status: "completed",
            input: { path: sideFile, content: "should not appear\n" },
            content: [{ type: "text", text: `Created file successfully: ${sideFile}` }],
          },
        },
      ],
    });

    const res = runExtract({
      candidates: [{ terminal: "t10", provider: "opencode", titles: ["OC | Parent investigation"], cwd: fix.workDir, createdMs: t0 }],
      preferredTerminal: "t10",
      selectedFile: sharedFile,
      storeRoots: fix.storeRoots,
    });

    const paths = res.files.map((f) => f.path);
    assert.ok(paths.includes(sharedFile));
    assert.ok(paths.includes(hcFile));
    assert.ok(!paths.includes(sideFile), "side-chat session must be excluded");

    const sharedRec = res.files.find((f) => f.path === sharedFile);
    assert.equal(sharedRec.edits, 3);
    assert.equal(sharedRec.subagent, true);
    assert.deepEqual(res.diff.rows.map((r) => r.m), ["+const x = 3;"]);

    const hcSess = res.resolvedSessions.find((s) => s.id === "ses_hc_child");
    assert.equal(hcSess.subagentSource, "hc-prompt");
    const pidSess = res.resolvedSessions.find((s) => s.id === "ses_child_pid");
    assert.equal(pidSess.subagentSource, "opencode-parent");
  } finally {
    fix.cleanup();
  }
});

test("file activity counts completed OpenCode reads and edits without diff reconstruction", () => {
  const fix = makeTempFixture();
  try {
    const { opencodeDb } = fix.storeRoots;
    const t0 = 1795000000000;
    for (const [id, parentId] of [["ses_activity", null], ["ses_child", "ses_activity"], ["ses_other", null]]) {
      insertOpenCodeSession(opencodeDb, { id, parentId, directory: fix.workDir, title: id, createdMs: t0 });
    }
    const tool = (name, input, output = "", status = "completed") => ({ type: "tool", name, state: { status, input, output } });
    for (const [id, content] of [
      ["ses_activity", [tool("read", { path: "both.txt" }), tool("read", { path: "both.txt", offset: 100 }, "more"),
        tool("read", { path: "folder" }, "Read directory /repo/folder"),
        tool("read", { path: "missing.txt" }, "", "error"), tool("write", { path: "pending.txt" }, "", "running"),
        tool("write", { path: "both.txt", content: "unreturned content" }), tool("write", { path: "new.txt", content: "new" })]],
      ["ses_child", [tool("read", { path: "child.txt" })]],
      ["ses_other", [tool("read", { path: "unrelated.txt" })]],
    ]) {
      insertOpenCodeMessage(opencodeDb, { id, sessionId: id, type: "assistant", seq: 1, ts: t0 + 1, content });
    }
    const result = runExtract({ mode: "fileActivity", candidates: [{ provider: "opencode", sessionId: "ses_activity" }], storeRoots: fix.storeRoots });
    assert.equal(result.session.id, "ses_activity");
    assert.equal(result.subagents, 1);
    assert.deepEqual(result.files.map((file) => [path.basename(file.path), file.reads, file.edits]), [
      ["both.txt", 2, 1], ["child.txt", 1, 0], ["new.txt", 0, 1],
    ]);
    assert.equal(result.diff, undefined);
  } finally {
    fix.cleanup();
  }
});

test("file activity distinguishes a recorded deletion from a later recreation across sessions", () => {
  const fix = makeTempFixture();
  try {
    const { opencodeDb } = fix.storeRoots;
    const t0 = 1795000000000;
    const root = "ses_delete_activity";
    const child = "ses_delete_child";
    for (const [id, parentId] of [[root, null], [child, root]]) {
      insertOpenCodeSession(opencodeDb, { id, parentId, directory: fix.workDir, title: id, createdMs: t0 });
    }
    const tool = (name, input, metadata, status = "completed") => ({ type: "tool", name, state: { status, input, metadata } });
    const remove = (name, status) => tool("apply_patch", { patchText: `*** Begin Patch\n*** Delete File: ${name}\n*** End Patch` }, undefined, status);
    for (const [id, sessionId, ts, content] of [
      ["m1", root, t0 + 1, [tool("read", { path: "removed.txt" }), tool("read", { path: "missing-on-disk.txt" })]],
      ["m2", child, t0 + 2, [remove("recreated.txt"), remove("missing-on-disk.txt", "error")]],
      ["m3", root, t0 + 3, [tool("write", { path: "recreated.txt", content: "restored" }),
        tool("apply_patch", {}, { files: [{ filePath: path.join(fix.workDir, "removed.txt"), type: "delete" }] })]],
    ]) {
      insertOpenCodeMessage(opencodeDb, { id, sessionId, type: "assistant", seq: ts - t0, ts, content });
    }
    const { files } = runExtract({ mode: "fileActivity", candidates: [{ provider: "opencode", sessionId: root }], storeRoots: fix.storeRoots });
    assert.deepEqual(files.map((file) => ({ ...file, path: path.basename(file.path) })), [
      { path: "missing-on-disk.txt", reads: 1, edits: 0 },
      { path: "recreated.txt", reads: 0, edits: 2 },
      { path: "removed.txt", reads: 1, edits: 1, deleted: true },
    ]);
  } finally {
    fix.cleanup();
  }
});

test("file activity resolves the nearest .NET project only in project grouping mode", () => {
  const fix = makeTempFixture();
  try {
    const { opencodeDb } = fix.storeRoots;
    const t0 = 1795000000000;
    insertOpenCodeSession(opencodeDb, { id: "ses_dotnet", directory: fix.workDir, title: "Project grouping", createdMs: t0 });
    const markers = ["src/Api/Api.csproj", "src/Api/Nested/Nested.fsproj", "src/Shared/One.csproj", "src/Shared/Two.vbproj"];
    for (const marker of markers) {
      const file = path.join(fix.workDir, marker);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "<Project />");
    }
    fs.writeFileSync(path.join(fix.extraDir, "Outside.csproj"), "<Project />");
    const src = ["src/Api/Controllers/Home.cs", "src/Api/Services/Db.cs", "src/Api/Nested/Import.fs", "src/Shared/Worker.vb", "README.md", "../outside/Other.cs"];
    insertOpenCodeMessage(opencodeDb, { id: "m", sessionId: "ses_dotnet", type: "assistant", seq: 1, ts: t0 + 1,
      content: src.map((path) => ({ type: "tool", name: "read", state: { status: "completed", input: { path } } })),
    });
    const query = { mode: "fileActivity", candidates: [{ provider: "opencode", sessionId: "ses_dotnet" }], storeRoots: fix.storeRoots };
    assert.ok(runExtract(query).files.every((file) => !file.project));
    const { files } = runExtract({ ...query, groupBy: "projects" });
    const byName = (name) => files.find((file) => path.basename(file.path) === name)?.project;
    assert.deepEqual(byName("Home.cs"), { key: "src/Api", label: "Api.csproj", folder: "Controllers" });
    assert.deepEqual(byName("Db.cs"), { key: "src/Api", label: "Api.csproj", folder: "Services" });
    assert.deepEqual(byName("Import.fs"), { key: "src/Api/Nested", label: "Nested.fsproj", folder: "." });
    assert.deepEqual(byName("Worker.vb"), { key: "src/Shared", label: "Shared project folder: src/Shared", folder: "." });
    assert.equal(byName("README.md"), undefined);
    assert.equal(byName("Other.cs"), undefined);
  } finally {
    fix.cleanup();
  }
});

test("file activity uses declared Angular, Nx, and package roots and names, including JSON5", () => {
  const fix = makeTempFixture();
  try {
    const { opencodeDb } = fix.storeRoots;
    const t0 = 1795000000000;
    const add = (file, text) => {
      const target = path.join(fix.workDir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    };
    add(".git", "gitdir: fake");
    add("angular.json5", `{
      // Semantic names need not match a folder name.
      projects: {
        portal: {root: '', sourceRoot: 'src', projectType: 'application'},
        'design-system': {root: 'modules/custom', sourceRoot: 'shared/sources', projectType: 'library'},
        'escape-workspace': {root: '../outside', projectType: 'application'},
      },
    }`);
    add("modules/custom/package.json", '{"name":"package-does-not-override-angular"}');
    add("nx.json", "{}");
    add("features/tools/project.json", '{"name":"ts-tools","projectType":"library","sourceRoot":"features/tools/src"}');
    add("packages/left/package.json", '{"name":"@company/client"}');
    add("packages/right/package.json5", "{name: '@company/server', private: true,}");
    add("node_modules/api/package.json", '{"name":"third-party-not-a-workspace-project"}');
    fs.mkdirSync(path.join(fix.workDir, "src"));
    insertOpenCodeSession(opencodeDb, { id: "ses_frontend", directory: path.join(fix.workDir, "src"), title: "Frontend workspace", createdMs: t0 });
    const src = ["src/main.ts", "modules/custom/testing/design.ts", "shared/sources/widgets/cards.ts", "features/tools/src/build.ts", "packages/left/src/service.ts", "packages/right/src/server.ts", "node_modules/api/index.js", "../outside/Other.ts"];
    insertOpenCodeMessage(opencodeDb, { id: "m", sessionId: "ses_frontend", type: "assistant", seq: 1, ts: t0 + 1,
      content: src.map((relative) => ({ type: "tool", name: "read", state: { status: "completed", input: { path: path.join(fix.workDir, relative) } } })),
    });
    const { files } = runExtract({ mode: "fileActivity", groupBy: "projects", candidates: [{ provider: "opencode", sessionId: "ses_frontend" }], storeRoots: fix.storeRoots });
    const byName = (name) => files.find((file) => path.basename(file.path) === name)?.project;
    assert.equal(byName("main.ts").label, "portal · app");
    assert.equal(byName("design.ts").label, "design-system · library");
    assert.equal(byName("design.ts").folder, "testing");
    assert.equal(byName("design.ts").key, byName("cards.ts").key);
    assert.equal(byName("build.ts").label, "ts-tools · library");
    assert.equal(byName("service.ts").label, "@company/client");
    assert.equal(byName("server.ts").label, "@company/server");
    assert.equal(byName("index.js"), undefined);
    assert.equal(byName("Other.ts"), undefined);
  } finally {
    fix.cleanup();
  }
});

test("AC3: Copilot CLI + inline subagent and Claude Code + subagents/*.jsonl", () => {
  const fix = makeTempFixture();
  try {
    // 1. Copilot CLI fixture
    const cpId = "cp-ses-1";
    const cpPath = path.join(fix.storeRoots.copilotDir, cpId);
    fs.mkdirSync(cpPath, { recursive: true });
    fs.writeFileSync(
      path.join(cpPath, "workspace.yaml"),
      `id: ${cpId}\nname: "Copilot Fix"\ncwd: "${fix.workDir}"\ncreated_at: "2026-11-20T01:00:00Z"\nupdated_at: "2026-11-20T01:05:00Z"\n`,
    );
    const cpFile = path.join(fix.workDir, "cp.txt");
    const cpEvents = [
      { type: "user.message", timestamp: "2026-11-20T01:00:01Z", data: { content: "Copilot Fix" } },
      { type: "tool.execution_start", timestamp: "2026-11-20T01:00:05Z", data: { toolCallId: "c1", toolName: "create", arguments: { path: cpFile, file_text: "hello\nworld\n" } } },
      { type: "tool.execution_complete", timestamp: "2026-11-20T01:00:06Z", data: { toolCallId: "c1", success: true, result: { content: "Created" } } },
      { type: "subagent.started", timestamp: "2026-11-20T01:00:10Z", agentId: "ag1", data: { toolCallId: "sub1" } },
      { type: "tool.execution_start", timestamp: "2026-11-20T01:00:11Z", agentId: "ag1", data: { toolCallId: "c2", toolName: "edit", arguments: { path: cpFile, old_str: "world", new_str: "copilot" } } },
      { type: "tool.execution_complete", timestamp: "2026-11-20T01:00:12Z", agentId: "ag1", data: { toolCallId: "c2", success: true, result: {} } },
      { type: "tool.execution_start", timestamp: "2026-11-20T01:00:13Z", agentId: "ag1", data: { toolCallId: "c3", toolName: "view", arguments: { path: cpFile, view_range: [1, 1] } } },
      { type: "tool.execution_complete", timestamp: "2026-11-20T01:00:14Z", agentId: "ag1", data: { toolCallId: "c3", success: true, result: { content: "hello" } } },
      { type: "subagent.completed", timestamp: "2026-11-20T01:00:15Z", agentId: "ag1", data: { toolCallId: "sub1" } },
    ];
    fs.writeFileSync(path.join(cpPath, "events.jsonl"), cpEvents.map((e) => JSON.stringify(e)).join("\n") + "\n");

    const cpRes = runExtract({
      candidates: [{ terminal: "t2", provider: "copilot", titles: ["Copilot Fix - GitHub Copilot"], cwd: fix.workDir }],
      storeRoots: fix.storeRoots,
    });
    assert.equal(cpRes.files.length, 1);
    assert.equal(cpRes.files[0].status, "A");
    assert.equal(cpRes.files[0].edits, 2);
    assert.equal(cpRes.files[0].subagent, true);
    assert.deepEqual(cpRes.files[0].subagentSources, ["copilot-inline"]);
    assert.deepEqual(cpRes.diff.rows.map((r) => r.m), ["+hello", "+copilot"]);
    const cpActivity = runExtract({ mode: "fileActivity", candidates: [{ provider: "copilot", sessionId: cpId }], storeRoots: fix.storeRoots });
    assert.deepEqual(cpActivity.files, [{ path: cpFile, reads: 1, edits: 2 }]);
    const cpDiagram = runExtract({ mode: "changeDiagram", candidates: [{ provider: "copilot", sessionId: cpId }], storeRoots: fix.storeRoots });
    assert.equal(cpDiagram.sessions[0].id, cpId);
    assert.equal(cpDiagram.evidence[0].path, "cp.txt");
    assert.match(cpDiagram.evidence[0].patch, /\+copilot/);

    // 2. Claude Code fixture + subagents/*.jsonl + Condition 1 originalFile
    const clProj = path.join(fix.storeRoots.claudeProjectsDir, "proj1");
    const clSubDir = path.join(clProj, "cl-ses-1", "subagents");
    fs.mkdirSync(clSubDir, { recursive: true });
    const clFile = path.join(fix.workDir, "cl.ts");
    const clEvents = [
      { type: "user", timestamp: "2026-11-20T02:00:00Z", cwd: fix.workDir, message: { content: "Claude task" } },
      { type: "assistant", timestamp: "2026-11-20T02:00:02Z", message: { content: [{ type: "tool_use", id: "tu1", name: "Edit", input: { file_path: clFile, old_string: "const a = 1;", new_string: "const a = 2;" } }] } },
      {
        type: "user",
        timestamp: "2026-11-20T02:00:03Z",
        toolUseResult: {
          filePath: clFile,
          originalFile: "const a = 1;\nconst b = 10;\n",
          structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: ["-const a = 1;", "+const a = 2;", " const b = 10;"] }],
        },
        message: { content: [{ type: "tool_result", tool_use_id: "tu1", is_error: false }] },
      },
    ];
    fs.writeFileSync(path.join(clProj, "cl-ses-1.jsonl"), clEvents.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const query = { mode: "changeDiagram", scope: "session:claude:cl-ses-1", storeRoots: fix.storeRoots };
    const clDiagram = runExtract({ ...query, pathFilter: "cl.ts" });
    assert.equal(clDiagram.sessions[0].id, "cl-ses-1");
    assert.match(clDiagram.evidence[0].patch, /-const a = 1;\n.*\+const a = 2;/);
    assert.deepEqual(runExtract({ ...query, pathFilter: "cl" }).evidence, []);

    const clSubEvents = [
      { type: "assistant", timestamp: "2026-11-20T02:00:10Z", message: { content: [{ type: "tool_use", id: "tu2", name: "Edit", input: { file_path: clFile, old_string: "const b = 10;", new_string: "const b = 20;" } }] } },
      {
        type: "user",
        timestamp: "2026-11-20T02:00:11Z",
        toolUseResult: { filePath: clFile },
        message: { content: [{ type: "tool_result", tool_use_id: "tu2", is_error: false }] },
      },
      { type: "assistant", timestamp: "2026-11-20T02:00:12Z", message: { content: [{ type: "tool_use", id: "tu3", name: "Read", input: { file_path: clFile, offset: 1 } }] } },
      { type: "user", timestamp: "2026-11-20T02:00:13Z", message: { content: [{ type: "tool_result", tool_use_id: "tu3", is_error: false }] } },
    ];
    fs.writeFileSync(path.join(clSubDir, "sub-agent-1.jsonl"), clSubEvents.map((e) => JSON.stringify(e)).join("\n") + "\n");

    const clRes = runExtract({
      candidates: [{ terminal: "t3", provider: "claude", titles: ["Claude task"], cwd: fix.workDir }],
      storeRoots: fix.storeRoots,
    });
    assert.equal(clRes.files.length, 1);
    assert.equal(clRes.files[0].status, "M");
    assert.equal(clRes.files[0].edits, 2);
    assert.equal(clRes.files[0].subagent, true);
    assert.equal(clRes.files[0].partial, false);
    assert.deepEqual(clRes.files[0].subagentSources, ["claude-subagents-dir"]);
    assert.deepEqual(clRes.diff.rows.map((r) => r.m), ["-const a = 1;", "-const b = 10;", "+const a = 2;", "+const b = 20;"]);
    const clActivity = runExtract({ mode: "fileActivity", candidates: [{ provider: "claude", sessionId: "cl-ses-1" }], storeRoots: fix.storeRoots });
    assert.deepEqual(clActivity.files, [{ path: clFile, reads: 1, edits: 2 }]);
  } finally {
    fix.cleanup();
  }
});

test("Copilot Auto mode: uncommitted turn uses postToolUse hooks until its tool events are committed", () => {
  const fix = makeTempFixture();
  try {
    const id = "cp-fusion-1";
    const dir = path.join(fix.storeRoots.copilotDir, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "workspace.yaml"), `id: ${id}\nname: "Fusion"\ncwd: "${fix.workDir}"\n`);
    const file = path.join(fix.workDir, "f.txt");
    fs.writeFileSync(file, "a\nb\n");
    const hook = (hookType, input) => ({ type: "hook.start", timestamp: "2026-11-20T01:00:05Z", data: { hookType, input } });
    const edit = { path: file, old_str: "b", new_str: "c" };
    const open = [
      { type: "session.fusion_resolved", timestamp: "2026-11-20T01:00:00Z", data: {} },
      hook("preToolUse", { toolCalls: [{ id: "c1", name: "view", args: { path: file } }] }),
      hook("postToolUse", { toolCallId: "c1", toolName: "view", toolArgs: { path: file }, toolResult: { resultType: "success" } }),
      // Copilot names every write permission "edit", including apply_patch; it must not count as an edit.
      hook("permissionRequest", { toolName: "edit", toolInput: { file_path: file, diff: "@@ -2 +2 @@\n-b\n+c" } }),
      hook("postToolUse", { toolCallId: "c2", toolName: "edit", toolArgs: edit, toolResult: { resultType: "success" } }),
      hook("postToolUse", { toolCallId: "c3", toolName: "view", toolArgs: { path: file }, toolResult: { resultType: "failure" } }),
    ];
    const write = (events) => fs.writeFileSync(path.join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
    const run = (mode) => runExtract({ ...(mode ? { mode } : {}), candidates: [{ provider: "copilot", sessionId: id }], storeRoots: fix.storeRoots });

    write(open);
    assert.deepEqual(run().diff.rows.map((r) => r.m).filter(Boolean), ["-b", "+c"]);
    assert.deepEqual(run("fileActivity").files, [{ path: file, reads: 1, edits: 1 }]);

    write([
      ...open,
      { type: "session.fusion_commit_started", timestamp: "2026-11-20T01:01:00Z", data: {} },
      { type: "tool.execution_start", timestamp: "2026-11-20T01:01:01Z", data: { toolCallId: "c2", toolName: "edit", arguments: edit } },
      { type: "tool.execution_complete", timestamp: "2026-11-20T01:01:02Z", data: { toolCallId: "c2", success: true, result: {} } },
    ]);
    assert.deepEqual(run("fileActivity").files, [{ path: file, reads: 0, edits: 1 }]);
  } finally {
    fix.cleanup();
  }
});

test("model.js: smart displayPath, flat/tree listRows, collapsing, and FileList navigation", () => {
  const home = "/Users/dev";
  const cwd = "/Users/dev/repo";
  assert.equal(displayPath("/Users/dev/repo/src/app.js", cwd, home), "src/app.js");
  assert.equal(displayPath("/Users/dev/Downloads/notes.md", cwd, home), "~/Downloads/notes.md");
  assert.equal(displayPath("/tmp/scratch.txt", cwd, home), "/tmp/scratch.txt");

  const files = [
    { path: "/Users/dev/repo/src/deep/a.js", status: "M", add: 2, del: 1, edits: 2 },
    { path: "/Users/dev/repo/src/deep/b.js", status: "A", add: 5, del: 0, edits: 1 },
    { path: "/Users/dev/Downloads/notes.md", status: "M", add: 1, del: 0, edits: 1 },
  ];
  const fl = new FileList(files, { baseCwd: cwd, homeDir: home, tree: true });
  // Single-child folder chain src/deep/ collapses into one dir row!
  assert.ok(fl.rows.some((r) => r.kind === "dir" && r.name === "src/deep"));
  assert.ok(fl.rows.some((r) => r.kind === "dir" && r.name === "~/Downloads"));
  assert.deepEqual(fl.totals(), { add: 8, del: 1 });

  const first = fl.shownFile();
  assert.equal(first.kind, "file");
  const next = fl.stepFile(first.file.path, 1);
  assert.ok(next && next.file.path !== first.file.path);

  // Filter query
  fl.rebuild(false, "notes");
  assert.equal(fl.rows.length, 1);
  assert.equal(fl.rows[0].display, "~/Downloads/notes.md");
});
