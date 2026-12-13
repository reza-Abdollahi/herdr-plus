import importlib.util
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("extractor", Path(__file__).parents[2] / "extract_answer.py")
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


class ExtractorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="agent-diagrams-reader-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.home = patch.object(reader, "HOME", self.temp.name)
        self.home.start()
        self.addCleanup(self.home.stop)

    def write_events(self, name, events):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("".join(json.dumps(e) + "\n" for e in events))
        return str(path)

    def copilot(self, tail):
        self.write_events("events.jsonl", [
            {"type": "user.message", "data": {"content": "Explain the change"}},
            {"type": "assistant.message", "id": "a", "data": {"content": "The answer"}},
            *tail,
        ])
        messages, ok = reader.turns_copilot(self.temp.name)
        self.assertTrue(ok)
        return reader.latest_turn(messages)

    def test_copilot_finished_interrupted_and_tool_tail(self):
        self.assertTrue(self.copilot([{"type": "assistant.turn_end"}])["complete"])
        self.assertFalse(self.copilot([{"type": "abort"}])["complete"])
        self.assertFalse(self.copilot([{"type": "assistant.turn_start"}])["complete"])
        self.assertFalse(self.copilot([
            {"type": "assistant.message", "data": {"content": "", "toolRequests": [{"name": "read"}]}},
            {"type": "tool.execution_complete"},
        ])["complete"])

    def test_copilot_partial_record_is_not_a_completed_answer(self):
        self.copilot([{"type": "assistant.turn_end"}])
        with (self.root / "events.jsonl").open("a") as f:
            f.write('{"type":"assistant.message","data":')
        with self.assertRaisesRegex(ValueError, "incomplete"):
            reader.turns_copilot(self.temp.name)

    def test_claude_finished_tool_tail_and_truncation(self):
        for stop, complete in [("end_turn", True), ("tool_use", False), ("max_tokens", False), (None, False)]:
            with self.subTest(stop=stop):
                path = self.write_events("claude.jsonl", [
                    {"type": "user", "message": {"content": "Question"}},
                    {"type": "assistant", "message": {
                        "id": "a", "stop_reason": stop,
                        "content": [{"type": "text", "text": "Answer"}],
                    }},
                ])
                messages, ok = reader.turns_claude(path)
                self.assertTrue(ok)
                self.assertEqual(reader.latest_turn(messages)["complete"], complete)

    def test_claude_tool_results_do_not_start_a_new_user_turn(self):
        path = self.write_events("claude.jsonl", [
            {"type": "user", "message": {"content": "Question"}},
            {"type": "assistant", "message": {"id": "tool", "stop_reason": "tool_use", "content": [
                {"type": "tool_use", "name": "Read"}]}},
            {"type": "user", "message": {"content": [{"type": "tool_result", "content": "file text"}]}},
            {"type": "assistant", "message": {"id": "a", "stop_reason": "end_turn", "content": [
                {"type": "text", "text": "Final answer"}]}},
        ])
        messages, _ = reader.turns_claude(path)
        result = reader.latest_turn(messages)
        self.assertEqual(result["prompt"], "Question")
        self.assertEqual(result["final"], "Final answer")
        self.assertEqual(result["tools"], {"Read": 1})
        self.assertTrue(result["complete"])

    def test_unrelated_partial_claude_session_does_not_break_index_or_exact_match(self):
        project = ".claude/projects/project"
        self.write_events(f"{project}/good.jsonl", [
            {"type": "user", "cwd": "/repo", "message": {"content": "Question"}},
            {"type": "assistant", "message": {"id": "a", "stop_reason": "end_turn", "content": [
                {"type": "text", "text": "Good answer"}]}},
        ])
        broken = Path(self.write_events(f"{project}/writing.jsonl", [
            {"type": "user", "cwd": "/other", "message": {"content": "New question"}},
        ]))
        with broken.open("a") as f:
            f.write('{"type":"assistant"')
        with patch.object(reader, "exact_from_pids", return_value="good"):
            result = reader.run({"provider": "claude", "pid": 123})
        self.assertTrue(result["ok"])
        self.assertTrue(result["complete"])
        self.assertEqual(result["session"]["id"], "good")
        self.assertEqual(result["answer"], "Good answer")
        with self.assertRaisesRegex(ValueError, "incomplete"):
            reader.turns_claude(str(broken))

    def opencode(self, finish, inline=True, tail=False):
        db = self.root / "opencode.db"
        if db.exists():
            db.unlink()
        with closing(sqlite3.connect(db)) as conn:
            conn.execute("CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, data TEXT, seq INT)")
            conn.execute("CREATE TABLE session_part (message_id TEXT, session_id TEXT, type TEXT, data TEXT, ordinal INT)")
            conn.execute("INSERT INTO session_message VALUES ('u','s','user',?,1)", (json.dumps({"text": "Question"}),))
            content = [{"type": "text", "text": "Answer"}] if inline else []
            conn.execute("INSERT INTO session_message VALUES ('a','s','assistant',?,2)",
                         (json.dumps({"content": content, "finish": finish, "time": {"completed": 12}}),))
            # Some stores contain both forms. They must not be joined twice.
            conn.execute("INSERT INTO session_part VALUES ('a','s','text',?,1)", (json.dumps({"text": "Answer"}),))
            if tail:
                conn.execute("INSERT INTO session_message VALUES ('b','s','assistant',?,3)",
                             (json.dumps({"finish": "tool-calls", "content": []}),))
            conn.commit()
        with patch.object(reader, "opencode_db", return_value=str(db)):
            messages, ok = reader.turns_opencode("s")
        self.assertTrue(ok)
        return reader.latest_turn(messages)

    def test_opencode_inline_parts_and_tool_tail(self):
        for inline in (True, False):
            with self.subTest(inline=inline):
                result = self.opencode("stop", inline)
                self.assertTrue(result["complete"])
                self.assertEqual(result["answer"], "Answer")
        self.assertFalse(self.opencode("stop", tail=True)["complete"])
        for finish in ("length", "error", "content-filter", None):
            self.assertFalse(self.opencode(finish)["complete"])

    def test_opencode_in_place_tool_completion_exposes_check_evidence(self):
        self.opencode("tool-calls", inline=False)
        db = self.root / "opencode.db"
        state = {"status": "running", "input": {"command": "node --test reconnect.test.js"}}
        with closing(sqlite3.connect(db)) as conn, patch.object(reader, "opencode_db", return_value=str(db)):
            tool = {"tool": "bash", "state": state}
            conn.execute("INSERT INTO session_part VALUES ('a','s','tool',?,2)", (json.dumps(tool),))
            conn.commit()
            first = reader.live_activity(reader.turns_opencode("s", live=True)[0], {})
            self.assertNotIn("reconnect.test.js", first["delta"])
            state.update(status="completed", output="TAP version 13\nnot ok 1 expected one callback",
                         metadata={"exit": 1})
            conn.execute("UPDATE session_part SET data = ? WHERE type = 'tool'", (json.dumps(tool),))
            conn.commit()
            result = reader.live_activity(reader.turns_opencode("s", live=True)[0], {"cursor": first["cursor"], "initialized": True})
        self.assertFalse(result["gap"])
        self.assertNotIn("Question", result["delta"])
        self.assertIn("node --test reconnect.test.js (exit 1)", result["delta"])
        self.assertIn("not ok 1 expected one callback", result["delta"])

    def test_opencode_corrupt_tail_cannot_reuse_previous_completed_answer(self):
        self.opencode("stop")
        db = self.root / "opencode.db"
        with closing(sqlite3.connect(db)) as conn:
            conn.execute("INSERT INTO session_message VALUES ('b','s','assistant','{',3)")
            conn.commit()
        with patch.object(reader, "opencode_db", return_value=str(db)):
            with self.assertRaisesRegex(ValueError, "invalid message"):
                reader.turns_opencode("s")

    def test_blank_opencode_terminal_does_not_read_an_unrelated_completed_answer(self):
        self.opencode("stop")
        db = self.root / "opencode.db"
        with closing(sqlite3.connect(db)) as conn:
            conn.execute("CREATE TABLE session_v2 (id TEXT, title TEXT, directory TEXT, time_created INTEGER, "
                         "time_updated INTEGER, time_archived INTEGER, parent_id TEXT)")
            conn.execute("INSERT INTO session_v2 VALUES ('s','OpenCode automation setup','/repo',1000,220000,NULL,NULL)")
            conn.commit()
        req = {"provider": "opencode", "titles": ["OpenCode"], "cwd": "/repo", "createdMs": 220500}
        with patch.object(reader, "opencode_db", return_value=str(db)):
            result = reader.run(req)
            choices = reader.run({**req, "list": True})
            resumed = reader.run({**req, "argvSessionId": "s"})
            titled = reader.run({**req, "titles": ["OC | OpenCode automation setup"]})
            partial_title = reader.run({**req, "titles": ["OC | OpenCode automation"]})
            truncated_app_name = reader.run({**req, "titles": ["OC | OpenCode…"]})
        self.assertFalse(result["ok"], "An idle welcome screen must not read an earlier chat's completed answer")
        self.assertEqual(result["reason"], "unverified-session")
        self.assertNotIn("answer", result)
        self.assertEqual(choices["candidates"][0]["id"], "s")
        self.assertNotIn("answer", choices)
        self.assertEqual((resumed["match"], resumed["answer"]), ("argv", "Answer"))
        self.assertEqual((titled["match"], titled["answer"]), ("title", "Answer"))
        self.assertEqual(partial_title["reason"], "unverified-session")
        self.assertEqual(truncated_app_name["reason"], "unverified-session")

    def test_duplicate_session_titles_require_explicit_selection(self):
        req = {"provider": "opencode", "titles": ["OC | Same session name"], "cwd": "/repo"}
        sessions = [{"id": "one", "title": "Same session name", "cwd": "/repo", "updated": 2},
                    {"id": "two", "title": "Same session name", "cwd": "/elsewhere", "updated": 1}]
        with patch.object(reader, "list_sessions", return_value=sessions), \
                patch.object(reader, "turns_opencode") as read:
            result = reader.run(req)
        read.assert_not_called()
        self.assertEqual(result["reason"], "unverified-session")
        self.assertEqual([s["id"] for s in result["candidates"]], ["one", "two"])

    def test_explicitly_truncated_terminal_title_identifies_the_open_session(self):
        req = {"provider": "opencode", "titles": ["OC | Diagram pane button and zoom function…"]}
        sessions = [{"id": "current", "title": "Diagram pane button and zoom functionalities", "updated": 1}]
        with patch.object(reader, "list_sessions", return_value=sessions), \
                patch.object(reader, "turns_opencode", return_value=([], True)) as read:
            result = reader.run(req)
        self.assertTrue(result["ok"], "A unique session title abbreviated by the TUI must still identify the current chat")
        read.assert_called_once_with("current", False)

        sessions.append({"id": "other", "title": "Diagram pane button and zoom function notes", "updated": 2})
        with patch.object(reader, "list_sessions", return_value=sessions), \
                patch.object(reader, "turns_opencode") as read:
            result = reader.run(req)
        read.assert_not_called()
        self.assertEqual(result["reason"], "unverified-session")

    def test_latest_user_turn_is_the_subject_and_older_messages_are_context(self):
        result = reader.latest_turn([
            {"role": "user", "text": "Old question", "id": "u1"},
            {"role": "assistant", "text": "Old answer", "id": "a1", "done": True},
            {"role": "user", "text": "New question", "id": "u2"},
            {"role": "assistant", "text": "New answer", "id": "a2", "done": True},
        ])
        self.assertEqual(result["answer"], "New answer")
        self.assertEqual(result["answerId"], "a2")
        self.assertEqual(result["context"][-1]["text"], "Old answer")

    def test_selecting_an_earlier_answer_only_exposes_that_turn_and_its_past(self):
        msgs = [
            {"role": "user", "text": "Background", "id": "u1"},
            {"role": "assistant", "text": "Background answer", "id": "a1", "done": True},
            {"role": "user", "text": "Select this prompt", "id": "u2"},
            {"role": "assistant", "text": "Progress", "id": "p2", "tools": ["Read"]},
            {"role": "assistant", "text": "Selected final", "id": "a2", "done": True},
            {"role": "user", "text": "Later question", "id": "u3"},
            {"role": "assistant", "text": "Later incomplete reply", "id": "a3", "done": False, "tools": ["Shell"]},
        ]
        req = {"provider": "opencode", "sessionId": "s", "selection": {"sessionId": "s", "id": "a2"}}
        with patch.object(reader, "list_sessions", return_value=[{"id": "s", "title": "Fixture"}]), \
                patch.object(reader, "turns_opencode", return_value=(msgs, True)):
            chosen = reader.run(req)
            latest = reader.run({**req, "selection": None})
            incomplete = reader.run({**req, "selection": {"sessionId": "s", "id": "a3"}})
            wrong_session = reader.run({**req, "selection": {"sessionId": "other", "id": "a2"}, "requireSelection": True})
        self.assertEqual([x["id"] for x in chosen["answers"]], ["a2", "a1"])
        self.assertEqual(chosen["answer"], "Progress\n\nSelected final")
        self.assertEqual(chosen["final"], "Selected final")
        self.assertEqual(chosen["prompt"], "Select this prompt")
        self.assertEqual(chosen["context"][-1]["text"], "Background answer")
        self.assertEqual(chosen["tools"], {"Read": 1})
        self.assertTrue(chosen["complete"])
        self.assertFalse(latest["complete"])
        self.assertEqual(latest["answerId"], "a3")
        for result in (incomplete, wrong_session):
            self.assertEqual(result["reason"], "answer-unavailable")
            self.assertNotIn("answer", result)

    def test_whole_session_source_includes_every_message_and_keeps_latest_as_default(self):
        msgs = [
            {"role": "user", "text": "First question", "id": "u1"},
            {"role": "assistant", "text": "First answer", "id": "a1", "done": True, "tools": ["Read"]},
            {"role": "user", "text": "Follow-up", "id": "u2"},
            {"role": "assistant", "text": "Latest partial reply", "id": "a2", "done": False, "tools": ["Shell"]},
        ]
        selection = {"scope": "session", "sessionId": "s"}
        req = {"provider": "opencode", "sessionId": "s", "selection": selection, "requireSelection": True}
        with patch.object(reader, "list_sessions", return_value=[{"id": "s", "title": "Fixture"}]), \
                patch.object(reader, "turns_opencode", return_value=(msgs, True)):
            whole = reader.run(req)
            live = reader.run({"provider": "opencode", "sessionId": "s", "scope": "live"})
            latest = reader.run({"provider": "opencode", "sessionId": "s"})
            unavailable = reader.run({**req, "selection": {"scope": "session", "sessionId": "other"}})

        self.assertTrue(whole["ok"])
        self.assertEqual(whole["scope"], "session")
        self.assertEqual(whole["selection"], selection)
        self.assertEqual(whole["answer"], "USER:\nFirst question\n\nASSISTANT:\nFirst answer\n\nUSER:\nFollow-up\n\nASSISTANT:\nLatest partial reply")
        self.assertNotIn("answer", live)
        self.assertIn("First answer", live["activity"]["delta"])
        self.assertNotIn("TOOL:", live["activity"]["delta"])
        self.assertEqual(whole["tools"], {"Read": 1, "Shell": 1})
        self.assertFalse(whole["complete"], "the selected session source remains usable while its latest turn is incomplete")
        self.assertTrue(whole["answerId"].startswith("session:"))
        changed_earlier = reader.summarize_session([{**msgs[0], "text": "Edited first question"}, *msgs[1:]])
        self.assertNotEqual(whole["answerId"], changed_earlier["answerId"], "an earlier-turn edit changes the session fingerprint")
        self.assertEqual(latest["scope"], "answer")
        self.assertEqual(latest["answer"], "Latest partial reply", "latest response remains the default")
        self.assertEqual(unavailable["reason"], "answer-unavailable")
        self.assertNotIn("answer", unavailable)

    def test_copilot_keeps_completed_older_turns_but_omits_interrupted_turns(self):
        self.write_events("events.jsonl", [
            {"type": "user.message", "data": {"content": "First question"}},
            {"type": "assistant.message", "id": "first", "data": {"content": "First reply"}},
            {"type": "assistant.turn_end"},
            {"type": "user.message", "data": {"content": "Interrupted question"}},
            {"type": "assistant.message", "id": "interrupted", "data": {"content": "Partial reply"}},
            {"type": "abort"},
            {"type": "user.message", "data": {"content": "Last question"}},
            {"type": "assistant.message", "id": "last", "data": {"content": "Last reply"}},
            {"type": "assistant.turn_end"},
        ])
        msgs, ok = reader.turns_copilot(self.temp.name)
        self.assertTrue(ok)
        answers = reader.completed_answers(msgs, reader.turn_spans(msgs))
        self.assertEqual([x["id"] for x in answers], ["last", "first"])

    def test_resolution_live_pid_wins_and_argv_identifies_a_resumed_session(self):
        self.assertIsNone(reader.exact_from_pids("claude", [123]))
        sessions = [
            {"id": "old", "title": "Old", "cwd": "/repo", "updated": 10},
            {"id": "new", "title": "New", "cwd": "/repo", "updated": 20},
        ]
        with patch.object(reader, "list_sessions", return_value=sessions), \
                patch.object(reader, "descendants", return_value=[123]), \
                patch.object(reader, "exact_from_pids", return_value="new"):
            session, match, _ = reader.resolve({"provider": "copilot", "pid": 123, "sessionId": "old"})
            self.assertEqual((session["id"], match), ("new", "exact"))
        with patch.object(reader, "list_sessions", return_value=sessions), \
                patch.object(reader, "exact_from_pids", return_value=None):
            session, match, candidates = reader.resolve({"provider": "opencode", "argvSessionId": "old"})
            self.assertEqual((session["id"], match), ("old", "argv"))
            self.assertEqual(candidates[0]["id"], "old")
            _, match, _ = reader.resolve({"provider": "opencode", "sessionId": "old"})
            self.assertEqual(match, "exact")  # explicitly confirmed choice
            _, match, _ = reader.resolve({"provider": "opencode", "sessionId": "missing", "cwd": "/repo"})
            self.assertEqual(match, "guess")

    def test_large_bootstrap_and_large_updates_advance_in_bounded_chunks(self):
        messages = [{"role": "user", "id": "start", "text": "🚀" * 120000 + "BOOTSTRAP END"}]
        first = reader.live_activity(messages, {})
        self.assertLessEqual(len(first["delta"].encode("utf-16-le")) // 2, 160000)
        self.assertNotIn("BOOTSTRAP END", first["delta"])
        messages.append({"role": "assistant", "id": "second", "done": True, "text": "x" * 56000 + "UPDATE END"})
        cursor = first["cursor"]
        rest = []
        for _ in range(8):
            result = reader.live_activity(messages, {"cursor": cursor, "initialized": True})
            if not result["delta"]:
                break
            self.assertLessEqual(len(result["delta"].encode("utf-16-le")) // 2, 40000)
            self.assertNotEqual(cursor, result["cursor"])
            self.assertLess(len(json.dumps(result["cursor"])), 2000)
            cursor = result["cursor"]
            rest.append(result["delta"])
        self.assertFalse(result["delta"])
        self.assertEqual(sum(fragment.count("🚀") for fragment in [first["delta"], *rest]), 120000)
        self.assertEqual("".join(rest).count("UPDATE END"), 1)

    def test_revisions_and_compaction_do_not_replay_the_transcript(self):
        earlier = {"role": "assistant", "id": "earlier", "text": "Running checks", "at": 1,
                   "activity": [reader.tool_activity("shell", {"status": "running", "input": {"command": "npm test"}})]}
        old = {"role": "assistant", "id": "old", "text": "Previously seen", "done": True, "at": 2}
        cursor = reader.live_activity([earlier, old], {})["cursor"]
        revised = {**earlier, "activity": [reader.tool_activity("shell", {"status": "error", "output": "tests failed"})]}
        activity = reader.live_activity([revised, old], {"cursor": cursor, "initialized": True})
        self.assertIn("tests failed", activity["delta"])
        self.assertNotIn("Previously seen", activity["delta"])
        self.assertFalse(reader.live_activity([revised, old], {"cursor": activity["cursor"], "initialized": True})["delta"])
        compacted = [{"role": "assistant", "id": "summary", "text": "Compaction text", "at": 2},
                     {"role": "assistant", "id": "new", "text": "A new blocker", "done": True, "at": 3}]
        activity = reader.live_activity(compacted, {"cursor": cursor, "initialized": True})
        self.assertTrue(activity["gap"])
        self.assertEqual(activity["delta"], "ASSISTANT:\nA new blocker")

    def test_legacy_prefix_migrates_without_sending_old_text_again(self):
        original = [{"role": "user", "id": "a", "text": "🚀 Original prompt"},
                    {"role": "assistant", "id": "b", "text": "Old state"}]
        legacy = reader.summarize_session(original)["answer"]
        marker = {"length": len(legacy), "hash": reader.legacy_hash(legacy)}
        messages = [original[0], {**original[1], "text": "Old state plus new finding", "done": True}]
        resumed = reader.live_activity(messages, {"legacy": marker, "initialized": True})
        self.assertIn("plus new finding", resumed["delta"])
        self.assertNotIn("Original prompt", resumed["delta"])
        self.assertFalse(resumed["gap"])

    def test_copilot_tool_results_are_settled_before_the_final_answer(self):
        self.write_events("events.jsonl", [
            {"type": "user.message", "id": "user", "data": {"content": "Run tests"}},
            {"type": "tool.execution_start", "data": {"toolCallId": "call", "toolName": "shell",
                                                       "arguments": {"command": "npm test -- auth"}}},
            {"type": "tool.execution_complete", "id": "result", "data": {"toolCallId": "call", "success": False,
                                                                            "result": {"content": "Suite failed"}}},
            {"type": "assistant.message", "id": "answer", "data": {"content": "Streaming tail"}},
        ])
        messages, ok = reader.turns_copilot(self.temp.name, live=True)
        self.assertTrue(ok)
        activity = reader.live_activity(messages, {"initialized": True})
        self.assertTrue(activity["settled"])
        self.assertIn("Check evidence: npm test -- auth (tool status: error)\nSuite failed", activity["delta"])
        self.assertNotIn("Streaming tail", activity["delta"])
        tail = reader.live_activity(messages, {"initialized": True, "cursor": activity["cursor"]})
        self.assertFalse(tail["settled"])
        self.assertIn("Streaming tail", tail["delta"])

    def test_claude_noise_only_delta_is_empty_but_check_keeps_command_and_result_tail(self):
        def tool_pair(call_id, name, arguments, output):
            return [{"type": "assistant", "message": {"id": f"request-{call_id}", "stop_reason": "tool_use",
                     "content": [{"type": "tool_use", "id": call_id, "name": name, "input": arguments}]}},
                    {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": call_id,
                                                             "content": output}]}}]

        goal = [{"type": "user", "uuid": "goal", "message": {"content": "Fix reconnect callbacks"}}]
        noise = [*tool_pair("read", "Read", {"file_path": "session.js"}, "not interesting"),
                 *tool_pair("grep", "Bash", {"command": "grep test session.js"}, "search hit")]
        path = self.write_events("cl.jsonl", goal)
        first = reader.live_activity(reader.turns_claude(path, live=True)[0], {})
        self.write_events("cl.jsonl", [*goal, *noise])
        quiet = reader.live_activity(reader.turns_claude(path, live=True)[0], {"cursor": first["cursor"], "initialized": True})
        self.assertEqual(quiet["delta"], "")
        self.assertNotEqual(quiet["cursor"], first["cursor"])
        check = tool_pair("suite", "Bash", {"command": "node --test reconnect.test.js"},
                          "Running TAP suite\n" + "long debug trace\n" * 100 + "# pass 17\n# fail 0")
        self.write_events("cl.jsonl", [*goal, *noise, *check])
        result = reader.live_activity(reader.turns_claude(path, live=True)[0], {"cursor": quiet["cursor"], "initialized": True})
        self.assertIn("node --test reconnect.test.js", result["delta"])
        self.assertIn("# pass 17\n# fail 0", result["delta"])
        self.assertNotIn("search hit", result["delta"])

    def test_previous_tool_evidence_cursor_migrates_without_replay(self):
        goal = {"role": "user", "id": "goal", "text": "Fix reconnect", "at": 1}
        noise = {"role": "tool", "id": "read", "at": 2,
                 "activity": [reader.tool_activity("read", {"status": "completed", "output": "Source text"})]}
        records = reader.live_records([goal, noise])
        old = {"anchors": [[r["id"], len(r["legacy"]), reader.live_digest(r["legacy"])] for r in records], "at": 2}
        check = {"role": "tool", "id": "test", "at": 3,
                 "activity": [reader.tool_activity("bash", {"status": "completed", "input": {"command": "npm test"},
                                                           "metadata": {"exitCode": 1}, "output": "17 passed, 1 failed"})]}
        result = reader.live_activity([goal, noise, check], {"cursor": old, "initialized": True})
        self.assertFalse(result["gap"])
        self.assertNotIn("Source text", result["delta"])
        self.assertNotIn("Fix reconnect", result["delta"])
        self.assertIn("npm test (exit 1)", result["delta"])
        self.assertEqual(result["cursor"]["format"], 2)

    def test_live_process_emits_bounded_tool_labels_keeps_running_quiet_and_marks_unverified_checks_inconclusive(self):
        def tool_pair(call_id, name, arguments, output, is_error=False):
            return [
                {"type": "assistant", "message": {"id": f"req-{call_id}", "stop_reason": "tool_use",
                 "content": [{"type": "tool_use", "id": call_id, "name": name, "input": arguments}]}},
                {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": call_id,
                                                         "is_error": is_error, "content": output}]}},
            ]

        goal = [{"type": "user", "uuid": "u1", "message": {"content": "Fix failure handling and run tests"}}]
        path = self.write_events("cl-process.jsonl", [
            *goal,
            *tool_pair("read1", "Read", {"file_path": "src/auth.js"}, "SECRET_FILE_BODY_LINE_1\nSECRET_FILE_BODY_LINE_2"),
            *tool_pair("grep1", "Grep", {"pattern": "failure", "path": "src/auth.js"}, "src/auth.js:14: // handle failure"),
            *tool_pair("bash1", "Bash", {"command": "git status --short"}, "M src/auth.js\nRAW_STATUS_TAIL"),
            *tool_pair("check_inconclusive", "Bash", {"command": "npm test -- auth"}, "will run tests soon"),
            {"type": "assistant", "message": {"id": "pending-read", "stop_reason": "tool_use",
             "content": [{"type": "tool_use", "id": "running1", "name": "Read", "input": {"file_path": "src/pending.js"}}]}},
            {"type": "assistant", "message": {"id": "a1", "stop_reason": "end_turn",
             "content": [{"type": "text", "text": "I inspected auth.js and will run tests next."}]}},
        ])
        with patch.object(reader, "list_sessions", return_value=[{"id": "cl-process", "title": "Auth", "path": path}]):
            concise = reader.run({"provider": "claude", "sessionId": "cl-process", "scope": "live"})
            detailed = reader.run({"provider": "claude", "sessionId": "cl-process", "scope": "live-process"})

        concise_delta = concise["activity"]["delta"]
        detailed_delta = detailed["activity"]["delta"]
        self.assertNotIn("src/auth.js", concise_delta)
        self.assertNotIn("git status", concise_delta)
        self.assertIn("Read: src/auth.js (completed)", detailed_delta)
        self.assertIn("Grep: failure in src/auth.js (completed)", detailed_delta)
        self.assertIn("Bash: git status --short (completed)", detailed_delta)
        self.assertNotIn("SECRET_FILE_BODY", detailed_delta)
        self.assertNotIn("RAW_STATUS_TAIL", detailed_delta)
        self.assertNotIn("src/pending.js", detailed_delta)
        self.assertIn("outcome inconclusive; no exit code or check result", detailed_delta)
        self.assertNotIn("tool status: completed", detailed_delta)
        self.assertNotEqual(concise["activity"]["cursor"], detailed["activity"]["cursor"])

        # OpenCode running check stays quiet until completed, then exposes exit code without replaying concise state.
        self.opencode("tool-calls", inline=False)
        db = self.root / "opencode.db"
        state = {"status": "running", "input": {"command": "node --test auth.test.js"}}
        with closing(sqlite3.connect(db)) as conn, patch.object(reader, "opencode_db", return_value=str(db)):
            tool = {"tool": "bash", "state": state}
            conn.execute("INSERT INTO session_part VALUES ('a','s','tool',?,2)", (json.dumps(tool),))
            conn.commit()
            oc_first = reader.live_activity(reader.turns_opencode("s", live=True, detail="process")[0], {})
            self.assertNotIn("auth.test.js", oc_first["delta"])
            state.update(status="completed", output="# pass 17\n# fail 0", metadata={"exit": 0})
            conn.execute("UPDATE session_part SET data = ? WHERE type = 'tool'", (json.dumps(tool),))
            conn.commit()
            oc_next = reader.live_activity(reader.turns_opencode("s", live=True, detail="process")[0],
                                           {"cursor": oc_first["cursor"], "initialized": True})
        self.assertIn("Check evidence: node --test auth.test.js (exit 0)", oc_next["delta"])
        self.assertIn("# pass 17\n# fail 0", oc_next["delta"])

        # OpenCode routine command with exit 0 stays non-check; errored check without exit/result is inconclusive.
        aborted = reader.tool_activity("bash", {
            "status": "error", "input": {"command": "npm test -- auth"}, "output": "Command aborted",
        }, detail="process")
        self.assertIn("Check evidence: npm test -- auth (outcome inconclusive; no exit code or check result)", aborted["evidence"])
        self.assertNotIn("tool status: error", aborted["evidence"])
        routine_exit0 = reader.tool_activity("bash", {
            "status": "completed", "input": {"command": "git status --short"}, "metadata": {"exit": 0}, "output": "M main.js",
        }, detail="process")
        self.assertEqual(routine_exit0["evidence"], "bash: git status --short (exit 0)")
        errored_with_result = reader.tool_activity("bash", {
            "status": "error", "input": {"command": "npm test -- auth"}, "output": "Suite failed",
        }, detail="process")
        self.assertIn("Check evidence: npm test -- auth (outcome reported; no exit code)\nSuite failed", errored_with_result["evidence"])


if __name__ == "__main__":
    unittest.main()
