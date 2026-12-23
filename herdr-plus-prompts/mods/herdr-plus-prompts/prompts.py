#!/usr/bin/env python3
"""Read text prompts from the active OpenCode or GitHub Copilot session without changing its data."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

HOME = Path.home()
GENERIC_TITLES = {
    "opencode", "untitled", "untitled session", "new session", "zsh", "bash", "fish", "~",
}


def clean_title(value: str) -> str:
    title = (value or "").strip()
    title = re.sub(r"^OC\s*\|\s*", "", title, flags=re.IGNORECASE)
    title = re.sub(r"\s*(?:…|\.\.\.)\s*$", "", title).strip()
    return title.casefold()


def session_id_from_argv(argv: Any) -> str | None:
    if not isinstance(argv, list):
        return None
    for index, value in enumerate(argv):
        arg = str(value)
        match = re.match(r"^--(?:session|session-id)=(.+)$", arg)
        if match:
            return match.group(1)
        if arg in ("-s", "--session", "--session-id") and index + 1 < len(argv):
            value = str(argv[index + 1])
            if value and not value.startswith("-"):
                return value
    return None


def database_path() -> Path | None:
    xdg = Path(os.environ.get("XDG_DATA_HOME", HOME / ".local" / "share"))
    candidates = (
        xdg / "opencode" / "opencode.db",
        HOME / ".local" / "share" / "opencode" / "opencode.db",
        HOME / "Library" / "Application Support" / "opencode" / "opencode.db",
    )
    return next((path for path in candidates if path.is_file()), None)


def connect() -> sqlite3.Connection:
    path = database_path()
    if path is None:
        raise RuntimeError("OpenCode session database was not found on this machine.")
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5.0)


def session_rows(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    columns = {row[1] for row in conn.execute("PRAGMA table_info(session_v2)")}
    required = {"id", "title", "directory"}
    if not required.issubset(columns):
        raise RuntimeError("This OpenCode database has an unsupported session schema.")
    selected = [name for name in ("id", "title", "directory", "parent_id", "time_archived") if name in columns]
    query = f"SELECT {', '.join(selected)} FROM session_v2"
    if "time_archived" in columns:
        query += " WHERE time_archived IS NULL"
    rows = []
    for values in conn.execute(query):
        item = dict(zip(selected, values))
        if item.get("parent_id") is None:
            rows.append(item)
    return rows


def resolve_session(conn: sqlite3.Connection, payload: dict[str, Any], *, require_folder: bool = False) -> dict[str, Any]:
    sessions = session_rows(conn)
    argv_id = session_id_from_argv(payload.get("argv"))
    explicit = payload.get("sessionId") or argv_id
    by_id = next((row for row in sessions if row["id"] == explicit), None)
    if by_id:
        return by_id

    cwd = os.path.normpath(os.path.expanduser(str(payload.get("cwd") or "")))
    titles = [
        (clean_title(item), bool(re.search(r"(?:…|\.\.\.)\s*$", item)))
        for item in (payload.get("titles") or [])
        if isinstance(item, str) and clean_title(item) and clean_title(item) not in GENERIC_TITLES
    ]
    if not titles:
        raise RuntimeError("The focused OpenCode session has no specific title to match safely.")

    # An ellipsis means the terminal title is a prefix of the session title,
    # not the other way around. Do not select the shorter original of a fork.
    matches = []
    for row in sessions:
        title = clean_title(row.get("title") or "")
        if any(
            (len(prefix) >= 8 and len(title) > len(prefix) and title.startswith(prefix))
            if truncated else title == prefix
            for prefix, truncated in titles
        ):
            matches.append(row)
    if cwd:
        same_folder = [row for row in matches if os.path.normpath(os.path.expanduser(row.get("directory") or "")) == cwd]
        if same_folder or require_folder:
            matches = same_folder
    if len(matches) == 1:
        return matches[0]

    if len(matches) > 1:
        raise RuntimeError("More than one OpenCode session matches this focused agent; rename its session to make the match unique.")
    raise RuntimeError("Could not identify the focused OpenCode session. Give it a session title, then refresh.")


def user_text(data: Any) -> str:
    if not isinstance(data, dict):
        return ""
    text = data.get("text")
    if isinstance(text, str):
        return text
    content = data.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
        )
    return ""


def load_prompts(conn: sqlite3.Connection, session_id: str) -> list[dict[str, Any]]:
    prompts = []
    for message_id, seq, created, raw in conn.execute(
        "SELECT id, seq, time_created, data FROM session_message "
        "WHERE session_id = ? AND type = 'user' ORDER BY seq ASC, time_created ASC",
        (session_id,),
    ):
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            continue
        text = user_text(data)
        if not text.strip():
            continue
        timestamp = (data.get("time") or {}).get("created") if isinstance(data, dict) else None
        prompts.append({
            "id": message_id,
            "seq": int(seq or 0),
            "time": int(timestamp or created or 0),
            "text": text,
        })
    return prompts


def copilot_state_dir() -> Path:
    return Path(os.environ.get("COPILOT_HOME") or HOME / ".copilot") / "session-state"


def parse_etime(value: str) -> int:
    """Convert ps etime ([[dd-]hh:]mm:ss) to seconds."""
    days, _, clock = value.strip().rpartition("-")
    seconds = 0
    for part in clock.split(":"):
        seconds = seconds * 60 + int(part)
    return seconds + int(days or 0) * 86400


def process_tree(root: int) -> dict[int, float]:
    """Return {pid: start time} for root and its descendants."""
    output = subprocess.run(
        ["ps", "-A", "-o", "pid=,ppid=,etime="], capture_output=True, text=True, check=True,
    ).stdout
    now = time.time()
    parents: dict[int, int] = {}
    started: dict[int, float] = {}
    for line in output.splitlines():
        parts = line.split()
        if len(parts) != 3:
            continue
        pid, ppid = int(parts[0]), int(parts[1])
        parents[pid] = ppid
        started[pid] = now - parse_etime(parts[2])
    tree = {root} if root in started else set()
    changed = True
    while changed:
        changed = False
        for pid, ppid in parents.items():
            if ppid in tree and pid not in tree:
                tree.add(pid)
                changed = True
    return {pid: started[pid] for pid in tree}


def resolve_copilot_session(state_dir: Path, processes: dict[int, float], argv: Any) -> Path:
    # A lock older than its process start belongs to an earlier process that had the same PID.
    matches = [
        lock.parent
        for pid, start in processes.items()
        for lock in state_dir.glob(f"*/inuse.{pid}.lock")
        if lock.stat().st_mtime >= start - 2
    ]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        raise RuntimeError("More than one Copilot session is locked by this agent's processes.")
    resume = None
    if isinstance(argv, list):
        for index, value in enumerate(argv):
            arg = str(value)
            if arg.startswith("--resume="):
                resume = arg.split("=", 1)[1]
            elif arg == "--resume" and index + 1 < len(argv) and not str(argv[index + 1]).startswith("-"):
                resume = str(argv[index + 1])
    if resume and re.fullmatch(r"[0-9a-f-]{36}", resume) and (state_dir / resume / "events.jsonl").is_file():
        return state_dir / resume
    raise RuntimeError("Could not identify the focused Copilot session.")


def copilot_title(session_dir: Path) -> str:
    try:
        for line in (session_dir / "workspace.yaml").read_text(encoding="utf-8").splitlines():
            if line.startswith("name:"):
                return line[5:].strip().strip("'\"") or "Copilot session"
    except OSError:
        pass
    return "Copilot session"


def load_copilot_prompts(events: Path) -> list[dict[str, Any]]:
    prompts = []
    with events.open(encoding="utf-8") as handle:
        for line in handle:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            data = event.get("data") if isinstance(event, dict) else None
            # Sub-agent, memory, autopilot and agent-injected messages are not the person's prompts.
            if event.get("type") != "user.message" or event.get("agentId") or not isinstance(data, dict) or data.get("source"):
                continue
            text = data.get("content")
            if not isinstance(text, str) or not text.strip():
                continue
            try:
                stamp = int(datetime.fromisoformat(str(event.get("timestamp")).replace("Z", "+00:00")).timestamp() * 1000)
            except ValueError:
                stamp = 0
            prompts.append({"id": str(event.get("id") or len(prompts)), "seq": len(prompts), "time": stamp, "text": text})
    return prompts


def copilot_result(payload: dict[str, Any]) -> dict[str, Any]:
    pid = payload.get("pid")
    if not isinstance(pid, int):
        raise RuntimeError("The focused Copilot terminal has no running process.")
    session_dir = resolve_copilot_session(copilot_state_dir(), process_tree(pid), payload.get("argv"))
    return {
        "ok": True,
        "session": {"id": session_dir.name, "title": copilot_title(session_dir)},
        "prompts": load_copilot_prompts(session_dir / "events.jsonl"),
    }


CLAUDE_SKIP_PREFIXES = (
    "<local-command-stdout>",
    "<local-command-stderr>",
    "<bash-stdout>",
    "<bash-stderr>",
    "<task-notification>",
    "<system-reminder>",
    "<local-command-caveat>",
)
CLAUDE_COMMAND = re.compile(r"<command-name>\s*([^<\n]+?)\s*</command-name>")
CLAUDE_BASH = re.compile(r"<bash-input>([\s\S]*?)</bash-input>")
CLAUDE_SESSION_ID = re.compile(r"[0-9A-Za-z-]{8,}")


def claude_config_dir() -> Path:
    return Path(os.environ.get("CLAUDE_CONFIG_DIR") or HOME / ".claude")


def claude_session_id_from_argv(argv: Any) -> str | None:
    if not isinstance(argv, list):
        return None
    for index, value in enumerate(argv):
        arg = str(value)
        for flag in ("--resume=", "--session-id="):
            if arg.startswith(flag) and arg[len(flag):]:
                return arg[len(flag):]
        if arg in ("-r", "--resume", "--session-id") and index + 1 < len(argv):
            value = str(argv[index + 1])
            if value and not value.startswith("-"):
                return value
    return None


def claude_session_file(config: Path, session_id: Any) -> Path | None:
    if not isinstance(session_id, str) or not CLAUDE_SESSION_ID.fullmatch(session_id):
        return None
    matches = sorted((config / "projects").glob(f"*/{session_id}.jsonl"))
    return matches[0] if matches else None


def claude_project_dir(config: Path, cwd: Any) -> Path | None:
    if not isinstance(cwd, str) or not cwd:
        return None
    for path in (os.path.realpath(cwd), os.path.normpath(os.path.expanduser(cwd))):
        folder = config / "projects" / re.sub(r"[^A-Za-z0-9]", "-", path)
        if folder.is_dir():
            return folder
    return None


def claude_live_session_id(config: Path, pid: Any) -> str | None:
    # ~/.claude/sessions/<pid>.json names the session the live process runs.
    if isinstance(pid, int):
        try:
            meta = json.loads((config / "sessions" / f"{pid}.json").read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            meta = {}
        if isinstance(meta, dict):
            started = meta.get("startedAt")
            actual = process_tree(pid).get(pid)
            # A pid file older than the process belongs to an earlier process that had the same ID.
            stale = isinstance(started, (int, float)) and actual is not None and abs(started / 1000 - actual) > 5
            if not stale:
                session_id = meta.get("sessionId")
                if isinstance(session_id, str) and CLAUDE_SESSION_ID.fullmatch(session_id):
                    return session_id
    return None


def claude_terminal_session_id(config: Path, pid: Any) -> str | None:
    session_id = claude_live_session_id(config, pid)
    if session_id or not isinstance(pid, int):
        return session_id
    # The terminal's process can be a shell or a wrapper with Claude below it. Oldest first:
    # a claude that the agent itself started is younger than the agent.
    for child, _ in sorted(process_tree(pid).items(), key=lambda item: item[1]):
        if (config / "sessions" / f"{child}.json").is_file():
            session_id = claude_live_session_id(config, child)
            if session_id:
                return session_id
    return None


def claude_resolve_session(config: Path, payload: dict[str, Any]) -> Path:
    found = claude_session_file(config, claude_terminal_session_id(config, payload.get("pid")))
    if found:
        return found

    found = claude_session_file(config, claude_session_id_from_argv(payload.get("argv")))
    if found:
        return found

    folder = claude_project_dir(config, payload.get("cwd"))
    if folder:
        files = sorted(folder.glob("*.jsonl"), key=lambda item: item.stat().st_mtime, reverse=True)
        if files:
            return files[0]
    raise RuntimeError("Could not identify the focused Claude Code session.")


def claude_title(path: Path) -> str:
    try:
        with path.open(encoding="utf-8") as handle:
            for line in handle:
                try:
                    entry = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(entry, dict) and entry.get("type") in ("ai-title", "agent-name"):
                    value = entry.get("aiTitle") or entry.get("agentName")
                    if isinstance(value, str) and value.strip():
                        return value.strip()
    except OSError:
        pass
    return "Claude session"


def claude_prompt_text(entry: dict[str, Any]) -> str:
    message = entry.get("message") or {}
    content = message.get("content")
    if isinstance(content, str):
        text = content
    elif isinstance(content, list):
        text = "\n".join(
            part.get("text", "")
            for part in content
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str)
        )
    else:
        text = ""
    command = CLAUDE_COMMAND.search(text)
    if command:
        return command.group(1).strip()
    bash = CLAUDE_BASH.search(text)
    if bash:
        return "! " + bash.group(1).strip()
    return text


def load_claude_prompts(path: Path) -> list[dict[str, Any]]:
    prompts = []
    with path.open(encoding="utf-8") as handle:
        for line in handle:
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue
            # Meta, sub-agent, tool-result, system and command-output entries are not the person's prompts.
            if not isinstance(entry, dict) or entry.get("type") != "user":
                continue
            if entry.get("isMeta") or entry.get("isSidechain") or entry.get("isCompactSummary") or "toolUseResult" in entry:
                continue
            if entry.get("promptSource") == "system":
                continue
            text = claude_prompt_text(entry)
            if not text.strip() or text.lstrip().startswith(CLAUDE_SKIP_PREFIXES):
                continue
            try:
                stamp = int(datetime.fromisoformat(str(entry.get("timestamp")).replace("Z", "+00:00")).timestamp() * 1000)
            except ValueError:
                stamp = 0
            prompts.append({
                "id": str(entry.get("uuid") or entry.get("promptId") or len(prompts)),
                "seq": len(prompts),
                "time": stamp,
                "text": text,
            })
    return prompts


def claude_result(payload: dict[str, Any]) -> dict[str, Any]:
    path = claude_resolve_session(claude_config_dir(), payload)
    return {
        "ok": True,
        "session": {"id": path.stem, "title": claude_title(path)},
        "prompts": load_claude_prompts(path),
    }


def main() -> int:
    try:
        payload = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
        if not isinstance(payload, dict):
            raise RuntimeError("Invalid request.")
        if payload.get("sessionIdOnly"):
            provider = payload.get("provider")
            pid = payload.get("pid")
            session_id = None
            if provider == "copilot" and isinstance(pid, int):
                session_id = resolve_copilot_session(copilot_state_dir(), process_tree(pid), None).name
            elif provider == "claude":
                session_id = claude_live_session_id(claude_config_dir(), pid)
            elif provider == "opencode":
                with connect() as conn:
                    session_id = resolve_session(conn, payload, require_folder=True)["id"]
            print(json.dumps({"sessionId": session_id}))
            return 0
        if payload.get("provider") == "copilot":
            print(json.dumps(copilot_result(payload), ensure_ascii=False))
            return 0
        if payload.get("provider") == "claude":
            print(json.dumps(claude_result(payload), ensure_ascii=False))
            return 0
        conn = connect()
        try:
            session = resolve_session(conn, payload)
            prompts = load_prompts(conn, session["id"])
        finally:
            conn.close()
        result = {
            "ok": True,
            "session": {"id": session["id"], "title": session.get("title") or "OpenCode session"},
            "prompts": prompts,
        }
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
