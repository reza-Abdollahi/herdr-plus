import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applySearchResponse,
  buildStarredByMachine,
  filterSessions,
  finishSearchBatch,
  mergeAllSessions,
  parseSearchQuery,
  resetSearchState,
  sessionKey,
} from "../mods/herdr-plus-sessions/search-logic.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FETCH_SCRIPT = path.join(__dirname, "../mods/herdr-plus-sessions/fetch_sessions.py");

function createFixtureEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-sessions-test-"));
  const fixtureHome = path.join(root, "fixture-home");
  const sentinelHome = path.join(root, "sentinel-home");

  const nowMs = Date.now();
  const recentMs = nowMs - 2 * 86400 * 1000;
  const oldMs = nowMs - 45 * 86400 * 1000;
  const recentIso = new Date(recentMs).toISOString();
  const oldIso = new Date(oldMs).toISOString();

  // Sentinel home (must NEVER be read when HERDR_SESSIONS_HOME is set)
  const sentinelCpDir = path.join(sentinelHome, ".copilot", "session-state", "sentinel-cp-1");
  fs.mkdirSync(sentinelCpDir, { recursive: true });
  fs.writeFileSync(
    path.join(sentinelCpDir, "workspace.yaml"),
    `id: sentinel-cp-1\nclient_name: github/cli\nname: "SentinelShouldNotAppear"\ncwd: /tmp\ncreated_at: ${recentIso}\nupdated_at: ${recentIso}\n`
  );
  fs.writeFileSync(
    path.join(sentinelCpDir, "events.jsonl"),
    JSON.stringify({ type: "user.message", data: { content: "sentinel_leak_token" } }) + "\n"
  );

  // 1. OpenCode SQLite DB inside fixtureHome/.local/share/opencode/opencode.db
  const ocDbDir = path.join(fixtureHome, ".local", "share", "opencode");
  fs.mkdirSync(ocDbDir, { recursive: true });
  const ocDbPath = path.join(ocDbDir, "opencode.db");

  const seedDbPy = `
import json, sqlite3, sys
db_path, recent_ms, old_ms = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
conn = sqlite3.connect(db_path)
conn.executescript("""
CREATE TABLE session_v2 (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  time_archived INTEGER,
  title TEXT,
  directory TEXT,
  time_created INTEGER NOT NULL,
  time_updated INTEGER NOT NULL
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
  data TEXT NOT NULL,
  PRIMARY KEY (message_id, ordinal)
);
""")
sessions = [
  ("oc-recent-1", None, None, "OpenCode Recent Session", "/tmp/proj-a", recent_ms, recent_ms + 1000),
  ("oc-old-starred", None, None, "OpenCode Starred Old", "/tmp/proj-b", old_ms, old_ms + 1000),
  ("oc-child", "oc-recent-1", None, "Child Subagent", "/tmp/proj-a", recent_ms + 50, recent_ms + 60),
  ("oc-archived", None, recent_ms + 10, "Archived Session", "/tmp/proj-a", recent_ms + 5, recent_ms + 10),
]
conn.executemany("INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?)", sessions)

messages = [
  ("m1", "oc-recent-1", "user", 1, recent_ms + 1, recent_ms + 1, json.dumps({
    "text": "Investigate quantum_flux_user_prompt in the auth pipeline"
  })),
  ("m2", "oc-recent-1", "assistant", 2, recent_ms + 2, recent_ms + 2, json.dumps({
    "rawFinish": "stop",
    "snapshot": "snap_hidden_key",
    "content": [
      {"type": "reasoning", "text": "Checking oc_reasoning_marker before calling tool"},
      {"type": "tool", "name": "grep_search", "state": {
        "status": "completed",
        "input": {"pattern": "oc_tool_input_marker"},
        "content": [{"type": "text", "text": "Found oc_tool_output_marker in config.ts"}],
        "error": "oc_tool_error_marker"
      }},
      {"type": "text", "text": "Resolved <system-reminder>hidden_system_reminder_token</system-reminder> oc_assistant_text_marker cleanly."}
    ]
  })),
  ("m3", "oc-recent-1", "compaction", 3, recent_ms + 3, recent_ms + 3, json.dumps({
    "summary": "Compacted oc_compaction_summary_marker notes."
  })),
  ("m4", "oc-recent-1", "shell", 4, recent_ms + 4, recent_ms + 4, json.dumps({
    "command": "echo oc_shell_cmd_marker",
    "output": "oc_shell_output_marker"
  })),
  ("m5", "oc-recent-1", "synthetic", 5, recent_ms + 5, recent_ms + 5, json.dumps({
    "text": "<system-reminder>synthetic_boilerplate_only</system-reminder>"
  })),
  ("m6", "oc-old-starred", "user", 1, old_ms + 1, old_ms + 1, json.dumps({
    "text": "Archived treasure oc_starred_old_token found in legacy branch"
  })),
]
conn.executemany("INSERT INTO session_message VALUES (?,?,?,?,?,?,?)", messages)
conn.commit()
conn.close()
`;
  execFileSync("python3", ["-c", seedDbPy, ocDbPath, String(recentMs), String(oldMs)]);

  // 2. Copilot CLI sessions inside fixtureHome/.copilot/session-state
  const cpBase = path.join(fixtureHome, ".copilot", "session-state");
  const cpRecentDir = path.join(cpBase, "cp-recent-1");
  const cpOldDir = path.join(cpBase, "cp-old-starred");
  fs.mkdirSync(cpRecentDir, { recursive: true });
  fs.mkdirSync(cpOldDir, { recursive: true });

  fs.writeFileSync(
    path.join(cpRecentDir, "workspace.yaml"),
    [
      "id: cp-recent-1",
      "client_name: github/cli",
      'name: "Copilot Recent Session"',
      "cwd: /tmp/cp-proj",
      `created_at: ${recentIso}`,
      `updated_at: ${recentIso}`,
      "summary: cp_workspace_summary_marker",
    ].join("\n") + "\n"
  );
  fs.writeFileSync(
    path.join(cpRecentDir, "events.jsonl"),
    [
      JSON.stringify({ type: "system.message", data: { content: "cp_system_boilerplate_ignored" } }),
      JSON.stringify({ type: "skill.invoked", data: { content: "cp_skill_boilerplate_ignored" } }),
      JSON.stringify({ type: "hook.start", data: { hookName: "cp_hook_boilerplate_ignored" } }),
      JSON.stringify({ type: "session.binary_asset", data: { payload: "cp_binary_boilerplate_ignored" } }),
      JSON.stringify({ type: "user.message", data: { content: "Explain cp_user_content_marker in detail" } }),
      JSON.stringify({ type: "user.message", data: { content: "", transformedContent: "<memories>mem_ignored</memories>\n<current_datetime>2026-11-20</current_datetime>\nActual cp_transformed_user_marker prompt" } }),
      JSON.stringify({ type: "assistant.message", data: { content: "Here is cp_assistant_content_marker", reasoningBlocks: ["cp_reasoning_marker"], toolRequests: [{ name: "bash", intentionSummary: "cp_tool_intent_marker", arguments: { cmd: "ls" } }] } }),
      JSON.stringify({ type: "tool.execution_complete", data: { result: { content: "cp_tool_result_marker", detailedContent: "cp_tool_detailed_marker" } } }),
    ].join("\n") + "\n"
  );

  fs.writeFileSync(
    path.join(cpOldDir, "workspace.yaml"),
    [
      "id: cp-old-starred",
      "client_name: github/cli",
      'name: "Copilot Starred Old"',
      "cwd: /tmp/cp-old",
      `created_at: ${oldIso}`,
      `updated_at: ${oldIso}`,
    ].join("\n") + "\n"
  );
  fs.writeFileSync(
    path.join(cpOldDir, "events.jsonl"),
    JSON.stringify({ type: "user.message", data: { content: "Deep cp_starred_old_token in old copilot session" } }) + "\n"
  );
  const oldDate = new Date(oldMs);
  fs.utimesSync(path.join(cpOldDir, "workspace.yaml"), oldDate, oldDate);

  // 3. Claude Code sessions inside fixtureHome/.claude/projects
  const clDir = path.join(fixtureHome, ".claude", "projects", "-tmp-cl-proj");
  fs.mkdirSync(clDir, { recursive: true });
  fs.writeFileSync(
    path.join(fixtureHome, ".claude", "history.jsonl"),
    JSON.stringify({ sessionId: "cl-recent-1", display: "Claude Recent Session", timestamp: recentMs }) + "\n"
  );
  fs.writeFileSync(
    path.join(clDir, "cl-recent-1.jsonl"),
    [
      JSON.stringify({ type: "user", isMeta: true, timestamp: recentIso, cwd: "/tmp/cl-proj", message: { role: "user", content: "<local-command-caveat>cl_meta_ignored_token</local-command-caveat>" } }),
      JSON.stringify({ type: "user", isMeta: false, timestamp: recentIso, cwd: "/tmp/cl-proj", message: { role: "user", content: "<command-name>/clear</command-name> Check cl_user_text_marker please" } }),
      JSON.stringify({ type: "assistant", timestamp: recentIso, cwd: "/tmp/cl-proj", message: { role: "assistant", content: [
        { type: "thinking", thinking: "cl_thinking_marker" },
        { type: "tool_use", name: "Edit", input: { file_path: "cl_tool_input_marker.js" } },
        { type: "text", text: "Updated cl_assistant_text_marker successfully." }
      ] } }),
      JSON.stringify({ type: "summary", timestamp: recentIso, summary: "cl_summary_marker" }),
    ].join("\n") + "\n"
  );

  const clOldFile = path.join(clDir, "cl-old-starred.jsonl");
  fs.writeFileSync(
    clOldFile,
    [
      JSON.stringify({ type: "user", isMeta: false, timestamp: oldIso, cwd: "/tmp/cl-old", message: { role: "user", content: "Legacy cl_starred_old_token conversation" } }),
    ].join("\n") + "\n"
  );
  fs.utimesSync(clOldFile, oldDate, oldDate);

  // 4. Antigravity summaries, indexed search, and an unindexed live conversation
  const agyBase = path.join(fixtureHome, ".gemini", "antigravity-cli");
  const agyConvDir = path.join(agyBase, "conversations");
  fs.mkdirSync(agyConvDir, { recursive: true });
  const agyDbPath = path.join(agyBase, "conversation_summaries.db");
  const seedAgyPy = `
import json, os, sqlite3, sys
db_path, conv_dir, recent_ms, old_ms = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])

def varint(value):
  out = bytearray()
  while value > 0x7f:
    out.append((value & 0x7f) | 0x80)
    value >>= 7
  out.append(value)
  return bytes(out)

def field_varint(number, value):
  return varint(number << 3) + varint(value)

def field_bytes(number, value):
  return varint((number << 3) | 2) + varint(len(value)) + value

def created_summary(ms):
  seconds, remainder = divmod(ms, 1000)
  timestamp = field_varint(1, seconds) + field_varint(2, remainder * 1000000)
  return field_bytes(7, timestamp)

datetime = __import__("datetime")
recent_iso = datetime.datetime.fromtimestamp(recent_ms / 1000, datetime.timezone.utc).isoformat()
old_iso = datetime.datetime.fromtimestamp(old_ms / 1000, datetime.timezone.utc).isoformat()
conn = sqlite3.connect(db_path)
conn.executescript("""
CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY,
  title TEXT,
  preview TEXT,
  step_count INTEGER,
  last_modified_time TEXT,
  workspace_uris TEXT,
  parent_conversation_id TEXT,
  nesting_depth INTEGER,
  last_user_input_time TEXT,
  raw_summary BLOB
);
CREATE VIRTUAL TABLE conversations_fts USING fts5(
  conversation_id UNINDEXED, chunk_index UNINDEXED, step_count UNINDEXED,
  archived UNINDEXED, title, user_body, agent_body
);
""")
summaries = [
  ("agy-indexed", "Antigravity Indexed", "", 3, recent_iso, '["file:///tmp/agy-proj"]', None, 0, recent_iso, created_summary(recent_ms)),
  ("agy-unindexed", "Antigravity Running", "", 1, recent_iso, '["file:///tmp/agy-proj"]', None, 0, recent_iso, created_summary(recent_ms)),
  ("agy-child", "Antigravity Child", "", 1, recent_iso, '["file:///tmp/agy-proj"]', "agy-indexed", 1, recent_iso, created_summary(recent_ms)),
  ("agy-archived", "Antigravity Archived", "", 1, recent_iso, '["file:///tmp/agy-proj"]', None, 0, recent_iso, created_summary(recent_ms)),
  ("agy-old-starred", "Antigravity Starred Old", "", 2, old_iso, '["file:///tmp/agy-old"]', None, 0, old_iso, created_summary(old_ms)),
]
conn.executemany("INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?,?,?)", summaries)
conn.executemany("INSERT INTO conversations_fts VALUES (?,?,?,?,?,?,?)", [
  ("agy-indexed", 1, 3, 0, "Antigravity Indexed", "Find agy_fts_user_marker in the indexed prompt", ""),
  ("agy-archived", 1, 1, 1, "Antigravity Archived", "agy_archived_marker", ""),
  ("agy-old-starred", 1, 2, 0, "Antigravity Starred Old", "Old agy_starred_old_marker", ""),
])
conn.commit()
conn.close()

live_db = sqlite3.connect(os.path.join(conv_dir, "agy-unindexed.db"))
live_db.execute("CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB)")
user_step = field_bytes(19, field_bytes(2, b"Find agy_unindexed_step_marker in the active conversation"))
live_db.execute("INSERT INTO steps VALUES (1, 14, ?)", (user_step,))
live_db.commit()
live_db.close()
`;
  execFileSync("python3", ["-c", seedAgyPy, agyDbPath, agyConvDir, String(recentMs), String(oldMs)]);

  return {
    root,
    fixtureHome,
    sentinelHome,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function runFetch(args, { fixtureHome, sentinelHome, viaDashC = false }) {
  const env = {
    ...process.env,
    HOME: sentinelHome,
    HERDR_SESSIONS_HOME: fixtureHome,
  };
  let stdout;
  if (viaDashC) {
    const scriptSource = fs.readFileSync(FETCH_SCRIPT, "utf8");
    stdout = execFileSync("python3", ["-c", scriptSource, ...args], { env, encoding: "utf8" });
  } else {
    stdout = execFileSync("python3", [FETCH_SCRIPT, ...args], { env, encoding: "utf8" });
  }
  return JSON.parse(stdout);
}

test("1. Default listing backward compatibility (fetch_sessions.py 30)", () => {
  const fx = createFixtureEnv();
  try {
    const res = runFetch(["30"], fx);
    assert.ok(Array.isArray(res.sessions));
    assert.equal(Object.prototype.hasOwnProperty.call(res, "matches"), false);

    const ids = new Set(res.sessions.map((s) => `${s.provider}:${s.id}`));
    assert.equal(ids.has("opencode:oc-recent-1"), true);
    assert.equal(ids.has("copilot:cp-recent-1"), true);
    assert.equal(ids.has("claude:cl-recent-1"), true);
    assert.equal(ids.has("opencode:oc-child"), false);
    assert.equal(ids.has("opencode:oc-archived"), false);
    assert.equal(ids.has("opencode:oc-old-starred"), false);
    assert.equal(ids.has("copilot:cp-old-starred"), false);
    assert.equal(ids.has("claude:cl-old-starred"), false);
    assert.equal(ids.has("copilot:sentinel-cp-1"), false);

    for (const s of res.sessions) {
      for (const k of ["provider", "id", "title", "cwd", "cwd_exists", "created_ms", "updated_ms"]) {
        assert.ok(Object.prototype.hasOwnProperty.call(s, k), `missing field ${k}`);
      }
    }
  } finally {
    fx.cleanup();
  }
});

test("2. OpenCode content search (--search and --starred)", () => {
  const fx = createFixtureEnv();
  try {
    for (const token of [
      "quantum_flux_user_prompt",
      "oc_reasoning_marker",
      "oc_tool_input_marker",
      "oc_tool_output_marker",
      "oc_tool_error_marker",
      "oc_assistant_text_marker",
      "oc_compaction_summary_marker",
      "oc_shell_cmd_marker",
      "oc_shell_output_marker",
    ]) {
      const res = runFetch(["30", "--search", token, "--starred", "[]"], fx);
      assert.ok(res.matches["opencode:oc-recent-1"], `expected OpenCode match for ${token}`);
      assert.ok(res.matches["opencode:oc-recent-1"].length <= 120);
      assert.ok(res.sessions.some((s) => s.provider === "opencode" && s.id === "oc-recent-1"));
    }

    // Must NOT match JSON structural keys, <system-reminder>, or synthetic rows
    for (const nonMatch of ["rawFinish", "snap_hidden_key", "hidden_system_reminder_token", "synthetic_boilerplate_only", "sentinel_leak_token"]) {
      const res = runFetch(["30", "--search", nonMatch, "--starred", "[]"], fx);
      assert.equal(Object.keys(res.matches).length, 0, `unexpected match for ${nonMatch}`);
    }

    // Starred >30d OpenCode session
    const withoutStar = runFetch(["30", "--search", "oc_starred_old_token", "--starred", "[]"], fx);
    assert.equal(withoutStar.matches["opencode:oc-old-starred"], undefined);

    const withStar = runFetch([
      "30",
      "--search",
      "oc_starred_old_token",
      "--starred",
      JSON.stringify([{ provider: "opencode", id: "oc-old-starred" }]),
    ], fx);
    assert.ok(withStar.matches["opencode:oc-old-starred"]);
    assert.ok(withStar.sessions.some((s) => s.provider === "opencode" && s.id === "oc-old-starred"));
  } finally {
    fx.cleanup();
  }
});

test("3. Copilot CLI content search (--search and --starred)", () => {
  const fx = createFixtureEnv();
  try {
    for (const token of [
      "cp_workspace_summary_marker",
      "cp_user_content_marker",
      "cp_transformed_user_marker",
      "cp_assistant_content_marker",
      "cp_reasoning_marker",
      "cp_tool_intent_marker",
      "cp_tool_result_marker",
      "cp_tool_detailed_marker",
    ]) {
      const res = runFetch(["30", "--search", token, "--starred", "[]"], fx);
      assert.ok(res.matches["copilot:cp-recent-1"], `expected Copilot match for ${token}`);
      assert.ok(res.sessions.some((s) => s.provider === "copilot" && s.id === "cp-recent-1"));
    }

    // Must NOT match ignored boilerplate events or <memories>/<current_datetime>
    for (const nonMatch of [
      "cp_system_boilerplate_ignored",
      "cp_skill_boilerplate_ignored",
      "cp_hook_boilerplate_ignored",
      "cp_binary_boilerplate_ignored",
      "mem_ignored",
    ]) {
      const res = runFetch(["30", "--search", nonMatch, "--starred", "[]"], fx);
      assert.equal(Object.keys(res.matches).length, 0, `unexpected match for ${nonMatch}`);
    }

    // Starred >30d Copilot session
    const withoutStar = runFetch(["30", "--search", "cp_starred_old_token", "--starred", "[]"], fx);
    assert.equal(withoutStar.matches["copilot:cp-old-starred"], undefined);

    const withStar = runFetch([
      "30",
      "--search",
      "cp_starred_old_token",
      "--starred",
      JSON.stringify([{ provider: "copilot", id: "cp-old-starred" }]),
    ], fx);
    assert.ok(withStar.matches["copilot:cp-old-starred"]);
    assert.ok(withStar.sessions.some((s) => s.provider === "copilot" && s.id === "cp-old-starred"));
  } finally {
    fx.cleanup();
  }
});

test("4. Claude Code content search (--search and --starred)", () => {
  const fx = createFixtureEnv();
  try {
    for (const token of [
      "cl_user_text_marker",
      "cl_thinking_marker",
      "cl_tool_input_marker",
      "cl_assistant_text_marker",
      "cl_summary_marker",
    ]) {
      const res = runFetch(["30", "--search", token, "--starred", "[]"], fx);
      assert.ok(res.matches["claude:cl-recent-1"], `expected Claude match for ${token}`);
      assert.ok(res.sessions.some((s) => s.provider === "claude" && s.id === "cl-recent-1"));
    }

    for (const nonMatch of ["cl_meta_ignored_token", "/clear"]) {
      const res = runFetch(["30", "--search", nonMatch, "--starred", "[]"], fx);
      assert.equal(res.matches["claude:cl-recent-1"], undefined, `unexpected match for ${nonMatch}`);
    }

    // Starred >30d Claude session
    const withoutStar = runFetch(["30", "--search", "cl_starred_old_token", "--starred", "[]"], fx);
    assert.equal(withoutStar.matches["claude:cl-old-starred"], undefined);

    const withStar = runFetch([
      "30",
      "--search",
      "cl_starred_old_token",
      "--starred",
      JSON.stringify([{ provider: "claude", id: "cl-old-starred" }]),
    ], fx);
    assert.ok(withStar.matches["claude:cl-old-starred"]);
    assert.ok(withStar.sessions.some((s) => s.provider === "claude" && s.id === "cl-old-starred"));
  } finally {
    fx.cleanup();
  }
});

test("5. Remote python3 -c invocation parity", () => {
  const fx = createFixtureEnv();
  try {
    const starred = JSON.stringify([
      { provider: "opencode", id: "oc-old-starred" },
      { provider: "claude", id: "cl-old-starred" },
    ]);
    const direct = runFetch(["30", "--search", "starred_old_token", "--starred", starred], { ...fx, viaDashC: false });
    const dashC = runFetch(["30", "--search", "starred_old_token", "--starred", starred], { ...fx, viaDashC: true });
    assert.deepEqual(dashC, direct);
    assert.ok(dashC.matches["opencode:oc-old-starred"]);
    assert.ok(dashC.matches["claude:cl-old-starred"]);
  } finally {
    fx.cleanup();
  }
});

test("6. Pure JS search-logic.js behavior & async stale guards", () => {
  // parseSearchQuery
  assert.deepEqual(parseSearchQuery("  is:starred   Auth   Bug "), {
    q: "auth bug",
    queryRequiresStarred: true,
  });
  assert.deepEqual(parseSearchQuery("is:starred"), {
    q: "",
    queryRequiresStarred: true,
  });

  // buildStarredByMachine
  const starredMap = {
    ":opencode:oc-1": { id: "oc-1", provider: "opencode", machine: null, title: "Local OC", cwd: "/a", created_ms: 10 },
    "vps:claude:cl-1": { id: "cl-1", provider: "claude", machine: "vps", title: "Remote CL", cwd: "/b", created_ms: 5 },
    "bad-entry": { id: "missing-provider" },
  };
  const byM = buildStarredByMachine(starredMap);
  assert.deepEqual(byM.get(null), [{ provider: "opencode", id: "oc-1" }]);
  assert.deepEqual(byM.get("vps"), [{ provider: "claude", id: "cl-1" }]);

  // mergeAllSessions
  const base = [
    { id: "oc-2", provider: "opencode", machine: null, title: "Title Two", cwd: "/proj", created_ms: 200 },
  ];
  const contentMatched = [
    { id: "cp-9", provider: "copilot", machine: "vps", title: "Remote Matched", cwd: "/srv", created_ms: 300 },
    { id: "oc-2", provider: "opencode", machine: null, title: "Duplicate", cwd: "/proj", created_ms: 200 },
  ];
  const mergedWithoutContent = mergeAllSessions(base, contentMatched, starredMap, false);
  assert.deepEqual(mergedWithoutContent.map((s) => sessionKey(s)), [":opencode:oc-2", ":opencode:oc-1", "vps:claude:cl-1"]);

  const mergedWithContent = mergeAllSessions(base, contentMatched, starredMap, true);
  assert.deepEqual(mergedWithContent.map((s) => sessionKey(s)), [
    "vps:copilot:cp-9",
    ":opencode:oc-2",
    ":opencode:oc-1",
    "vps:claude:cl-1",
  ]);

  // filterSessions across all chip filters
  const openMap = new Map([
    [":opencode:oc-2", { space: { id: "sp-1" }, tab: { id: "tb-1" }, pane: { pane: "p-1" } }],
  ]);
  const contentMatches = new Map([
    ["vps:copilot:cp-9", "found deep needle in assistant output"],
    [":opencode:oc-1", "found deep needle in starred old session"],
  ]);
  const context = {
    starredMap,
    openMap,
    activeSpace: { id: "sp-1", machine: null },
    spaceCwds: new Set(["/proj"]),
    providerLabels: { opencode: "OpenCode", copilot: "Copilot", claude: "Claude" },
  };

  // Extended OFF: only property match ("Title Two" doesn't match "needle")
  const offRes = filterSessions(mergedWithContent, {
    query: "needle",
    extendedSearch: false,
    contentMatches,
  }, context);
  assert.deepEqual(offRes, []);

  // Extended ON: includes content matches
  const onRes = filterSessions(mergedWithContent, {
    query: "needle",
    extendedSearch: true,
    contentMatches,
  }, context);
  assert.deepEqual(onRes.map((s) => sessionKey(s)), ["vps:copilot:cp-9", ":opencode:oc-1"]);

  // Extended ON + stale contentSearchedQuery ("foo") must NOT match when query is "foobar"
  const staleQueryRes = filterSessions(mergedWithContent, {
    query: "foobar",
    extendedSearch: true,
    contentSearchedQuery: "foo",
    contentMatches: new Map([
      ["vps:copilot:cp-9", "matched foo in assistant output"],
      [":opencode:oc-1", "matched foo in starred old session"],
    ]),
  }, context);
  assert.deepEqual(staleQueryRes, []);

  // Extended ON + matching contentSearchedQuery ("foobar") DOES match
  const freshQueryRes = filterSessions(mergedWithContent, {
    query: "foobar",
    extendedSearch: true,
    contentSearchedQuery: "foobar",
    contentMatches: new Map([
      ["vps:copilot:cp-9", "matched foobar in assistant output"],
    ]),
  }, context);
  assert.deepEqual(freshQueryRes.map((s) => sessionKey(s)), ["vps:copilot:cp-9"]);

  // Extended ON + Remote chip
  const remoteRes = filterSessions(mergedWithContent, {
    query: "needle",
    extendedSearch: true,
    onlyRemote: true,
    contentMatches,
  }, context);
  assert.deepEqual(remoteRes.map((s) => sessionKey(s)), ["vps:copilot:cp-9"]);

  // Extended ON + is:starred
  const starredQueryRes = filterSessions(mergedWithContent, {
    query: "is:starred needle",
    extendedSearch: true,
    contentMatches,
  }, context);
  assert.deepEqual(starredQueryRes.map((s) => sessionKey(s)), [":opencode:oc-1"]);

  // Extended ON + provider + onlySpace + onlyOpen
  const spaceOpenRes = filterSessions(mergedWithContent, {
    query: "title",
    provider: "opencode",
    onlySpace: true,
    onlyOpen: true,
    extendedSearch: true,
    contentMatches,
  }, context);
  assert.deepEqual(spaceOpenRes.map((s) => sessionKey(s)), [":opencode:oc-2"]);

  // applySearchResponse & resetSearchState stale-guard tests
  const state = {
    extendedSearch: true,
    query: "needle",
    searchSeq: 5,
    searchingContent: true,
    searchInFlight: true,
    pendingSearch: null,
    contentMatches: new Map(),
    contentMatchedSessions: [],
    contentSearchedQuery: "",
  };

  // Wrong seq rejected
  assert.equal(applySearchResponse(state, {
    seq: 4,
    query: "needle",
    matches: new Map([[":opencode:oc-1", "hit"]]),
    matchedSessions: [],
  }), false);
  assert.equal(state.contentMatches.size, 0);

  // Wrong query rejected
  assert.equal(applySearchResponse(state, {
    seq: 5,
    query: "other",
    matches: new Map([[":opencode:oc-1", "hit"]]),
    matchedSessions: [],
  }), false);

  // Matching seq & query accepted
  assert.equal(applySearchResponse(state, {
    seq: 5,
    query: "needle",
    matches: new Map([[":opencode:oc-1", "hit"]]),
    matchedSessions: [{ id: "oc-1", provider: "opencode" }],
  }), true);
  assert.equal(state.searchingContent, false);
  assert.equal(state.contentSearchedQuery, "needle");
  assert.equal(state.contentMatches.get(":opencode:oc-1"), "hit");

  // Note 4 sequence: in flight -> resetSearchState (toggle off) -> late completion
  let cancelled = false;
  state.searchSeq = 6;
  state.searchingContent = true;
  state.searchInFlight = true;
  state.pendingSearch = { q: "queued", seq: 7 };
  state.debounceTask = { cancel: () => { cancelled = true; } };
  state.extendedSearch = false;
  resetSearchState(state);

  assert.equal(cancelled, true);
  assert.equal(state.searchSeq, 7);
  assert.equal(state.searchingContent, false);
  assert.equal(state.pendingSearch, null);
  assert.equal(state.contentMatches.size, 0);

  // Late batch 6 finishes after reset
  assert.equal(applySearchResponse(state, {
    seq: 6,
    query: "needle",
    matches: new Map([[":opencode:oc-1", "late"]]),
    matchedSessions: [],
  }), false);
  const next = finishSearchBatch(state, 6);
  assert.equal(next, null);
  assert.equal(state.searchInFlight, false);
  assert.equal(state.searchingContent, false);
  assert.equal(state.contentMatches.size, 0);
});

test("Antigravity listing excludes child, archived, and unstarred old conversations", () => {
  const fx = createFixtureEnv();
  try {
    const res = runFetch(["30"], fx);
    const sessions = res.sessions.filter((s) => s.provider === "antigravity");
    const ids = new Set(sessions.map((s) => s.id));

    assert.deepEqual([...ids].sort(), ["agy-indexed", "agy-unindexed"]);
    assert.equal(sessions.find((s) => s.id === "agy-indexed").cwd, "/tmp/agy-proj");
    assert.ok(sessions.find((s) => s.id === "agy-indexed").created_ms >= Date.now() - 3 * 86400 * 1000);
  } finally {
    fx.cleanup();
  }
});

test("Antigravity content search covers FTS, unindexed steps, archived exclusion, and old starred sessions", () => {
  const fx = createFixtureEnv();
  try {
    const indexed = runFetch(["30", "--search", "agy_fts_user_marker"], fx);
    assert.ok(indexed.matches["antigravity:agy-indexed"]);
    assert.ok(indexed.sessions.some((s) => s.provider === "antigravity" && s.id === "agy-indexed"));

    const unindexed = runFetch(["30", "--search", "agy_unindexed_step_marker"], fx);
    assert.ok(unindexed.matches["antigravity:agy-unindexed"]);
    assert.ok(unindexed.sessions.some((s) => s.provider === "antigravity" && s.id === "agy-unindexed"));

    const archived = runFetch(["30", "--search", "agy_archived_marker"], fx);
    assert.equal(archived.matches["antigravity:agy-archived"], undefined);
    assert.equal(archived.matches["antigravity:agy-child"], undefined);

    const withoutStar = runFetch(["30", "--search", "agy_starred_old_marker"], fx);
    assert.equal(withoutStar.matches["antigravity:agy-old-starred"], undefined);

    const withStar = runFetch([
      "30", "--search", "agy_starred_old_marker", "--starred",
      JSON.stringify([{ provider: "antigravity", id: "agy-old-starred" }]),
    ], fx);
    assert.ok(withStar.matches["antigravity:agy-old-starred"]);
    assert.ok(withStar.sessions.some((s) => s.provider === "antigravity" && s.id === "agy-old-starred"));
  } finally {
    fx.cleanup();
  }
});
