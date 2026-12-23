import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "mods" / "herdr-plus-prompts"))
from prompts import (
    claude_resolve_session,
    claude_title,
    load_claude_prompts,
    load_copilot_prompts,
    load_prompts,
    parse_etime,
    resolve_copilot_session,
    resolve_session,
)


class PromptReaderTests(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.executescript("""
            CREATE TABLE session_v2 (
                id TEXT PRIMARY KEY, title TEXT, directory TEXT,
                parent_id TEXT, time_archived INTEGER
            );
            CREATE TABLE session_message (
                id TEXT, session_id TEXT, type TEXT, seq INTEGER,
                time_created INTEGER, data TEXT
            );
        """)

    def tearDown(self):
        self.conn.close()

    def add_session(self, sid, title, directory="/repo", parent_id=None):
        self.conn.execute(
            "INSERT INTO session_v2 VALUES (?, ?, ?, ?, NULL)",
            (sid, title, directory, parent_id),
        )

    def test_resolves_title_and_focused_folder(self):
        self.add_session("old", "Implement navigation", "/other")
        self.add_session("current", "Implement navigation", "/repo")
        session = resolve_session(self.conn, {
            "titles": ["OC | Implement navigation"], "cwd": "/repo", "argv": ["opencode"],
        })
        self.assertEqual(session["id"], "current")

    def test_resolves_explicit_session_from_argv(self):
        self.add_session("current", "Session title")
        session = resolve_session(self.conn, {"argv": ["opencode", "-s", "current"]})
        self.assertEqual(session["id"], "current")

    def test_refuses_ambiguous_title(self):
        self.add_session("one", "Same title")
        self.add_session("two", "Same title")
        with self.assertRaisesRegex(RuntimeError, "More than one"):
            resolve_session(self.conn, {"titles": ["Same title"], "cwd": "/repo"})

    def test_truncated_fork_title_does_not_match_shorter_original(self):
        self.add_session("original", "Report comparison for optimization")
        self.add_session("fork", "Report comparison for optimization (fork #1)")
        session = resolve_session(self.conn, {
            "titles": ["OC | Report comparison for optimization (f…"], "cwd": "/repo",
        })
        self.assertEqual(session["id"], "fork")

    def test_truncated_title_refuses_multiple_longer_matches(self):
        self.add_session("original", "Report comparison for optimization")
        self.add_session("fork1", "Report comparison for optimization (fork #1)")
        self.add_session("fork2", "Report comparison for optimization (fork #2)")
        with self.assertRaisesRegex(RuntimeError, "More than one"):
            resolve_session(self.conn, {"titles": ["Report comparison for optimization (fork ..."], "cwd": "/repo"})

    def test_truncated_title_does_not_match_equal_short_title(self):
        self.add_session("original", "Report comparison for optimization")
        self.add_session("fork", "Report comparison for optimization (fork #1)")
        session = resolve_session(self.conn, {"titles": ["Report comparison for optimization…"], "cwd": "/repo"})
        self.assertEqual(session["id"], "fork")

    def test_complete_title_does_not_match_a_shorter_prefix(self):
        self.add_session("original", "Report comparison for optimization")
        with self.assertRaisesRegex(RuntimeError, "Could not identify"):
            resolve_session(self.conn, {"titles": ["Report comparison for optimization (fork #1)"], "cwd": "/repo"})

    def test_truncated_title_uses_focused_folder_to_disambiguate(self):
        self.add_session("other", "Report comparison for optimization (fork #2)", "/other")
        self.add_session("fork", "Report comparison for optimization (fork #1)", "/repo")
        session = resolve_session(self.conn, {"titles": ["Report comparison for optimization (fork…"], "cwd": "/repo"})
        self.assertEqual(session["id"], "fork")

    def test_loads_nonempty_user_prompts_in_session_order(self):
        rows = [
            ("p2", 2, 200, {"text": "Second prompt", "time": {"created": 222}}),
            ("blank", 1, 100, {"text": "  "}),
            ("p1", 0, 50, {"content": [{"type": "text", "text": "First"}, {"type": "text", "text": " prompt"}]}),
        ]
        for mid, seq, created, data in rows:
            self.conn.execute(
                "INSERT INTO session_message VALUES (?, 'session', 'user', ?, ?, ?)",
                (mid, seq, created, json.dumps(data)),
            )
        prompts = load_prompts(self.conn, "session")
        self.assertEqual([prompt["id"] for prompt in prompts], ["p1", "p2"])
        self.assertEqual([prompt["text"] for prompt in prompts], ["First\n prompt", "Second prompt"])
        self.assertEqual(prompts[1]["time"], 222)


class CopilotReaderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.state = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def lock(self, session, pid, age=0):
        folder = self.state / session
        folder.mkdir(exist_ok=True)
        (folder / "events.jsonl").write_text("")
        path = folder / f"inuse.{pid}.lock"
        path.write_text(str(pid))
        stamp = time.time() - age
        os.utime(path, (stamp, stamp))

    def test_parses_ps_elapsed_time(self):
        self.assertEqual(parse_etime("05:03"), 303)
        self.assertEqual(parse_etime("1-02:00:01"), 93601)

    def test_resolves_the_lock_of_a_child_process(self):
        self.lock("live", 11)
        session = resolve_copilot_session(self.state, {10: time.time() - 60, 11: time.time() - 60}, [])
        self.assertEqual(session.name, "live")

    def test_ignores_a_stale_lock_from_a_reused_pid(self):
        self.lock("stale", 11, age=3600)
        self.lock("live", 12)
        processes = {11: time.time() - 60, 12: time.time() - 60}
        self.assertEqual(resolve_copilot_session(self.state, processes, []).name, "live")

    def test_refuses_several_live_locks(self):
        self.lock("one", 11)
        self.lock("two", 12)
        with self.assertRaisesRegex(RuntimeError, "More than one"):
            resolve_copilot_session(self.state, {11: time.time() - 60, 12: time.time() - 60}, [])

    def test_falls_back_to_the_resume_argument(self):
        sid = "8da48423-5e35-4989-8f69-3c64aa58c120"
        self.lock(sid, 99, age=3600)
        session = resolve_copilot_session(self.state, {11: time.time() - 60}, ["copilot", "--resume", sid])
        self.assertEqual(session.name, sid)

    def test_keeps_only_the_persons_prompts(self):
        events = [
            {"type": "user.message", "id": "a", "timestamp": "2026-11-25T22:00:00.000Z", "data": {"content": "First"}},
            {"type": "user.message", "id": "m", "data": {"content": "", "source": "memory"}},
            {"type": "user.message", "id": "auto", "data": {"content": "go on", "source": "autopilot"}},
            {"type": "user.message", "id": "sub", "agentId": "x", "data": {"content": "sub-agent task"}},
            {"type": "assistant.message", "id": "r", "data": {"content": "reply"}},
            {"type": "user.message", "id": "b", "data": {"content": "Second\nline"}},
        ]
        path = self.state / "events.jsonl"
        path.write_text("\n".join(json.dumps(event) for event in events) + "\nnot json\n")
        prompts = load_copilot_prompts(path)
        self.assertEqual([prompt["id"] for prompt in prompts], ["a", "b"])
        self.assertEqual(prompts[0]["time"], 1795644000000)


class ClaudeReaderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.config = Path(self.tmp.name)
        self.projects = self.config / "projects" / "-repo"
        self.projects.mkdir(parents=True)
        self.sid = "8da48423-5e35-4989-8f69-3c64aa58c120"
        self.events = self.projects / f"{self.sid}.jsonl"

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, entries):
        self.events.write_text("\n".join(json.dumps(entry) for entry in entries) + "\nnot json\n")

    def process_file(self, session_id, pid=11, started=None):
        folder = self.config / "sessions"
        folder.mkdir(exist_ok=True)
        (folder / f"{pid}.json").write_text(json.dumps({
            "pid": pid, "sessionId": session_id, "startedAt": started,
        }))

    def newer_session(self):
        """Another agent's session in the same folder, which the newest-file fallback would pick."""
        path = self.projects / "22222222-2222-2222-2222-222222222222.jsonl"
        path.write_text("")
        os.utime(path, (time.time() + 60, time.time() + 60))
        return path

    def test_resolves_the_session_named_by_the_process_file(self):
        self.write([])
        self.newer_session()
        self.process_file(self.sid, pid=11, started=time.time() * 1000)
        with mock.patch("prompts.process_tree", return_value={11: time.time()}):
            path = claude_resolve_session(self.config, {"pid": 11, "cwd": "/repo"})
        self.assertEqual(path, self.events)

    def test_finds_claude_below_a_wrapper_process(self):
        self.write([])
        self.newer_session()
        now = time.time()
        self.process_file(self.sid, pid=13, started=now * 1000)
        with mock.patch("prompts.process_tree", return_value={11: now - 9, 12: now - 5, 13: now - 1}):
            path = claude_resolve_session(self.config, {"pid": 11, "cwd": "/repo"})
        self.assertEqual(path, self.events)

    def test_ignores_a_process_file_older_than_its_process(self):
        self.write([])
        newer = self.newer_session()
        now = time.time()
        self.process_file(self.sid, pid=11, started=(now - 900) * 1000)
        with mock.patch("prompts.process_tree", return_value={11: now}):
            path = claude_resolve_session(self.config, {"pid": 11, "cwd": "/repo"})
        self.assertEqual(path, newer)

    def test_falls_back_to_the_resume_argument(self):
        self.write([])
        path = claude_resolve_session(self.config, {
            "pid": 999999, "argv": ["claude", "--resume", self.sid], "cwd": "/elsewhere",
        })
        self.assertEqual(path, self.events)

    def test_falls_back_to_the_newest_session_in_the_folder(self):
        self.write([])
        older = self.projects / "11111111-1111-1111-1111-111111111111.jsonl"
        older.write_text("")
        os.utime(older, (time.time() - 3600, time.time() - 3600))
        path = claude_resolve_session(self.config, {"cwd": "/repo"})
        self.assertEqual(path, self.events)

    def test_refuses_a_session_it_cannot_identify(self):
        self.write([])
        with self.assertRaisesRegex(RuntimeError, "Could not identify"):
            claude_resolve_session(self.config, {"cwd": "/nowhere"})

    def test_keeps_only_the_persons_prompts(self):
        self.write([
            {"type": "ai-title", "aiTitle": "Backstage onboarding"},
            {"type": "user", "uuid": "a", "timestamp": "2026-11-25T22:00:00.000Z",
             "promptSource": "typed", "origin": {"kind": "human"},
             "message": {"role": "user", "content": "First"}},
            {"type": "user", "uuid": "meta", "isMeta": True,
             "message": {"content": "<system-reminder>not a prompt</system-reminder>"}},
            {"type": "user", "uuid": "sub", "isSidechain": True,
             "message": {"content": "sub-agent task"}},
            {"type": "user", "uuid": "tool", "toolUseResult": {},
             "message": {"content": [{"type": "tool_result", "content": "x"}]}},
            {"type": "user", "uuid": "note", "promptSource": "system", "origin": {"kind": "task-notification"},
             "message": {"content": "<task-notification>not a prompt</task-notification>"}},
            {"type": "user", "uuid": "cmd",
             "message": {"content": "<command-message>scout</command-message>\n<command-name>/scout</command-name>"}},
            {"type": "user", "uuid": "bash",
             "message": {"content": "<bash-input>export A=1</bash-input>"}},
            {"type": "user", "uuid": "out",
             "message": {"content": "<local-command-stdout>ok</local-command-stdout>"}},
            {"type": "user", "uuid": "b",
             "message": {"content": [{"type": "text", "text": "Second"}, {"type": "image", "source": {}}]}},
            {"type": "assistant", "uuid": "r", "message": {"content": "reply"}},
        ])
        prompts = load_claude_prompts(self.events)
        self.assertEqual([prompt["id"] for prompt in prompts], ["a", "cmd", "bash", "b"])
        self.assertEqual([prompt["text"] for prompt in prompts], ["First", "/scout", "! export A=1", "Second"])
        self.assertEqual(prompts[0]["time"], 1795644000000)
        self.assertEqual(claude_title(self.events), "Backstage onboarding")


if __name__ == "__main__":
    unittest.main()
