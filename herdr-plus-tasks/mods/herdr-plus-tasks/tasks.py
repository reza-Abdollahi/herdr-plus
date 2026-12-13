#!/usr/bin/env python3
"""Read normalized task lists for the active OpenCode, Copilot, or Claude Code session (read-only)."""

from __future__ import annotations

import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any

try:
    import prompts
except ImportError:
    _prompts_dir = Path(__file__).resolve().parent.parent / "herdr-plus-prompts"
    if str(_prompts_dir) not in sys.path:
        sys.path.insert(0, str(_prompts_dir))
    import prompts

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
OPENCODE_ID_RE = re.compile(r"^ses_[0-9A-Za-z]+$")
FENCE_RE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")
CHECKBOX_RE = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.+?)\s*$")
LIST_ITEM_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(.+?)\s*$")
PLAN_HEADING_RE = re.compile(r"(?:(?:implementation|task)\s+)?(?:plan|checklist|tasks|next steps)", re.IGNORECASE)
STATUS_UPDATE_RE = re.compile(r"^(?:[-*+]\s+)?(?:\*\*)?(completed|done|finished|in progress|blocked)(?:\*\*)?\s*:(?:\*\*)?\s+(.+)$", re.IGNORECASE)
COMPLETION_RE = re.compile(r"^(?:[-*+]\s+)?(?:I (?:have )?)?(completed|finished)\s+(.+)$", re.IGNORECASE)
HISTORY_BYTES = 8 * 1024 * 1024
HISTORY_MESSAGES = 256
STANDALONE_OR_ALT_FLAGS = ("--standalone", "--server", "--attach")


def normalize_status(raw: Any, *, allow_deleted: bool = True) -> str | None:
    if not isinstance(raw, str):
        return "pending"
    status = raw.strip().lower().replace("-", "_").replace(" ", "_")
    if allow_deleted and status in ("deleted", "cancelled", "canceled"):
        return None
    if status in ("completed", "done", "complete"):
        return "completed"
    if status in ("in_progress", "active", "working"):
        return "in_progress"
    if status == "blocked":
        return "blocked"
    return "pending"


def summarize(tasks: list[dict[str, str]]) -> dict[str, Any]:
    total = len(tasks)
    completed = sum(1 for item in tasks if item.get("status") == "completed")
    remaining = total - completed
    percent = (100 if completed == total else (completed * 100) // total) if total > 0 else None
    return {
        "total": total,
        "completed": completed,
        "remaining": remaining,
        "percent": percent,
    }


def visible_markdown_lines(text: str):
    fence = ""
    for line in text.splitlines():
        marker = FENCE_RE.match(line)
        if marker:
            run, suffix = marker.groups()
            if not fence:
                fence = run
                yield "\0"
            elif run[0] == fence[0] and len(run) >= len(fence) and not suffix.strip():
                fence = ""
            continue
        if not fence:
            yield "\0" if line.lstrip().startswith(">") else line


def plan_updates(lines, *, checkboxes_only: bool = False):
    """Yield checklists, headed plans and named status updates in text order."""
    block: list[dict[str, str]] = []
    plan = False
    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue
        update = None if checkboxes_only else STATUS_UPDATE_RE.fullmatch(stripped) or COMPLETION_RE.fullmatch(stripped)
        checkbox = CHECKBOX_RE.fullmatch(line)
        item = LIST_ITEM_RE.fullmatch(line) if plan and not checkboxes_only and not update else None
        if checkbox or item:
            title = (checkbox or item).group(2 if checkbox else 1).strip()
            if title and (checkbox or not re.match(r"^\[[^\]]?\](?:\s|$)", title)):
                status = "completed" if checkbox and checkbox.group(1).lower() == "x" else "pending"
                block.append({"id": str(len(block) + 1), "title": title, "status": status})
                continue
        if block and line[0].isspace() and not update and not stripped.startswith("#"):
            continue
        if block:
            yield block, plan
            block = []
        if update:
            yield update.groups(), False
        heading = stripped.lstrip("# ").strip("* :")
        plan = PLAN_HEADING_RE.fullmatch(heading) is not None
    if block:
        yield block, plan


def task_title_key(title: str) -> str:
    return " ".join(title.strip().rstrip(".").strip("`*_ \"“”").casefold().split())


def tasks_from_chat(messages) -> list[dict[str, str]]:
    tasks: list[dict[str, str]] = []
    for text in messages:
        for block, explicit_plan in plan_updates(visible_markdown_lines(text)):
            if isinstance(block, tuple):
                status, title = block
                named = task_title_key(title)
                matches = [task for task in tasks if task_title_key(task["title"]) == named]
                if not matches and ". " in title:
                    first_sentence = task_title_key(title.split(". ", 1)[0])
                    matches = [task for task in tasks if task_title_key(task["title"]) == first_sentence]
                if len(matches) == 1:
                    matches[0]["status"] = "completed" if status.lower() == "finished" else normalize_status(status)
                continue
            # A matching subset of checkboxes is a progress update unless it is headed as a new plan.
            old = {task_title_key(task["title"]): task for task in tasks}
            updates = {task_title_key(task["title"]): task for task in block}
            if not explicit_plan and len(old) == len(tasks) and len(updates) == len(block) < len(tasks) and updates.keys() <= old.keys():
                for key, task in updates.items():
                    old[key]["status"] = task["status"]
            else:
                tasks = block
    return tasks


def recent_jsonl(path: Path):
    try:
        with path.open("rb") as handle:
            start = max(0, handle.seek(0, os.SEEK_END) - HISTORY_BYTES)
            handle.seek(start)
            if start:
                handle.readline(HISTORY_BYTES)
            data = handle.read(HISTORY_BYTES)
    except FileNotFoundError:
        return
    for line in data.splitlines():
        try:
            event = json.loads(line)
        except (ValueError, UnicodeError):
            continue
        if isinstance(event, dict):
            yield event


def extract_uuid_flag(argv: Any, flags: tuple[str, ...]) -> str | None:
    if not isinstance(argv, list):
        return None
    found: list[str] = []
    for index, raw in enumerate(argv):
        arg = str(raw)
        matched_val: str | None = None
        for flag in flags:
            prefix = f"{flag}="
            if arg.startswith(prefix):
                matched_val = arg[len(prefix):]
                break
            if arg == flag and index + 1 < len(argv):
                candidate = str(argv[index + 1])
                if not candidate.startswith("-"):
                    matched_val = candidate
                break
        if matched_val and UUID_RE.fullmatch(matched_val.strip()):
            normalized = matched_val.strip().lower()
            if normalized not in found:
                found.append(normalized)
    if len(found) > 1:
        raise RuntimeError("More than one session flag appears in the terminal arguments.")
    return found[0] if found else None


def _title_matches(row_title: str, candidates: list[str]) -> bool:
    clean_row = prompts.clean_title(row_title or "")
    for item in candidates:
        clean_cand = prompts.clean_title(item)
        if not clean_cand or clean_cand in prompts.GENERIC_TITLES:
            continue
        truncated = bool(re.search(r"(?:…|\.\.\.)\s*$", item))
        if truncated:
            if len(clean_cand) >= 8 and len(clean_row) > len(clean_cand) and clean_row.startswith(clean_cand):
                return True
        elif clean_row == clean_cand:
            return True
    return False


def _specific_titles(candidates: Any) -> list[str]:
    if not isinstance(candidates, list):
        return []
    out: list[str] = []
    for item in candidates:
        if isinstance(item, str):
            clean = prompts.clean_title(item)
            if clean and clean not in prompts.GENERIC_TITLES:
                out.append(item)
    return out


def _opencode_session_by_id(conn: sqlite3.Connection, session_id: str) -> dict[str, Any] | None:
    columns = {row[1] for row in conn.execute("PRAGMA table_info(session_v2)")}
    if not {"id", "title", "directory"}.issubset(columns):
        raise RuntimeError("This OpenCode database has an unsupported session schema.")
    selected = [name for name in ("id", "title", "directory", "parent_id") if name in columns]
    row = conn.execute(
        f"SELECT {', '.join(selected)} FROM session_v2 WHERE id = ?",
        (session_id,),
    ).fetchone()
    if row is None:
        return None
    item = dict(zip(selected, row))
    if item.get("parent_id") is not None:
        return None
    return item


def resolve_opencode_session(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    cwd_raw = payload.get("cwd") or ""
    cwd = os.path.normpath(os.path.expanduser(str(cwd_raw))) if cwd_raw else ""
    titles = _specific_titles(payload.get("titles"))
    status_title = payload.get("statusTitle") if isinstance(payload.get("statusTitle"), str) else ""

    raw_records = payload.get("records")
    opencode_records: list[tuple[str, dict[str, Any]]] = []
    if isinstance(raw_records, dict):
        for sid, rec in raw_records.items():
            if not isinstance(sid, str) or not OPENCODE_ID_RE.fullmatch(sid) or not isinstance(rec, dict):
                continue
            app = rec.get("app")
            if app is None or str(app).strip().lower() == "opencode":
                opencode_records.append((sid, rec))

    if opencode_records:
        if status_title:
            exact = [(sid, rec) for sid, rec in opencode_records if rec.get("title") == status_title]
            if not exact:
                clean_status = prompts.clean_title(status_title)
                if clean_status and clean_status not in prompts.GENERIC_TITLES:
                    exact = [
                        (sid, rec)
                        for sid, rec in opencode_records
                        if _title_matches(str(rec.get("title") or ""), [status_title])
                    ]
            if len(exact) == 1:
                row = _opencode_session_by_id(conn, exact[0][0])
                if row is not None:
                    return row
            elif len(exact) > 1:
                raise RuntimeError("More than one OpenCode session matches this focused agent.")

        if cwd and titles:
            return prompts.resolve_session(conn, {"titles": titles, "cwd": cwd}, require_folder=True)
        raise RuntimeError("Could not uniquely identify the focused OpenCode session.")

    argv_id = prompts.session_id_from_argv(payload.get("argv"))
    if argv_id:
        row = _opencode_session_by_id(conn, argv_id)
        if row is not None and (not titles or _title_matches(row.get("title") or "", titles)):
            return row

    if cwd and titles:
        return prompts.resolve_session(conn, {"titles": titles, "cwd": cwd}, require_folder=True)
    if not titles:
        raise RuntimeError("The focused OpenCode session has no specific title to match safely.")
    raise RuntimeError("Could not identify the focused OpenCode session without folder context.")


def load_opencode_tasks(conn: sqlite3.Connection, session_id: str) -> list[dict[str, str]] | None:
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "session_part" not in tables:
        raise RuntimeError("This OpenCode database has an unsupported part schema.")

    part_cols = {row[1] for row in conn.execute("PRAGMA table_info(session_part)")}
    if not {"session_id", "message_id", "ordinal", "type", "data"}.issubset(part_cols):
        raise RuntimeError("This OpenCode database has an unsupported part schema.")

    has_messages = "session_message" in tables
    if has_messages:
        query = (
            "SELECT p.data FROM session_part p "
            "LEFT JOIN session_message m ON m.id = p.message_id AND m.session_id = p.session_id "
            "WHERE p.session_id = ? AND p.type = 'tool' "
            "ORDER BY COALESCE(m.seq, 0) DESC, COALESCE(m.time_created, p.time_created, 0) DESC, "
            "p.ordinal DESC, p.time_created DESC"
        )
    else:
        query = (
            "SELECT p.data FROM session_part p "
            "WHERE p.session_id = ? AND p.type = 'tool' "
            "ORDER BY p.ordinal DESC, p.time_created DESC"
        )

    for (raw,) in conn.execute(query, (session_id,)):
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            continue
        if not isinstance(data, dict):
            continue
        tool_name = data.get("name") or data.get("tool")
        if tool_name != "todowrite":
            continue
        state = data.get("state")
        if not isinstance(state, dict) or state.get("status") != "completed":
            continue
        metadata = state.get("metadata")
        inp = state.get("input")
        todos = None
        if isinstance(metadata, dict) and isinstance(metadata.get("todos"), list):
            todos = metadata.get("todos")
        elif isinstance(inp, dict) and isinstance(inp.get("todos"), list):
            todos = inp.get("todos")
        if todos is None:
            continue

        tasks: list[dict[str, str]] = []
        for item in todos:
            if not isinstance(item, dict):
                continue
            raw_title = item.get("content") or item.get("title") or item.get("subject")
            if not isinstance(raw_title, str) or not raw_title.strip():
                continue
            status = normalize_status(item.get("status"), allow_deleted=True)
            if status is None:
                continue
            item_id = str(item.get("id") or (len(tasks) + 1))
            tasks.append({"id": item_id, "title": raw_title.strip(), "status": status})
        return tasks

    return None


def load_opencode_chat_tasks(conn: sqlite3.Connection, session_id: str) -> list[dict[str, str]]:
    columns = {row[1] for row in conn.execute("PRAGMA table_info(session_message)")}
    if not {"id", "type", "seq", "session_id"}.issubset(columns):
        return []
    rows = conn.execute(
        "SELECT m.id, p.data FROM session_message m JOIN session_part p ON p.message_id = m.id "
        "WHERE m.session_id = ? AND p.session_id = m.session_id AND m.type = 'assistant' AND p.type = 'text' "
        "ORDER BY m.seq DESC, p.ordinal DESC LIMIT ?",
        (session_id, HISTORY_MESSAGES),
    ).fetchall()
    messages: dict[str, list[str]] = {}
    for message_id, raw in reversed(rows):
        try:
            part = json.loads(raw)
        except (ValueError, TypeError):
            continue
        if not isinstance(part, dict) or part.get("synthetic") or part.get("ignored"):
            continue
        text = part.get("text")
        if isinstance(text, str) and text.strip():
            messages.setdefault(message_id, []).append(text)
    return tasks_from_chat("\n".join(parts) for parts in messages.values())


def _uses_alternate_opencode_service(argv: Any) -> bool:
    if not isinstance(argv, list):
        return False
    for raw in argv:
        arg = str(raw).strip()
        for flag in STANDALONE_OR_ALT_FLAGS:
            if arg == flag or arg.startswith(f"{flag}="):
                return True
    return False


def _find_opencode_binary() -> str | None:
    found = shutil.which("opencode")
    if found:
        return found
    candidate = Path.home() / ".opencode" / "bin" / "opencode"
    if candidate.is_file():
        return str(candidate)
    return None


def _is_live_pid(pid: Any) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    try:
        return pid in prompts.process_tree(pid)
    except Exception:
        return False


def opencode_todo_config_state(payload: dict[str, Any], directory: str) -> str:
    if payload.get("skipConfigLookup"):
        return "unknown"
    if _uses_alternate_opencode_service(payload.get("argv")):
        return "unknown"
    if not _is_live_pid(payload.get("pid")):
        return "unknown"
    location_dir = directory or str(payload.get("cwd") or "")
    if not location_dir:
        return "unknown"
    binary = _find_opencode_binary()
    if not binary:
        return "unknown"
    try:
        proc = subprocess.run(
            [binary, "api", "config.get", "--param", f"location[directory]={location_dir}"],
            capture_output=True,
            text=True,
            timeout=3,
        )
    except Exception:
        return "unknown"
    if proc.returncode != 0:
        return "unknown"
    try:
        entries = json.loads(proc.stdout or "null")
    except (json.JSONDecodeError, TypeError):
        return "unknown"
    if not isinstance(entries, list):
        return "unknown"
    todo_enabled = False
    for entry in entries:
        if not isinstance(entry, dict) or entry.get("type") != "document":
            continue
        info = entry.get("info")
        if not isinstance(info, dict):
            continue
        experimental = info.get("experimental")
        if isinstance(experimental, dict) and isinstance(experimental.get("todo"), bool):
            todo_enabled = experimental["todo"]
    return "enabled" if todo_enabled else "off"


def opencode_result(payload: dict[str, Any]) -> dict[str, Any]:
    conn = prompts.connect()
    try:
        session = resolve_opencode_session(conn, payload)
        tasks = load_opencode_tasks(conn, session["id"])
        source = "opencode-todowrite"
        if tasks is None:
            tasks = load_opencode_chat_tasks(conn, session["id"])
            if tasks:
                source = "chat"
    finally:
        conn.close()

    session_dir = str(session.get("directory") or payload.get("cwd") or "")
    config_state = opencode_todo_config_state(payload, session_dir) if not tasks else "not_checked"
    return {
        "ok": True,
        "provider": "opencode",
        "session": {
            "id": session["id"],
            "title": session.get("title") or "OpenCode session",
            "directory": session_dir,
        },
        "source": source,
        "configState": config_state,
        "tasks": tasks,
        "summary": summarize(tasks),
    }


def resolve_copilot_tasks_session(state_dir: Path, pid: Any, argv: Any) -> Path:
    processes = prompts.process_tree(pid) if isinstance(pid, int) and pid > 0 else {}
    try:
        return prompts.resolve_copilot_session(state_dir, processes, None)
    except RuntimeError as error:
        if "More than one" in str(error):
            raise

    uuid_flag = extract_uuid_flag(argv, ("--session-id", "--resume", "-r"))
    if uuid_flag and (state_dir / uuid_flag).is_dir():
        return state_dir / uuid_flag
    if not isinstance(pid, int) or pid <= 0:
        raise RuntimeError("The focused Copilot terminal has no running process.")
    raise RuntimeError("Could not identify the focused Copilot session.")


def load_copilot_plan_tasks(plan_path: Path) -> list[dict[str, str]]:
    try:
        text = plan_path.read_text(encoding="utf-8")
    except OSError as error:
        raise RuntimeError(f"Could not read Copilot plan file: {error}") from error
    blocks = plan_updates(visible_markdown_lines(text), checkboxes_only=True)
    return [{**task, "id": str(index)} for index, task in enumerate(
        (task for block, _ in blocks for task in block), start=1,
    )]


def load_copilot_tasks(session_dir: Path) -> tuple[list[dict[str, str]], str]:
    db_path = session_dir / "session.db"
    if db_path.is_file():
        conn = sqlite3.connect(db_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5.0)
        try:
            has_todos = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'todos'"
            ).fetchone() is not None
            if has_todos:
                cols = {row[1] for row in conn.execute("PRAGMA table_info(todos)")}
                if {"id", "title", "status"}.issubset(cols):
                    order_by = "created_at, rowid" if "created_at" in cols else "rowid"
                    rows = conn.execute(f"SELECT id, title, status FROM todos ORDER BY {order_by}").fetchall()
                    tasks: list[dict[str, str]] = []
                    for item_id, title, raw_status in rows:
                        if not isinstance(title, str) or not title.strip():
                            continue
                        status = normalize_status(raw_status, allow_deleted=False)
                        tasks.append({
                            "id": str(item_id if item_id is not None else len(tasks) + 1),
                            "title": title.strip(),
                            "status": status or "pending",
                        })
                    return tasks, "copilot-sql"
        finally:
            conn.close()

    plan_path = session_dir / "plan.md"
    if plan_path.is_file():
        return load_copilot_plan_tasks(plan_path), "copilot-plan"

    return [], "copilot-none"


def load_copilot_chat_tasks(events_path: Path) -> list[dict[str, str]]:
    messages = []
    for event in recent_jsonl(events_path):
        if event.get("type") != "assistant.message" or event.get("agentId") or event.get("parentAgentTaskId"):
            continue
        data = event.get("data")
        if not isinstance(data, dict) or data.get("agentId") or data.get("parentAgentTaskId") or data.get("isSynthetic"):
            continue
        if data.get("phase") not in (None, "commentary", "final_answer"):
            continue
        text = data.get("content")
        if isinstance(text, str) and text.strip():
            messages.append(text)
    return tasks_from_chat(messages[-HISTORY_MESSAGES:])


def copilot_result(payload: dict[str, Any]) -> dict[str, Any]:
    state_dir = prompts.copilot_state_dir()
    session_dir = resolve_copilot_tasks_session(state_dir, payload.get("pid"), payload.get("argv"))
    tasks, source = load_copilot_tasks(session_dir)
    if not tasks:
        tasks = load_copilot_chat_tasks(session_dir / "events.jsonl")
        if tasks:
            source = "chat"
    return {
        "ok": True,
        "provider": "copilot",
        "session": {"id": session_dir.name, "title": prompts.copilot_title(session_dir)},
        "source": source,
        "configState": "unknown",
        "tasks": tasks,
        "summary": summarize(tasks),
    }


def resolve_claude_tasks_session(config: Path, payload: dict[str, Any]) -> tuple[str, str | None]:
    pid = payload.get("pid")
    if isinstance(pid, int) and pid > 0:
        direct = prompts.claude_live_session_id(config, pid)
        if direct:
            return direct, _claude_meta_name(config, pid, direct)
        try:
            tree = prompts.process_tree(pid)
        except Exception:
            tree = {}
        matches: list[tuple[str, str | None]] = []
        seen_ids: set[str] = set()
        for child_pid in tree:
            if child_pid == pid:
                continue
            sid = prompts.claude_live_session_id(config, child_pid)
            if sid and sid not in seen_ids:
                seen_ids.add(sid)
                matches.append((sid, _claude_meta_name(config, child_pid, sid)))
        if len(matches) == 1:
            return matches[0]
        if len(matches) > 1:
            raise RuntimeError("More than one Claude Code session is active in this terminal.")

    uuid_flag = extract_uuid_flag(payload.get("argv"), ("--session-id", "--resume", "-r"))
    if uuid_flag:
        return uuid_flag, None
    raise RuntimeError("Could not identify the focused Claude Code session.")


def _claude_meta_name(config: Path, pid: int, session_id: str) -> str | None:
    try:
        meta = json.loads((config / "herdr-plus-sessions" / f"{pid}.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if isinstance(meta, dict) and meta.get("sessionId") == session_id:
        name = meta.get("name")
        if isinstance(name, str) and name.strip():
            return name.strip()
    return None


def _claude_task_sort_key(path: Path) -> tuple[int, int, str]:
    if path.stem.isdigit():
        return (0, int(path.stem), path.name)
    return (1, 0, path.name)


def load_claude_tasks(config: Path, session_id: str) -> tuple[list[dict[str, str]], str]:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "-", session_id)
    tasks_dir = config / "tasks" / safe_id
    if tasks_dir.is_dir():
        tasks: list[dict[str, str]] = []
        files = sorted(
            (p for p in tasks_dir.iterdir() if p.is_file() and p.suffix == ".json" and not p.name.startswith(".")),
            key=_claude_task_sort_key,
        )
        for path in files:
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if not isinstance(data, dict):
                continue
            raw_title = data.get("subject") or data.get("title") or data.get("content")
            if not isinstance(raw_title, str) or not raw_title.strip():
                continue
            status = normalize_status(data.get("status"), allow_deleted=True)
            if status is None:
                continue
            tasks.append({
                "id": str(data.get("id") or path.stem),
                "title": raw_title.strip(),
                "status": status,
            })
        return tasks, "claude-tasks"

    legacy_file = config / "todos" / f"{session_id}-agent-{session_id}.json"
    if legacy_file.is_file():
        try:
            raw_data = json.loads(legacy_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return [], "claude-todos-legacy"
        items = raw_data if isinstance(raw_data, list) else (raw_data.get("todos") if isinstance(raw_data, dict) else None)
        if not isinstance(items, list):
            return [], "claude-todos-legacy"
        tasks = []
        for item in items:
            if not isinstance(item, dict):
                continue
            raw_title = item.get("content") or item.get("subject") or item.get("title")
            if not isinstance(raw_title, str) or not raw_title.strip():
                continue
            status = normalize_status(item.get("status"), allow_deleted=True)
            if status is None:
                continue
            tasks.append({
                "id": str(item.get("id") or (len(tasks) + 1)),
                "title": raw_title.strip(),
                "status": status,
            })
        return tasks, "claude-todos-legacy"

    return [], "claude-none"


def load_claude_fallback_tasks(config: Path, transcript: Path, session_id: str) -> tuple[list[dict[str, str]], str]:
    messages: dict[str, list[str]] = {}
    slug = None
    for index, entry in enumerate(recent_jsonl(transcript)):
        if (entry.get("type") not in ("assistant", "user") or entry.get("isSidechain") or entry.get("isMeta")
                or entry.get("isCompactSummary") or entry.get("parent_tool_use_id") or entry.get("isApiErrorMessage")
                or entry.get("sessionId", session_id) != session_id):
            continue
        candidate = entry.get("slug")
        if entry.get("sessionId") == session_id and isinstance(candidate, str) and re.fullmatch(r"[A-Za-z0-9_-]+", candidate):
            slug = candidate
        if entry["type"] != "assistant":
            continue
        message = entry.get("message")
        if not isinstance(message, dict) or message.get("role", "assistant") != "assistant":
            continue
        content = message.get("content")
        if not isinstance(content, (str, list)):
            continue
        text = content if isinstance(content, str) else "\n".join(
            part["text"] for part in content if isinstance(part, dict) and part.get("type") == "text"
            and isinstance(part.get("text"), str)
        )
        if text.strip():
            message_id = message.get("id") or entry.get("uuid") or index
            messages.setdefault(message_id, []).append(text)
    tasks = tasks_from_chat("\n".join(parts) for parts in list(messages.values())[-HISTORY_MESSAGES:])
    if tasks:
        return tasks, "chat"
    if slug:
        try:
            plan = (config / "plans" / f"{slug}.md").read_text(encoding="utf-8")
        except FileNotFoundError:
            return [], "claude-none"
        tasks = tasks_from_chat([plan])
        if tasks:
            return tasks, "claude-plan"
    return [], "claude-none"


def claude_result(payload: dict[str, Any]) -> dict[str, Any]:
    config = prompts.claude_config_dir()
    session_id, meta_name = resolve_claude_tasks_session(config, payload)
    tasks, source = load_claude_tasks(config, session_id)
    transcript = prompts.claude_session_file(config, session_id) if not tasks or not meta_name else None
    if not tasks and transcript:
        fallback, fallback_source = load_claude_fallback_tasks(config, transcript, session_id)
        if fallback:
            tasks, source = fallback, fallback_source
    title = meta_name or (prompts.claude_title(transcript) if transcript else "Claude session")
    return {
        "ok": True,
        "provider": "claude",
        "session": {"id": session_id, "title": title},
        "source": source,
        "configState": "unknown",
        "tasks": tasks,
        "summary": summarize(tasks),
    }


def main() -> int:
    try:
        payload = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
        if not isinstance(payload, dict):
            raise RuntimeError("Invalid request.")
        provider = payload.get("provider")
        if provider == "opencode":
            result = opencode_result(payload)
        elif provider == "copilot":
            result = copilot_result(payload)
        elif provider == "claude":
            result = claude_result(payload)
        else:
            raise RuntimeError("Unsupported agent provider.")
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
