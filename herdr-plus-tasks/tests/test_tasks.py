import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
TASKS_DIR = ROOT / "herdr-plus-tasks" / "mods" / "herdr-plus-tasks"
PROMPTS_DIR = ROOT / "herdr-plus-prompts" / "mods" / "herdr-plus-prompts"
if str(PROMPTS_DIR) not in sys.path:
    sys.path.insert(0, str(PROMPTS_DIR))
if str(TASKS_DIR) not in sys.path:
    sys.path.insert(0, str(TASKS_DIR))

import prompts  # noqa: E402
import tasks  # noqa: E402


def titles_and_status(items):
    return [(item["title"], item["status"]) for item in items]


class ChatPlanTests(unittest.TestCase):
    def test_explicit_plan_and_only_named_progress(self):
        messages = [
            "Here are some tradeoffs:\n1. An option\n2. Another option",
            "````md\n```\n- [x] Nested example\n````\n> - [x] Quoted task",
        ]
        self.assertEqual(tasks.tasks_from_chat(messages), [])
        messages.extend([
            "**Plan**\n\n1. Inspect the files\n2. Run focused tests\n3. Write release notes",
            'I completed "Inspect the files". The changes are scoped.\nI completed an unrelated task.',
            "- [x] Run focused tests",
            "I am done with the turn.",
        ])
        self.assertEqual(titles_and_status(tasks.tasks_from_chat(messages)), [
            ("Inspect the files", "completed"), ("Run focused tests", "completed"), ("Write release notes", "pending"),
        ])
        messages.append("Done: Write release notes\n\n## Plan\n- [ ] Write release notes")
        self.assertEqual(titles_and_status(tasks.tasks_from_chat(messages)), [("Write release notes", "pending")])


class OpenCodeTaskTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "opencode.db"
        self.conn = sqlite3.connect(self.db_path)
        self.conn.executescript("""
            CREATE TABLE session_v2 (
                id TEXT PRIMARY KEY,
                title TEXT,
                directory TEXT,
                parent_id TEXT,
                time_archived INTEGER
            );
            CREATE TABLE session_message (
                id TEXT PRIMARY KEY,
                session_id TEXT,
                type TEXT,
                seq INTEGER,
                time_created INTEGER,
                data TEXT
            );
            CREATE TABLE session_part (
                id TEXT PRIMARY KEY,
                message_id TEXT,
                session_id TEXT,
                ordinal INTEGER,
                type TEXT,
                time_created INTEGER,
                data TEXT
            );
        """)
        self.conn.commit()

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def add_session(self, sid, title, directory="/repo", parent_id=None):
        self.conn.execute(
            "INSERT INTO session_v2 VALUES (?, ?, ?, ?, NULL)",
            (sid, title, directory, parent_id),
        )
        self.conn.commit()

    def add_todowrite(self, sid, msg_id, seq, part_id, ordinal, status="completed", meta_todos=None, input_todos=None, raw_data=None):
        self.conn.execute(
            "INSERT OR IGNORE INTO session_message VALUES (?, ?, 'assistant', ?, ?, '{}')",
            (msg_id, sid, seq, seq * 100),
        )
        if raw_data is None:
            state = {"status": status, "input": {}, "metadata": {}}
            if meta_todos is not None:
                state["metadata"]["todos"] = meta_todos
            if input_todos is not None:
                state["input"]["todos"] = input_todos
            raw_data = json.dumps({"type": "tool", "name": "todowrite", "state": state})
        self.conn.execute(
            "INSERT INTO session_part VALUES (?, ?, ?, ?, 'tool', ?, ?)",
            (part_id, msg_id, sid, ordinal, seq * 100 + ordinal, raw_data),
        )
        self.conn.commit()

    def test_live_record_overrides_stale_launch_argv_and_contends_safely(self):
        self.add_session("ses_old1", "Old session", "/repo")
        self.add_session("ses_new2", "Active refactor", "/repo")
        resolved = tasks.resolve_opencode_session(self.conn, {
            "argv": ["opencode", "-s", "ses_old1"],
            "cwd": "/repo",
            "statusTitle": "Active refactor",
            "titles": ["Active refactor"],
            "records": {
                "ses_old1": {"app": "opencode", "title": "Old session"},
                "ses_new2": {"app": "opencode", "title": "Active refactor"},
            },
        })
        self.assertEqual(resolved["id"], "ses_new2")

        with self.assertRaisesRegex(RuntimeError, "More than one"):
            tasks.resolve_opencode_session(self.conn, {
                "argv": ["opencode", "-s", "ses_old1"],
                "cwd": "/repo",
                "statusTitle": "Same",
                "titles": ["Same"],
                "records": {
                    "ses_old1": {"app": "opencode", "title": "Same"},
                    "ses_new2": {"app": "opencode", "title": "Same"},
                },
            })

    def test_argv_rejected_when_title_disagrees_and_no_recency_fallback(self):
        self.add_session("ses_old1", "Old session", "/repo")
        self.add_session("ses_other", "Brand new", "/other")
        with self.assertRaisesRegex(RuntimeError, "Could not identify"):
            tasks.resolve_opencode_session(self.conn, {
                "argv": ["opencode", "-s", "ses_old1"],
                "cwd": "/repo",
                "titles": ["Brand new"],
                "records": None,
            })

    def test_archived_session_resolved_by_exact_id_only_not_title_fallback(self):
        self.conn.execute(
            "INSERT INTO session_v2 VALUES ('ses_arch1', 'Archived probe', '/repo', NULL, 1700000000)"
        )
        self.conn.commit()
        resolved = tasks.resolve_opencode_session(self.conn, {
            "argv": ["opencode", "-s", "ses_arch1"],
            "cwd": "/repo",
            "titles": ["Archived probe"],
            "records": None,
        })
        self.assertEqual(resolved["id"], "ses_arch1")

        # Title fallback still excludes archived sessions
        with self.assertRaisesRegex(RuntimeError, "Could not identify"):
            tasks.resolve_opencode_session(self.conn, {
                "argv": ["opencode"],
                "cwd": "/repo",
                "titles": ["Archived probe"],
                "records": None,
            })

    def test_loads_latest_completed_todowrite_handles_empty_reset_and_malformed(self):
        self.add_session("ses_a1", "Build tasks", "/repo")
        self.add_session("ses_b2", "Other session", "/repo")
        self.add_todowrite("ses_b2", "m_other", 99, "p_other", 0, input_todos=[{"content": "Wrong session", "status": "pending"}])
        self.add_todowrite(
            "ses_a1", "m1", 1, "p1", 0,
            status="completed",
            meta_todos=[
                {"content": "First", "status": "completed"},
                {"content": "Removed", "status": "deleted"},
                {"content": "Second", "status": "in_progress"},
                {"content": "Third", "status": "weird_unknown"},
            ],
            input_todos=[{"content": "Fallback only", "status": "pending"}],
        )
        # In-flight and malformed parts later in the session must be ignored
        self.add_todowrite("ses_a1", "m2", 2, "p2", 0, status="running", meta_todos=[{"content": "In flight", "status": "pending"}])
        self.add_todowrite("ses_a1", "m3", 3, "p3", 0, raw_data="{broken json")

        items = tasks.load_opencode_tasks(self.conn, "ses_a1")
        self.assertEqual(
            [(t["title"], t["status"]) for t in items],
            [("First", "completed"), ("Second", "in_progress"), ("Third", "pending")],
        )
        self.assertEqual(tasks.summarize(items), {"total": 3, "completed": 1, "remaining": 2, "percent": 33})

        # Explicit empty snapshot clears earlier tasks
        self.add_todowrite("ses_a1", "m4", 4, "p4", 0, status="completed", meta_todos=[])
        self.assertEqual(tasks.load_opencode_tasks(self.conn, "ses_a1"), [])

    def test_opencode_config_lookup_off_enabled_unknown_and_no_leak(self):
        payload = {"pid": os.getpid(), "argv": ["opencode"], "cwd": "/repo"}
        with mock.patch.object(tasks, "_find_opencode_binary", return_value="/usr/bin/opencode"), \
             mock.patch.object(tasks, "_is_live_pid", return_value=True):
            # No document entry sets experimental.todo -> default off
            ok_default_off = subprocess.CompletedProcess(
                ["opencode"], 0,
                stdout=json.dumps([
                    {"type": "document", "info": {"provider": {"secret": "sk-test"}}},
                    {"type": "directory", "path": "/repo"},
                ]),
                stderr="",
            )
            with mock.patch("subprocess.run", return_value=ok_default_off):
                self.assertEqual(tasks.opencode_todo_config_state(payload, "/repo"), "off")

            # Priority order: later document entry wins
            ok_override = subprocess.CompletedProcess(
                ["opencode"], 0,
                stdout=json.dumps([
                    {"type": "document", "info": {"experimental": {"todo": False}}},
                    {"type": "document", "info": {"experimental": {"todo": True}}},
                ]),
                stderr="",
            )
            with mock.patch("subprocess.run", return_value=ok_override):
                self.assertEqual(tasks.opencode_todo_config_state(payload, "/repo"), "enabled")

            # Standalone/server -> unknown without running subprocess
            with mock.patch("subprocess.run") as run_mock:
                self.assertEqual(
                    tasks.opencode_todo_config_state({**payload, "argv": ["opencode", "--standalone"]}, "/repo"),
                    "unknown",
                )
                self.assertEqual(
                    tasks.opencode_todo_config_state({**payload, "argv": ["opencode", "--server=http://127.0.0.1:4096"]}, "/repo"),
                    "unknown",
                )
                run_mock.assert_not_called()

            # Failed command -> unknown, stderr discarded
            fail_proc = subprocess.CompletedProcess(["opencode"], 1, stdout="", stderr="secret-token")
            with mock.patch("subprocess.run", return_value=fail_proc):
                self.assertEqual(tasks.opencode_todo_config_state(payload, "/repo"), "unknown")

            # Timeout -> unknown
            with mock.patch("subprocess.run", side_effect=subprocess.TimeoutExpired(["opencode"], 3)):
                self.assertEqual(tasks.opencode_todo_config_state(payload, "/repo"), "unknown")


    def test_falls_back_to_visible_assistant_parts_in_active_session(self):
        self.add_session("ses_active", "Active")
        self.add_session("ses_wrong", "Wrong")
        messages = [
            ("ses_active", "assistant", "text", "- [ ] Check logs\n- [ ] Run tests", False),
            ("ses_active", "assistant", "text", "Completed: Check logs", False),
            ("ses_active", "assistant", "reasoning", "- [x] Reasoning", False),
            ("ses_active", "assistant", "text", "- [x] Synthetic message", True),
            ("ses_active", "user", "text", "- [x] User draft", False),
            ("ses_wrong", "assistant", "text", "- [x] Wrong session", False),
        ]
        for seq, (sid, role, kind, text, synthetic) in enumerate(messages):
            mid = f"msg{seq}"
            self.conn.execute("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, '{}')", (mid, sid, role, seq, seq))
            self.conn.execute("INSERT INTO session_part VALUES (?, ?, ?, 0, ?, ?, ?)",
                              (f"part{seq}", mid, sid, kind, seq, json.dumps({"text": text, "synthetic": synthetic})))
        self.conn.commit()
        request = {"argv": ["opencode", "--session", "ses_active"]}
        with mock.patch.object(prompts, "connect", side_effect=lambda: sqlite3.connect(self.db_path)):
            result = tasks.opencode_result(request)
            self.assertEqual(result["source"], "chat")
            self.assertEqual(titles_and_status(result["tasks"]), [("Check logs", "completed"), ("Run tests", "pending")])
            self.add_todowrite("ses_active", "native", 10, "native_part", 0, input_todos=[])
            result = tasks.opencode_result(request)
            self.assertEqual((result["source"], result["tasks"]), ("opencode-todowrite", []))


class CopilotTaskTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def make_session(self, sid, pid=None, age=0):
        folder = self.state / sid
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "events.jsonl").write_text("", encoding="utf-8")
        if pid is not None:
            lock = folder / f"inuse.{pid}.lock"
            lock.write_text(str(pid), encoding="utf-8")
            stamp = time.time() - age
            os.utime(lock, (stamp, stamp))
        return folder

    def create_todos_db(self, folder, rows):
        conn = sqlite3.connect(folder / "session.db")
        conn.executescript("""
            CREATE TABLE todos (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT,
                status TEXT,
                created_at TEXT,
                updated_at TEXT
            );
            CREATE TABLE todo_deps (todo_id TEXT, depends_on TEXT);
        """)
        for idx, (tid, title, status, created_at) in enumerate(rows):
            conn.execute(
                "INSERT INTO todos VALUES (?, ?, NULL, ?, ?, ?)",
                (tid, title, status, created_at, created_at),
            )
        conn.commit()
        conn.close()

    def test_live_lock_beats_resume_arg_and_ambiguous_locks_fail_closed(self):
        sid_live = "11111111-1111-1111-1111-111111111111"
        sid_arg = "22222222-2222-2222-2222-222222222222"
        self.make_session(sid_live, pid=11)
        self.make_session(sid_arg, pid=99, age=3600)

        with mock.patch.object(prompts, "process_tree", return_value={10: time.time() - 60, 11: time.time() - 60}):
            found = tasks.resolve_copilot_tasks_session(self.state, 10, ["copilot", "--resume", sid_arg])
            self.assertEqual(found.name, sid_live)

        self.make_session(sid_arg, pid=12)
        with mock.patch.object(prompts, "process_tree", return_value={11: time.time() - 60, 12: time.time() - 60}):
            with self.assertRaisesRegex(RuntimeError, "More than one"):
                tasks.resolve_copilot_tasks_session(self.state, 11, ["copilot", "--resume", sid_arg])

    def test_uuid_flag_fallbacks_and_conflict_rejection(self):
        sid = "33333333-3333-3333-3333-333333333333"
        sid2 = "44444444-4444-4444-4444-444444444444"
        self.make_session(sid)
        self.make_session(sid2)
        with mock.patch.object(prompts, "process_tree", return_value={55: time.time() - 60}):
            self.assertEqual(tasks.resolve_copilot_tasks_session(self.state, 55, ["copilot", "--session-id", sid]).name, sid)
            self.assertEqual(tasks.resolve_copilot_tasks_session(self.state, 55, ["copilot", "-r", sid]).name, sid)
            with self.assertRaisesRegex(RuntimeError, "More than one session flag"):
                tasks.resolve_copilot_tasks_session(self.state, 55, ["copilot", "--session-id", sid, "--resume", sid2])

    def test_sqlite_todos_authoritative_empty_and_status_mapping(self):
        sid = "55555555-5555-5555-5555-555555555555"
        folder = self.make_session(sid)
        (folder / "plan.md").write_text("- [ ] Should not be read when todos table exists\n", encoding="utf-8")
        self.create_todos_db(folder, [])
        items, source = tasks.load_copilot_tasks(folder)
        self.assertEqual(source, "copilot-sql")
        self.assertEqual(items, [])

        self.create_todos_db_rows = [
            ("t1", "Done item", "done", "2026-11-30 10:00:00"),
            ("t2", "Active item", "in_progress", "2026-11-30 10:00:01"),
            ("t3", "Blocked item", "blocked", "2026-11-30 10:00:02"),
            ("t4", "Unknown status", "custom_wait", "2026-11-30 10:00:03"),
        ]
        (folder / "session.db").unlink()
        self.create_todos_db(folder, self.create_todos_db_rows)
        items, source = tasks.load_copilot_tasks(folder)
        self.assertEqual([(i["id"], i["status"]) for i in items], [("t1", "completed"), ("t2", "in_progress"), ("t3", "blocked"), ("t4", "pending")])
        self.assertEqual(tasks.summarize(items), {"total": 4, "completed": 1, "remaining": 3, "percent": 25})

    def test_plan_md_fallback_skips_fences_and_malformed_lines(self):
        sid = "66666666-6666-6666-6666-666666666666"
        folder = self.make_session(sid)
        # session.db with unrelated tables only -> falls back to plan.md
        conn = sqlite3.connect(folder / "session.db")
        conn.execute("CREATE TABLE workflow_runs (id TEXT)")
        conn.close()
        (folder / "plan.md").write_text(
            "\n".join([
                "# Plan",
                "- [x] First step",
                "```markdown",
                "- [ ] Example inside fence",
                "```",
                "* [ ] Second step",
                "- [ ] ",
                "- [z] Not a valid checkbox",
            ]),
            encoding="utf-8",
        )
        items, source = tasks.load_copilot_tasks(folder)
        self.assertEqual(source, "copilot-plan")
        self.assertEqual([(i["title"], i["status"]) for i in items], [("First step", "completed"), ("Second step", "pending")])

    def test_corrupt_sqlite_raises_error(self):
        sid = "77777777-7777-7777-7777-777777777777"
        folder = self.make_session(sid)
        (folder / "session.db").write_text("not a sqlite file", encoding="utf-8")
        with self.assertRaises(sqlite3.DatabaseError):
            tasks.load_copilot_tasks(folder)


    def test_falls_back_to_root_assistant_chat_until_native_tasks_exist(self):
        sid = "77777777-7777-7777-7777-777777777777"
        folder = self.make_session(sid)
        events = [
            {"type": "assistant.message", "data": {"content": "- [ ] Update docs\n- [ ] Check links"}},
            {"type": "assistant.message", "data": {"content": "Completed: Update docs", "phase": "commentary"}},
            {"type": "assistant.message", "agentId": "child", "data": {"content": "- [x] Child only"}},
            {"type": "assistant.message", "data": {"reasoningText": "- [x] Reasoning only"}},
            {"type": "tool.execution_complete", "data": {"content": "- [x] Tool output"}},
        ]
        (folder / "events.jsonl").write_text("\n".join(map(json.dumps, events)) + "\n{partial")
        request = {"argv": ["copilot", "--session-id", sid]}
        with mock.patch.object(prompts, "copilot_state_dir", return_value=self.state):
            result = tasks.copilot_result(request)
            self.assertEqual(result["source"], "chat")
            self.assertEqual(titles_and_status(result["tasks"]), [("Update docs", "completed"), ("Check links", "pending")])
            self.create_todos_db(folder, [("task", "Native task", "pending", "2026-11-30")])
            result = tasks.copilot_result(request)
            self.assertEqual(result["source"], "copilot-sql")
            self.assertEqual(titles_and_status(result["tasks"]), [("Native task", "pending")])


class ClaudeTaskTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Path(self.tmp.name)
        self.sid = "8da48423-5e35-4989-8f69-3c64aa58c120"
        self.other_sid = "99999999-9999-9999-9999-999999999999"

    def tearDown(self):
        self.tmp.cleanup()

    def write_pid(self, pid, sid, age=0, name=None):
        sessions = self.config / "herdr-plus-sessions"
        sessions.mkdir(exist_ok=True)
        started = (time.time() - age) * 1000
        (sessions / f"{pid}.json").write_text(json.dumps({"pid": pid, "sessionId": sid, "startedAt": started, "name": name}))

    def test_live_pid_and_no_newest_project_fallback(self):
        # Create a project transcript for other_sid to confirm it is NEVER picked via recency
        proj = self.config / "projects" / "-repo"
        proj.mkdir(parents=True)
        (proj / f"{self.other_sid}.jsonl").write_text("")

        self.write_pid(21, self.sid, age=60, name="Current Claude")
        with mock.patch.object(prompts, "process_tree", return_value={20: time.time() - 60, 21: time.time() - 60}):
            sid, name = tasks.resolve_claude_tasks_session(self.config, {"pid": 20, "cwd": "/repo", "argv": ["claude", "--resume", self.other_sid]})
            self.assertEqual(sid, self.sid)
            self.assertEqual(name, "Current Claude")

        # Without PID match or UUID flag, fail closed instead of newest transcript
        with self.assertRaisesRegex(RuntimeError, "Could not identify"):
            tasks.resolve_claude_tasks_session(self.config, {"pid": 999999, "cwd": "/repo", "argv": ["claude"]})

        # Explicit UUID flag fallback works
        sid, _ = tasks.resolve_claude_tasks_session(self.config, {"pid": 999999, "cwd": "/repo", "argv": ["claude", "--session-id", self.sid]})
        self.assertEqual(sid, self.sid)

    def test_native_tasks_numeric_order_deleted_malformed_and_isolation(self):
        task_dir = self.config / "tasks" / self.sid
        task_dir.mkdir(parents=True)
        other_dir = self.config / "tasks" / self.other_sid
        other_dir.mkdir(parents=True)
        (other_dir / "1.json").write_text(json.dumps({"id": "1", "subject": "Wrong session task", "status": "pending"}))

        (task_dir / ".lock").write_text("locked")
        (task_dir / ".highwatermark").write_text("10")
        (task_dir / "10.json").write_text(json.dumps({"id": "10", "subject": "Tenth task", "status": "mystery"}))
        (task_dir / "2.json").write_text(json.dumps({"id": "2", "subject": "Second task", "status": "in_progress"}))
        (task_dir / "1.json").write_text(json.dumps({"id": "1", "subject": "First task", "status": "completed"}))
        (task_dir / "3.json").write_text(json.dumps({"id": "3", "subject": "Deleted task", "status": "deleted"}))
        (task_dir / "4.json").write_text("{partial json")

        items, source = tasks.load_claude_tasks(self.config, self.sid)
        self.assertEqual(source, "claude-tasks")
        self.assertEqual(
            [(i["id"], i["title"], i["status"]) for i in items],
            [("1", "First task", "completed"), ("2", "Second task", "in_progress"), ("10", "Tenth task", "pending")],
        )
        self.assertEqual(tasks.summarize(items), {"total": 3, "completed": 1, "remaining": 2, "percent": 33})

        # Unlinking task files resets list and does NOT fall back to legacy todos when tasks dir exists
        legacy_dir = self.config / "todos"
        legacy_dir.mkdir()
        (legacy_dir / f"{self.sid}-agent-{self.sid}.json").write_text(json.dumps([{"content": "Legacy", "status": "pending"}]))
        for f in ("1.json", "2.json", "10.json"):
            (task_dir / f).unlink()
        items, source = tasks.load_claude_tasks(self.config, self.sid)
        self.assertEqual(source, "claude-tasks")
        self.assertEqual(items, [])

    def test_legacy_root_todo_fallback_only_when_no_modern_dir(self):
        legacy_dir = self.config / "todos"
        legacy_dir.mkdir(parents=True)
        (legacy_dir / f"{self.sid}-agent-{self.sid}.json").write_text(json.dumps([
            {"content": "Legacy one", "status": "completed"},
            {"content": "Legacy cancelled", "status": "cancelled"},
            {"content": "Legacy two", "status": "pending"},
        ]))
        (legacy_dir / f"{self.sid}-agent-subagent123.json").write_text(json.dumps([
            {"content": "Subagent must be ignored", "status": "pending"},
        ]))
        items, source = tasks.load_claude_tasks(self.config, self.sid)
        self.assertEqual(source, "claude-todos-legacy")
        self.assertEqual([(i["title"], i["status"]) for i in items], [("Legacy one", "completed"), ("Legacy two", "pending")])


    def test_falls_back_to_session_plan_and_reads_only_visible_root_chat(self):
        project = self.config / "projects" / "-repo"
        project.mkdir(parents=True)
        transcript = project / f"{self.sid}.jsonl"
        plans = self.config / "plans"
        plans.mkdir()
        (plans / "focused.md").write_text("# Plan\n1. Write tests\n2. Run tests")
        (plans / "wrong.md").write_text("- [x] Wrong plan")
        records = [
            {"type": "user", "slug": "focused", "sessionId": self.sid, "message": {"content": "- [x] User task"}},
            {"type": "assistant", "slug": "wrong", "sessionId": self.other_sid, "message": {"content": "- [x] Other session"}},
            {"type": "assistant", "slug": "wrong", "sessionId": self.sid, "isSidechain": True, "message": {"content": "- [x] Child task"}},
            {"type": "assistant", "sessionId": self.sid, "message": {"content": [{"type": "thinking", "thinking": "- [x] Private task"}]}},
        ]
        transcript.write_text("\n".join(map(json.dumps, records)) + "\n")
        request = {"argv": ["claude", "--resume", self.sid]}
        with mock.patch.object(prompts, "claude_config_dir", return_value=self.config):
            result = tasks.claude_result(request)
            self.assertEqual(result["source"], "claude-plan")
            self.assertEqual(titles_and_status(result["tasks"]), [("Write tests", "pending"), ("Run tests", "pending")])
            with transcript.open("a") as handle:
                handle.write(json.dumps({"type": "assistant", "message": {"content": [
                    {"type": "text", "text": "- [x] Write tests\n- [ ] Run tests"},
                    {"type": "tool_use", "input": {"text": "- [x] Tool text"}},
                ]}}) + "\n")
            result = tasks.claude_result(request)
            self.assertEqual(result["source"], "chat")
            self.assertEqual(titles_and_status(result["tasks"]), [("Write tests", "completed"), ("Run tests", "pending")])


class RemoteBootstrapTests(unittest.TestCase):
    def test_remote_bootstrap_executes_tasks_without_prompts_main(self):
        prompts_src = (PROMPTS_DIR / "prompts.py").read_text(encoding="utf-8")
        tasks_src = (TASKS_DIR / "tasks.py").read_text(encoding="utf-8")
        bootstrap = "\n".join([
            "import sys, types",
            "prompts_src, tasks_src, payload = sys.argv[1], sys.argv[2], sys.argv[3]",
            "mod = types.ModuleType('prompts')",
            "mod.__file__ = 'prompts.py'",
            "sys.modules['prompts'] = mod",
            "exec(compile(prompts_src, 'prompts.py', 'exec'), mod.__dict__)",
            "sys.argv = ['tasks.py', payload]",
            "exec(compile(tasks_src, 'tasks.py', 'exec'), {'__name__': '__main__', '__file__': 'tasks.py'})",
        ])
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp)
            sid = "8da48423-5e35-4989-8f69-3c64aa58c120"
            tdir = config / "tasks" / sid
            tdir.mkdir(parents=True)
            (tdir / "1.json").write_text(json.dumps({"id": "1", "subject": "Remote item", "status": "completed"}))
            env = {**os.environ, "CLAUDE_CONFIG_DIR": str(config)}
            payload = json.dumps({"provider": "claude", "argv": ["claude", "--resume", sid]})
            proc = subprocess.run(
                [sys.executable, "-B", "-c", bootstrap, prompts_src, tasks_src, payload],
                capture_output=True, text=True, env=env, check=True,
            )
            lines = [line for line in proc.stdout.splitlines() if line.strip()]
            self.assertEqual(len(lines), 1)
            data = json.loads(lines[0])
            self.assertTrue(data["ok"])
            self.assertEqual(data["session"]["id"], sid)
            self.assertEqual(data["summary"], {"total": 1, "completed": 1, "remaining": 0, "percent": 100})

    def test_summarize_floors_incomplete_lists_and_only_hits_100_when_complete(self):
        self.assertEqual(tasks.summarize([]), {"total": 0, "completed": 0, "remaining": 0, "percent": None})
        near_done = [{"status": "completed"}] * 199 + [{"status": "pending"}]
        self.assertEqual(tasks.summarize(near_done), {"total": 200, "completed": 199, "remaining": 1, "percent": 99})
        all_done = [{"status": "completed"}] * 200
        self.assertEqual(tasks.summarize(all_done), {"total": 200, "completed": 200, "remaining": 0, "percent": 100})


if __name__ == "__main__":
    unittest.main()
