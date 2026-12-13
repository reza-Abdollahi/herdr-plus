import json
import os
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "mods" / "herdr-plus-sessions"))
import workspace_snapshot as ws


def leaf(pane, terminal=None, mod=None):
    content = {"terminal": terminal} if terminal else {"mod": mod, "props": {"file": "/tmp/a.md"}}
    return {"id": pane, "type": "block", "content": content}


def document():
    return {"spaces": [{"id": "sp1", "name": "Work", "folder": "/tmp",
                        "tabs": [{"id": "tb1", "name": "Task", "root": {
                            "id": "root", "type": "row", "children": [
                                {"id": "split", "type": "column", "size": {"weight": 2},
                                 "children": [leaf("p1", "t1"), leaf("p2", mod="herdr-plus-files")]},
                                leaf("p3", "t3"),
                            ]}}]}]}


def shell(terminal):
    return {"address": terminal, "state": "live", "pid": 10, "status": None,
            "foreground": {"pid": 10, "name": "zsh", "argv": ["/bin/zsh", "-l"]}}


class SnapshotTests(unittest.TestCase):
    def test_previous_survives_reload_and_rotates_after_restart(self):
        first = {"at": 100, "documents": {}, "terminals": {}}
        second = {**first, "at": 200}
        store = ws.update_store({}, first, "app1")
        ws.update_store(store, second, "app1")
        self.assertNotIn("previous", store)
        ws.update_store(store, {**first, "at": 300}, "app2")
        self.assertEqual(store["previous"], second)
        ws.update_store(store, {**first, "at": 400}, "app2")
        self.assertEqual(store["previous"], second)
        ws.update_store(store, {**first, "at": 500}, "app2", closing=True)
        self.assertEqual(store["previous"]["at"], 500)
        ws.update_store(store, {**first, "at": 450}, "app2")
        self.assertEqual(store["current"]["at"], 500)

    def test_snapshot_is_atomic_private_and_preserves_unicode(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "snapshot.json"
            ws.save_atomic(path, {"title": "日本語"})
            self.assertEqual(json.loads(path.read_text()), {"title": "日本語"})
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(len(list(Path(root).iterdir())), 1)

    def test_restore_missing_workspace_keeps_exact_split_and_mod_props(self):
        saved = document()
        self.assertEqual(ws.merge_documents(None, saved), saved)
        self.assertEqual(ws.merge_documents(saved, saved), saved)

    def test_merge_keeps_new_work_and_does_not_duplicate_moved_panes(self):
        saved = document()
        current = document()
        tab = current["spaces"][0]["tabs"][0]
        tab["name"] = "New task name"
        tab["root"]["children"] = [leaf("p1", "t1"), leaf("new", "new-terminal")]
        merged = ws.merge_documents(current, saved)
        self.assertEqual(merged["spaces"][0]["tabs"][0]["name"], "New task name")
        nodes = list(ws.leaves(merged["spaces"][0]["tabs"][0]["root"]))
        self.assertEqual({n["id"] for n in nodes}, {"p1", "p2", "p3", "new"})
        self.assertEqual(len(nodes), 4)
        self.assertEqual(ws.merge_documents(merged, saved), merged)

    def test_resume_only_accepts_safe_ids_and_an_unused_supported_shell(self):
        saved = {"provider": "copilot", "session_id": "session-123"}
        self.assertEqual(ws.shell_command(shell("t1"), saved), "copilot --resume=session-123")
        for live in [
            {**shell("t1"), "status": {"state": "blocked"}},
            {**shell("t1"), "foreground": {"name": "copilot", "pid": 20}},
            {**shell("t1"), "foreground": {"name": "pwsh", "pid": 10}},
        ]:
            with self.assertRaises(RuntimeError):
                ws.shell_command(live, saved)
        with self.assertRaises(RuntimeError):
            ws.shell_command(shell("t1"), {**saved, "session_id": "x; rm file"})
        with self.assertRaises(RuntimeError):
            ws.shell_command(shell("t1"), {**saved, "session_id": None})

    def test_agent_started_during_restore_never_receives_a_shell_command(self):
        running = {**shell("t1"), "foreground": {"pid": 20, "name": "copilot"}}
        with patch.object(ws, "rpc", return_value=running) as call:
            with self.assertRaises(RuntimeError):
                ws.resume_agent("t1", "copilot --resume=session-123", {
                    "provider": "copilot", "session_id": "session-123",
                })
        self.assertEqual([c.args[0] for c in call.call_args_list], ["terminal.get"])

    def test_merge_wraps_a_single_pane_without_losing_its_current_content(self):
        current = leaf("p1", "current")
        saved = {"id": "root", "type": "row", "children": [leaf("p1", "t1"), leaf("p2", "t2")]}
        merged = ws.merge_tree(current, saved)
        nodes = list(ws.leaves(merged))
        self.assertEqual([n["id"] for n in nodes], ["p1", "p2"])
        self.assertEqual(nodes[0]["content"]["terminal"], "current")

    def snapshot(self):
        return {"documents": {"": document()}, "terminals": {
            "t1": {"provider": "copilot", "session_id": "session-123", "cwd": "/tmp"},
            "t3": {"provider": None, "cwd": "/tmp"},
        }, "view": {"space": "sp1", "tab": "tb1", "pane": "p1"}}

    def test_restore_resumes_recovered_shell_without_replacing_layout(self):
        calls = []

        def rpc(method, **params):
            calls.append((method, params))
            if method == "doc.get":
                return {"version": 1, "value": document()}
            if method == "terminal.get":
                return shell(params["terminal"])
            if method == "terminal.send":
                return {"turn": 1}
            self.fail(method)

        with patch.object(ws, "rpc", side_effect=rpc), patch.object(ws, "resume_agent", side_effect=lambda t, c, s: rpc("terminal.send", terminal=t, text=c)):
            result = ws.restore(self.snapshot(), {})
        self.assertEqual(result["resumed"], 1)
        self.assertEqual(result["errors"], [])
        self.assertEqual([m for m, _ in calls].count("terminal.send"), 1)
        self.assertNotIn("doc.set", [m for m, _ in calls])

    def test_already_open_conversation_is_not_started_again(self):
        live = {**shell("t1"), "foreground": {"pid": 20, "name": "copilot"}}
        term = {"address": "t1", "program": {"key": "copilot"}}

        def rpc(method, **params):
            if method == "doc.get":
                return {"version": 1, "value": document()}
            if method == "terminal.get":
                return live if params["terminal"] == "t1" else shell("t3")
            self.fail(method)

        with patch.object(ws, "rpc", side_effect=rpc), patch.object(ws, "resolve_machine", return_value={"t1": "session-123"}):
            result = ws.restore(self.snapshot(), {"terminals": [term]})
        self.assertEqual(result["resumed"], 0)
        self.assertEqual(result["errors"], [])

    def test_new_agent_keeps_its_pane_and_missing_agent_gets_an_extra_pane(self):
        calls = []

        def rpc(method, **params):
            calls.append((method, params))
            if method == "doc.get":
                return {"version": 5, "value": document()}
            if method == "terminal.get":
                if params["terminal"] == "t1":
                    return {**shell("t1"), "foreground": {"pid": 20, "name": "copilot"}}
                return shell(params["terminal"])
            if method == "terminal.run":
                return {"address": "t9"}
            return {}

        with patch.object(ws, "rpc", side_effect=rpc), patch.object(ws, "resume_agent", side_effect=lambda t, c, s: rpc("terminal.send", terminal=t, text=c)):
            result = ws.restore(self.snapshot(), {})
        self.assertEqual(result["resumed"], 1)
        updated = next(p["value"] for m, p in calls if m == "doc.set")
        nodes = list(ws.leaves(updated["spaces"][0]["tabs"][0]["root"]))
        self.assertEqual(next(n for n in nodes if n["id"] == "p1")["content"]["terminal"], "t1")
        self.assertEqual(next(n for n in nodes if n["id"] == "p1-restored")["content"]["terminal"], "t9")
        self.assertEqual(next(p["terminal"] for m, p in calls if m == "terminal.send"), "t9")
        self.assertNotIn("terminal.kill", [m for m, _ in calls])

    def test_layout_conflict_does_not_publish_or_leave_spawned_terminals(self):
        calls = []

        def rpc(method, **params):
            calls.append((method, params))
            if method == "doc.get":
                return {"version": 5, "value": None}
            if method == "terminal.get":
                if params["terminal"] in {"t1", "t3"}:
                    raise RuntimeError("not_found")
                return shell(params["terminal"])
            if method == "terminal.run":
                return {"address": "t9" if len([m for m, _ in calls if m == method]) == 1 else "t10"}
            if method == "doc.set":
                raise RuntimeError("conflict")
            return {}

        with patch.object(ws, "rpc", side_effect=rpc):
            result = ws.restore(self.snapshot(), {})
        self.assertIn("conflict", result["errors"][0])
        self.assertEqual([p["terminal"] for m, p in calls if m == "terminal.kill"], ["t9", "t10"])
        self.assertNotIn("terminal.send", [m for m, _ in calls])

    def test_unresolved_agent_does_not_stop_other_restores(self):
        snapshot = self.snapshot()
        snapshot["terminals"]["t1"]["session_id"] = None
        with patch.object(ws, "rpc", side_effect=lambda method, **p: (
            {"version": 1, "value": document()} if method == "doc.get" else shell(p["terminal"])
        )):
            result = ws.restore(snapshot, {})
        self.assertEqual(result["resumed"], 0)
        self.assertIn("conversation ID", result["errors"][0])

    def test_antigravity_provider_and_resume_arguments(self):
        self.assertEqual(ws.provider({"program": {"key": "agy"}}), "antigravity")
        self.assertEqual(ws.provider({"program": {"key": "antigravity"}}), "antigravity")
        self.assertEqual(ws.provider({"status": {"app": "antigravity"}}), "antigravity")

        for flag in ("--resume", "-r", "--conversation"):
            self.assertEqual(ws.session_arg(["agy", flag, "agy-session-123"], "antigravity"), "agy-session-123")
            self.assertEqual(ws.session_arg(["agy", flag + "=agy-session-123"], "antigravity"), "agy-session-123")

        saved = {"provider": "antigravity", "session_id": "agy-session-123"}
        self.assertEqual(ws.shell_command(shell("t1"), saved), "agy --resume agy-session-123")

    def test_resolve_local_maps_antigravity_session_from_resume_argv(self):
        term = {
            "address": "t-agy",
            "provider": "antigravity",
            "cwd": "/tmp/agy-project",
            "argv": ["agy", "--resume", "agy-resolve-123"],
            "foreground": {},
            "records": {},
            "titles": [],
        }
        with tempfile.TemporaryDirectory() as root, \
             patch.object(ws.Path, "home", return_value=Path(root)), \
             patch.object(ws.fetch_sessions, "collect_antigravity", return_value=None) as collect, \
             patch.object(ws.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "1 0 00:01\n", "")):
            self.assertEqual(ws.resolve_local([term]), {"t-agy": "agy-resolve-123"})
        collect.assert_called_once_with(0, [])

    def test_restore_resumes_antigravity_from_an_unused_shell(self):
        saved_document = document()
        saved = {
            "documents": {"": saved_document},
            "terminals": {
                "t1": {"provider": "antigravity", "session_id": "agy-session-123", "cwd": "/tmp"},
                "t3": {"provider": None, "cwd": "/tmp"},
            },
            "view": {},
        }
        resumed = []

        def rpc(method, **params):
            if method == "doc.get":
                return {"version": 1, "value": saved_document}
            if method == "terminal.get":
                return shell(params["terminal"])
            self.fail(method)

        with patch.object(ws, "rpc", side_effect=rpc), \
             patch.object(ws, "resume_agent", side_effect=lambda terminal, command, term: resumed.append((terminal, command, term))):
            result = ws.restore(saved, {})

        self.assertEqual(result["resumed"], 1)
        self.assertEqual(result["errors"], [])
        self.assertEqual(resumed[0][0:2], ("t1", "agy --resume agy-session-123"))
        self.assertEqual(resumed[0][2]["provider"], "antigravity")

    @unittest.skipUnless(os.environ.get("RUN_CORE_SNAPSHOT_TESTS"), "Explicit opt-in for hidden test terminals")
    def test_real_core_restore_with_fake_agent_and_a_private_document(self):
        real_rpc = ws.rpc
        doc_name = "snapshot-test-" + uuid.uuid4().hex[:12]
        started = []
        inspected = []
        with tempfile.TemporaryDirectory(prefix="herdr-snapshot-test-") as root:
            executable = Path(root) / "copilot"
            output = Path(root) / "resumed.json"
            executable.write_text(
                "#!/usr/bin/env python3\nimport json, sys\n"
                f"open({str(output)!r}, 'w').write(json.dumps(sys.argv[1:]))\n"
                "print('\\033]7501;state=working:app=copilot\\033\\\\', flush=True)\n"
                "sys.stdin.readline()\n"
            )
            executable.chmod(0o700)

            def isolated_rpc(method, **params):
                if method.startswith("doc."):
                    params["name"] = doc_name
                if method == "terminal.run":
                    params["argv"] = ["/bin/zsh", "-f"]
                    params["env"] = {"PATH": root + ":" + os.environ["PATH"]}
                result = real_rpc(method, **params)
                if method == "terminal.run":
                    started.append(result["address"])
                if method == "terminal.get":
                    inspected.append({key: result.get(key) for key in ("address", "pid", "foreground", "status")})
                return result

            saved = self.snapshot()
            for space in saved["documents"][""]["spaces"]:
                for tab in space["tabs"]:
                    for node in ws.leaves(tab["root"]):
                        terminal = node["content"].get("terminal")
                        if terminal:
                            absent = "snapshot-missing-" + uuid.uuid4().hex[:10]
                            node["content"]["terminal"] = absent
                            saved["terminals"][absent] = saved["terminals"].pop(terminal)
            environment = patch.dict(os.environ, {
                "HC_SESSION": doc_name,
                "HC_SOCKET": root + "/core.sock",
                "HC_TERMINAL_ID": "",
                "XDG_CONFIG_HOME": root + "/config",
                "XDG_DATA_HOME": root + "/data",
                "XDG_STATE_HOME": root + "/state",
                "XDG_RUNTIME_DIR": root + "/run",
            })
            environment.start()
            Path(root, "run").mkdir(mode=0o700)
            try:
                subprocess.run(["hc", "server", "start"], check=True, capture_output=True, timeout=30)
                with patch.object(ws, "rpc", side_effect=isolated_rpc):
                    result = ws.restore(saved, {})
                    self.assertEqual(result["errors"], [], inspected)
                    self.assertEqual(result["resumed"], 1)
                    self.assertEqual(json.loads(output.read_text()), ["--resume=session-123"])
                    doc = real_rpc("doc.get", name=doc_name)
                    nodes = list(ws.leaves(doc["value"]["spaces"][0]["tabs"][0]["root"]))
                    self.assertEqual({n["id"] for n in nodes}, {"p1", "p2", "p3"})
                    self.assertEqual(next(n for n in nodes if n["id"] == "p2")["content"]["props"], {"file": "/tmp/a.md"})
                    agent = real_rpc("terminal.get", terminal=started[0])
                    self.assertNotEqual(agent["foreground"]["pid"], agent["pid"])
                    live = {**agent, "program": {"key": "copilot"}}
                    with patch.object(ws, "resolve_machine", return_value={started[0]: "session-123"}):
                        again = ws.restore(saved, {"terminals": [live]})
                    self.assertEqual(again["resumed"], 0)
                    self.assertEqual(again["errors"], [])
                    self.assertEqual(len(started), 2)
            finally:
                try:
                    for terminal in started:
                        real_rpc("terminal.kill", terminal=terminal)
                        real_rpc("terminal.rm", terminal=terminal)
                finally:
                    try:
                        subprocess.run(["hc", "server", "stop"], check=True, capture_output=True, timeout=30)
                    finally:
                        environment.stop()


if __name__ == "__main__":
    unittest.main()
