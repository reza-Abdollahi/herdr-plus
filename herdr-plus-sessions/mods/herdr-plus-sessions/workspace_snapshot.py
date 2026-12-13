#!/usr/bin/env python3
"""Save workspace layouts and resume missing conversations without stopping current work."""

import argparse
import copy
import fcntl
import json
import os
from pathlib import Path
import re
import select
import shlex
import subprocess
import sys
import tempfile
import time

import fetch_sessions

PROVIDERS = {"copilot", "opencode", "claude", "antigravity"}
SHELLS = {"zsh", "bash", "sh", "fish", "dash", "ksh"}


def rpc_many(requests):
    messages = [
        {"jsonrpc": "2.0", "id": i, "method": method, "params": params}
        for i, (method, params) in enumerate(requests)
    ]
    result = subprocess.run(
        ["hc", "connect"], input="".join(json.dumps(m) + "\n" for m in messages),
        text=True, capture_output=True, timeout=60, check=True,
    )
    replies = {}
    for line in result.stdout.splitlines():
        message = json.loads(line)
        if "id" in message:
            replies[message["id"]] = message
    values = []
    for i in range(len(messages)):
        message = replies.get(i)
        if message is None:
            raise RuntimeError("Core did not reply to " + requests[i][0])
        if "error" in message:
            raise RuntimeError(json.dumps(message["error"]))
        values.append(message["result"])
    return values


def rpc(method, **params):
    return rpc_many([(method, params)])[0]


def leaves(node):
    if node.get("content", {}).get("terminal") or node.get("content", {}).get("mod"):
        yield node
    for child in node.get("children", []):
        yield from leaves(child)


def address(machine, terminal):
    return f"{machine}/{terminal}" if machine else terminal


def provider(term):
    key = term.get("program", {}).get("key")
    report = term.get("report") or term.get("status") or {}
    app = report.get("app") if isinstance(report, dict) else None
    candidates = ("antigravity" if key == "agy" else key,
                  "claude" if app == "claude-code" else "antigravity" if app == "agy" else app)
    return next((p for p in candidates if p in PROVIDERS), None)


def session_arg(argv, kind):
    flags = {"opencode": {"-s", "--session"}, "copilot": {"--resume"},
             "claude": {"--resume", "-r", "--session-id"},
             "antigravity": {"--resume", "-r", "--conversation"}}[kind]
    for i, arg in enumerate(argv or []):
        for flag in flags:
            if arg.startswith(flag + "="):
                return arg[len(flag) + 1:]
            if arg == flag and i + 1 < len(argv) and not argv[i + 1].startswith("-"):
                return argv[i + 1]
    return None


def clean_title(value, kind):
    value = re.sub(r"^[^\w]+", "", value or "").strip()
    if kind == "opencode":
        value = re.sub(r"^OC\s*\|\s*", "", value, flags=re.I)
    if kind == "copilot":
        value = re.sub(r"\s*-\s*GitHub Copilot$", "", value, flags=re.I)
    return value.casefold()


def resolve_local(terms, source=None):
    sessions = []
    if source:
        namespace = {"__name__": "snapshot_fetch"}
        exec(compile(source, "fetch_sessions.py", "exec"), namespace)
    else:
        namespace = vars(fetch_sessions)
    kinds = {t["provider"] for t in terms}
    if "opencode" in kinds:
        namespace["collect_opencode"](0, sessions)
    if "copilot" in kinds:
        namespace["collect_copilot"](0, 0, sessions)
    if "claude" in kinds:
        namespace["collect_claude"](0, 0, sessions)
    if "antigravity" in kinds:
        namespace["collect_antigravity"](0, sessions)
    parents = {}
    ps = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,etime="], text=True, capture_output=True, check=True)
    started = {}
    for line in ps.stdout.splitlines():
        raw_pid, raw_parent, elapsed = line.split()
        pid, parent = int(raw_pid), int(raw_parent)
        parents[pid] = parent
        days, _, clock = elapsed.rpartition("-")
        seconds = 0
        for part in clock.split(":"):
            seconds = seconds * 60 + int(part)
        started[pid] = time.time() - seconds - int(days or 0) * 86400
    locks = list((Path.home() / ".copilot" / "session-state").glob("*/inuse.*.lock"))
    result = {}
    for term in terms:
        kind = term["provider"]
        explicit = session_arg(term.get("foreground", {}).get("argv"), kind)
        explicit = explicit or session_arg(term.get("argv"), kind)
        records = [
            sid for sid, record in (term.get("records") or {}).items()
            if record.get("app") in (kind, "claude-code" if kind == "claude" else kind)
        ]
        if len(records) == 1:
            explicit = records[0]
        if kind == "copilot" and term.get("pid"):
            descendants = {term["pid"]}
            while True:
                expanded = descendants | {pid for pid, parent in parents.items() if parent in descendants}
                if expanded == descendants:
                    break
                descendants = expanded
            owned = {
                lock.parent.name for lock in locks
                if int(lock.name.split(".")[1]) in descendants
                and lock.stat().st_mtime >= started.get(int(lock.name.split(".")[1]), float("inf")) - 2
            }
            if len(owned) == 1:
                explicit = owned.pop()
        if explicit:
            result[term["address"]] = explicit
            continue
        titles = [clean_title(t, kind) for t in term.get("titles", []) if t]
        matches = []
        for session in sessions:
            if session["provider"] != kind or session.get("cwd") != term.get("cwd"):
                continue
            title = clean_title(session["title"], kind)
            if title == "untitled session":
                continue
            if any(title == t or (
                t.endswith(("…", "...")) and len(t.rstrip(".…")) >= 8
                and title.startswith(t.rstrip(".…"))
            ) for t in titles):
                matches.append(session["id"])
        if len(set(matches)) == 1:
            result[term["address"]] = matches[0]
    return result


def owner():
    pid = os.getppid()
    started = subprocess.run(
        ["ps", "-p", str(pid), "-o", "lstart="], text=True, capture_output=True, check=True,
    ).stdout.strip()
    return f"{pid}:{started}"


def save_atomic(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".workspace-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as handle:
            json.dump(value, handle, ensure_ascii=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def resolve_machine(agents, machine):
    if not agents:
        return {}
    if not machine:
        return resolve_local(agents)
    source = Path(__file__).read_text().replace("import fetch_sessions\n", "")
    fetch_source = Path(fetch_sessions.__file__).read_text()
    result = subprocess.run(
        ["hc", "exec", "--on", machine, "python3", "-c", source, "resolve",
         "--payload", json.dumps({"terminals": agents, "source": fetch_source})],
        capture_output=True, text=True, check=True, timeout=30,
    )
    return json.loads(result.stdout)


def agent_details(term):
    return {
        "address": term["address"], "provider": provider(term),
        "cwd": (term.get("foreground") or {}).get("cwd") or term.get("cwd"),
        "created_ms": term.get("created_ms"), "pid": term.get("pid"),
        "titles": [term.get("title", "")], "argv": term.get("argv", []),
        "foreground": term.get("foreground") or {}, "records": term.get("records") or {},
    }


def capture(payload):
    documents = {}
    warnings = []
    for machine in payload["machines"]:
        try:
            documents[machine or ""] = rpc("doc.get", name="herdr-app", on=machine)["value"]
        except (RuntimeError, subprocess.SubprocessError) as error:
            warnings.append(f"{machine or 'This machine'}: {error}")
    if "" not in documents:
        raise RuntimeError("Could not read the local workspace layout.")
    terms = {t["address"]: agent_details(t) for t in payload["terminals"]}
    for term in payload["terminals"]:
        if term.get("program", {}).get("agent") and not terms[term["address"]]["provider"]:
            warnings.append(
                f"{term['address']}: automatic resume supports Copilot, OpenCode, Claude, and Antigravity only."
            )
    for machine in payload["machines"]:
        agents = [t for t in terms.values() if t["provider"] and (
            t["address"].startswith(machine + "/") if machine else "/" not in t["address"]
        )]
        if not agents:
            continue
        try:
            resolved = resolve_machine(agents, machine)
            for term in agents:
                term["session_id"] = resolved.get(term["address"])
                if not term["session_id"]:
                    warnings.append(f"Cannot identify the {term['provider']} conversation in {term['address']}.")
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
            warnings.append(f"{machine or 'This machine'}: session lookup failed: {error}")
    for term in terms.values():
        for field in ("argv", "foreground", "records", "pid"):
            term.pop(field)
    return {"at": payload["at"], "documents": documents, "terminals": terms,
            "view": payload.get("view", {}), "warnings": warnings}


def update_store(store, snapshot, identity, closing=False):
    if store.get("owner") != identity and store.get("current"):
        store["previous"] = store["current"]
    if store.get("owner") == identity and store.get("current", {}).get("at", 0) > snapshot["at"]:
        return store
    store["owner"] = identity
    store["current"] = snapshot
    if closing:
        store["previous"] = snapshot
    return store


def summary(store):
    snapshot = store.get("previous")
    return {"at": snapshot.get("at") if snapshot else None,
            "spaces": sum(len(d.get("spaces", [])) for d in snapshot["documents"].values() if d) if snapshot else 0,
            "agents": sum(bool(t.get("session_id")) for t in snapshot["terminals"].values()) if snapshot else 0,
            "warnings": (snapshot or store.get("current") or {}).get("warnings", [])}


def merge_tree(current, saved, existing_ids=None):
    if current["id"] == saved["id"] and current.get("content") and saved.get("content"):
        return copy.deepcopy(current)
    merged = copy.deepcopy(current)
    ids = existing_ids if existing_ids is not None else {node["id"] for node in leaves(current)}
    if merged.get("content"):
        merged = {"id": current["id"] + "-restore-root", "type": "row", "children": [merged]}

    def missing(node):
        if node.get("content"):
            return copy.deepcopy(node) if node["id"] not in ids else None
        children = [found for c in node.get("children", []) if (found := missing(c))]
        return {**copy.deepcopy(node), "children": children} if children else None

    for child in saved.get("children", []):
        existing = next((c for c in merged.get("children", []) if c["id"] == child["id"]), None)
        if existing:
            merged["children"][merged["children"].index(existing)] = merge_tree(existing, child, ids)
        else:
            subtree = missing(child)
            if subtree:
                merged.setdefault("children", []).append(subtree)
    return merged


def merge_documents(current, saved):
    merged = copy.deepcopy(current or {"spaces": []})
    for space in saved.get("spaces", []):
        existing = next((s for s in merged["spaces"] if s["id"] == space["id"]), None)
        if not existing:
            merged["spaces"].append(copy.deepcopy(space))
            continue
        for tab in space["tabs"]:
            target = next((t for t in existing["tabs"] if t["id"] == tab["id"]), None)
            if target:
                target["root"] = merge_tree(target["root"], tab["root"])
            else:
                existing["tabs"].append(copy.deepcopy(tab))
    return merged


def shell_command(term, saved):
    foreground = term.get("foreground") or {}
    name = foreground.get("name", "").split("/")[-1]
    if name not in SHELLS or foreground.get("pid") != term.get("pid") or term.get("status"):
        raise RuntimeError("The pane is not an unused shell; current work was left unchanged.")
    sid = saved.get("session_id")
    if not sid or not re.fullmatch(r"[A-Za-z0-9_-]+", sid):
        raise RuntimeError("No safe conversation ID is available; the agent was not restarted.")
    kind = saved["provider"]
    argv = {"copilot": ["copilot", "--resume=" + sid],
            "opencode": ["opencode", "-s", sid], "claude": ["claude", "--resume", sid],
            "antigravity": ["agy", "--resume", sid]}[kind]
    return " ".join(shlex.quote(arg) for arg in argv)


def ready_shell(terminal):
    live = rpc("terminal.get", terminal=terminal)
    if live.get("foreground"):
        return live
    events = subprocess.Popen(
        ["hc", "events", "--terminal", terminal], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        # Subscribe before the second read so a startup change cannot be missed.
        deadline = time.monotonic() + 10
        live = rpc("terminal.get", terminal=terminal)
        while not live.get("foreground"):
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([events.stdout], [], [], remaining)[0]:
                raise RuntimeError("The restored shell did not become ready within 10 seconds.")
            if not events.stdout.readline():
                raise RuntimeError("The shell event connection closed before startup completed.")
            live = rpc("terminal.get", terminal=terminal)
        return live
    finally:
        events.terminate()
        events.communicate(timeout=5)


def resume_agent(terminal, command, saved):
    shell_command(ready_shell(terminal), saved)
    events = subprocess.Popen(
        ["hc", "events", "--terminal", terminal], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    try:
        live = ready_shell(terminal)
        shell_command(live, saved)
        current_cwd = (live.get("foreground") or {}).get("cwd") or live.get("cwd")
        normalize = os.path.normpath if "/" in terminal else os.path.realpath
        if current_cwd and saved.get("cwd") and normalize(current_cwd) != normalize(saved["cwd"]):
            raise RuntimeError("The shell folder changed during Restore; current work was left unchanged.")
        rpc("terminal.send", terminal=terminal, text=command)
        deadline = time.monotonic() + 15
        while True:
            live = rpc("terminal.get", terminal=terminal)
            foreground = live.get("foreground") or {}
            report = live.get("status") or (live.get("records") or {}).get(saved["session_id"]) or {}
            if foreground.get("pid") != live.get("pid") and (
                session_arg(foreground.get("argv"), saved["provider"]) == saved["session_id"]
            ) and report.get("app") in (
                saved["provider"], "claude-code" if saved["provider"] == "claude" else saved["provider"]
            ):
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([events.stdout], [], [], remaining)[0]:
                raise RuntimeError("The conversation did not start. Check this terminal for the error, then retry Restore.")
            if not events.stdout.readline():
                raise RuntimeError("The agent event connection closed before startup completed.")
    finally:
        events.terminate()
        events.communicate(timeout=5)


def restore(snapshot, payload):
    errors = list(snapshot.get("warnings", []))
    resumed = 0
    for machine_key, saved_document in snapshot["documents"].items():
        if not saved_document:
            continue
        machine = machine_key or None
        spawned = []
        try:
            document = rpc("doc.get", name="herdr-app", on=machine)
            current_agents = [
                agent_details(t) for t in payload.get("terminals", [])
                if provider(t) and (
                    t["address"].startswith(machine + "/") if machine else "/" not in t["address"]
                )
            ]
            resolved = resolve_machine(current_agents, machine)
            open_sessions = {
                (t["provider"], resolved[t["address"]]) for t in current_agents if t["address"] in resolved
            }
            merged = merge_documents(document["value"], saved_document)
            current_nodes = {
                n["id"]: n for s in (document["value"] or {}).get("spaces", [])
                for t in s["tabs"] for n in leaves(t["root"])
            }
            launches = []
            for space in merged["spaces"]:
                saved_space = next((s for s in saved_document["spaces"] if s["id"] == space["id"]), None)
                if not saved_space:
                    continue
                saved_nodes = {n["id"]: n for t in saved_space["tabs"] for n in leaves(t["root"])}
                for tab in space["tabs"]:
                    for node in list(leaves(tab["root"])):
                        saved_node = saved_nodes.get(node["id"])
                        terminal = (saved_node or {}).get("content", {}).get("terminal")
                        if not terminal:
                            continue
                        saved_term = snapshot["terminals"].get(address(machine, terminal), {})
                        already_open = (saved_term.get("provider"), saved_term.get("session_id")) in open_sessions
                        try:
                            live = rpc("terminal.get", terminal=address(machine, node["content"]["terminal"]))
                        except RuntimeError as error:
                            if "not_found" not in str(error):
                                raise
                            live = None
                        if live and live.get("state") == "live":
                            if not saved_term.get("provider"):
                                continue
                            if already_open:
                                continue
                            # A live agent is never sent a shell command or restarted.
                            current_cwd = (live.get("foreground") or {}).get("cwd") or live.get("cwd")
                            saved_cwd = saved_term.get("cwd")
                            normalize = os.path.normpath if machine else os.path.realpath
                            moved = current_cwd and saved_cwd and normalize(current_cwd) != normalize(saved_cwd)
                            if (live.get("foreground") or {}).get("pid") != live.get("pid") or moved:
                                restored_id = node["id"] + "-restored"
                                restored = next((n for n in leaves(tab["root"]) if n["id"] == restored_id), None)
                                if restored:
                                    continue
                                restored = copy.deepcopy(saved_node)
                                restored["id"] = restored_id
                                if tab["root"].get("content"):
                                    tab["root"] = {
                                        "id": tab["root"]["id"] + "-restore-root", "type": "row",
                                        "children": [tab["root"], restored],
                                    }
                                else:
                                    tab["root"].setdefault("children", []).append(restored)
                                node = restored
                            else:
                                try:
                                    command = shell_command(live, saved_term)
                                except RuntimeError as error:
                                    errors.append(f"{live['address']}: {error}")
                                    continue
                                launches.append((live["address"], command, saved_term))
                                continue
                        if node["id"] in current_nodes and not saved_term.get("provider"):
                            continue
                        new_address = rpc(
                            "terminal.run", cwd=saved_term.get("cwd") or space.get("folder") or None,
                            on=machine, keep=True, no_parent=True, no_notify=True,
                        )["address"]
                        spawned.append(new_address)
                        node["content"]["terminal"] = new_address.split("/")[-1]
                        if saved_term.get("provider") and not already_open:
                            live = ready_shell(new_address)
                            try:
                                launches.append((new_address, shell_command(live, saved_term), saved_term))
                            except RuntimeError as error:
                                errors.append(f"{new_address}: {error}")
            if merged != document["value"]:
                rpc("doc.set", name="herdr-app", on=machine, version=document["version"], value=merged)
            spawned.clear()
            for terminal, command, saved_term in launches:
                try:
                    resume_agent(terminal, command, saved_term)
                    resumed += 1
                except (RuntimeError, OSError, subprocess.SubprocessError) as error:
                    errors.append(f"{terminal}: {error}")
        except (RuntimeError, KeyError, OSError, subprocess.SubprocessError) as error:
            errors.append(f"{machine or 'This machine'}: {error}")
        finally:
            for terminal in spawned:
                rpc("terminal.kill", terminal=terminal)
    return {"resumed": resumed, "errors": errors, "view": snapshot.get("view", {})}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["capture", "read", "restore", "resolve"])
    parser.add_argument("--file")
    parser.add_argument("--payload", default="{}")
    parser.add_argument("--close", action="store_true")
    args = parser.parse_args()
    payload = json.loads(args.payload)
    if args.action == "resolve":
        print(json.dumps(resolve_local(payload["terminals"], payload["source"])))
        return
    path = Path(args.file)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.with_suffix(".lock").open("a") as lock:
        os.chmod(lock.name, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        store = json.loads(path.read_text()) if path.exists() else {}
        if args.action == "capture":
            identity = owner()
            snapshot = capture(payload)
            # Preserve the last known state for disconnected machines.
            for key, doc in store.get("current", {}).get("documents", {}).items():
                if key not in snapshot["documents"]:
                    snapshot["documents"][key] = doc
                    snapshot["terminals"] = {
                        a: t for a, t in snapshot["terminals"].items()
                        if not key or not a.startswith(key + "/")
                    }
                    snapshot["terminals"].update({
                        a: t for a, t in store["current"]["terminals"].items()
                        if key and a.startswith(key + "/")
                    })
            store = update_store(store, snapshot, identity, args.close)
            save_atomic(path, store)
            output = summary(store)
        elif args.action == "restore":
            if not store.get("previous"):
                raise RuntimeError("There is no previous workspace snapshot.")
            output = restore(store["previous"], payload)
        else:
            output = summary(store)
        print(json.dumps(output))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
