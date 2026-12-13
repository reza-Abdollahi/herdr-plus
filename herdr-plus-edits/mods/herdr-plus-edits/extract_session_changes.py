#!/usr/bin/env python3
"""Extract cumulative per-file changes for an agent session and its sub-agents.

Zero git dependencies: reconstructs S_0 -> S_k purely from recorded tool
operations in OpenCode (opencode.db), Copilot CLI (events.jsonl), and
Claude Code (projects/*.jsonl).
"""

from __future__ import annotations

import datetime
import difflib
import hashlib
import json
import os
import re
import sqlite3
import sys
from typing import Any

MAX_DIFF_ROWS = 5000
CONTEXT_LINES = 3


def split_lines(text: str | None) -> list[str]:
    if not text:
        return []
    return text.splitlines()


def norm_path(raw: str, cwd: str = "", home_dir: str | None = None) -> str:
    if not raw:
        return ""
    p = raw.strip()
    if p == "~":
        p = home_dir or os.path.expanduser("~")
    elif p.startswith("~/"):
        h = home_dir or os.path.expanduser("~")
        p = os.path.join(h, p[2:])
    if not os.path.isabs(p) and cwd:
        p = os.path.join(cwd, p)
    return os.path.normpath(p)


def parse_iso_ms(text: Any) -> int | None:
    if isinstance(text, (int, float)):
        return int(text)
    if not isinstance(text, str) or not text.strip():
        return None
    try:
        dt = datetime.datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def unquote_yaml(val: str) -> str:
    val = val.strip()
    if len(val) >= 2 and (
        (val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")
    ):
        inner = val[1:-1]
        if val[0] == '"':
            inner = inner.replace('\\"', '"').replace("\\\\", "\\")
        else:
            inner = inner.replace("''", "'")
        return inner
    return val


def clean_live_title(provider: str | None, raw: str | None) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if provider == "opencode":
        s = re.sub(r"^OC\s*\|\s*", "", s, flags=re.IGNORECASE)
    elif provider == "copilot":
        s = re.sub(r"\s*-\s*GitHub Copilot$", "", s, flags=re.IGNORECASE)
    # Strip leading spinner/status glyphs while keeping letters/numbers/brackets/quotes
    s = re.sub(r"^[^\w\[\(\"'`~./]+", "", s, flags=re.UNICODE).strip()
    return s


def title_match_score(session_title: str | None, live_titles: list[str], provider: str | None) -> int:
    target = (session_title or "").strip()
    if not target or target == "Untitled session":
        return 0
    target_lower = target.lower()
    best = 0
    for raw in live_titles:
        cleaned = clean_live_title(provider, raw)
        if not cleaned:
            continue
        truncated = cleaned.endswith("…") or cleaned.endswith("...")
        body = re.sub(r"(…|\.\.\.)$", "", cleaned).strip().lower()
        if not body:
            continue
        if body == target_lower:
            return 2
        if truncated and len(body) >= 8 and target_lower.startswith(body):
            best = max(best, 1)
    return best


# ---------------------------------------------------------------------------
# Unified diff hunk parsers
# ---------------------------------------------------------------------------

_HUNK_HDR_RE = re.compile(r"^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@")


def parse_unified_hunks(patch_text: str | None) -> list[dict[str, Any]]:
    if not patch_text:
        return []
    hunks: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    for line in patch_text.splitlines():
        m = _HUNK_HDR_RE.match(line)
        if m:
            if cur is not None:
                hunks.append(cur)
            cur = {
                "old_start": int(m.group(1)),
                "old_count": int(m.group(2)) if m.group(2) is not None else 1,
                "new_start": int(m.group(3)),
                "new_count": int(m.group(4)) if m.group(4) is not None else 1,
                "lines": [],
            }
            continue
        if cur is not None:
            if line.startswith((" ", "+", "-")):
                cur["lines"].append((line[0], line[1:]))
            elif line.startswith("\\"):
                # "\ No newline at end of file"
                continue
            elif line.startswith(("Index:", "===", "--- ", "+++ ", "diff --git ")):
                hunks.append(cur)
                cur = None
    if cur is not None:
        hunks.append(cur)
    return hunks


def parse_structured_patch(structured: Any) -> list[dict[str, Any]]:
    if not isinstance(structured, list):
        return []
    hunks: list[dict[str, Any]] = []
    for item in structured:
        if not isinstance(item, dict):
            continue
        lines_out: list[tuple[str, str]] = []
        for raw in item.get("lines") or []:
            if not isinstance(raw, str) or not raw:
                continue
            if raw[0] in (" ", "+", "-"):
                lines_out.append((raw[0], raw[1:]))
        hunks.append(
            {
                "old_start": int(item.get("oldStart", 1)),
                "old_count": int(item.get("oldLines", 0)),
                "new_start": int(item.get("newStart", 1)),
                "new_count": int(item.get("newLines", 0)),
                "lines": lines_out,
            }
        )
    return hunks


def parse_apply_patch_sections(patch_text: str | None) -> list[dict[str, Any]]:
    """Parse Codex/OpenCode `*** Begin Patch` text into per-file ops."""
    if not patch_text:
        return []
    sections: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    cur_hunk: dict[str, Any] | None = None

    def flush_hunk() -> None:
        nonlocal cur_hunk
        if cur is not None and cur_hunk is not None:
            cur_hunk["old_count"] = sum(1 for k, _ in cur_hunk["lines"] if k in (" ", "-"))
            cur_hunk["new_count"] = sum(1 for k, _ in cur_hunk["lines"] if k in (" ", "+"))
            cur["hunks"].append(cur_hunk)
            cur_hunk = None

    def flush_cur() -> None:
        nonlocal cur
        flush_hunk()
        if cur is not None:
            sections.append(cur)
            cur = None

    for line in patch_text.splitlines():
        if line.startswith("*** Begin Patch"):
            continue
        if line.startswith("*** End Patch"):
            flush_cur()
            break
        if line.startswith("*** Add File: "):
            flush_cur()
            cur = {"kind": "create", "path": line[len("*** Add File: "):].strip(), "add_lines": [], "hunks": []}
            continue
        if line.startswith("*** Delete File: "):
            flush_cur()
            cur = {"kind": "delete", "path": line[len("*** Delete File: "):].strip(), "hunks": []}
            continue
        if line.startswith("*** Update File: "):
            flush_cur()
            cur = {"kind": "edit", "path": line[len("*** Update File: "):].strip(), "hunks": []}
            continue
        if line.startswith("*** Move to: ") and cur is not None:
            cur["move_to"] = line[len("*** Move to: "):].strip()
            continue
        if cur is None:
            continue
        if cur["kind"] == "create":
            if line.startswith("+"):
                cur["add_lines"].append(line[1:])
            elif not line.startswith("@@"):
                cur["add_lines"].append(line)
            continue
        m = _HUNK_HDR_RE.match(line)
        if m:
            flush_hunk()
            cur_hunk = {
                "old_start": int(m.group(1)),
                "old_count": int(m.group(2)) if m.group(2) is not None else 1,
                "new_start": int(m.group(3)),
                "new_count": int(m.group(4)) if m.group(4) is not None else 1,
                "lines": [],
            }
            continue
        if line.startswith("@@"):
            # Unnumbered `@@` or `@@ def foo():` in apply_patch
            flush_hunk()
            cur_hunk = {
                "old_start": None,
                "old_count": 0,
                "new_start": None,
                "new_count": 0,
                "lines": [],
                "context_hint": line[2:].strip(),
            }
            continue
        if cur_hunk is None:
            if line.startswith((" ", "+", "-")):
                cur_hunk = {"old_start": None, "old_count": 0, "new_start": None, "new_count": 0, "lines": []}
        if cur_hunk is not None and line.startswith((" ", "+", "-")):
            cur_hunk["lines"].append((line[0], line[1:]))

    flush_cur()
    return sections


def parse_git_style_blocks(text: str | None) -> list[dict[str, Any]]:
    """Parse `diff --git` or `Index:` blocks without invoking any git binary."""
    if not text:
        return []
    blocks: list[dict[str, Any]] = []
    cur_path: str | None = None
    cur_lines: list[str] = []
    cur_kind = "edit"

    def flush() -> None:
        nonlocal cur_path, cur_lines, cur_kind
        if cur_path is not None:
            hunks = parse_unified_hunks("\n".join(cur_lines))
            blocks.append({"path": cur_path, "kind": cur_kind, "hunks": hunks})
        cur_path = None
        cur_lines = []
        cur_kind = "edit"

    for line in text.splitlines():
        if line.startswith("diff --git "):
            flush()
            # Format: diff --git a/path b/path
            parts = line.split(" b/", 1)
            if len(parts) == 2:
                raw_p = parts[1].strip()
                cur_path = "/" + raw_p if not raw_p.startswith("/") and parts[0].startswith("diff --git a/Users/") else raw_p
            continue
        if line.startswith("Index: "):
            flush()
            cur_path = line[len("Index: "):].strip()
            continue
        if line.startswith("new file mode"):
            cur_kind = "create"
        elif line.startswith("deleted file mode"):
            cur_kind = "delete"
        elif line.startswith("--- /dev/null"):
            cur_kind = "create"
        elif line.startswith("+++ /dev/null"):
            cur_kind = "delete"
        elif cur_path is None and line.startswith("+++ "):
            p = line[4:].strip()
            if p.startswith("b/"):
                p = p[2:]
            if p != "/dev/null":
                cur_path = p
        cur_lines.append(line)
    flush()
    return blocks


def strip_read_line_numbers(text: str) -> tuple[str, int | None, int | None]:
    """Strip OpenCode `Read file <path>, lines a-b\n1: ...` prefixes."""
    lines = text.splitlines()
    start_ln = None
    end_ln = None
    if lines and lines[0].startswith("Read file "):
        m = re.search(r"lines\s+(\d+)-(\d+)", lines[0])
        if m:
            start_ln = int(m.group(1))
            end_ln = int(m.group(2))
        lines = lines[1:]
    out: list[str] = []
    prefix_re = re.compile(r"^\d+:\s?(.*)$")
    for ln in lines:
        m = prefix_re.match(ln)
        if m:
            out.append(m.group(1))
        else:
            out.append(ln)
    return "\n".join(out), start_ln, end_ln


# ---------------------------------------------------------------------------
# Store discovery & indexing
# ---------------------------------------------------------------------------

def resolve_store_roots(store_roots: dict[str, Any] | None) -> dict[str, Any]:
    if store_roots is not None:
        return {
            "opencodeDb": store_roots.get("opencodeDb"),
            "copilotDir": store_roots.get("copilotDir"),
            "claudeProjectsDir": store_roots.get("claudeProjectsDir"),
            "claudeHistory": store_roots.get("claudeHistory"),
        }
    xdg = os.environ.get("XDG_DATA_HOME", os.path.expanduser("~/.local/share"))
    oc_candidates = [
        os.path.join(xdg, "opencode", "opencode.db"),
        os.path.expanduser("~/.local/share/opencode/opencode.db"),
        os.path.expanduser("~/Library/Application Support/opencode/opencode.db"),
    ]
    oc_db = next((p for p in oc_candidates if os.path.exists(p)), None)
    cp_dir = os.path.expanduser("~/.copilot/session-state")
    cl_proj = os.path.expanduser("~/.claude/projects")
    cl_hist = os.path.expanduser("~/.claude/history.jsonl")
    return {
        "opencodeDb": oc_db,
        "copilotDir": cp_dir if os.path.isdir(cp_dir) else None,
        "claudeProjectsDir": cl_proj if os.path.isdir(cl_proj) else None,
        "claudeHistory": cl_hist if os.path.isfile(cl_hist) else None,
    }


class StoreIndex:
    def __init__(self, roots: dict[str, Any], home_dir: str | None = None):
        self.roots = roots
        self.home_dir = home_dir or os.path.expanduser("~")
        self._oc_conn: sqlite3.Connection | None = None
        self._oc_table: str | None = None
        self._sessions_cache: dict[str, list[dict[str, Any]]] = {}
        self._claude_history: dict[str, str] | None = None

    def close(self) -> None:
        if self._oc_conn is not None:
            try:
                self._oc_conn.close()
            except Exception:
                pass
            self._oc_conn = None

    def oc_conn(self) -> tuple[sqlite3.Connection | None, str | None]:
        db_path = self.roots.get("opencodeDb")
        if not db_path or not os.path.exists(db_path):
            return None, None
        if self._oc_conn is None:
            self._oc_conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
            for table in ("session_v2", "session"):
                try:
                    self._oc_conn.execute(f"SELECT 1 FROM {table} LIMIT 1")
                    self._oc_table = table
                    break
                except sqlite3.OperationalError:
                    continue
        return self._oc_conn, self._oc_table

    def list_sessions(self, provider: str) -> list[dict[str, Any]]:
        if provider in self._sessions_cache:
            return self._sessions_cache[provider]
        out: list[dict[str, Any]] = []
        if provider == "opencode":
            conn, table = self.oc_conn()
            if conn and table:
                try:
                    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                    has_archived = "time_archived" in cols
                    has_parent = "parent_id" in cols
                    sel_parent = "parent_id" if has_parent else "NULL AS parent_id"
                    where = "WHERE time_archived IS NULL" if has_archived else ""
                    rows = conn.execute(
                        f"SELECT id, {sel_parent}, title, directory, time_created, time_updated "
                        f"FROM {table} {where} ORDER BY time_updated DESC LIMIT 1000"
                    ).fetchall()
                    for sid, pid, title, cwd, tc, tu in rows:
                        out.append(
                            {
                                "provider": "opencode",
                                "id": sid,
                                "parent_id": pid,
                                "title": (title or "").strip() or "Untitled session",
                                "cwd": norm_path(cwd or "", "", self.home_dir) if cwd else "",
                                "created_ms": int(tc or 0),
                                "updated_ms": int(tu or tc or 0),
                            }
                        )
                except Exception:
                    pass
        elif provider == "copilot":
            cp_dir = self.roots.get("copilotDir")
            if cp_dir and os.path.isdir(cp_dir):
                try:
                    for entry in os.scandir(cp_dir):
                        if not entry.is_dir():
                            continue
                        ws = os.path.join(entry.path, "workspace.yaml")
                        ev = os.path.join(entry.path, "events.jsonl")
                        data: dict[str, str] = {}
                        if os.path.isfile(ws):
                            try:
                                with open(ws, "r", encoding="utf-8", errors="replace") as f:
                                    for line in f:
                                        if ":" in line:
                                            k, v = line.split(":", 1)
                                            data[k.strip()] = unquote_yaml(v)
                            except OSError:
                                pass
                        if not data and not os.path.isfile(ev):
                            continue
                        sid = data.get("id") or entry.name
                        title = (data.get("name") or "").strip()
                        cwd = data.get("cwd", "")
                        created_ms = parse_iso_ms(data.get("created_at"))
                        updated_ms = parse_iso_ms(data.get("updated_at"))
                        first_user_msg = ""
                        if os.path.isfile(ev) and (not title or created_ms is None or not cwd):
                            try:
                                st = os.stat(ev)
                                if updated_ms is None:
                                    updated_ms = int(st.st_mtime * 1000)
                                with open(ev, "r", encoding="utf-8", errors="replace") as ef:
                                    for line in ef:
                                        if not line.strip():
                                            continue
                                        try:
                                            obj = json.loads(line)
                                        except Exception:
                                            continue
                                        ts = parse_iso_ms(obj.get("timestamp"))
                                        if ts is not None:
                                            if created_ms is None or ts < created_ms:
                                                created_ms = ts
                                            if updated_ms is None or ts > updated_ms:
                                                updated_ms = ts
                                        etype = obj.get("type")
                                        edata = obj.get("data") or {}
                                        if etype == "session.start" and not cwd:
                                            cwd = (edata.get("context") or {}).get("cwd") or edata.get("cwd") or cwd
                                        elif etype == "user.message" and not first_user_msg:
                                            c = edata.get("content", "")
                                            if isinstance(c, str) and c.strip():
                                                first_user_msg = c.strip()
                                                if not title:
                                                    title = first_user_msg.splitlines()[0][:100]
                            except OSError:
                                pass
                        out.append(
                            {
                                "provider": "copilot",
                                "id": sid,
                                "parent_id": None,
                                "title": title or "Copilot session",
                                "cwd": norm_path(cwd, "", self.home_dir) if cwd else "",
                                "created_ms": created_ms or 0,
                                "updated_ms": updated_ms or created_ms or 0,
                                "path": entry.path,
                            }
                        )
                except OSError:
                    pass
        elif provider == "claude":
            cl_proj = self.roots.get("claudeProjectsDir")
            hist = self.load_claude_history()
            if cl_proj and os.path.isdir(cl_proj):
                try:
                    for proj in os.scandir(cl_proj):
                        if not proj.is_dir():
                            continue
                        for f_entry in os.scandir(proj.path):
                            if not f_entry.name.endswith(".jsonl") or not f_entry.is_file():
                                continue
                            sid = f_entry.name[:-6]
                            meta = self._peek_claude_meta(f_entry.path, sid, hist)
                            if meta:
                                meta["project_dir"] = proj.path
                                meta["path"] = f_entry.path
                                out.append(meta)
                except OSError:
                    pass
        out.sort(key=lambda s: s.get("updated_ms") or s.get("created_ms") or 0, reverse=True)
        self._sessions_cache[provider] = out
        return out

    def load_claude_history(self) -> dict[str, str]:
        if self._claude_history is not None:
            return self._claude_history
        titles: dict[str, str] = {}
        cl_hist = self.roots.get("claudeHistory")
        if cl_hist and os.path.isfile(cl_hist):
            try:
                with open(cl_hist, "r", encoding="utf-8", errors="replace") as f:
                    for line in f:
                        if not line.strip():
                            continue
                        try:
                            obj = json.loads(line)
                            sid = obj.get("sessionId")
                            disp = (obj.get("display") or "").strip()
                            if sid and disp and sid not in titles and not disp.startswith("/"):
                                titles[sid] = disp.splitlines()[0][:100]
                        except Exception:
                            pass
            except OSError:
                pass
        self._claude_history = titles
        return titles

    def _peek_claude_meta(self, path: str, sid: str, hist: dict[str, str]) -> dict[str, Any] | None:
        try:
            st = os.stat(path)
        except OSError:
            return None
        first_ts = None
        last_ts = None
        cwd = ""
        title = ""
        custom_title = ""
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                    except Exception:
                        continue
                    ts = parse_iso_ms(obj.get("timestamp"))
                    if ts is not None:
                        if first_ts is None or ts < first_ts:
                            first_ts = ts
                        if last_ts is None or ts > last_ts:
                            last_ts = ts
                    if not cwd and obj.get("cwd"):
                        cwd = obj.get("cwd")
                    t = obj.get("type")
                    if t == "custom-title" and obj.get("customTitle"):
                        custom_title = str(obj.get("customTitle")).strip()
                    elif t == "summary" and obj.get("summary") and not custom_title:
                        custom_title = str(obj.get("summary")).strip()
                    elif t == "user" and not obj.get("isMeta") and not title:
                        txt = extract_claude_user_text(obj)
                        if txt and not txt.startswith("<command-name>") and not txt.startswith("<local-command-"):
                            title = txt.splitlines()[0][:100]
        except OSError:
            return None
        if first_ts is None:
            first_ts = int(st.st_mtime * 1000)
        return {
            "provider": "claude",
            "id": sid,
            "parent_id": None,
            "title": custom_title or title or hist.get(sid, "") or "Claude session",
            "cwd": norm_path(cwd, "", self.home_dir) if cwd else "",
            "created_ms": first_ts,
            "updated_ms": last_ts or first_ts,
        }

    def get_session(self, provider: str, sid: str) -> dict[str, Any] | None:
        for s in self.list_sessions(provider):
            if s["id"] == sid:
                return s
        # Also allow archived OpenCode sessions on explicit ID lookup
        if provider == "opencode":
            conn, table = self.oc_conn()
            if conn and table:
                try:
                    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                    sel_parent = "parent_id" if "parent_id" in cols else "NULL AS parent_id"
                    row = conn.execute(
                        f"SELECT id, {sel_parent}, title, directory, time_created, time_updated FROM {table} WHERE id = ?",
                        (sid,),
                    ).fetchone()
                    if row:
                        return {
                            "provider": "opencode",
                            "id": row[0],
                            "parent_id": row[1],
                            "title": (row[2] or "").strip() or "Untitled session",
                            "cwd": norm_path(row[3] or "", "", self.home_dir) if row[3] else "",
                            "created_ms": int(row[4] or 0),
                            "updated_ms": int(row[5] or row[4] or 0),
                        }
                except Exception:
                    pass
        return None


def extract_claude_user_text(obj: dict[str, Any]) -> str:
    msg = obj.get("message") or {}
    content = msg.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        parts: list[str] = []
        for p in content:
            if isinstance(p, dict) and p.get("type") == "text":
                t = p.get("text")
                if isinstance(t, str):
                    parts.append(t)
            elif isinstance(p, str):
                parts.append(p)
        return "\n".join(parts).strip()
    return ""


# ---------------------------------------------------------------------------
# Session resolution & sub-agent expansion
# ---------------------------------------------------------------------------

def resolve_candidate(cand: dict[str, Any], idx: StoreIndex) -> dict[str, Any] | None:
    provider = cand.get("provider")
    sid = cand.get("sessionId")
    if sid:
        if provider:
            s = idx.get_session(provider, sid)
            if s:
                return s
        else:
            for p in ("opencode", "copilot", "claude"):
                s = idx.get_session(p, sid)
                if s:
                    return s
        return None

    providers = [provider] if provider in ("opencode", "copilot", "claude") else ["opencode", "copilot", "claude"]
    cand_cwd = norm_path(cand.get("cwd") or "", "", idx.home_dir) if cand.get("cwd") else ""
    live_titles = [t for t in (cand.get("titles") or []) if isinstance(t, str) and t.strip()]
    created_ms = cand.get("createdMs")
    allow_child = bool(cand.get("isSubagent"))

    pool: list[dict[str, Any]] = []
    for p in providers:
        for s in idx.list_sessions(p):
            if not allow_child and s.get("parent_id"):
                continue
            pool.append(s)

    # 1. Title match
    title_hits: list[tuple[int, int, int, dict[str, Any]]] = []
    if live_titles:
        for s in pool:
            score = title_match_score(s.get("title"), live_titles, s["provider"])
            if score > 0:
                cwd_match = 1 if (cand_cwd and s.get("cwd") == cand_cwd) else 0
                title_hits.append((score, cwd_match, int(s.get("updated_ms") or 0), s))
    if title_hits:
        title_hits.sort(key=lambda x: (x[0], x[1], x[2]), reverse=True)
        return title_hits[0][3]

    # 2. Creation time proximity (<= 120s) with matching cwd
    if created_ms is not None and cand_cwd:
        prox: list[tuple[int, int, dict[str, Any]]] = []
        for s in pool:
            if s.get("cwd") != cand_cwd:
                continue
            delta = abs(int(s.get("created_ms") or 0) - int(created_ms))
            if delta <= 120_000:
                prox.append((delta, -int(s.get("updated_ms") or 0), s))
        if prox:
            prox.sort(key=lambda x: (x[0], x[1]))
            return prox[0][2]

    # 3. Single active session in that cwd updated since createdMs - 60s
    if created_ms is not None and cand_cwd:
        recent = [
            s for s in pool
            if s.get("cwd") == cand_cwd and int(s.get("updated_ms") or 0) >= int(created_ms) - 60_000
        ]
        if len(recent) == 1:
            return recent[0]
    elif cand_cwd and not live_titles:
        recent = [s for s in pool if s.get("cwd") == cand_cwd]
        if len(recent) == 1:
            return recent[0]

    return None


def _get_opencode_messages_and_parts(conn: sqlite3.Connection, sid: str) -> list[dict[str, Any]]:
    """Return normalized message entries sorted chronologically."""
    entries: list[dict[str, Any]] = []
    try:
        rows = conn.execute(
            "SELECT id, type, seq, time_created, data FROM session_message "
            "WHERE session_id = ? ORDER BY seq ASC, time_created ASC",
            (sid,),
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []

    parts_by_msg: dict[str, list[dict[str, Any]]] = {}
    try:
        p_rows = conn.execute(
            "SELECT message_id, ordinal, type, call_id, time_created, data FROM session_part "
            "WHERE session_id = ? ORDER BY ordinal ASC, time_created ASC",
            (sid,),
        ).fetchall()
        for mid, ordinal, ptype, call_id, tc, pdata in p_rows:
            try:
                obj = json.loads(pdata)
            except Exception:
                continue
            if "type" not in obj:
                obj["type"] = ptype
            if call_id and "id" not in obj:
                obj["id"] = call_id
            parts_by_msg.setdefault(mid, []).append(obj)
    except sqlite3.OperationalError:
        pass

    for mid, mtype, seq, tc, mdata in rows:
        try:
            obj = json.loads(mdata)
        except Exception:
            obj = {}
        content = obj.get("content")
        if not isinstance(content, list) or not content:
            part_list = parts_by_msg.get(mid, [])
            if part_list:
                content = part_list
            elif isinstance(obj.get("text"), str) and obj["text"]:
                content = [{"type": "text", "text": obj["text"]}]
            else:
                content = []
        entries.append(
            {
                "id": mid,
                "role": obj.get("role") or mtype,
                "seq": int(seq or 0),
                "ts": int((obj.get("time") or {}).get("created") or tc or 0),
                "content": content if isinstance(content, list) else [],
                "raw": obj,
            }
        )
    return entries


def _first_user_message_text_opencode(conn: sqlite3.Connection, sid: str) -> str:
    try:
        rows = conn.execute(
            "SELECT id, data FROM session_message "
            "WHERE session_id = ? AND type = 'user' ORDER BY seq ASC, time_created ASC LIMIT 3",
            (sid,),
        ).fetchall()
    except sqlite3.OperationalError:
        rows = []
    for mid, mdata in rows:
        try:
            obj = json.loads(mdata)
        except Exception:
            continue
        if isinstance(obj.get("text"), str) and obj["text"].strip():
            return obj["text"].strip()
        texts: list[str] = []
        for part in obj.get("content") or []:
            if isinstance(part, dict) and part.get("type") == "text":
                texts.append(part.get("text") or "")
            elif isinstance(part, str):
                texts.append(part)
        txt = "\n".join(texts).strip()
        if txt:
            return txt
        try:
            p_rows = conn.execute(
                "SELECT data FROM session_part WHERE message_id = ? ORDER BY ordinal ASC",
                (mid,),
            ).fetchall()
            for (pdata,) in p_rows:
                po = json.loads(pdata)
                if po.get("type") == "text" and isinstance(po.get("text"), str):
                    texts.append(po["text"])
            txt = "\n".join(texts).strip()
            if txt:
                return txt
        except sqlite3.OperationalError:
            pass
    return ""


def _first_user_message_text_copilot(session_dir: str) -> str:
    ev = os.path.join(session_dir, "events.jsonl")
    if not os.path.isfile(ev):
        return ""
    try:
        with open(ev, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if '"user.message"' not in line:
                    continue
                obj = json.loads(line)
                if obj.get("type") == "user.message":
                    c = (obj.get("data") or {}).get("content", "")
                    if isinstance(c, str) and c.strip():
                        return c.strip()
    except Exception:
        pass
    return ""


def _first_user_message_text_claude(jsonl_path: str) -> str:
    if not os.path.isfile(jsonl_path):
        return ""
    try:
        with open(jsonl_path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                obj = json.loads(line)
                if obj.get("type") == "user" and not obj.get("isMeta"):
                    txt = extract_claude_user_text(obj)
                    if txt:
                        return txt
    except Exception:
        pass
    return ""


def _scan_opencode_hc_activity(conn: sqlite3.Connection, sid: str) -> tuple[bool, int]:
    used_hc_run = False
    last_hc_ms = 0
    for m in _get_opencode_messages_and_parts(conn, sid):
        if m["role"] == "user":
            for part in m["content"]:
                if isinstance(part, dict) and part.get("type") == "text":
                    txt = part.get("text") or ""
                    if "<hc " in txt:
                        last_hc_ms = max(last_hc_ms, m["ts"])
        for part in m["content"]:
            if isinstance(part, dict) and part.get("type") == "tool":
                tname = part.get("name") or part.get("tool") or ""
                if tname in ("shell", "bash", "execute"):
                    cmd = ((part.get("state") or {}).get("input") or {}).get("command") or ""
                    if isinstance(cmd, str) and re.search(r"\bhc\s+run\b", cmd):
                        used_hc_run = True
    return used_hc_run, last_hc_ms


def _scan_copilot_hc_activity(session_dir: str) -> tuple[bool, int]:
    ev = os.path.join(session_dir, "events.jsonl")
    used_hc_run = False
    last_hc_ms = 0
    if not os.path.isfile(ev):
        return False, 0
    try:
        with open(ev, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                obj = json.loads(line)
                ts = parse_iso_ms(obj.get("timestamp")) or 0
                etype = obj.get("type")
                data = obj.get("data") or {}
                if etype == "user.message":
                    c = data.get("content") or ""
                    if isinstance(c, str) and "<hc " in c:
                        last_hc_ms = max(last_hc_ms, ts)
                elif etype == "tool.execution_start" and data.get("toolName") in ("bash", "shell", "powershell"):
                    args = data.get("arguments") or {}
                    cmd = args.get("command") if isinstance(args, dict) else ""
                    if isinstance(cmd, str) and re.search(r"\bhc\s+run\b", cmd):
                        used_hc_run = True
    except Exception:
        pass
    return used_hc_run, last_hc_ms


def _scan_claude_hc_activity(jsonl_path: str) -> tuple[bool, int]:
    used_hc_run = False
    last_hc_ms = 0
    if not os.path.isfile(jsonl_path):
        return False, 0
    try:
        with open(jsonl_path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                obj = json.loads(line)
                ts = parse_iso_ms(obj.get("timestamp")) or 0
                if obj.get("type") == "user":
                    txt = extract_claude_user_text(obj)
                    if "<hc " in txt:
                        last_hc_ms = max(last_hc_ms, ts)
                elif obj.get("type") == "assistant":
                    for part in (obj.get("message") or {}).get("content") or []:
                        if isinstance(part, dict) and part.get("type") == "tool_use" and part.get("name") in ("Bash", "bash", "shell"):
                            cmd = (part.get("input") or {}).get("command") or ""
                            if isinstance(cmd, str) and re.search(r"\bhc\s+run\b", cmd):
                                used_hc_run = True
    except Exception:
        pass
    return used_hc_run, last_hc_ms


def _matches_hc_child_prompt(text: str, root_id: str, root_terminal: str | None) -> bool:
    if not text or "[parent terminal =" in text.casefold():
        return False
    if f"Parent session ID: {root_id}" in text:
        return True
    if root_terminal:
        pat = re.compile(rf"\bhc\s+send\s+{re.escape(root_terminal)}(?=\s|$|[\"'`.,;:])")
        if pat.search(text):
            return True
    return False


def expand_sessions(
    roots: list[dict[str, Any]],
    candidates: list[dict[str, Any]],
    cand_to_session: dict[str, dict[str, Any]],
    idx: StoreIndex,
) -> list[dict[str, Any]]:
    """Expand root sessions to include sub-agents with strict provenance."""
    included: dict[tuple[str, str], dict[str, Any]] = {}

    def add_session(s: dict[str, Any], is_sub: bool, source: str | None, terminal: str | None = None) -> bool:
        k = (s["provider"], s["id"])
        if k in included:
            return False
        rec = dict(s)
        rec["is_subagent"] = is_sub
        rec["subagentSource"] = source
        if terminal:
            rec["terminal"] = terminal
        included[k] = rec
        return True

    root_terminals: set[str] = set()
    for r in roots:
        add_session(r, False, None, r.get("terminal"))
        if r.get("terminal"):
            root_terminals.add(r["terminal"])

    # Priority 1: Live `hc` child terminals via candidates[].parentTerminal chain
    changed = True
    allowed_parents = set(root_terminals)
    while changed:
        changed = False
        for c in candidates:
            if not c.get("isSubagent"):
                continue
            pt = c.get("parentTerminal")
            term = c.get("terminal")
            if pt and pt in allowed_parents:
                if term and term not in allowed_parents:
                    allowed_parents.add(term)
                    changed = True
                sess = cand_to_session.get(term) if term else None
                if sess:
                    add_session(sess, True, "terminal-parent", term)

    # Priority 2: Native provider sub-agents (OpenCode & Claude; Copilot inline handled during extraction)
    def expand_native() -> None:
        queue = list(included.values())
        while queue:
            cur = queue.pop(0)
            if cur["provider"] == "opencode":
                conn, table = idx.oc_conn()
                if not conn or not table:
                    continue
                child_ids: list[str] = []
                # 2a. session_v2.parent_id
                try:
                    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                    if "parent_id" in cols:
                        for (cid,) in conn.execute(f"SELECT id FROM {table} WHERE parent_id = ?", (cur["id"],)).fetchall():
                            child_ids.append(cid)
                except Exception:
                    pass
                # 2b. job table
                try:
                    for (cid,) in conn.execute(
                        "SELECT child_session_id FROM job WHERE session_id = ? AND child_session_id IS NOT NULL",
                        (cur["id"],),
                    ).fetchall():
                        child_ids.append(cid)
                except Exception:
                    pass
                # 2c. subagent / task tool call metadata
                for m in _get_opencode_messages_and_parts(conn, cur["id"]):
                    for part in m["content"]:
                        if isinstance(part, dict) and part.get("type") == "tool" and (part.get("name") or part.get("tool")) in ("subagent", "task"):
                            st = part.get("state") or {}
                            meta = st.get("metadata") or {}
                            inp = st.get("input") or {}
                            for val in (
                                meta.get("sessionID"),
                                meta.get("sessionId"),
                                inp.get("sessionID"),
                                inp.get("sessionId"),
                            ):
                                if isinstance(val, str) and val:
                                    child_ids.append(val)
                for cid in child_ids:
                    cs = idx.get_session("opencode", cid)
                    if cs and add_session(cs, True, "opencode-parent"):
                        queue.append(included[("opencode", cid)])
            elif cur["provider"] == "claude":
                pdir = cur.get("project_dir")
                if pdir:
                    sub_dir = os.path.join(pdir, cur["id"], "subagents")
                    if os.path.isdir(sub_dir):
                        try:
                            for entry in sorted(os.scandir(sub_dir), key=lambda e: e.name):
                                if entry.name.endswith(".jsonl") and entry.is_file():
                                    sub_id = entry.name[:-6]
                                    cs = {
                                        "provider": "claude",
                                        "id": sub_id,
                                        "parent_id": cur["id"],
                                        "title": f"Sub-agent {sub_id[:8]}",
                                        "cwd": cur.get("cwd", ""),
                                        "created_ms": cur.get("created_ms", 0),
                                        "updated_ms": cur.get("updated_ms", 0),
                                        "path": entry.path,
                                        "project_dir": pdir,
                                    }
                                    if add_session(cs, True, "claude-subagents-dir"):
                                        queue.append(included[("claude", sub_id)])
                        except OSError:
                            pass

    expand_native()

    # Priority 3: Dead `hc run` child sessions
    conn, _ = idx.oc_conn()
    for root in list(included.values()):
        if root["is_subagent"]:
            continue
        used_hc = False
        last_hc_ms = 0
        if root["provider"] == "opencode" and conn:
            used_hc, last_hc_ms = _scan_opencode_hc_activity(conn, root["id"])
        elif root["provider"] == "copilot" and root.get("path"):
            used_hc, last_hc_ms = _scan_copilot_hc_activity(root["path"])
        elif root["provider"] == "claude" and root.get("path"):
            used_hc, last_hc_ms = _scan_claude_hc_activity(root["path"])
        if not used_hc:
            continue

        win_start = int(root.get("created_ms") or 0)
        win_end = max(int(root.get("updated_ms") or 0), int(last_hc_ms or 0)) + 5000
        root_term = root.get("terminal")
        for prov in ("opencode", "copilot", "claude"):
            for cand_s in idx.list_sessions(prov):
                if (prov, cand_s["id"]) in included:
                    continue
                c_ms = int(cand_s.get("created_ms") or 0)
                if c_ms < win_start or c_ms > win_end:
                    continue
                txt = ""
                if prov == "opencode" and conn:
                    txt = _first_user_message_text_opencode(conn, cand_s["id"])
                elif prov == "copilot" and cand_s.get("path"):
                    txt = _first_user_message_text_copilot(cand_s["path"])
                elif prov == "claude" and cand_s.get("path"):
                    txt = _first_user_message_text_claude(cand_s["path"])
                if _matches_hc_child_prompt(txt, root["id"], root_term):
                    add_session(cand_s, True, "hc-prompt")

    expand_native()
    return list(included.values())


# ---------------------------------------------------------------------------
# Provider Operation Extraction
# ---------------------------------------------------------------------------

def _extract_abs_path_from_patch(patch_str: str | None) -> str | None:
    if not patch_str:
        return None
    for line in patch_str.splitlines()[:10]:
        if line.startswith("Index: "):
            p = line[len("Index: "):].strip()
            if os.path.isabs(p):
                return p
        elif line.startswith("--- ") and not line.startswith("--- /dev/null"):
            p = line[4:].strip()
            if os.path.isabs(p):
                return p
        elif line.startswith("+++ ") and not line.startswith("+++ /dev/null"):
            p = line[4:].strip()
            if os.path.isabs(p):
                return p
    return None


def _text_from_state_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        chunks = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                chunks.append(item.get("text") or "")
            elif isinstance(item, str):
                chunks.append(item)
        return "\n".join(chunks)
    return ""


def record_file_read(counts: dict[str, int] | None, path: str, output: Any, kind: Any = None) -> None:
    if counts is None or not path or kind in ("directory", "dir", "folder"):
        return
    # Identify directory reads from the recorded result, not today's filesystem.
    if isinstance(output, str):
        first_lines = output.split("\n", 5)[:5]
        if any(line.startswith(("Read directory ", "<type>directory</type>")) for line in first_lines):
            return
        if first_lines[0].lower().startswith(("directory listing", "directory contents", "contents of directory")):
            return
    counts[path] = counts.get(path, 0) + 1


def collect_opencode_ops(
    sess: dict[str, Any],
    idx: StoreIndex,
    ops_by_path: dict[str, list[dict[str, Any]]],
    initial_reads: dict[str, str],
    initial_befores: dict[str, str],
    seq_counter: list[int],
    read_counts: dict[str, int] | None = None,
) -> None:
    conn, _ = idx.oc_conn()
    if not conn:
        return
    cwd = sess.get("cwd") or ""
    is_sub = bool(sess.get("is_subagent"))
    sub_src = sess.get("subagentSource")
    sid = sess["id"]

    for msg in _get_opencode_messages_and_parts(conn, sid):
        for part in msg["content"]:
            if not isinstance(part, dict) or part.get("type") != "tool":
                continue
            tname = part.get("name") or part.get("tool") or ""
            st = part.get("state") or {}
            status = st.get("status")
            if status in ("error", "cancelled", "rejected"):
                continue
            if read_counts is not None and status != "completed":
                continue
            inp = st.get("input") or {}
            meta = st.get("metadata") or {}
            out_text = _text_from_state_content(st.get("content") if "content" in st else st.get("output"))
            ts = int((part.get("time") or {}).get("created") or msg["ts"] or 0)

            if tname == "read":
                raw_p = inp.get("path") or inp.get("filePath")
                if not raw_p:
                    continue
                p = norm_path(raw_p, cwd, idx.home_dir)
                record_file_read(read_counts, p, out_text, meta.get("type"))
                offset = inp.get("offset")
                if (offset is None or offset == 1) and not meta.get("truncated"):
                    if p not in initial_reads and not ops_by_path.get(p):
                        stripped, start_ln, _ = strip_read_line_numbers(out_text)
                        if start_ln is None or start_ln == 1:
                            initial_reads[p] = stripped
                continue

            if tname == "write":
                raw_p = inp.get("path") or inp.get("filePath")
                if not raw_p:
                    continue
                p = norm_path(raw_p, cwd, idx.home_dir)
                fd = meta.get("filediff") if isinstance(meta.get("filediff"), dict) else None
                if fd and isinstance(fd.get("before"), str) and p not in initial_befores and not ops_by_path.get(p):
                    if fd["before"] != "" or not out_text.startswith("Created file successfully"):
                        initial_befores[p] = fd["before"]
                created = out_text.startswith("Created file successfully") or (fd is not None and fd.get("before") == "" and bool(fd.get("after")))
                seq_counter[0] += 1
                ops_by_path.setdefault(p, []).append(
                    {
                        "ts": ts,
                        "seq": seq_counter[0],
                        "session_id": sid,
                        "is_subagent": is_sub,
                        "subagent_source": sub_src,
                        "kind": "create" if created else "write",
                        "content": inp.get("content") if inp.get("content") is not None else (fd.get("after") if fd else None),
                        "old_str": None,
                        "new_str": None,
                        "replace_all": False,
                        "hunks": [],
                        "after": fd.get("after") if fd and isinstance(fd.get("after"), str) else None,
                    }
                )
                continue

            if tname == "edit":
                raw_p = inp.get("path") or inp.get("filePath")
                if not raw_p and isinstance(meta.get("files"), list) and meta["files"]:
                    raw_p = meta["files"][0].get("file")
                if not raw_p:
                    continue
                p = norm_path(raw_p, cwd, idx.home_dir)
                fd = meta.get("filediff") if isinstance(meta.get("filediff"), dict) else None
                if not fd and isinstance(meta.get("files"), list) and meta["files"] and isinstance(meta["files"][0].get("filediff"), dict):
                    fd = meta["files"][0]["filediff"]
                before_str = fd.get("before") if fd and isinstance(fd.get("before"), str) else (meta["files"][0].get("before") if isinstance(meta.get("files"), list) and meta["files"] and isinstance(meta["files"][0].get("before"), str) else None)
                after_str = fd.get("after") if fd and isinstance(fd.get("after"), str) else (meta["files"][0].get("after") if isinstance(meta.get("files"), list) and meta["files"] and isinstance(meta["files"][0].get("after"), str) else None)
                if before_str is not None and p not in initial_befores and not ops_by_path.get(p):
                    initial_befores[p] = before_str
                hunks: list[dict[str, Any]] = []
                if isinstance(meta.get("files"), list) and meta["files"] and meta["files"][0].get("patch"):
                    hunks = parse_unified_hunks(meta["files"][0]["patch"])
                elif isinstance(meta.get("diff"), str):
                    hunks = parse_unified_hunks(meta["diff"])
                seq_counter[0] += 1
                ops_by_path.setdefault(p, []).append(
                    {
                        "ts": ts,
                        "seq": seq_counter[0],
                        "session_id": sid,
                        "is_subagent": is_sub,
                        "subagent_source": sub_src,
                        "kind": "edit",
                        "content": None,
                        "old_str": inp.get("oldString") if "oldString" in inp else inp.get("old_string"),
                        "new_str": inp.get("newString") if "newString" in inp else inp.get("new_string"),
                        "replace_all": bool(inp.get("replaceAll")),
                        "hunks": hunks,
                        "after": after_str,
                    }
                )
                continue

            if tname in ("patch", "apply_patch"):
                meta_files = meta.get("files") if isinstance(meta.get("files"), list) else []
                if meta_files:
                    for mf in meta_files:
                        if not isinstance(mf, dict):
                            continue
                        patch_str = mf.get("patch") or ""
                        raw_p = mf.get("filePath") or mf.get("file") or mf.get("path") or ""
                        abs_hint = _extract_abs_path_from_patch(patch_str)
                        if abs_hint and (not raw_p or not os.path.isabs(raw_p)):
                            p = norm_path(abs_hint, cwd, idx.home_dir)
                        else:
                            p = norm_path(raw_p, cwd, idx.home_dir)
                        if not p:
                            continue
                        m_status = (mf.get("status") or mf.get("type") or "").lower()
                        fd = mf.get("filediff") if isinstance(mf.get("filediff"), dict) else None
                        before_str = fd.get("before") if fd and isinstance(fd.get("before"), str) else (mf.get("before") if isinstance(mf.get("before"), str) else None)
                        after_str = fd.get("after") if fd and isinstance(fd.get("after"), str) else (mf.get("after") if isinstance(mf.get("after"), str) else None)
                        if before_str is not None and p not in initial_befores and not ops_by_path.get(p):
                            if not (m_status in ("add", "added", "create", "created") and before_str == ""):
                                initial_befores[p] = before_str
                        hunks = parse_unified_hunks(patch_str)
                        if m_status in ("add", "added", "create", "created") or "--- /dev/null" in patch_str:
                            kind = "create"
                            content = after_str
                            if content is None and hunks:
                                content = "\n".join(txt for k, txt in hunks[0]["lines"] if k in ("+", " "))
                        elif m_status in ("delete", "deleted", "remove", "removed") or "+++ /dev/null" in patch_str:
                            kind = "delete"
                            content = None
                        else:
                            kind = "edit"
                            content = None
                        seq_counter[0] += 1
                        ops_by_path.setdefault(p, []).append(
                            {
                                "ts": ts,
                                "seq": seq_counter[0],
                                "session_id": sid,
                                "is_subagent": is_sub,
                                "subagent_source": sub_src,
                                "kind": kind,
                                "content": content,
                                "old_str": None,
                                "new_str": None,
                                "replace_all": False,
                                "hunks": hunks,
                                "after": after_str,
                            }
                        )
                elif isinstance(inp.get("patchText"), str):
                    for sec in parse_apply_patch_sections(inp["patchText"]):
                        p = norm_path(sec["path"], cwd, idx.home_dir)
                        if not p:
                            continue
                        seq_counter[0] += 1
                        if sec["kind"] == "create":
                            ops_by_path.setdefault(p, []).append(
                                {
                                    "ts": ts,
                                    "seq": seq_counter[0],
                                    "session_id": sid,
                                    "is_subagent": is_sub,
                                    "subagent_source": sub_src,
                                    "kind": "create",
                                    "content": "\n".join(sec.get("add_lines") or []),
                                    "old_str": None,
                                    "new_str": None,
                                    "replace_all": False,
                                    "hunks": [],
                                    "after": None,
                                }
                            )
                        elif sec["kind"] == "delete":
                            ops_by_path.setdefault(p, []).append(
                                {
                                    "ts": ts,
                                    "seq": seq_counter[0],
                                    "session_id": sid,
                                    "is_subagent": is_sub,
                                    "subagent_source": sub_src,
                                    "kind": "delete",
                                    "content": None,
                                    "old_str": None,
                                    "new_str": None,
                                    "replace_all": False,
                                    "hunks": sec.get("hunks") or [],
                                    "after": None,
                                }
                            )
                        else:
                            # Convert apply_patch context-only hunks into old_str/new_str if unnumbered
                            hunks = sec.get("hunks") or []
                            numbered = [h for h in hunks if h.get("old_start") is not None]
                            if numbered:
                                ops_by_path.setdefault(p, []).append(
                                    {
                                        "ts": ts,
                                        "seq": seq_counter[0],
                                        "session_id": sid,
                                        "is_subagent": is_sub,
                                        "subagent_source": sub_src,
                                        "kind": "edit",
                                        "content": None,
                                        "old_str": None,
                                        "new_str": None,
                                        "replace_all": False,
                                        "hunks": numbered,
                                        "after": None,
                                    }
                                )
                            else:
                                for h in hunks:
                                    old_l = [t for k, t in h["lines"] if k in (" ", "-")]
                                    new_l = [t for k, t in h["lines"] if k in (" ", "+")]
                                    ops_by_path.setdefault(p, []).append(
                                        {
                                            "ts": ts,
                                            "seq": seq_counter[0],
                                            "session_id": sid,
                                            "is_subagent": is_sub,
                                            "subagent_source": sub_src,
                                            "kind": "edit",
                                            "content": None,
                                            "old_str": "\n".join(old_l),
                                            "new_str": "\n".join(new_l),
                                            "replace_all": False,
                                            "hunks": [],
                                            "after": None,
                                        }
                                    )


COPILOT_FUSION_END = {"session.fusion_commit_started", "session.fusion_completed", "session.fusion_single_ended"}


def load_copilot_events(path: str) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue
            if isinstance(obj, dict):
                events.append(obj)
    return events + copilot_uncommitted_fusion_events(events)


def copilot_uncommitted_fusion_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Copilot Auto mode (HydraFusion) writes a turn's tool events only when the turn
    commits. Until then, rebuild read and edit events from the hook events it logs live."""
    start = None
    for i, obj in enumerate(events):
        t = obj.get("type")
        if t == "session.fusion_resolved":
            start = i
        elif t in COPILOT_FUSION_END:
            start = None
    if start is None:
        return []
    tail = events[start + 1:]
    if any(str(o.get("type") or "").startswith("tool.execution_") for o in tail):
        return []

    out: list[dict[str, Any]] = []
    for n, obj in enumerate(tail):
        if obj.get("type") != "hook.start":
            continue
        data = obj.get("data") or {}
        inp = data.get("input") or {}
        hook = data.get("hookType")
        name = inp.get("toolName")
        if hook != "postToolUse" or name not in ("view", "edit", "create", "apply_patch"):
            continue
        if (inp.get("toolResult") or {}).get("resultType", "success") != "success":
            continue
        cid = inp.get("toolCallId") or f"hook-{n}"
        ts = obj.get("timestamp")
        out.append({"type": "tool.execution_start", "timestamp": ts, "data": {"toolCallId": cid, "toolName": name, "arguments": inp.get("toolArgs")}})
        out.append({"type": "tool.execution_complete", "timestamp": ts, "data": {"toolCallId": cid, "success": True, "result": {}}})
    return out


def collect_copilot_ops(
    sess: dict[str, Any],
    idx: StoreIndex,
    ops_by_path: dict[str, list[dict[str, Any]]],
    initial_reads: dict[str, str],
    seq_counter: list[int],
    inline_subagents_seen: list[bool],
    read_counts: dict[str, int] | None = None,
) -> None:
    sdir = sess.get("path")
    if not sdir:
        return
    ev = os.path.join(sdir, "events.jsonl")
    if not os.path.isfile(ev):
        return
    cwd = sess.get("cwd") or ""
    sid = sess["id"]
    base_is_sub = bool(sess.get("is_subagent"))
    base_src = sess.get("subagentSource")

    starts: dict[str, dict[str, Any]] = {}
    active_subagents: set[str] = set()

    try:
        for obj in load_copilot_events(ev):
            etype = obj.get("type")
            data = obj.get("data") or {}
            ts = parse_iso_ms(obj.get("timestamp")) or 0

            if etype == "subagent.started":
                aid = obj.get("agentId") or data.get("toolCallId") or "sub"
                active_subagents.add(str(aid))
                continue
            if etype == "subagent.completed":
                aid = obj.get("agentId") or data.get("toolCallId")
                if aid is not None:
                    active_subagents.discard(str(aid))
                continue

            if etype == "tool.execution_start":
                cid = data.get("toolCallId")
                if cid:
                    is_inline = bool(obj.get("agentId") or data.get("parentToolCallId") or active_subagents)
                    starts[cid] = {
                        "toolName": data.get("toolName"),
                        "arguments": data.get("arguments"),
                        "ts": ts,
                        "inline_subagent": is_inline,
                    }
                continue

            if etype != "tool.execution_complete":
                continue
            if not data.get("success", True):
                continue
            cid = data.get("toolCallId")
            st = starts.get(cid) if cid else None
            if not st:
                continue
            tname = st.get("toolName")
            args = st.get("arguments")
            res = data.get("result") or {}
            is_sub = base_is_sub or bool(st.get("inline_subagent")) or bool(obj.get("agentId"))
            sub_src = base_src or ("copilot-inline" if is_sub else None)
            if is_sub and not base_is_sub:
                inline_subagents_seen[0] = True

            if tname == "view" and isinstance(args, dict):
                raw_p = args.get("path")
                if raw_p:
                    record_file_read(read_counts, norm_path(raw_p, cwd, idx.home_dir), res.get("content"), res.get("type"))
                if raw_p and not args.get("view_range"):
                    p = norm_path(raw_p, cwd, idx.home_dir)
                    if p not in initial_reads and not ops_by_path.get(p) and isinstance(res.get("content"), str):
                        initial_reads[p] = res["content"]
                continue

            if tname == "create" and isinstance(args, dict):
                raw_p = args.get("path")
                if not raw_p:
                    continue
                p = norm_path(raw_p, cwd, idx.home_dir)
                seq_counter[0] += 1
                ops_by_path.setdefault(p, []).append(
                    {
                        "ts": ts,
                        "seq": seq_counter[0],
                        "session_id": sid,
                        "is_subagent": is_sub,
                        "subagent_source": sub_src,
                        "kind": "create",
                        "content": args.get("file_text") if args.get("file_text") is not None else args.get("content", ""),
                        "old_str": None,
                        "new_str": None,
                        "replace_all": False,
                        "hunks": [],
                        "after": None,
                    }
                )
                continue

            if tname == "edit" and isinstance(args, dict):
                raw_p = args.get("path")
                if not raw_p:
                    continue
                p = norm_path(raw_p, cwd, idx.home_dir)
                detailed = res.get("detailedContent") or ""
                blocks = parse_git_style_blocks(detailed)
                hunks = blocks[0]["hunks"] if blocks else parse_unified_hunks(detailed)
                seq_counter[0] += 1
                ops_by_path.setdefault(p, []).append(
                    {
                        "ts": ts,
                        "seq": seq_counter[0],
                        "session_id": sid,
                        "is_subagent": is_sub,
                        "subagent_source": sub_src,
                        "kind": "edit",
                        "content": None,
                        "old_str": args.get("old_str") if "old_str" in args else args.get("oldString"),
                        "new_str": args.get("new_str") if "new_str" in args else args.get("newString"),
                        "replace_all": bool(args.get("replace_all") or args.get("replaceAll")),
                        "hunks": hunks,
                        "after": None,
                    }
                )
                continue

            if tname == "apply_patch":
                patch_str = args if isinstance(args, str) else ((args or {}).get("patch") or (args or {}).get("patchText") or "")
                detailed = res.get("detailedContent") or ""
                blocks_by_path = {norm_path(b["path"], cwd, idx.home_dir): b for b in parse_git_style_blocks(detailed)}
                sections = parse_apply_patch_sections(patch_str)
                if sections:
                    for sec in sections:
                        p = norm_path(sec["path"], cwd, idx.home_dir)
                        if not p:
                            continue
                        seq_counter[0] += 1
                        blk = blocks_by_path.get(p)
                        if sec["kind"] == "create":
                            ops_by_path.setdefault(p, []).append(
                                {
                                    "ts": ts,
                                    "seq": seq_counter[0],
                                    "session_id": sid,
                                    "is_subagent": is_sub,
                                    "subagent_source": sub_src,
                                    "kind": "create",
                                    "content": "\n".join(sec.get("add_lines") or []),
                                    "old_str": None,
                                    "new_str": None,
                                    "replace_all": False,
                                    "hunks": [],
                                    "after": None,
                                }
                            )
                        elif sec["kind"] == "delete":
                            ops_by_path.setdefault(p, []).append(
                                {
                                    "ts": ts,
                                    "seq": seq_counter[0],
                                    "session_id": sid,
                                    "is_subagent": is_sub,
                                    "subagent_source": sub_src,
                                    "kind": "delete",
                                    "content": None,
                                    "old_str": None,
                                    "new_str": None,
                                    "replace_all": False,
                                    "hunks": (blk["hunks"] if blk and blk["hunks"] else sec.get("hunks")) or [],
                                    "after": None,
                                }
                            )
                        else:
                            hunks = (blk["hunks"] if blk and blk["hunks"] else []) or [h for h in (sec.get("hunks") or []) if h.get("old_start") is not None]
                            if hunks:
                                ops_by_path.setdefault(p, []).append(
                                    {
                                        "ts": ts,
                                        "seq": seq_counter[0],
                                        "session_id": sid,
                                        "is_subagent": is_sub,
                                        "subagent_source": sub_src,
                                        "kind": "edit",
                                        "content": None,
                                        "old_str": None,
                                        "new_str": None,
                                        "replace_all": False,
                                        "hunks": hunks,
                                        "after": None,
                                    }
                                )
                            else:
                                for h in sec.get("hunks") or []:
                                    old_l = [t for k, t in h["lines"] if k in (" ", "-")]
                                    new_l = [t for k, t in h["lines"] if k in (" ", "+")]
                                    ops_by_path.setdefault(p, []).append(
                                        {
                                            "ts": ts,
                                            "seq": seq_counter[0],
                                            "session_id": sid,
                                            "is_subagent": is_sub,
                                            "subagent_source": sub_src,
                                            "kind": "edit",
                                            "content": None,
                                            "old_str": "\n".join(old_l),
                                            "new_str": "\n".join(new_l),
                                            "replace_all": False,
                                            "hunks": [],
                                            "after": None,
                                        }
                                    )
                elif isinstance(data.get("fileEdits"), list):
                    for fe in data["fileEdits"]:
                        raw_p = fe.get("path")
                        if not raw_p:
                            continue
                        p = norm_path(raw_p, cwd, idx.home_dir)
                        blk = blocks_by_path.get(p)
                        fkind = fe.get("kind") or "edit"
                        seq_counter[0] += 1
                        ops_by_path.setdefault(p, []).append(
                            {
                                "ts": ts,
                                "seq": seq_counter[0],
                                "session_id": sid,
                                "is_subagent": is_sub,
                                "subagent_source": sub_src,
                                "kind": "create" if fkind == "create" else ("delete" if fkind == "delete" else "edit"),
                                "content": None,
                                "old_str": None,
                                "new_str": None,
                                "replace_all": False,
                                "hunks": blk["hunks"] if blk else [],
                                "after": None,
                            }
                        )
    except OSError:
        pass


def collect_claude_ops(
    sess: dict[str, Any],
    idx: StoreIndex,
    ops_by_path: dict[str, list[dict[str, Any]]],
    initial_reads: dict[str, str],
    initial_befores: dict[str, str],
    seq_counter: list[int],
    read_counts: dict[str, int] | None = None,
) -> None:
    jpath = sess.get("path")
    if not jpath or not os.path.isfile(jpath):
        return
    cwd = sess.get("cwd") or ""
    sid = sess["id"]
    is_sub = bool(sess.get("is_subagent"))
    sub_src = sess.get("subagentSource")
    tool_uses: dict[str, dict[str, Any]] = {}

    try:
        with open(jpath, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
                ts = parse_iso_ms(obj.get("timestamp")) or 0
                if obj.get("cwd") and not cwd:
                    cwd = obj["cwd"]
                etype = obj.get("type")
                if etype == "assistant":
                    for part in (obj.get("message") or {}).get("content") or []:
                        if isinstance(part, dict) and part.get("type") == "tool_use":
                            tid = part.get("id")
                            if tid:
                                tool_uses[tid] = {"name": part.get("name"), "input": part.get("input") or {}, "ts": ts}
                elif etype == "user":
                    tur = obj.get("toolUseResult")
                    content = (obj.get("message") or {}).get("content") or []
                    if not isinstance(content, list):
                        continue
                    for tr in content:
                        if not isinstance(tr, dict) or tr.get("type") != "tool_result":
                            continue
                        if tr.get("is_error"):
                            continue
                        tu = tool_uses.get(tr.get("tool_use_id") or "")
                        if not tu:
                            continue
                        tname = tu["name"]
                        inp = tu["input"]
                        ts_op = tu["ts"] or ts

                        if tname == "Read":
                            raw_p = inp.get("file_path") or inp.get("path")
                            if not raw_p:
                                continue
                            p = norm_path(raw_p, cwd, idx.home_dir)
                            record_file_read(read_counts, p, tr.get("content"), tur.get("type") if isinstance(tur, dict) else None)
                            if inp.get("offset") is None and p not in initial_reads and not ops_by_path.get(p):
                                file_obj = tur.get("file") if isinstance(tur, dict) and isinstance(tur.get("file"), dict) else None
                                if file_obj and isinstance(file_obj.get("content"), str):
                                    initial_reads[p] = file_obj["content"]
                                elif isinstance(tr.get("content"), str):
                                    stripped, start_ln, _ = strip_read_line_numbers(tr["content"])
                                    if start_ln is None or start_ln == 1:
                                        initial_reads[p] = stripped
                            continue

                        if tname == "Write":
                            raw_p = (tur.get("filePath") if isinstance(tur, dict) else None) or inp.get("file_path") or inp.get("path")
                            if not raw_p:
                                continue
                            p = norm_path(raw_p, cwd, idx.home_dir)
                            orig_file = tur.get("originalFile") if isinstance(tur, dict) else None
                            if isinstance(orig_file, str) and p not in initial_befores and not ops_by_path.get(p):
                                initial_befores[p] = orig_file
                            created = (isinstance(tur, dict) and tur.get("type") == "create") or (orig_file is None)
                            seq_counter[0] += 1
                            ops_by_path.setdefault(p, []).append(
                                {
                                    "ts": ts_op,
                                    "seq": seq_counter[0],
                                    "session_id": sid,
                                    "is_subagent": is_sub,
                                    "subagent_source": sub_src,
                                    "kind": "create" if created else "write",
                                    "content": inp.get("content") if inp.get("content") is not None else (tur.get("content") if isinstance(tur, dict) else None),
                                    "old_str": None,
                                    "new_str": None,
                                    "replace_all": False,
                                    "hunks": [],
                                    "after": None,
                                }
                            )
                            continue

                        if tname == "Edit":
                            raw_p = (tur.get("filePath") if isinstance(tur, dict) else None) or inp.get("file_path") or inp.get("path")
                            if not raw_p:
                                continue
                            p = norm_path(raw_p, cwd, idx.home_dir)
                            orig_file = tur.get("originalFile") if isinstance(tur, dict) else None
                            if isinstance(orig_file, str) and p not in initial_befores and not ops_by_path.get(p):
                                initial_befores[p] = orig_file
                            hunks = parse_structured_patch(tur.get("structuredPatch")) if isinstance(tur, dict) else []
                            seq_counter[0] += 1
                            ops_by_path.setdefault(p, []).append(
                                {
                                    "ts": ts_op,
                                    "seq": seq_counter[0],
                                    "session_id": sid,
                                    "is_subagent": is_sub,
                                    "subagent_source": sub_src,
                                    "kind": "edit",
                                    "content": None,
                                    "old_str": inp.get("old_string") if "old_string" in inp else (tur.get("oldString") if isinstance(tur, dict) else None),
                                    "new_str": inp.get("new_string") if "new_string" in inp else (tur.get("newString") if isinstance(tur, dict) else None),
                                    "replace_all": bool(inp.get("replace_all") or (isinstance(tur, dict) and tur.get("replaceAll"))),
                                    "hunks": hunks,
                                    "after": None,
                                }
                            )
                            continue

                        if tname == "MultiEdit":
                            raw_p = (tur.get("filePath") if isinstance(tur, dict) else None) or inp.get("file_path") or inp.get("path")
                            if not raw_p:
                                continue
                            p = norm_path(raw_p, cwd, idx.home_dir)
                            orig_file = tur.get("originalFile") if isinstance(tur, dict) else None
                            if isinstance(orig_file, str) and p not in initial_befores and not ops_by_path.get(p):
                                initial_befores[p] = orig_file
                            hunks = parse_structured_patch(tur.get("structuredPatch")) if isinstance(tur, dict) else []
                            edits = inp.get("edits") if isinstance(inp.get("edits"), list) else []
                            if edits:
                                for idx_e, ed in enumerate(edits):
                                    seq_counter[0] += 1
                                    ops_by_path.setdefault(p, []).append(
                                        {
                                            "ts": ts_op,
                                            "seq": seq_counter[0],
                                            "session_id": sid,
                                            "is_subagent": is_sub,
                                            "subagent_source": sub_src,
                                            "kind": "edit",
                                            "content": None,
                                            "old_str": ed.get("old_string"),
                                            "new_str": ed.get("new_string"),
                                            "replace_all": bool(ed.get("replace_all")),
                                            "hunks": hunks if len(edits) == 1 else ([hunks[idx_e]] if idx_e < len(hunks) else []),
                                            "after": None,
                                        }
                                    )
                            elif hunks:
                                seq_counter[0] += 1
                                ops_by_path.setdefault(p, []).append(
                                    {
                                        "ts": ts_op,
                                        "seq": seq_counter[0],
                                        "session_id": sid,
                                        "is_subagent": is_sub,
                                        "subagent_source": sub_src,
                                        "kind": "edit",
                                        "content": None,
                                        "old_str": None,
                                        "new_str": None,
                                        "replace_all": False,
                                        "hunks": hunks,
                                        "after": None,
                                    }
                                )
    except OSError:
        pass


# ---------------------------------------------------------------------------
# Cumulative Reconstruction Engine (Mode 1 + Mode 2 SparseLineBuffer)
# ---------------------------------------------------------------------------

def _apply_hunk_to_lines(lines: list[str], hunk: dict[str, Any], delta: int) -> tuple[bool, int]:
    """Verify context & apply a single hunk to concrete `lines` in place."""
    expected_old = [txt for k, txt in hunk["lines"] if k in (" ", "-")]
    new_chunk = [txt for k, txt in hunk["lines"] if k in (" ", "+")]
    old_start = hunk.get("old_start")
    if old_start is None:
        return False, delta

    base_pos = max(0, (old_start - 1) + delta)

    def matches_at(pos: int) -> bool:
        if pos < 0 or pos + len(expected_old) > len(lines):
            return False
        return lines[pos : pos + len(expected_old)] == expected_old

    pos = base_pos
    if not matches_at(pos):
        found = None
        for off in range(1, 6):
            if matches_at(base_pos - off):
                found = base_pos - off
                break
            if matches_at(base_pos + off):
                found = base_pos + off
                break
        if found is None:
            return False, delta
        pos = found

    lines[pos : pos + len(expected_old)] = new_chunk
    return True, delta + (len(new_chunk) - len(expected_old))


def _ensure_sparse_len(buf: list[tuple[str, Any]], max_needed: int, next_orig_ref: list[int]) -> None:
    while len(buf) < max_needed:
        buf.append(("ORIG", next_orig_ref[0]))
        next_orig_ref[0] += 1


def _apply_hunk_sparse(
    buf: list[tuple[str, Any]],
    orig_text: dict[int, str],
    hunk: dict[str, Any],
    delta: int,
    next_orig_ref: list[int],
) -> tuple[bool, int]:
    expected_old = [txt for k, txt in hunk["lines"] if k in (" ", "-")]
    old_start = hunk.get("old_start")
    if old_start is None:
        return False, delta

    base_pos = max(0, (old_start - 1) + delta)
    _ensure_sparse_len(buf, base_pos + len(expected_old) + 5, next_orig_ref)

    def matches_at(pos: int) -> bool:
        if pos < 0 or pos + len(expected_old) > len(buf):
            return False
        for i, exp in enumerate(expected_old):
            tok_kind, tok_val = buf[pos + i]
            if tok_kind == "STR":
                if tok_val != exp:
                    return False
            else:
                if tok_val in orig_text and orig_text[tok_val] != exp:
                    return False
        return True

    pos = base_pos
    if not matches_at(pos):
        found = None
        for off in range(1, 6):
            if matches_at(base_pos - off):
                found = base_pos - off
                break
            if matches_at(base_pos + off):
                found = base_pos + off
                break
        if found is None:
            return False, delta
        pos = found

    # Record discovered original text & map old slice tokens
    old_slice = buf[pos : pos + len(expected_old)]
    for i, exp in enumerate(expected_old):
        tk, tv = old_slice[i]
        if tk == "ORIG" and tv not in orig_text:
            orig_text[tv] = exp

    # Build replacement tokens preserving ("ORIG", ln) for unchanged context lines
    repl: list[tuple[str, Any]] = []
    old_idx = 0
    for kind, txt in hunk["lines"]:
        if kind == " ":
            if old_idx < len(old_slice):
                repl.append(old_slice[old_idx])
            else:
                repl.append(("STR", txt))
            old_idx += 1
        elif kind == "-":
            old_idx += 1
        elif kind == "+":
            repl.append(("STR", txt))

    buf[pos : pos + len(expected_old)] = repl
    return True, delta + (len(repl) - len(expected_old))


def _replace_concrete_lines(lines: list[str], old_str: str, new_str: str, replace_all: bool) -> tuple[bool, list[str]]:
    text = "\n".join(lines)
    if not old_str:
        return False, lines
    cnt = text.count(old_str)
    if cnt == 0:
        return False, lines
    if cnt > 1 and not replace_all:
        return False, lines
    if replace_all:
        updated = text.replace(old_str, new_str)
    else:
        updated = text.replace(old_str, new_str, 1)
    return True, split_lines(updated)


def _replace_in_sparse_buf(
    buf: list[tuple[str, Any]],
    old_lines: list[str],
    new_lines: list[str],
    replace_all: bool,
) -> bool:
    if not old_lines:
        return False
    matches: list[int] = []
    n = len(old_lines)
    for i in range(len(buf) - n + 1):
        ok = True
        for j in range(n):
            if buf[i + j][0] != "STR" or buf[i + j][1] != old_lines[j]:
                ok = False
                break
        if ok:
            matches.append(i)
    if not matches or (len(matches) > 1 and not replace_all):
        return False
    repl = [("STR", l) for l in new_lines]
    for pos in reversed(matches):
        buf[pos : pos + n] = repl
    return True


def _replace_in_unnumbered(
    regions: list[tuple[list[str], list[str]]],
    old_str: str,
    new_str: str,
    replace_all: bool,
) -> bool:
    matched_any = False
    for idx, (o_l, n_l) in enumerate(regions):
        txt = "\n".join(n_l)
        cnt = txt.count(old_str)
        if cnt == 0:
            continue
        if cnt > 1 and not replace_all:
            return False
        updated = txt.replace(old_str, new_str) if replace_all else txt.replace(old_str, new_str, 1)
        regions[idx] = (o_l, split_lines(updated))
        matched_any = True
        if not replace_all:
            return True
    return matched_any


def reconstruct_file(
    path: str,
    ops: list[dict[str, Any]],
    initial_read: str | None,
    initial_before: str | None,
) -> dict[str, Any]:
    """Reconstruct cumulative S_0 -> S_k for one file strictly from ops."""
    ops_sorted = sorted(ops, key=lambda o: (o["ts"], o["seq"]))
    first = ops_sorted[0]
    first_hunk_new_file = bool(
        first.get("hunks")
        and first["hunks"][0].get("old_start") == 0
        and first["hunks"][0].get("old_count") == 0
    )
    existed_before = not (first["kind"] == "create" or first_hunk_new_file)

    s0_text = initial_before if initial_before is not None else initial_read
    has_full_s0 = (not existed_before) or (s0_text is not None)

    is_deleted = False
    transient = False
    partial = False
    unnumbered_regions: list[tuple[list[str], list[str]]] = []

    if has_full_s0:
        s0_lines: list[Any] = [] if not existed_before else split_lines(s0_text)
        lines: list[str] = list(s0_lines)
        pre_delete_lines: list[str] | None = None

        for op in ops_sorted:
            kind = op["kind"]
            if kind in ("create", "write") and op.get("content") is not None:
                lines = split_lines(op["content"])
                is_deleted = False
            elif kind == "delete":
                pre_delete_lines = list(lines)
                lines = []
                is_deleted = True
            elif kind == "edit":
                applied = False
                if op.get("old_str") is not None and op.get("new_str") is not None:
                    applied, lines = _replace_concrete_lines(
                        lines, op["old_str"], op["new_str"], bool(op.get("replace_all"))
                    )
                if not applied and op.get("hunks"):
                    in_op_delta = 0
                    all_ok = True
                    for h in op["hunks"]:
                        ok, in_op_delta = _apply_hunk_to_lines(lines, h, in_op_delta)
                        if not ok:
                            all_ok = False
                    if all_ok:
                        applied = True
                    else:
                        partial = True
                        if op.get("after") is not None:
                            lines = split_lines(op["after"])
                            applied = True
                if not applied:
                    partial = True
                    if op.get("after") is not None:
                        lines = split_lines(op["after"])

        if not existed_before and is_deleted:
            transient = True
            s0_out: list[Any] = pre_delete_lines or []
            sk_out: list[Any] = []
        else:
            s0_out = s0_lines
            sk_out = lines

    else:
        # Mode 2: Sparse Line Buffer Composition (existed_before=True, no full S_0)
        buf: list[tuple[str, Any]] = []
        orig_text: dict[int, str] = {}
        next_orig = [1]
        pre_delete_buf: list[tuple[str, Any]] | None = None
        full_overwrite_sk: list[str] | None = None

        for i_op, op in enumerate(ops_sorted):
            kind = op["kind"]
            if kind in ("create", "write") and op.get("content") is not None:
                partial = True
                full_overwrite_sk = split_lines(op["content"])
                buf = [("STR", l) for l in full_overwrite_sk]
                is_deleted = False
            elif kind == "delete":
                if op.get("hunks"):
                    in_op_delta = 0
                    for h in op["hunks"]:
                        ok, in_op_delta = _apply_hunk_sparse(buf, orig_text, h, in_op_delta, next_orig)
                        if not ok:
                            partial = True
                pre_delete_buf = list(buf)
                buf = []
                full_overwrite_sk = None
                is_deleted = True
            elif kind == "edit":
                hunks = op.get("hunks") or []
                numbered_hunks = [h for h in hunks if h.get("old_start") is not None]
                if numbered_hunks:
                    in_op_delta = 0
                    for h in numbered_hunks:
                        ok, in_op_delta = _apply_hunk_sparse(buf, orig_text, h, in_op_delta, next_orig)
                        if not ok:
                            partial = True
                            # Keep unnumbered fallback visibility if hunk context failed
                            old_l = [t for k, t in h["lines"] if k in (" ", "-")]
                            new_l = [t for k, t in h["lines"] if k in (" ", "+")]
                            if old_l or new_l:
                                unnumbered_regions.append((old_l, new_l))
                elif op.get("old_str") is not None and op.get("new_str") is not None:
                    old_l = split_lines(op["old_str"])
                    new_l = split_lines(op["new_str"])
                    rep_all = bool(op.get("replace_all"))
                    if _replace_in_sparse_buf(buf, old_l, new_l, rep_all):
                        pass
                    elif _replace_in_unnumbered(unnumbered_regions, op["old_str"], op["new_str"], rep_all):
                        pass
                    else:
                        partial = True
                        unnumbered_regions.append((old_l, new_l))
                else:
                    partial = True

        # Materialize S_0 and S_k from sparse buffer
        target_buf = pre_delete_buf if (is_deleted and pre_delete_buf is not None) else buf
        max_orig = max(orig_text.keys(), default=0)
        for tk, tv in target_buf:
            if tk == "ORIG" and tv > max_orig and any(t[0] == "STR" for t in target_buf):
                # Trim trailing untouched ORIG past last modified/known orig line
                pass
        # Find last index in target_buf that is STR or in orig_text
        last_active = -1
        for idx_t, (tk, tv) in enumerate(target_buf):
            if tk == "STR" or tv in orig_text:
                last_active = idx_t
        trimmed_buf = target_buf[: last_active + 1] if last_active >= 0 else []
        for tk, tv in trimmed_buf:
            if tk == "ORIG" and tv > max_orig:
                max_orig = tv

        s0_out = [orig_text[ln] if ln in orig_text else ("__UNCHANGED__", ln) for ln in range(1, max_orig + 1)]
        if full_overwrite_sk is not None and not is_deleted:
            sk_out = list(full_overwrite_sk)
        elif is_deleted:
            sk_out = []
        else:
            sk_out = [
                tv if tk == "STR" else (orig_text[tv] if tv in orig_text else ("__UNCHANGED__", tv))
                for tk, tv in trimmed_buf
            ]

    # Status classification
    if not existed_before and not is_deleted:
        status = "A"
    elif is_deleted:
        status = "D"
    else:
        status = "M"

    # Disk drift check ONLY (never mutates S_0 or S_k)
    disk_modified = False
    if is_deleted:
        if os.path.exists(path):
            disk_modified = True
    else:
        if not os.path.exists(path):
            disk_modified = True
        elif os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8", errors="replace") as df:
                    disk_lines = df.read().splitlines()
                if has_full_s0:
                    if disk_lines != sk_out:
                        disk_modified = True
                else:
                    # Verify concrete known lines at their positions in sk_out
                    if len(disk_lines) < len(sk_out):
                        disk_modified = True
                    else:
                        for i_l, val in enumerate(sk_out):
                            if isinstance(val, str) and disk_lines[i_l] != val:
                                disk_modified = True
                                break
                    if not disk_modified and unnumbered_regions:
                        disk_text = "\n".join(disk_lines)
                        for _, n_l in unnumbered_regions:
                            if n_l and "\n".join(n_l) not in disk_text:
                                disk_modified = True
                                break
            except OSError:
                pass

    return {
        "path": path,
        "status": status,
        "s0": s0_out,
        "sk": sk_out,
        "unnumbered_regions": unnumbered_regions,
        "edits": len(ops_sorted),
        "subagent": any(o.get("is_subagent") for o in ops_sorted),
        "subagentSources": sorted({o["subagent_source"] for o in ops_sorted if o.get("subagent_source")}),
        "diskModified": disk_modified,
        "transient": transient,
        "partial": partial,
        "has_full_s0": has_full_s0,
    }


# ---------------------------------------------------------------------------
# Diff Row Builder (gitview-diff compatible)
# ---------------------------------------------------------------------------

def _word_emphasis_spans(old_line: str, new_line: str) -> tuple[list[list[Any]], list[list[Any]]]:
    tok_re = re.compile(r"\w+|[^\w\s]|\s+")
    a = tok_re.findall(old_line)
    b = tok_re.findall(new_line)
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    del_spans: list[list[Any]] = []
    add_spans: list[list[Any]] = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        ta = "".join(a[i1:i2])
        tb = "".join(b[j1:j2])
        if tag == "equal":
            if ta:
                del_spans.append([ta, None, "@del"])
                add_spans.append([tb, None, "@ins"])
        elif tag == "delete":
            if ta:
                del_spans.append([ta, None, "@del_emph"])
        elif tag == "insert":
            if tb:
                add_spans.append([tb, None, "@ins_emph"])
        elif tag == "replace":
            if ta:
                del_spans.append([ta, None, "@del_emph"])
            if tb:
                add_spans.append([tb, None, "@ins_emph"])
    return del_spans, add_spans


def _gutter_str(o: int | None, n: int | None) -> str:
    if o is None and n is None:
        return "          "
    o_s = f"{o:>4}" if o is not None else "    "
    n_s = f"{n:>4}" if n is not None else "    "
    return f"{o_s} {n_s} "


def _make_row(
    k: str,
    o: int | None,
    n: int | None,
    text: str,
    extra_spans: list[list[Any]] | None = None,
) -> dict[str, Any]:
    gutter = _gutter_str(o, n)
    if k == "add":
        spans = [["▌", "green", "@ins"], [gutter, "@gutter", None]] + (extra_spans if extra_spans is not None else [[text, None, "@ins"]])
        return {"k": "add", "o": o, "n": n, "m": f"+{text}", "bg": "@ins", "s": spans}
    if k == "del":
        spans = [["▌", "red", "@del"], [gutter, "@gutter", None]] + (extra_spans if extra_spans is not None else [[text, None, "@del"]])
        return {"k": "del", "o": o, "n": n, "m": f"-{text}", "bg": "@del", "s": spans}
    spans = [[" ", "@gutter", None], [gutter, "@gutter", None], [text, None, None]]
    return {"k": "ctx", "o": o, "n": n, "m": f" {text}", "bg": None, "s": spans}


def _make_fold(count: int, expandable: bool = True, label: str | None = None) -> dict[str, Any]:
    if label is not None:
        txt = label
    else:
        hint = " — click to expand" if expandable else ""
        txt = f"  ▸ ⋯ {count} unchanged line{'s' if count != 1 else ''}{hint}"
    return {"k": "fold", "o": None, "n": None, "m": "", "bg": "@fold", "s": [[txt, "@fold_fg", None]]}


def build_diff_and_counts(rec: dict[str, Any], unfold: bool = False) -> tuple[int, int, dict[str, Any]]:
    s0 = rec["s0"]
    sk = rec["sk"]
    unnumbered = rec["unnumbered_regions"]

    rows: list[dict[str, Any]] = []
    add_count = 0
    del_count = 0
    first_change: int | None = None

    def append_fold(count: int, expandable: bool = True, label: str | None = None) -> None:
        if count <= 0 and label is None:
            return
        if label is None and rows and rows[-1]["k"] == "fold" and rows[-1].get("_fold_count") is not None:
            prev = rows[-1]
            total_c = prev["_fold_count"] + count
            exp = bool(prev.get("_fold_exp")) and expandable
            rows[-1] = _make_fold(total_c, expandable=exp)
            rows[-1]["_fold_count"] = total_c
            rows[-1]["_fold_exp"] = exp
            return
        f = _make_fold(count, expandable=expandable, label=label)
        if label is None:
            f["_fold_count"] = count
            f["_fold_exp"] = expandable
        rows.append(f)

    if s0 or sk:
        sm = difflib.SequenceMatcher(None, s0, sk, autojunk=False)
        opcodes = sm.get_opcodes()
        has_changes = any(tag != "equal" for tag, *_ in opcodes)

        if has_changes:
            for idx_op, (tag, i1, i2, j1, j2) in enumerate(opcodes):
                if tag == "equal":
                    is_first = idx_op == 0
                    is_last = idx_op == len(opcodes) - 1
                    seg_len = i2 - i1
                    if unfold:
                        hidden_run = 0
                        for off in range(seg_len):
                            val = s0[i1 + off]
                            if isinstance(val, tuple):
                                hidden_run += 1
                            else:
                                if hidden_run > 0:
                                    append_fold(hidden_run, expandable=False)
                                    hidden_run = 0
                                rows.append(_make_row("ctx", i1 + off + 1, j1 + off + 1, val))
                        if hidden_run > 0:
                            append_fold(hidden_run, expandable=False)
                        continue

                    # Show up to CONTEXT_LINES at start/end of equal block
                    lead = 0 if is_first else min(CONTEXT_LINES, seg_len)
                    trail = 0 if is_last else min(CONTEXT_LINES, seg_len)

                    # Emit leading context (skipping __UNCHANGED__ tuples)
                    skipped = 0
                    for off in range(lead):
                        val = s0[i1 + off]
                        if isinstance(val, tuple):
                            skipped += 1
                        else:
                            if skipped > 0:
                                append_fold(skipped, expandable=False)
                                skipped = 0
                            rows.append(_make_row("ctx", i1 + off + 1, j1 + off + 1, val))

                    mid_start = lead
                    mid_end = max(lead, seg_len - trail)
                    mid_count = (mid_end - mid_start) + skipped
                    if mid_count > 0:
                        mid_all_concrete = all(isinstance(s0[i1 + k], str) for k in range(mid_start, mid_end)) and skipped == 0
                        append_fold(mid_count, expandable=mid_all_concrete)

                    # Emit trailing context
                    trail_start = max(lead, seg_len - trail)
                    trail_skipped = 0
                    for off in range(trail_start, seg_len):
                        val = s0[i1 + off]
                        if isinstance(val, tuple):
                            trail_skipped += 1
                        else:
                            if trail_skipped > 0:
                                append_fold(trail_skipped, expandable=False)
                                trail_skipped = 0
                            rows.append(_make_row("ctx", i1 + off + 1, j1 + off + 1, val))
                    if trail_skipped > 0:
                        append_fold(trail_skipped, expandable=False)

                elif tag == "delete":
                    for off in range(i1, i2):
                        val = s0[off]
                        txt = val if isinstance(val, str) else ""
                        rows.append(_make_row("del", off + 1, None, txt))
                        del_count += 1
                        if first_change is None:
                            first_change = j1 + 1

                elif tag == "insert":
                    for off in range(j1, j2):
                        val = sk[off]
                        txt = val if isinstance(val, str) else ""
                        rows.append(_make_row("add", None, off + 1, txt))
                        add_count += 1
                        if first_change is None:
                            first_change = off + 1

                elif tag == "replace":
                    d_lines = [s0[k] if isinstance(s0[k], str) else "" for k in range(i1, i2)]
                    a_lines = [sk[k] if isinstance(sk[k], str) else "" for k in range(j1, j2)]
                    if len(d_lines) == len(a_lines):
                        paired = [_word_emphasis_spans(dl, al) for dl, al in zip(d_lines, a_lines)]
                        for k_i, dl in enumerate(d_lines):
                            rows.append(_make_row("del", i1 + k_i + 1, None, dl, paired[k_i][0]))
                            del_count += 1
                        for k_i, al in enumerate(a_lines):
                            rows.append(_make_row("add", None, j1 + k_i + 1, al, paired[k_i][1]))
                            add_count += 1
                            if first_change is None:
                                first_change = j1 + k_i + 1
                    else:
                        for k_i, dl in enumerate(d_lines):
                            rows.append(_make_row("del", i1 + k_i + 1, None, dl))
                            del_count += 1
                        for k_i, al in enumerate(a_lines):
                            rows.append(_make_row("add", None, j1 + k_i + 1, al))
                            add_count += 1
                            if first_change is None:
                                first_change = j1 + k_i + 1
                        if first_change is None:
                            first_change = j1 + 1

    # Unnumbered Mode 2 regions (Condition 2: NEVER invent line numbers -> o=None, n=None)
    for o_lines, n_lines in unnumbered:
        rows.append(_make_fold(0, expandable=False, label="  @@ unnumbered edit (partial — line numbers unknown) @@"))
        sm_u = difflib.SequenceMatcher(None, o_lines, n_lines, autojunk=False)
        for tag, i1, i2, j1, j2 in sm_u.get_opcodes():
            if tag == "equal":
                for off in range(i1, i2):
                    rows.append(_make_row("ctx", None, None, o_lines[off]))
            elif tag == "delete":
                for off in range(i1, i2):
                    rows.append(_make_row("del", None, None, o_lines[off]))
                    del_count += 1
            elif tag == "insert":
                for off in range(j1, j2):
                    rows.append(_make_row("add", None, None, n_lines[off]))
                    add_count += 1
            elif tag == "replace":
                d_l = o_lines[i1:i2]
                a_l = n_lines[j1:j2]
                if len(d_l) == len(a_l):
                    paired = [_word_emphasis_spans(dl, al) for dl, al in zip(d_l, a_l)]
                    for k_i, dl in enumerate(d_l):
                        rows.append(_make_row("del", None, None, dl, paired[k_i][0]))
                        del_count += 1
                    for k_i, al in enumerate(a_l):
                        rows.append(_make_row("add", None, None, al, paired[k_i][1]))
                        add_count += 1
                else:
                    for dl in d_l:
                        rows.append(_make_row("del", None, None, dl))
                        del_count += 1
                    for al in a_l:
                        rows.append(_make_row("add", None, None, al))
                        add_count += 1

    for r in rows:
        r.pop("_fold_count", None)
        r.pop("_fold_exp", None)

    truncated = len(rows) > MAX_DIFF_ROWS
    if truncated:
        rows = rows[:MAX_DIFF_ROWS]

    raw_bytes = json.dumps(rows, ensure_ascii=False).encode("utf-8")
    diff_hash = hashlib.sha1(raw_bytes).hexdigest()[:16]

    diff_obj = {
        "rows": rows,
        "first_change": first_change or 1,
        "truncated": truncated,
        "binary": False,
        "empty": len(rows) == 0,
        "hash": diff_hash,
        "afterText": "\n".join(x for x in sk if isinstance(x, str)) if rec["has_full_s0"] and not rec["transient"] else None,
        "beforeText": "\n".join(x for x in s0 if isinstance(x, str)) if rec["has_full_s0"] else None,
    }
    return add_count, del_count, diff_obj


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def run_extract(payload: dict[str, Any]) -> dict[str, Any]:
    candidates = payload.get("candidates") or []
    preferred_term = payload.get("preferredTerminal")
    scope = payload.get("scope") or "focused"
    read_counts: dict[str, int] | None = {} if payload.get("mode") == "fileActivity" else None
    selected_file = payload.get("selectedFile")
    only_file = payload.get("onlyFile")
    unfold = bool(payload.get("unfold"))
    diagram = payload.get("mode") == "changeDiagram"
    home_dir = payload.get("homeDir") or os.path.expanduser("~")
    roots = resolve_store_roots(payload.get("storeRoots"))

    idx = StoreIndex(roots, home_dir=home_dir)
    try:
        cand_to_session: dict[str, dict[str, Any]] = {}
        resolved_cands: list[dict[str, Any]] = []
        tab_sessions_map: dict[tuple[str, str], dict[str, Any]] = {}

        for cand in candidates:
            sess = resolve_candidate(cand, idx)
            if not sess:
                continue
            s_copy = dict(sess)
            s_copy["terminal"] = cand.get("terminal")
            s_copy["isCandidateSubagent"] = bool(cand.get("isSubagent"))
            if cand.get("terminal"):
                cand_to_session[cand["terminal"]] = s_copy
            resolved_cands.append(s_copy)
            k = (s_copy["provider"], s_copy["id"])
            if not cand.get("isSubagent") and k not in tab_sessions_map:
                tab_sessions_map[k] = {
                    "key": f"{s_copy['provider']}:{s_copy['id']}",
                    "provider": s_copy["provider"],
                    "id": s_copy["id"],
                    "title": s_copy.get("title") or "",
                    "cwd": s_copy.get("cwd") or "",
                    "terminal": s_copy.get("terminal"),
                    "created_ms": s_copy.get("created_ms") or 0,
                    "updated_ms": s_copy.get("updated_ms") or 0,
                }

        # Pick root sessions for scope
        selected_roots: list[dict[str, Any]] = []
        if scope.startswith("session:"):
            parts = scope.split(":", 2)
            if len(parts) == 3:
                sp_prov, sp_id = parts[1], parts[2]
                matched = next((s for s in resolved_cands if s["provider"] == sp_prov and s["id"] == sp_id), None)
                if not matched:
                    matched = idx.get_session(sp_prov, sp_id)
                if matched:
                    selected_roots = [matched]
        elif scope == "tab":
            seen_k: set[tuple[str, str]] = set()
            for s in resolved_cands:
                if s.get("isCandidateSubagent"):
                    continue
                k = (s["provider"], s["id"])
                if k not in seen_k:
                    seen_k.add(k)
                    selected_roots.append(s)
            if not selected_roots:
                selected_roots = resolved_cands[:1]
        else:  # "focused"
            if preferred_term and preferred_term in cand_to_session:
                pref = cand_to_session[preferred_term]
                if pref.get("isCandidateSubagent"):
                    # Trace up to non-subagent root if present
                    selected_roots = [pref]
                    for c in candidates:
                        if c.get("terminal") == preferred_term and c.get("parentTerminal") in cand_to_session:
                            selected_roots = [cand_to_session[c["parentTerminal"]]]
                            break
                else:
                    selected_roots = [pref]
            if not selected_roots:
                non_sub = [s for s in resolved_cands if not s.get("isCandidateSubagent")]
                selected_roots = non_sub[:1] if non_sub else resolved_cands[:1]

        included_sessions = expand_sessions(selected_roots, candidates, cand_to_session, idx) if selected_roots else []

        ops_by_path: dict[str, list[dict[str, Any]]] = {}
        initial_reads: dict[str, str] = {}
        initial_befores: dict[str, str] = {}
        seq_counter = [0]
        inline_sub_seen = [False]

        for s in included_sessions:
            if s["provider"] == "opencode":
                collect_opencode_ops(s, idx, ops_by_path, initial_reads, initial_befores, seq_counter, read_counts)
            elif s["provider"] == "copilot":
                collect_copilot_ops(s, idx, ops_by_path, initial_reads, seq_counter, inline_sub_seen, read_counts)
            elif s["provider"] == "claude":
                collect_claude_ops(s, idx, ops_by_path, initial_reads, initial_befores, seq_counter, read_counts)

        if read_counts is not None:
            paths = sorted(read_counts.keys() | ops_by_path.keys())
            root = selected_roots[0] if selected_roots else None
            projects = {}
            if root and payload.get("groupBy") == "projects":
                from project_metadata import find_projects
                projects = find_projects(paths, root["cwd"])
            files = []
            for p in paths:
                ops = ops_by_path.get(p, [])
                file = {"path": p, "reads": read_counts.get(p, 0), "edits": len(ops)}
                # Sessions are collected separately; use the event order, not session traversal order.
                latest = max(ops, key=lambda op: (op["ts"], op["seq"]), default=None)
                if latest and latest["kind"] == "delete":
                    file["deleted"] = True
                if p in projects:
                    file["project"] = projects[p]
                files.append(file)
            return {
                "session": {k: root[k] for k in ("id", "title", "cwd")} if root else None,
                "subagents": len(included_sessions) - len(selected_roots) + int(inline_sub_seen[0]),
                "files": files,
            }

        # Reconstruct each touched file
        files_summary: list[dict[str, Any]] = []
        diffs_by_path: dict[str, dict[str, Any]] = {}
        evidence: list[dict[str, Any]] = []
        remaining = 22000
        omitted = 0
        root_cwd = selected_roots[0].get("cwd") if selected_roots else None
        path_filter = str(payload.get("pathFilter") or "") if diagram else ""
        prefix = path_filter.replace("\\", "/").removeprefix("./").rstrip("/")

        # Sort files by last operation timestamp descending or path ascending (matching gitview path sort)
        for p in sorted(ops_by_path.keys()):
            if only_file and p != norm_path(only_file, "", home_dir):
                continue
            label = p
            if diagram and root_cwd:
                try:
                    label = os.path.relpath(p, root_cwd)
                except ValueError:
                    pass  # A session can edit files on a second Windows drive.
            if prefix and prefix != ".":
                candidate = label.replace("\\", "/")
                if candidate != prefix and not candidate.startswith(prefix + "/"):
                    continue
            ops = ops_by_path[p]
            rec = reconstruct_file(p, ops, initial_reads.get(p), initial_befores.get(p))
            add_c, del_c, diff_obj = build_diff_and_counts(rec, unfold=unfold)
            if diagram:
                if rec["transient"] or not (add_c or del_c):
                    continue
                if diff_obj["truncated"]:
                    omitted += 1
                    continue
                # Preserve real line numbers where available. A fold or gap isn't code.
                lines = []
                for row in diff_obj["rows"]:
                    if row["k"] not in {"add", "del", "ctx"}:
                        lines.append("… context omitted …")
                    else:
                        old = row["o"] if row["o"] is not None else "?"
                        new = row["n"] if row["n"] is not None else "?"
                        lines.append(f"{old}:{new} {row['m']}")
                item = {"path": label, "status": rec["status"], "partial": rec["partial"], "patch": "\n".join(lines)}
                size = len(json.dumps(item, ensure_ascii=False))
                if size > remaining:
                    omitted += 1
                else:
                    remaining -= size
                    evidence.append(item)
                continue
            rev = f"{rec['edits']}:{diff_obj['hash']}"
            summary = {
                "path": p,
                "status": rec["status"],
                "add": add_c,
                "del": del_c,
                "edits": rec["edits"],
                "subagent": rec["subagent"],
                "subagentSources": rec["subagentSources"],
                "diskModified": rec["diskModified"],
                "transient": rec["transient"],
                "partial": rec["partial"],
                "first_change": diff_obj["first_change"],
                "rev": rev,
            }
            files_summary.append(summary)
            diffs_by_path[p] = diff_obj

        resolved_out = [
            {
                "key": f"{s['provider']}:{s['id']}",
                "provider": s["provider"],
                "id": s["id"],
                "title": s.get("title") or "",
                "cwd": s.get("cwd") or "",
                "terminal": s.get("terminal"),
                "isSubagent": bool(s.get("is_subagent")),
                "subagentSource": s.get("subagentSource"),
            }
            for s in included_sessions
        ]

        if diagram:
            return {
                "sessions": [{"provider": s["provider"], "title": s.get("title") or "", "id": s["id"]} for s in selected_roots],
                "evidence": evidence,
                "omitted": omitted,
            }

        if only_file:
            target_p = norm_path(only_file, "", home_dir)
            f_sum = files_summary[0] if files_summary else None
            d_obj = diffs_by_path.get(target_p) if files_summary else None
            return {
                "resolvedSessions": resolved_out,
                "tabSessions": list(tab_sessions_map.values()),
                "file": f_sum,
                "diff": d_obj,
            }

        # List + Selected File Mode
        sel_norm = norm_path(selected_file, "", home_dir) if selected_file else None
        chosen = sel_norm if (sel_norm and sel_norm in diffs_by_path) else (files_summary[0]["path"] if files_summary else None)
        return {
            "resolvedSessions": resolved_out,
            "tabSessions": list(tab_sessions_map.values()),
            "files": files_summary,
            "selectedFile": chosen,
            "diff": diffs_by_path.get(chosen) if chosen else None,
        }
    finally:
        idx.close()


def main() -> int:
    if len(sys.argv) > 1 and sys.argv[1] != "-":
        raw = sys.argv[1]
    else:
        raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except Exception as e:
        print(json.dumps({"error": f"invalid json input: {e}"}))
        return 1
    result = run_extract(payload)
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
