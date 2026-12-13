#!/usr/bin/env python3
"""Read the latest answer, a selected answer, or the whole session, read-only.

Input (argv[1], JSON): {provider, sessionId, pid, titles, cwd, createdMs, list,
                        selection: {id, sessionId} | {scope: "session", sessionId}}
Output (stdout, JSON): see result() below.

Exact binding comes from a live process record: a Copilot `inuse.<pid>.lock`
or a Claude `sessions/<pid>.json`. A saved user choice is also accepted.
An argv session ID is only a hint: the agent can switch sessions after launch.
Runs on the agent's machine (locally, or remotely with `python3 -c`).
"""

from __future__ import annotations

import datetime
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys
from typing import Any

CONTEXT_MESSAGES = 6
CONTEXT_CHARS = 1500
HOME = os.path.expanduser("~")


def iso_ms(text: Any) -> int:
    if isinstance(text, (int, float)):
        return int(text)
    try:
        dt = datetime.datetime.fromisoformat(str(text).strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return 0


def norm(p: str) -> str:
    return os.path.normpath(os.path.expanduser(p)) if p else ""


def clip(text: str, n: int = CONTEXT_CHARS) -> str:
    text = (text or "").strip()
    return text if len(text) <= n else text[:n] + " …"


def jsonl(path: str, strict: bool = True):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if line.strip():
                    try:
                        yield json.loads(line)
                    except json.JSONDecodeError as e:
                        if strict:
                            raise ValueError("The session contains an incomplete or invalid record. Try Refresh.") from e
    except OSError:
        if strict:
            raise
        return


def descendants(pid: int | None) -> list[int]:
    if not pid:
        return []
    try:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return [pid]
    kids: dict[int, list[int]] = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            kids.setdefault(int(parts[1]), []).append(int(parts[0]))
    seen, todo = [], [int(pid)]
    while todo and len(seen) < 200:
        p = todo.pop()
        if p in seen:
            continue
        seen.append(p)
        todo.extend(kids.get(p, []))
    return seen


def clean_title(provider: str, raw: str) -> str:
    s = (raw or "").strip()
    s = re.sub(r"^OC\s*\|\s*", "", s, flags=re.I)
    s = re.sub(r"\s*-\s*(GitHub Copilot|Claude Code)$", "", s, flags=re.I)
    s = re.sub(r"^[^\w\[\(\"'`~./]+", "", s).strip()
    return re.sub(r"(…|\.\.\.)$", "", s).strip().lower()


def title_score(session_title: str, live: list[str], provider: str) -> int:
    t = (session_title or "").strip().lower()
    generic = {"opencode", "github copilot", "copilot", "claude", "claude code", "diagrams",
               "untitled", "untitled session", "copilot session", "claude session", "new session",
               "zsh", "bash", "fish", "~"}
    if not t or t in generic or t.startswith("new session - "):
        return 0
    best = 0
    for raw in live:
        body = clean_title(provider, raw)
        if not body or body in generic or body.startswith(("/", "~/")):
            continue
        truncated = re.search(r"(?:…|\.\.\.)(?:\s*-\s*(?:GitHub Copilot|Claude Code))?\s*$", raw, flags=re.I)
        if body == t and not truncated:
            return 3
        if len(body) >= 8 and t.startswith(body):
            best = max(best, 2 if truncated else 1)
    return best


# --------------------------------------------------------------------------- stores

def opencode_db() -> str | None:
    xdg = os.environ.get("XDG_DATA_HOME", os.path.join(HOME, ".local", "share"))
    for p in (os.path.join(xdg, "opencode", "opencode.db"),
              os.path.join(HOME, ".local", "share", "opencode", "opencode.db"),
              os.path.join(HOME, "Library", "Application Support", "opencode", "opencode.db")):
        if os.path.exists(p):
            return p
    return None


def oc_conn():
    db = opencode_db()
    return sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5.0) if db else None


def list_sessions(provider: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if provider == "opencode":
        conn = oc_conn()
        if conn:
            try:
                rows = conn.execute(
                    "SELECT id, title, directory, time_created, time_updated FROM session_v2 "
                    "WHERE time_archived IS NULL AND parent_id IS NULL ORDER BY time_updated DESC LIMIT 300").fetchall()
                out = [{"id": r[0], "title": r[1] or "", "cwd": norm(r[2] or ""), "created": int(r[3] or 0), "updated": int(r[4] or 0)} for r in rows]
            except sqlite3.Error:
                pass
            conn.close()
    elif provider == "copilot":
        root = os.path.join(HOME, ".copilot", "session-state")
        try:
            entries = sorted(os.scandir(root), key=lambda e: e.stat().st_mtime, reverse=True)[:300]
        except OSError:
            entries = []
        for e in entries:
            meta: dict[str, str] = {}
            try:
                with open(os.path.join(e.path, "workspace.yaml"), encoding="utf-8", errors="replace") as f:
                    for line in f:
                        if ":" in line and not line.startswith(" "):
                            k, v = line.split(":", 1)
                            meta[k.strip()] = v.strip().strip("\"'")
            except OSError:
                continue
            out.append({"id": meta.get("id") or e.name, "title": meta.get("name", ""), "cwd": norm(meta.get("cwd", "")),
                        "created": iso_ms(meta.get("created_at")), "updated": int(e.stat().st_mtime * 1000), "path": e.path})
    elif provider == "claude":
        root = os.path.join(HOME, ".claude", "projects")
        files = []
        try:
            for proj in os.scandir(root):
                if proj.is_dir():
                    files += [f for f in os.scandir(proj.path) if f.name.endswith(".jsonl")]
        except OSError:
            pass
        files.sort(key=lambda f: f.stat().st_mtime, reverse=True)
        for f in files[:200]:
            cwd, title, created = "", "", 0
            for i, o in enumerate(jsonl(f.path, strict=False)):
                cwd = cwd or o.get("cwd") or ""
                created = created or iso_ms(o.get("timestamp"))
                if o.get("type") in ("custom-title", "summary"):
                    title = o.get("customTitle") or o.get("summary") or title
                if i > 40:
                    break
            out.append({"id": f.name[:-6], "title": title, "cwd": norm(cwd), "created": created,
                        "updated": int(f.stat().st_mtime * 1000), "path": f.path})
    return out


def exact_from_pids(provider: str, pids: list[int]) -> str | None:
    if not pids:
        return None
    if provider == "copilot":
        root = os.path.join(HOME, ".copilot", "session-state")
        for pid in pids:
            try:
                for e in os.scandir(root):
                    if os.path.exists(os.path.join(e.path, f"inuse.{pid}.lock")):
                        return e.name
            except OSError:
                return None
    if provider == "claude":
        for pid in pids:
            p = os.path.join(HOME, ".claude", "sessions", f"{pid}.json")
            try:
                with open(p, encoding="utf-8") as f:
                    sid = json.load(f).get("sessionId")
                if sid:
                    return sid
            except (OSError, json.JSONDecodeError):
                continue
    return None


def resolve(req: dict[str, Any]) -> tuple[dict[str, Any] | None, str, list[dict[str, Any]]]:
    provider = req.get("provider")
    sessions = list_sessions(provider)
    by_id = {s["id"]: s for s in sessions}
    live_sid = exact_from_pids(provider, descendants(req.get("pid"))) if not req.get("list") else None
    sid = live_sid or req.get("sessionId")
    if sid:
        if sid in by_id:
            return by_id[sid], "exact", []
        if provider == "opencode" and sid == live_sid:
            return {"id": sid, "title": "", "cwd": ""}, "exact", []
        if provider == "copilot" and sid == live_sid:
            path = os.path.join(HOME, ".copilot", "session-state", sid)
            if os.path.isdir(path):
                return {"id": sid, "title": "", "cwd": "", "path": path}, "exact", []
        if provider == "claude" and sid == live_sid:
            for s in list_sessions("claude"):
                if s["id"] == sid:
                    return s, "exact", []
    cwd = norm(req.get("cwd") or "")
    created = int(req.get("createdMs") or 0)
    titles = [t for t in req.get("titles") or [] if isinstance(t, str)]
    scored = []
    verified_titles = []
    for s in sessions:
        title_rank = title_score(s.get("title", ""), titles, provider)
        if title_rank >= 2:
            verified_titles.append((title_rank, s))
        score = title_rank * 10
        if s["id"] == req.get("argvSessionId"):
            score += 1
        if cwd and s.get("cwd") == cwd:
            score += 3
        if created and s.get("updated", 0) >= created - 60_000:
            score += 2
        if created and abs(s.get("created", 0) - created) <= 120_000:
            score += 2
        if score or req.get("list"):
            scored.append((score, s.get("updated", 0), s))
    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    candidates = [{"id": s["id"], "title": s.get("title") or "(untitled)", "cwd": s.get("cwd", ""), "updated": s.get("updated", 0)} for _, _, s in scored[:6]]
    if not req.get("list"):
        top_rank = max((rank for rank, _ in verified_titles), default=0)
        top_titles = [s for rank, s in verified_titles if rank == top_rank]
        argv = by_id.get(req.get("argvSessionId"))
        if len(top_titles) == 1:
            return top_titles[0], "title", candidates
        if argv and (not top_titles or argv in top_titles):
            return argv, "argv", candidates
    # Unmarked title prefixes, folders and timestamps only sort the picker.
    return (scored[0][2] if scored else None), "guess", candidates


# --------------------------------------------------------------------------- turns

def turns_opencode(sid: str, live: bool = False, detail: str = "concise") -> tuple[list[dict[str, Any]], bool]:
    """Messages as {role, text, id, tools, done}. Returns (messages, ok)."""
    conn = oc_conn()
    if not conn:
        return [], False
    msgs: list[dict[str, Any]] = []
    try:
        parts: dict[str, list[tuple[str, Any]]] = {}
        for mid, ptype, data in conn.execute(
                "SELECT message_id, type, data FROM session_part WHERE session_id = ? AND type IN ('text','tool') ORDER BY message_id, ordinal", (sid,)):
            try:
                parts.setdefault(mid, []).append((ptype, json.loads(data)))
            except json.JSONDecodeError as e:
                raise ValueError("The session contains an invalid part record.") from e
        for mid, mtype, data in conn.execute(
                "SELECT id, type, data FROM session_message WHERE session_id = ? AND type IN ('user','assistant') ORDER BY seq", (sid,)):
            try:
                d = json.loads(data)
            except json.JSONDecodeError as e:
                raise ValueError("The session contains an invalid message record.") from e
            if mtype == "user":
                msgs.append({"role": "user", "text": d.get("text") or "", "id": mid, "at": iso_ms((d.get("time") or {}).get("created"))})
            else:
                inline = [(c.get("type"), c) for c in (d.get("content") or []) if isinstance(c, dict)]
                ps = inline or parts.get(mid, [])
                text = "\n".join(p.get("text", "") for t, p in ps if t == "text" and not p.get("synthetic"))
                tools = [p.get("name") or p.get("tool") or "tool" for t, p in ps if t == "tool"]
                done = d.get("finish") == "stop" and bool((d.get("time") or {}).get("completed"))
                message = {"role": "assistant", "text": text, "id": mid, "tools": tools, "done": done,
                           "final": d.get("finish") != "tool-calls", "at": iso_ms((d.get("time") or {}).get("created"))}
                if live:
                    message["activity"] = [tool_activity(p.get("name") or p.get("tool"), p.get("state") or {}, detail=detail)
                                           for t, p in ps if t == "tool"]
                msgs.append(message)
    except sqlite3.Error:
        return [], False
    finally:
        conn.close()
    return msgs, True


def turns_copilot(path: str, live: bool = False, detail: str = "concise") -> tuple[list[dict[str, Any]], bool]:
    ev_path = os.path.join(path, "events.jsonl")
    if not os.path.isfile(ev_path):
        return [], False
    msgs: list[dict[str, Any]] = []
    last_kind = None
    tool_calls = {}

    def finish_answer():
        if msgs and msgs[-1]["role"] == "assistant":
            msgs[-1]["done"] = msgs[-1]["final"] and last_kind in ("assistant.turn_end", "session.idle")

    for o in jsonl(ev_path):
        t, d = o.get("type"), o.get("data") or {}
        at = iso_ms(o.get("timestamp"))
        if t == "user.message":
            text = d.get("content") or ""
            if not text.strip():
                continue
            finish_answer()
            msgs.append({"role": "user", "text": text, "id": o.get("id"), "at": at})
            last_kind = t
        elif t == "assistant.message":
            reqs = d.get("toolRequests") or []
            if live:
                for request in reqs:
                    call_id = request.get("toolCallId") or request.get("id")
                    if call_id:
                        tool_calls[call_id] = (request.get("name"), request.get("arguments"), None)
            msgs.append({"role": "assistant", "text": d.get("content") or "", "id": d.get("messageId") or o.get("id"),
                         "tools": [r.get("name", "tool") for r in reqs], "final": not reqs, "done": False, "at": at})
            last_kind = t
        elif t in ("assistant.turn_start", "assistant.turn_end", "tool.execution_start", "tool.execution_complete", "abort", "session.idle"):
            last_kind = t
            if live and t == "tool.execution_start":
                call_id = d.get("toolCallId")
                name, arguments, _ = tool_calls.get(call_id, (None, None, None))
                tool_calls[call_id] = (d.get("toolName") or name, d.get("arguments") or arguments, d.get("toolName"))
            if live and t == "tool.execution_complete":
                name, arguments, legacy_name = tool_calls.pop(d.get("toolCallId"), (None, None, None))
                result = d.get("result") or {}
                success = d.get("success")
                status = "completed" if success is True else "error" if success is False else "finished"
                activity = tool_activity(name, {"status": status, "input": arguments, "legacyName": legacy_name,
                                                 "error": d.get("error"), "metadata": result,
                                                 "output": result.get("content") if isinstance(result, dict) else result}, detail=detail)
                msgs.append({"role": "tool", "activity": [activity], "id": o.get("id") or d.get("toolCallId"), "at": at})
    finish_answer()
    return msgs, True


def claude_text(content: Any) -> tuple[str, list[str], bool]:
    if isinstance(content, str):
        return content, [], False
    texts, tools, tool_result = [], [], False
    for p in content or []:
        if not isinstance(p, dict):
            continue
        if p.get("type") == "text":
            texts.append(p.get("text") or "")
        elif p.get("type") == "tool_use":
            tools.append(p.get("name") or "tool")
        elif p.get("type") == "tool_result":
            tool_result = True
    return "\n".join(texts), tools, tool_result


def turns_claude(path: str, live: bool = False, detail: str = "concise") -> tuple[list[dict[str, Any]], bool]:
    if not os.path.isfile(path):
        return [], False
    msgs: list[dict[str, Any]] = []
    tool_calls = {}
    for o in jsonl(path):
        if o.get("isSidechain") or o.get("isMeta"):
            continue
        m = o.get("message") or {}
        at = iso_ms(o.get("timestamp"))
        if o.get("type") == "user":
            text, _, tool_result = claude_text(m.get("content"))
            if live and tool_result:
                for part in m["content"]:
                    if not isinstance(part, dict) or part.get("type") != "tool_result":
                        continue
                    tool_id = part.get("tool_use_id")
                    result, _, _ = claude_text(part.get("content"))
                    name, arguments = tool_calls.pop(tool_id, (None, None))
                    activity = tool_activity(name, {
                        "status": "error" if part.get("is_error") else "completed", "output": result, "input": arguments,
                    }, detail=detail)
                    msgs.append({"role": "tool", "activity": [activity], "id": tool_id or o.get("uuid"), "at": at})
            if tool_result or not text.strip() or text.startswith(("<command-", "<local-command-")):
                continue
            msgs.append({"role": "user", "text": text, "id": o.get("uuid"), "at": at})
        elif o.get("type") == "assistant":
            text, tools, _ = claude_text(m.get("content"))
            stop = m.get("stop_reason")
            mid = m.get("id") or o.get("uuid")
            if live and isinstance(m.get("content"), list):
                for part in m["content"]:
                    if isinstance(part, dict) and part.get("type") == "tool_use":
                        tool_calls[part.get("id")] = (part.get("name"), part.get("input"))
            if msgs and msgs[-1]["role"] == "assistant" and msgs[-1]["id"] == mid:
                prev = msgs[-1]
                prev["text"] = "\n".join(x for x in (prev["text"], text) if x)
                prev["tools"] += tools
                prev["done"] = stop in ("end_turn", "stop_sequence")
            else:
                msgs.append({"role": "assistant", "text": text, "id": mid, "tools": tools,
                             "done": stop in ("end_turn", "stop_sequence"), "final": stop != "tool_use", "at": at})
    return msgs, True


CHECK_COMMAND = re.compile(
    r"(?:^|[;&|\n])\s*(?:[\w]+=[^\s]+\s+)*(?:"
    r"(?:npx\s+|uv\s+run\s+)?(?:pytest|vitest|jest|rspec|ctest|phpunit|xcodebuild|tsc)\b|"
    r"(?:make|npm|pnpm|yarn|cargo|dotnet|go|herdr-app)\s+(?:run\s+)?(?:test|check|lint|build)\b|"
    r"(?:node|bun|deno)\s+[^;&|\n]*(?:--test\b|\btest\b)|"
    r"python[\d.]*\s+[^;&|\n]*(?:\b(?:unittest|pytest)\b|\btests?/[^;&|\n]*\.py\b))", re.I,
)
CHECK_SUMMARY = re.compile(r"(?:\b(?:pass(?:ed)?|fail(?:ed)?|tests?\s+run|assertions?)\b|^\s*#?\s*(?:tests|suites|skipped|ok|not ok)\b)", re.I)
CHECK_OUTCOME = re.compile(
    r"(?:\b\d+\s+(?:pass(?:ed)?|fail(?:ed|ures?)?|errors?|skipped)\b|"
    r"\b(?:all(?:\s+\d+)?|the)\s+(?:tests?|checks?|suites?|specs?)\s+(?:passed|failed)\b|"
    r"\b(?:tests?|checks?|suites?|build|lint)\s+(?:passed|succeeded|failed)\b|"
    r"^\s*(?:OK|FAILED|PASS(?:ED)?|FAIL(?:ED)?)\b|"
    r"\bRan\s+\d+\s+tests?\b.*\bOK\b|"
    r"^\s*#\s*(?:pass|fail)\s+\d+|"
    r"^\s*(?:ok|not ok)\s+\d+)", re.I | re.M,
)
EDIT_TOOLS = {"edit", "write", "patch", "apply_patch", "str_replace", "create", "multiedit"}
DELEGATE_TOOLS = {"task", "agent", "spawn_agent", "run_subagent"}
HANDOFF_TOOLS = {"handoff", "switch_agent"}
REVIEW_TOOLS = {"review", "code_review", "review_code"}


def _compact_one_line(value: Any, limit: int = 220) -> str:
    return clip(re.sub(r"\s+", " ", str(value or "")).strip(), limit)


def _process_tool_target(arguments: dict[str, Any], state: dict[str, Any]) -> str:
    target = arguments.get("filePath") or arguments.get("file_path") or arguments.get("path") or arguments.get("file") or arguments.get("directory") or arguments.get("dir")
    pattern = arguments.get("pattern") or arguments.get("glob")
    query = arguments.get("query") or arguments.get("q")
    url = arguments.get("url")
    desc = arguments.get("description") or state.get("title") or arguments.get("summary")
    skill = arguments.get("skill") or arguments.get("id") or arguments.get("name")
    recipient = arguments.get("agent") or arguments.get("target") or arguments.get("recipient")
    if pattern and target:
        return _compact_one_line(f"{pattern} in {target}")
    if pattern:
        return _compact_one_line(pattern)
    if query and target:
        return _compact_one_line(f"{query} in {target}")
    if query:
        return _compact_one_line(query)
    if url:
        return _compact_one_line(url)
    if target:
        return _compact_one_line(target)
    if desc:
        return _compact_one_line(desc)
    if recipient:
        return _compact_one_line(recipient)
    if skill:
        return _compact_one_line(skill)
    return ""


def tool_activity(name: Any, state: dict[str, Any], detail: str = "concise") -> dict[str, str]:
    # Keep the previous representation for migrating existing cursors only.
    status = state.get("status") or "requested"
    output = state.get("output") or state.get("error") or ""
    legacy_output = state.get("output") or (state.get("error") if "legacyName" not in state else "") or ""
    evidence = clip(str(legacy_output), 500) if status in ("completed", "error", "finished") else ""
    legacy_name = state.get("legacyName", name) or "tool"
    legacy = f"{legacy_name} ({status})" + (f": {evidence}" if evidence else "")
    event = {"legacy": legacy, "evidence": ""}
    if status not in ("completed", "error", "finished"):
        return event
    name = name or "tool"
    kind = name.lower().rsplit(".", 1)[-1]
    arguments = state.get("input") or {}
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except ValueError:
            arguments = {}
    if not isinstance(arguments, dict):
        arguments = {}
    command = arguments.get("command") or arguments.get("cmd") or ""
    if isinstance(command, list):
        command = " ".join(map(str, command))
    command = str(command)
    target = arguments.get("filePath") or arguments.get("file_path") or arguments.get("path")
    patch_text = arguments.get("patchText") or arguments.get("patch_text")
    if not target and isinstance(patch_text, str):
        target = ", ".join(re.findall(r"^\*\*\* (?:Add|Update|Delete|Move to) File: (.+)$", patch_text, re.M)[:4])
    metadata = state.get("metadata") or {}
    exit_code = next((metadata[key] for key in ("exitCode", "exit_code", "exit")
                      if isinstance(metadata, dict) and type(metadata.get(key)) is int), None)
    failed = status == "error" or exit_code not in (None, 0)
    is_process = detail == "process"
    if command and CHECK_COMMAND.search(command):
        label = f"Check evidence: {clip(command, 300)}"
        lines = str(output).splitlines()
        # Suites often print outcomes after long logs; favor their result lines and the tail.
        summary = [line for line in lines if CHECK_SUMMARY.search(line)]
        head = clip("\n".join(lines[:2]), 350)
        tail = "\n".join((summary or lines)[-8:])[-650:].strip()
        evidence = f"{head}\n{tail}" if tail and tail not in head else head
        if is_process and exit_code is None:
            if CHECK_OUTCOME.search(str(output)):
                result = "outcome reported; no exit code"
            else:
                result = "outcome inconclusive; no exit code or check result"
        else:
            result = f"exit {exit_code}" if exit_code is not None else f"tool status: {status}"
        event["evidence"] = f"{label} ({result})" + (f"\n{evidence}" if evidence else "")
        return event
    if kind in DELEGATE_TOOLS:
        label = f"Delegation evidence: {clip(str(arguments.get('description') or arguments.get('prompt') or name), 300)}"
        evidence = clip(str(output), 700)
    elif is_process and (kind in HANDOFF_TOOLS or kind in REVIEW_TOOLS):
        descriptor = _process_tool_target(arguments, state) or clip(str(arguments.get("prompt") or name), 220)
        prefix = "Review" if kind in REVIEW_TOOLS else "Handoff"
        label = f"{prefix} evidence: {descriptor}"
        evidence = clip(str(output), 500)
    elif (kind in EDIT_TOOLS and target) or failed:
        label = f"{name}: {clip(str(command or target or state.get('title') or name), 300)}"
        evidence = clip(str(output), 500) if failed else ""
    elif is_process:
        descriptor = _compact_one_line(command) if command else _process_tool_target(arguments, state)
        label = f"{name}: {descriptor}" if descriptor else str(name)
        evidence = ""
    else:
        return event
    if is_process and exit_code is None and status != "error":
        result = status
    else:
        result = f"exit {exit_code}" if exit_code is not None else f"tool status: {status}"
    event["evidence"] = f"{label} ({result})" + (f"\n{evidence}" if evidence else "")
    return event


def turn_spans(msgs: list[dict[str, Any]]) -> list[tuple[int, int]]:
    starts = [i for i, m in enumerate(msgs) if m["role"] == "user" and m["text"].strip()]
    if not starts or starts[0] > 0:
        starts.insert(0, -1)
    return list(zip(starts, starts[1:] + [len(msgs)]))


def summarize_turn(msgs: list[dict[str, Any]], start: int, end: int) -> dict[str, Any]:
    turn = [m for m in msgs[start + 1:end] if m["role"] == "assistant"]
    texts = [m["text"].strip() for m in turn if m["text"].strip()]
    earlier = []
    for m in reversed(msgs[:max(start, 0)]):
        if m["text"].strip():
            earlier.append({"role": m["role"], "text": clip(m["text"])})
            if len(earlier) == CONTEXT_MESSAGES:
                break
    tools: dict[str, int] = {}
    for m in turn:
        for t in m.get("tools", []):
            tools[t] = tools.get(t, 0) + 1
    return {
        "prompt": msgs[start]["text"].strip() if start >= 0 else "",
        "answer": "\n\n".join(texts),
        "final": texts[-1] if texts else "",
        "answerId": turn[-1]["id"] if turn else None,
        "complete": bool(turn) and bool(turn[-1].get("done")) and bool(texts),
        "tools": tools,
        "context": earlier[::-1],
    }


def latest_turn(msgs: list[dict[str, Any]]) -> dict[str, Any]:
    return summarize_turn(msgs, *turn_spans(msgs)[-1])


def summarize_session(msgs: list[dict[str, Any]]) -> dict[str, Any]:
    transcript = [
        f"{message['role'].upper()}:\n{text}"
        for message in msgs
        if (text := str(message.get("text") or "").strip())
    ]
    answer = "\n\n".join(transcript)
    tools: dict[str, int] = {}
    for message in msgs:
        for tool in message.get("tools", []):
            name = str(tool or "tool")
            tools[name] = tools.get(name, 0) + 1
    latest = latest_turn(msgs)
    fingerprint = hashlib.sha256(json.dumps(
        [answer, tools], ensure_ascii=False, sort_keys=True,
    ).encode("utf-8")).hexdigest()
    return {
        "scope": "session",
        "prompt": "",
        "answer": answer,
        "final": latest["final"],
        "answerId": f"session:{fingerprint}",
        "complete": latest["complete"],
        "tools": tools,
        "context": [],
    }


def live_digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()


def legacy_hash(text: str) -> int:
    # Must match legacyTranscriptMarker in progress.js. Only used once for v1 migration.
    digest = 2166136261
    for character in text:
        digest = ((digest ^ ord(character)) * 16777619) & 0xffffffff
    return digest


def live_records(msgs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    records = []
    occurrences = {}
    for message in msgs:
        role = message["role"].upper()
        text = str(message.get("text") or "").strip()
        base = f"{role}:\n{text}" if text and role != "TOOL" else ""
        activity = message.get("activity", [])
        legacy_tools = [event["legacy"] for event in activity] if "activity" in message else message.get("tools", [])
        if role == "TOOL":
            legacy = "TOOL:\n" + (legacy_tools[0] if legacy_tools else text)
        else:
            legacy = "\n".join(filter(None, [base, "\n".join(f"TOOL: {name}" for name in legacy_tools)]))
        if not legacy:
            continue
        evidence = [event["evidence"] for event in activity if event["evidence"]]
        body = "\n".join(filter(None, [base, *evidence]))
        # IDs survive transcript revisions and compaction. Content is a fallback
        # only for providers/records that supply no ID.
        key = f"{role}:{message.get('id') or live_digest(legacy)}"
        occurrences[key] = occurrences.get(key, 0) + 1
        records.append({"id": live_digest(f"{key}:{occurrences[key]}")[:32], "text": body, "base": base, "legacy": legacy,
                        "at": message.get("at") or 0, "settled": role != "ASSISTANT" or message.get("done")})
    return records


def live_cursor(records: list[dict[str, Any]], index: int, offset: int, watermark: int = 0) -> dict[str, Any]:
    # Keep half the slots for meaningful records even after a burst of tool chatter.
    recent = set(range(max(0, index - 7), index + 1))
    for i in range(index - 8, max(-1, index - 128), -1):
        if len(recent) == 16:
            break
        if records[i]["text"]:
            recent.add(i)
    anchors = []
    for i in sorted(recent):
        record = records[i]
        length = offset if i == index else len(record["text"])
        anchors.append([record["id"], length, live_digest(record["text"][:length])])
    return {"format": 2, "anchors": anchors, "at": max(watermark, max((r["at"] for r in records[:index + 1]), default=0))}


def migrate_progress_evidence(records, cursor, positions):
    """Translate already consumed evidence without replaying old tools or moving past new text."""
    anchors = []
    for key, length, digest in cursor["anchors"]:
        if key in positions:
            record = records[positions[key]]
            legacy = record["legacy"]
            if length == len(legacy) and live_digest(legacy) == digest:
                length = len(record["text"])
                digest = live_digest(record["text"])
        anchors.append([key, length, digest])
    return {**cursor, "format": 2, "anchors": anchors}


def migrate_live_cursor(records: list[dict[str, Any]], marker: dict[str, int]) -> dict[str, Any] | None:
    bases = [(i, record["base"]) for i, record in enumerate(records) if record["base"]]
    transcript = "\n\n".join(base for _, base in bases)
    remaining = marker["length"]
    if remaining > len(transcript) or legacy_hash(transcript[:remaining]) != marker["hash"]:
        return None
    for i, base in bases:
        if remaining <= len(base):
            # When new text has been added to this record, start at the old
            # boundary. Skip newly exposed historical tools on complete records.
            offset = remaining if remaining < len(base) else len(records[i]["text"])
            return live_cursor(records, i, offset)
        remaining -= len(base) + 2
    return None


def take_live_text(body: str, budget: int) -> str:
    encoded = body.encode("utf-16-le", errors="replace")
    return body if len(encoded) <= budget * 2 else encoded[:budget * 2].decode("utf-16-le", errors="ignore")


def live_revision(records, cursor, positions):
    """Revisit a changed recent record without rewinding the main cursor."""
    anchors = cursor["anchors"]
    for i, (key, length, digest) in enumerate(anchors[:-1]):
        if key not in positions:
            continue
        position = positions[key]
        record = records[position]
        body = record["text"]
        same_prefix = live_digest(body[:length]) == digest
        if same_prefix and len(body) == length:
            continue
        offset = length if same_prefix else 0
        header = "[New evidence for an earlier activity record]\n" if body else ""
        delta = header + take_live_text(body[offset:], 40000 - len(header))
        end = offset + len(delta) - len(header)
        updated = [*anchors[:i], [key, end, live_digest(body[:end])], *anchors[i + 1:]]
        next_cursor = {**cursor, "anchors": updated}
        return {"id": live_digest(json.dumps(next_cursor) + delta), "delta": delta, "cursor": next_cursor,
                "gap": False, "hasRecords": True, "settled": position < len(records) - 1 or bool(record["settled"])}
    return None


def live_activity(msgs: list[dict[str, Any]], previous: dict[str, Any]) -> dict[str, Any]:
    records = live_records(msgs)
    cursor = previous.get("cursor")
    legacy = previous.get("legacy")
    if not cursor and legacy:
        cursor = migrate_live_cursor(records, legacy)
    gap = bool(legacy and not cursor)
    index, offset = 0, 0
    watermark = cursor.get("at", 0) if cursor else 0
    positions = {record["id"]: i for i, record in enumerate(records)}
    if cursor and cursor.get("format") != 2:
        cursor = migrate_progress_evidence(records, cursor, positions)
    known = {anchor[0]: anchor[1:] for anchor in cursor["anchors"]} if cursor else {}
    if known:
        if next(reversed(known)) in positions:
            revision = live_revision(records, cursor, positions)
            if revision:
                return revision
        overlap = next((positions[key] for key in reversed(known) if key in positions), None)
        if overlap is None:
            gap = True
            if watermark and all(record["at"] for record in records):
                index = next((i for i, record in enumerate(records) if record["at"] > watermark), len(records))
            else:
                index = max(0, len(records) - 12)
        else:
            index = overlap
            length, digest = known[records[index]["id"]]
            if live_digest(records[index]["text"][:length]) == digest:
                offset = length
                if offset == len(records[index]["text"]):
                    index, offset = index + 1, 0
    elif gap:
        index = max(0, len(records) - 12)

    # UTF-16 budgeting matches the JavaScript prompt limit, including emoji.
    budget = 40000 if previous.get("initialized") else 160000
    fragments = []
    end = None
    while index < len(records) and budget > 4:
        record = records[index]
        body = record["text"][offset:]
        if not body:
            end = (index, offset)
            index, offset = index + 1, 0
            continue
        # Don't hold settled milestones behind an actively changing tail.
        if fragments and index == len(records) - 1 and not record["settled"] and previous.get("initialized"):
            break
        if offset:
            header = "[Continuation of the previous activity record]\n"
        elif record["id"] in known:
            header = "[Revision to an earlier activity record]\n"
        else:
            header = "\n\n" if fragments else ""
        budget -= len(header)
        if budget <= 0:
            break
        part = take_live_text(body, budget)
        if not part:
            break
        fragments.append(header + part)
        end = (index, offset + len(part))
        budget -= len(part.encode("utf-16-le", errors="replace")) // 2
        if len(part) < len(body):
            break
        index, offset = index + 1, 0

    delta = "".join(fragments)
    if end is None:
        return {"cursor": cursor, "gap": gap, "hasRecords": bool(records), "delta": ""}
    last = records[end[0]]
    next_cursor = live_cursor(records, *end, watermark)
    return {
        "id": live_digest(json.dumps(next_cursor) + delta), "delta": delta, "cursor": next_cursor,
        "gap": gap, "hasRecords": True,
        "settled": end[0] < len(records) - 1 or bool(last["settled"]),
    }


def completed_answers(msgs: list[dict[str, Any]], spans: list[tuple[int, int]]) -> list[dict[str, Any]]:
    choices = []
    for number, (start, end) in reversed(list(enumerate(spans, 1))):
        assistants = [m for m in msgs[start + 1:end] if m["role"] == "assistant"]
        if not assistants or not assistants[-1].get("done") or not assistants[-1].get("id"):
            continue
        final = next((m["text"] for m in reversed(assistants) if m["text"].strip()), "")
        if final:
            label = msgs[start]["text"] if start >= 0 else final
            choices.append({"id": assistants[-1]["id"], "turn": number, "label": clip(re.sub(r"\s+", " ", label), 96)})
    return choices


def run(req: dict[str, Any]) -> dict[str, Any]:
    provider = req.get("provider")
    if provider not in ("opencode", "copilot", "claude"):
        return {"ok": False, "reason": "unsupported", "error": f"No session reader for {provider or 'this program'}."}
    if req.get("list"):
        _, _, candidates = resolve({**req, "sessionId": None, "pid": None})
        return {"ok": True, "candidates": candidates}
    session, match, candidates = resolve(req)
    if not session:
        return {"ok": False, "reason": "no-session", "error": "No matching session was found.", "candidates": candidates}
    if match == "guess":
        return {"ok": False, "reason": "unverified-session", "candidates": candidates}
    scope = req.get("scope")
    live = scope in ("live", "live-process")
    extra = {"detail": "process"} if scope == "live-process" else {}
    if provider == "opencode":
        msgs, ok = turns_opencode(session["id"], live, **extra)
    elif provider == "copilot":
        msgs, ok = turns_copilot(session.get("path") or os.path.join(HOME, ".copilot", "session-state", session["id"]), live, **extra)
    else:
        msgs, ok = turns_claude(session.get("path", ""), live, **extra)
    if not ok:
        return {"ok": False, "reason": "unreadable", "error": "The session store could not be read."}
    meta = {"provider": provider, "match": match, "candidates": candidates,
            "session": {"id": session["id"], "title": session.get("title", ""), "cwd": session.get("cwd", "")}}
    if live:
        previous = (req.get("liveCursors") or {}).get(session["id"], {})
        return {"ok": True, **meta, "activity": live_activity(msgs, previous)}
    spans = turn_spans(msgs)
    choices = completed_answers(msgs, spans)
    meta["answers"] = choices
    selection = req.get("selection") or {}
    if req.get("scope") == "session":
        return {"ok": True, **meta, "selection": {"scope": "session", "sessionId": session["id"]}, **summarize_session(msgs)}
    if selection.get("scope") == "session":
        if session["id"] == selection.get("sessionId"):
            return {"ok": True, **meta, "selection": selection, **summarize_session(msgs)}
        if req.get("requireSelection"):
            return {"ok": False, **meta, "selection": selection, "reason": "answer-unavailable"}
    if selection:
        chosen = next((item for item in choices if item["id"] == selection.get("id")), None)
        if session["id"] == selection.get("sessionId"):
            if chosen:
                return {"ok": True, **meta, "selection": selection, "scope": "answer",
                        **summarize_turn(msgs, *spans[chosen["turn"] - 1])}
            return {"ok": False, **meta, "selection": selection, "reason": "answer-unavailable"}
        if req.get("requireSelection"):
            return {"ok": False, **meta, "selection": selection, "reason": "answer-unavailable"}
    return {"ok": True, **meta, "selection": None, "scope": "answer", **summarize_turn(msgs, *spans[-1])}


def main() -> int:
    try:
        req = json.loads(sys.argv[1] if len(sys.argv) > 1 else sys.stdin.read())
        print(json.dumps(run(req)))
    except Exception as e:  # report, never crash silently
        print(json.dumps({"ok": False, "reason": "error", "error": str(e)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
