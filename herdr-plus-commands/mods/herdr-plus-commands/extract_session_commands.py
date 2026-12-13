#!/usr/bin/env python3
"""Extract chronological shell commands and outputs for an agent session and its sub-agents.

Reads directly from OpenCode (opencode.db), Copilot CLI (events.jsonl),
Claude Code (projects/*.jsonl), and Antigravity CLI (conversations/*.db).
Self-contained for both local and remote execution.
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
import urllib.parse
from typing import Any

MAX_OUTPUT_CHARS = 512 * 1024
PREVIEW_CHARS = 400
SEARCH_SNIPPET_CHARS = 1200
ALL_PROVIDERS = ("opencode", "copilot", "claude", "antigravity")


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
# Store discovery & indexing
# ---------------------------------------------------------------------------

def resolve_store_roots(store_roots: dict[str, Any] | None) -> dict[str, Any]:
    if store_roots is not None:
        return {
            "opencodeDb": store_roots.get("opencodeDb"),
            "copilotDir": store_roots.get("copilotDir"),
            "claudeProjectsDir": store_roots.get("claudeProjectsDir"),
            "claudeHistory": store_roots.get("claudeHistory"),
            "antigravityDir": store_roots.get("antigravityDir"),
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
    ag_dir = os.path.expanduser("~/.gemini/antigravity-cli")
    return {
        "opencodeDb": oc_db,
        "copilotDir": cp_dir if os.path.isdir(cp_dir) else None,
        "claudeProjectsDir": cl_proj if os.path.isdir(cl_proj) else None,
        "claudeHistory": cl_hist if os.path.isfile(cl_hist) else None,
        "antigravityDir": ag_dir if os.path.isdir(ag_dir) else None,
    }


# ---------------------------------------------------------------------------
# Antigravity (agy) helpers: protobuf decoding, session metadata, pid binding
# ---------------------------------------------------------------------------

def _pb_read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    val = 0
    shift = 0
    end = len(buf)
    while pos < end:
        byte = buf[pos]
        pos += 1
        val |= (byte & 0x7F) << shift
        if not (byte & 0x80):
            return val, pos
        shift += 7
    return val, pos


def _pb_iter_fields(buf: bytes):
    """Yield (field_number, wire_type, raw_value) for top-level protobuf fields."""
    pos = 0
    end = len(buf)
    while pos < end:
        tag, pos = _pb_read_varint(buf, pos)
        fn = tag >> 3
        wt = tag & 7
        if wt == 0:
            val, pos = _pb_read_varint(buf, pos)
            yield fn, wt, val
        elif wt == 1:
            if pos + 8 > end:
                break
            yield fn, wt, buf[pos : pos + 8]
            pos += 8
        elif wt == 2:
            ln, pos = _pb_read_varint(buf, pos)
            if pos + ln > end:
                break
            yield fn, wt, buf[pos : pos + ln]
            pos += ln
        elif wt == 5:
            if pos + 4 > end:
                break
            yield fn, wt, buf[pos : pos + 4]
            pos += 4
        else:
            break


def _pb_first(buf: bytes | None, field: int, wire_type: int = 2) -> Any:
    if not buf:
        return None
    for fn, wt, val in _pb_iter_fields(buf):
        if fn == field and wt == wire_type:
            return val
    return None


def _pb_timestamp_ms(buf: bytes | None) -> int | None:
    if not buf:
        return None
    secs = None
    nanos = 0
    for fn, wt, val in _pb_iter_fields(buf):
        if wt != 0:
            continue
        if fn == 1:
            secs = val
        elif fn == 2:
            nanos = val
    if secs is None or secs <= 0:
        return None
    return int(secs * 1000 + nanos // 1_000_000)


def _pb_text(buf: bytes | None) -> str:
    if not buf:
        return ""
    try:
        return bytes(buf).decode("utf-8")
    except UnicodeDecodeError:
        return bytes(buf).decode("utf-8", errors="replace")


def _ag_parse_ts(text: Any) -> int | None:
    if not isinstance(text, str) or not text.strip():
        return None
    s = text.strip().replace("Z", "+00:00")
    m = re.match(r"^(.*?\d\d:\d\d:\d\d)\.(\d+)(.*)$", s)
    if m:
        s = f"{m.group(1)}.{(m.group(2) + '000000')[:6]}{m.group(3)}"
    return parse_iso_ms(s)


def _ag_created_ms(raw_summary: Any) -> int | None:
    if not raw_summary or not isinstance(raw_summary, (bytes, bytearray)):
        return None
    traj_created = None
    try:
        for fn, wt, val in _pb_iter_fields(bytes(raw_summary)):
            if wt != 2:
                continue
            if fn == 7:
                ms = _pb_timestamp_ms(val)
                if ms is not None:
                    return ms
            elif fn == 17:
                for tfn, twt, tval in _pb_iter_fields(val):
                    if tfn == 2 and twt == 2:
                        traj_created = _pb_timestamp_ms(tval)
    except Exception:
        return traj_created
    return traj_created


def _ag_cwd(workspace_uris_raw: Any) -> str:
    if not isinstance(workspace_uris_raw, str) or not workspace_uris_raw:
        return ""
    try:
        uris = json.loads(workspace_uris_raw)
    except Exception:
        return ""
    if not isinstance(uris, list):
        return ""
    for uri in uris:
        if not isinstance(uri, str) or not uri.strip():
            continue
        uri = uri.strip()
        if uri.startswith("file://"):
            path = urllib.parse.unquote(urllib.parse.urlparse(uri).path)
            if len(path) >= 3 and path[0] == "/" and path[2] == ":" and path[1].isalpha():
                path = path[1:]
            if path:
                return path
        elif os.path.isabs(uri):
            return uri
    return ""


_AG_SUMMARY_COLS = (
    "conversation_id, title, preview, workspace_uris, last_modified_time, "
    "last_user_input_time, parent_conversation_id, raw_summary"
)
_AG_CONV_PATH_RE = re.compile(r"/conversations/([0-9A-Za-z][0-9A-Za-z-]{7,})\.db(?:-wal|-shm)?$")


def _ag_row_to_session(row: tuple, ag_dir: str, home_dir: str) -> dict[str, Any] | None:
    sid, title, preview, ws_uris, last_mod, last_input, parent, raw_summary = row
    if not sid:
        return None
    updated_ms = _ag_parse_ts(last_mod)
    input_ms = _ag_parse_ts(last_input)
    created_ms = _ag_created_ms(raw_summary) or input_ms or updated_ms or 0
    raw_title = (title or "").strip()
    raw_preview = (preview or "").strip()
    final_title = raw_title or (raw_preview.splitlines()[0][:100] if raw_preview else "") or "Antigravity session"
    cwd = _ag_cwd(ws_uris)
    return {
        "provider": "antigravity",
        "id": sid,
        "parent_id": parent or None,
        "title": final_title,
        "cwd": norm_path(cwd, "", home_dir) if cwd else "",
        "created_ms": int(created_ms),
        "updated_ms": int(updated_ms or created_ms),
        "input_ms": int(input_ms or 0),
        "path": os.path.join(ag_dir, "conversations", f"{sid}.db"),
    }


def _ag_open_paths(pid: Any) -> list[str]:
    try:
        pid_n = int(pid)
    except (TypeError, ValueError):
        return []
    if pid_n <= 0:
        return []
    out: list[str] = []
    fd_dir = f"/proc/{pid_n}/fd"
    if os.path.isdir(fd_dir):
        try:
            for name in os.listdir(fd_dir):
                try:
                    out.append(os.readlink(os.path.join(fd_dir, name)))
                except OSError:
                    continue
        except OSError:
            pass
        return out
    try:
        res = subprocess.run(
            ["lsof", "-p", str(pid_n), "-Fn"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return []
    for line in res.stdout.splitlines():
        if line.startswith("n"):
            out.append(line[1:])
    return out


class StoreIndex:
    def __init__(self, roots: dict[str, Any], home_dir: str | None = None):
        self.roots = roots
        self.home_dir = home_dir or os.path.expanduser("~")
        self._oc_conn: sqlite3.Connection | None = None
        self._oc_table: str | None = None
        self._sessions_cache: dict[str, list[dict[str, Any]]] = {}
        self._claude_history: dict[str, str] | None = None
        self._ag_conn: sqlite3.Connection | None = None

    def close(self) -> None:
        if self._oc_conn is not None:
            try:
                self._oc_conn.close()
            except Exception:
                pass
            self._oc_conn = None
        if self._ag_conn is not None:
            try:
                self._ag_conn.close()
            except Exception:
                pass
            self._ag_conn = None

    def ag_dir(self) -> str | None:
        d = self.roots.get("antigravityDir")
        return d if d and os.path.isdir(d) else None

    def ag_conn(self) -> sqlite3.Connection | None:
        d = self.ag_dir()
        if not d:
            return None
        db_path = os.path.join(d, "conversation_summaries.db")
        if not os.path.isfile(db_path):
            return None
        if self._ag_conn is None:
            self._ag_conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=5.0)
        return self._ag_conn

    def ag_sessions(self, where: str = "", params: tuple = (), limit: int = 1000) -> list[dict[str, Any]]:
        conn = self.ag_conn()
        d = self.ag_dir()
        if not conn or not d:
            return []
        out: list[dict[str, Any]] = []
        try:
            rows = conn.execute(
                f"SELECT {_AG_SUMMARY_COLS} FROM conversation_summaries {where} "
                "ORDER BY last_modified_time DESC LIMIT ?",
                (*params, limit),
            ).fetchall()
        except sqlite3.Error:
            return []
        for row in rows:
            s = _ag_row_to_session(row, d, self.home_dir)
            if s:
                out.append(s)
        return out

    def ag_children(self, parent_id: str) -> list[dict[str, Any]]:
        out = self.ag_sessions("WHERE parent_conversation_id = ?", (parent_id,))
        known = {s["id"] for s in out}
        conn = self.ag_conn()
        if conn:
            try:
                for (cid,) in conn.execute(
                    "SELECT conversation_id FROM conversation_parents WHERE parent_id = ?", (parent_id,)
                ).fetchall():
                    if cid and cid not in known:
                        s = self.get_session("antigravity", cid)
                        if s:
                            s = dict(s)
                            s["parent_id"] = s.get("parent_id") or parent_id
                            out.append(s)
            except sqlite3.Error:
                pass
        return out

    def ag_session_from_pid(self, pid: Any, allow_child: bool) -> dict[str, Any] | None:
        found: dict[str, dict[str, Any]] = {}
        for p in _ag_open_paths(pid):
            m = _AG_CONV_PATH_RE.search(p)
            if not m or m.group(1) in found:
                continue
            s = self.get_session("antigravity", m.group(1))
            if s:
                found[s["id"]] = s
        pool = list(found.values())
        if not allow_child:
            roots = [s for s in pool if not s.get("parent_id")]
            pool = roots or pool
        if not pool:
            return None
        pool.sort(key=lambda s: (int(s.get("input_ms") or 0), int(s.get("updated_ms") or 0)), reverse=True)
        return pool[0]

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
        elif provider == "antigravity":
            out = self.ag_sessions()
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
        elif provider == "antigravity":
            found = self.ag_sessions("WHERE conversation_id = ?", (sid,), 1)
            if found:
                return found[0]
        return None


# ---------------------------------------------------------------------------
# Session resolution & sub-agent expansion
# ---------------------------------------------------------------------------

def resolve_candidate(cand: dict[str, Any], idx: StoreIndex) -> dict[str, Any] | None:
    provider = cand.get("provider")
    sid = cand.get("sessionId")
    if provider == "antigravity" and cand.get("pid"):
        s = idx.ag_session_from_pid(cand.get("pid"), bool(cand.get("isSubagent")))
        if s:
            return s
    if sid:
        if provider:
            s = idx.get_session(provider, sid)
            if s:
                return s
        else:
            for p in ALL_PROVIDERS:
                s = idx.get_session(p, sid)
                if s:
                    return s
        return None

    providers = [provider] if provider in ALL_PROVIDERS else list(ALL_PROVIDERS)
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
        cols = {r[1] for r in conn.execute("PRAGMA table_info(session_part)").fetchall()}
        sel_tu = "time_updated" if "time_updated" in cols else "NULL AS time_updated"
        p_rows = conn.execute(
            f"SELECT message_id, ordinal, type, call_id, time_created, {sel_tu}, data FROM session_part "
            "WHERE session_id = ? ORDER BY ordinal ASC, time_created ASC",
            (sid,),
        ).fetchall()
        for mid, ordinal, ptype, call_id, tc, tu, pdata in p_rows:
            try:
                obj = json.loads(pdata)
            except Exception:
                continue
            if "type" not in obj:
                obj["type"] = ptype
            if call_id and "id" not in obj:
                obj["id"] = call_id
            if tc is not None and "_tc" not in obj:
                obj["_tc"] = tc
            if tu is not None and "_tu" not in obj:
                obj["_tu"] = tu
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

    # Priority 2: Native provider sub-agents
    def expand_native() -> None:
        queue = list(included.values())
        while queue:
            cur = queue.pop(0)
            if cur["provider"] == "opencode":
                conn, table = idx.oc_conn()
                if not conn or not table:
                    continue
                child_ids: list[str] = []
                try:
                    cols = {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}
                    if "parent_id" in cols:
                        for (cid,) in conn.execute(f"SELECT id FROM {table} WHERE parent_id = ?", (cur["id"],)).fetchall():
                            child_ids.append(cid)
                except Exception:
                    pass
                try:
                    for (cid,) in conn.execute(
                        "SELECT child_session_id FROM job WHERE session_id = ? AND child_session_id IS NOT NULL",
                        (cur["id"],),
                    ).fetchall():
                        child_ids.append(cid)
                except Exception:
                    pass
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
            elif cur["provider"] == "antigravity":
                for cs in idx.ag_children(cur["id"]):
                    if add_session(cs, True, "antigravity-parent"):
                        queue.append(included[("antigravity", cs["id"])])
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
# Command Collection
# ---------------------------------------------------------------------------

SHELL_TOOL_NAMES = {"shell", "bash", "powershell", "Bash"}
_EXIT_CODE_TRAILER_RE = re.compile(r"^Exit code:\s*(-?\d+)\s*$")


def _extract_opencode_output(content: Any, exit_code: int | None) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        chunks: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                t = item.get("text")
                if isinstance(t, str):
                    chunks.append(t)
            elif isinstance(item, str):
                chunks.append(item)
        if chunks and exit_code is not None:
            m = _EXIT_CODE_TRAILER_RE.match(chunks[-1].strip())
            if m and int(m.group(1)) == exit_code:
                chunks = chunks[:-1]
        return "\n".join(chunks)
    return ""


def _opencode_model(raw: dict[str, Any]) -> str | None:
    m = raw.get("modelID") or raw.get("modelId")
    if isinstance(m, str) and m:
        return m
    mod = raw.get("model")
    if isinstance(mod, str) and mod:
        return mod
    if isinstance(mod, dict):
        mid = mod.get("modelID") or mod.get("modelId") or mod.get("id")
        if isinstance(mid, str) and mid:
            return mid
    return None


def _opencode_background_results(messages: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    # A shell tool call completes at handoff. OpenCode records the actual result
    # as a separate synthetic message, identified by the shell ID, not the call ID.
    statuses = {"completed": "completed", "error": "error", "failed": "error",
                "cancelled": "cancelled", "canceled": "cancelled", "rejected": "rejected"}
    results = {}
    for msg in messages:
        if msg["role"] != "synthetic":
            continue
        raw = msg["raw"]
        meta = raw.get("metadata") or {}
        shell_id = meta.get("shellID")
        status = statuses.get(meta.get("state"))
        if meta.get("source") != "shell" or not isinstance(shell_id, str) or not status:
            continue
        exit_code = meta.get("exit")
        if type(exit_code) is not int:
            exit_code = None
        text = raw.get("text") or ""
        # Remove the provider's envelope without treating shell output as markup.
        wrapped = re.fullmatch(r"<background-result\b[^>]*>\r?\n(.*)\r?\n</background-result>\s*", text, re.S)
        if wrapped:
            text = wrapped.group(1)
            body, sep, trailer = text.rpartition("\n")
            match = _EXIT_CODE_TRAILER_RE.fullmatch(trailer.strip())
            if match and exit_code is not None and int(match.group(1)) == exit_code:
                text = body if sep else ""
        results[shell_id] = {
            "status": status, "exitCode": exit_code, "output": text,
            "endTs": msg["ts"] or None, "truncated": bool(meta.get("truncated")),
        }
    return results


def _output_preview(text: str) -> str:
    if not text:
        return ""
    for line in text.splitlines():
        s = line.strip()
        if s:
            return s[:PREVIEW_CHARS]
    return ""


def _finalize_record(rec: dict[str, Any]) -> dict[str, Any]:
    out = rec.get("output") or ""
    if not isinstance(out, str):
        out = str(out)
    err = rec.get("error") or ""
    if not isinstance(err, str):
        err = str(err)
    status = rec.get("status") or "completed"
    exit_code = rec.get("exitCode")
    failed = status in ("error", "cancelled", "rejected") or (exit_code is not None and exit_code != 0)

    out_bytes = len(out.encode("utf-8", errors="replace"))
    out_lines = len(out.splitlines()) if out else 0
    out_truncated = bool(rec.get("truncated"))
    full_out = out
    if len(full_out) > MAX_OUTPUT_CHARS:
        full_out = full_out[:MAX_OUTPUT_CHARS]
        out_truncated = True

    preview = _output_preview(out) or (_output_preview(err) if err else "")
    search_snip = out[:SEARCH_SNIPPET_CHARS]
    rev_src = f"{rec['id']}|{status}|{exit_code}|{out_bytes}|{len(err)}|{rec.get('endTs') or ''}"
    rev = hashlib.sha1(rev_src.encode("utf-8")).hexdigest()[:12]

    rec["output"] = full_out
    rec["error"] = err
    rec["failed"] = failed
    rec["outputLines"] = out_lines
    rec["outputBytes"] = out_bytes
    rec["outputPreview"] = preview
    rec["outputSnippet"] = search_snip
    rec["outputTruncated"] = out_truncated
    rec["hasOutput"] = bool(out or err)
    rec["rev"] = rev
    return rec


def collect_opencode_commands(
    sess: dict[str, Any],
    idx: StoreIndex,
    commands_out: list[dict[str, Any]],
    seq_counter: list[int],
) -> None:
    conn, _ = idx.oc_conn()
    if not conn:
        return
    sid = sess["id"]
    sess_cwd = sess.get("cwd") or ""
    sess_title = sess.get("title") or ""
    is_sub = bool(sess.get("is_subagent"))
    sub_src = sess.get("subagentSource")
    term = sess.get("terminal")

    messages = _get_opencode_messages_and_parts(conn, sid)
    background_results = _opencode_background_results(messages)
    prompt_number = 0
    for msg in messages:
        if msg.get("role") == "user":
            prompt_number += 1
        msg_model = _opencode_model(msg.get("raw") or {})
        for part in msg["content"]:
            if not isinstance(part, dict) or part.get("type") != "tool":
                continue
            tname = part.get("name") or part.get("tool") or ""
            if tname not in ("shell", "bash", "powershell"):
                continue
            st = part.get("state") or {}
            inp = st.get("input") or {}
            if not isinstance(inp, dict):
                inp = {}
            command = inp.get("command") or inp.get("cmd") or ""
            if not isinstance(command, str):
                command = str(command)
            meta = st.get("metadata") or {}
            if not isinstance(meta, dict):
                meta = {}
            status = st.get("status") or ("completed" if meta.get("status") == "completed" else "running")
            if not command and status not in ("error", "running"):
                continue

            exit_code = meta.get("exit")
            if exit_code is not None:
                try:
                    exit_code = int(exit_code)
                except Exception:
                    exit_code = None

            raw_content = st.get("content") if "content" in st else st.get("output")
            output = _extract_opencode_output(raw_content, exit_code)

            err = st.get("error")
            if isinstance(err, dict):
                err = err.get("message") or json.dumps(err)
            elif err is None:
                err = ""

            ptime = part.get("time") or {}
            ts = int(ptime.get("created") or ptime.get("ran") or part.get("_tc") or msg["ts"] or 0)
            ran_ts = ptime.get("ran") or ts
            end_ts = ptime.get("completed")
            if end_ts is None and status in ("completed", "error", "cancelled", "rejected"):
                end_ts = part.get("_tu")
            if end_ts is not None:
                end_ts = int(end_ts)
            shell_id = meta.get("shellID")
            background = status == "completed" and meta.get("status") == "running" and bool(shell_id)
            truncated = bool(meta.get("truncated"))
            if background:
                result = background_results.get(shell_id)
                if result:
                    status, exit_code, output, end_ts, truncated = (
                        result["status"], result["exitCode"], result["output"], result["endTs"], result["truncated"],
                    )
                else:
                    status, exit_code, output, end_ts, truncated = "running", None, "", None, False
            duration_ms = max(0, end_ts - int(ran_ts)) if (end_ts is not None and ran_ts) else None

            raw_wd = inp.get("workdir") or inp.get("cwd") or ""
            workdir = norm_path(raw_wd, sess_cwd, idx.home_dir) if raw_wd else sess_cwd
            desc = inp.get("description") or st.get("title") or part.get("title") or ""
            if not isinstance(desc, str):
                desc = ""

            call_id = part.get("id") or ""
            seq_counter[0] += 1
            cid_part = call_id or f"seq{seq_counter[0]}"
            commands_out.append(
                _finalize_record(
                    {
                        "id": f"opencode:{sid}:{cid_part}",
                        "callId": call_id or None,
                        "seq": seq_counter[0],
                        "ts": ts,
                        "endTs": end_ts,
                        "durationMs": duration_ms,
                        "provider": "opencode",
                        "sessionId": sid,
                        "sessionTitle": sess_title,
                        "terminal": term,
                        "isSubagent": is_sub,
                        "subagentSource": sub_src,
                        "toolName": tname,
                        "command": command,
                        "description": desc,
                        "output": output,
                        "error": err,
                        "status": status,
                        "exitCode": exit_code,
                        "cwd": workdir,
                        "timeout": inp.get("timeout"),
                        "pid": meta.get("pid"),
                        "shellId": shell_id,
                        "truncated": truncated,
                        "model": msg_model,
                        "turnId": str(prompt_number or 1),
                        "possiblePaths": [],
                        "background": background,
                    }
                )
            )


def collect_copilot_commands(
    sess: dict[str, Any],
    idx: StoreIndex,
    commands_out: list[dict[str, Any]],
    seq_counter: list[int],
) -> None:
    sdir = sess.get("path")
    if not sdir:
        return
    ev = os.path.join(sdir, "events.jsonl")
    if not os.path.isfile(ev):
        return

    sid = sess["id"]
    sess_cwd = sess.get("cwd") or ""
    sess_title = sess.get("title") or ""
    term = sess.get("terminal")
    base_is_sub = bool(sess.get("is_subagent"))
    base_src = sess.get("subagentSource")

    active_subagents: set[str] = set()
    by_call_id: dict[str, dict[str, Any]] = {}
    ordered_records: list[dict[str, Any]] = []

    try:
        with open(ev, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except Exception:
                    continue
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
                    tname = data.get("toolName") or ""
                    if tname not in ("bash", "shell", "powershell"):
                        continue
                    cid = data.get("toolCallId")
                    args = data.get("arguments") or {}
                    if not isinstance(args, dict):
                        args = {}
                    cmd = args.get("command") or ""
                    if not isinstance(cmd, str):
                        cmd = str(cmd)
                    desc = args.get("description") or ""
                    if not isinstance(desc, str):
                        desc = ""
                    is_sub = base_is_sub or bool(obj.get("agentId") or data.get("parentToolCallId") or active_subagents)
                    sub_src = base_src or ("copilot-inline" if is_sub else None)
                    shell_info = data.get("shellToolInfo") or {}
                    possible_paths = shell_info.get("possiblePaths") if isinstance(shell_info.get("possiblePaths"), list) else []
                    seq_counter[0] += 1
                    cid_part = cid or f"seq{seq_counter[0]}"
                    rec = {
                        "id": f"copilot:{sid}:{cid_part}",
                        "callId": cid or None,
                        "seq": seq_counter[0],
                        "ts": ts,
                        "endTs": None,
                        "durationMs": None,
                        "provider": "copilot",
                        "sessionId": sid,
                        "sessionTitle": sess_title,
                        "terminal": term,
                        "isSubagent": is_sub,
                        "subagentSource": sub_src,
                        "toolName": tname,
                        "command": cmd,
                        "description": desc,
                        "output": "",
                        "error": "",
                        "status": "running",
                        "exitCode": None,
                        "cwd": sess_cwd,
                        "timeout": args.get("initial_wait"),
                        "pid": None,
                        "shellId": None,
                        "truncated": False,
                        "model": data.get("model"),
                        "turnId": data.get("turnId"),
                        "possiblePaths": [str(p) for p in possible_paths if isinstance(p, str)],
                        "background": False,
                    }
                    ordered_records.append(rec)
                    if cid:
                        by_call_id[cid] = rec
                    continue

                if etype == "tool.execution_complete":
                    cid = data.get("toolCallId")
                    rec = by_call_id.get(cid) if cid else None
                    if not rec:
                        continue
                    success = data.get("success", True)
                    res = data.get("result") or {}
                    if not isinstance(res, dict):
                        res = {}
                    detailed = res.get("detailedContent")
                    plain = res.get("content")
                    output = detailed if (isinstance(detailed, str) and len(detailed) >= len(plain or "")) else (plain or "")
                    if not isinstance(output, str):
                        output = str(output)
                    err_obj = data.get("error")
                    err_msg = ""
                    if isinstance(err_obj, dict):
                        err_msg = err_obj.get("message") or json.dumps(err_obj)
                    elif isinstance(err_obj, str):
                        err_msg = err_obj
                    se = data.get("shellExecution") or {}
                    exit_code = se.get("exitCode") if isinstance(se, dict) else None
                    if exit_code is not None:
                        try:
                            exit_code = int(exit_code)
                        except Exception:
                            exit_code = None
                    rec["status"] = "completed" if success else "error"
                    rec["exitCode"] = exit_code
                    rec["output"] = output
                    rec["error"] = err_msg
                    rec["endTs"] = ts or rec["ts"]
                    if rec["ts"] and rec["endTs"]:
                        rec["durationMs"] = max(0, rec["endTs"] - rec["ts"])
                    if not rec["model"] and data.get("model"):
                        rec["model"] = data.get("model")
                    if not rec["turnId"] and data.get("turnId"):
                        rec["turnId"] = data.get("turnId")
    except OSError:
        pass

    for rec in ordered_records:
        commands_out.append(_finalize_record(rec))


def _claude_result_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        chunks: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                t = item.get("text")
                if isinstance(t, str):
                    chunks.append(t)
            elif isinstance(item, str):
                chunks.append(item)
        return "\n".join(chunks)
    return ""


def collect_claude_commands(
    sess: dict[str, Any],
    idx: StoreIndex,
    commands_out: list[dict[str, Any]],
    seq_counter: list[int],
) -> None:
    jpath = sess.get("path")
    if not jpath or not os.path.isfile(jpath):
        return
    cwd = sess.get("cwd") or ""
    sid = sess["id"]
    sess_title = sess.get("title") or ""
    term = sess.get("terminal")
    is_sub = bool(sess.get("is_subagent"))
    sub_src = sess.get("subagentSource")

    by_id: dict[str, dict[str, Any]] = {}
    ordered_records: list[dict[str, Any]] = []
    prompt_number = 0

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
                    cwd = norm_path(obj["cwd"], "", idx.home_dir)
                etype = obj.get("type")
                if etype == "assistant":
                    msg = obj.get("message") or {}
                    model = msg.get("model") if isinstance(msg.get("model"), str) else None
                    for part in msg.get("content") or []:
                        if not isinstance(part, dict) or part.get("type") != "tool_use":
                            continue
                        tname = part.get("name") or ""
                        if tname not in ("Bash", "bash", "shell", "powershell"):
                            continue
                        tid = part.get("id")
                        inp = part.get("input") or {}
                        if not isinstance(inp, dict):
                            inp = {}
                        cmd = inp.get("command") or ""
                        if not isinstance(cmd, str):
                            cmd = str(cmd)
                        desc = inp.get("description") or ""
                        if not isinstance(desc, str):
                            desc = ""
                        seq_counter[0] += 1
                        cid_part = tid or f"seq{seq_counter[0]}"
                        rec = {
                            "id": f"claude:{sid}:{cid_part}",
                            "callId": tid or None,
                            "seq": seq_counter[0],
                            "ts": ts,
                            "endTs": None,
                            "durationMs": None,
                            "provider": "claude",
                            "sessionId": sid,
                            "sessionTitle": sess_title,
                            "terminal": term,
                            "isSubagent": is_sub,
                            "subagentSource": sub_src,
                            "toolName": tname,
                            "command": cmd,
                            "description": desc,
                            "output": "",
                            "error": "",
                            "status": "running",
                            "exitCode": None,
                            "cwd": cwd,
                            "timeout": inp.get("timeout"),
                            "pid": None,
                            "shellId": None,
                            "truncated": False,
                            "model": model,
                            "turnId": str(prompt_number or 1),
                            "possiblePaths": [],
                            "background": bool(inp.get("run_in_background")),
                        }
                        ordered_records.append(rec)
                        if tid:
                            by_id[tid] = rec
                elif etype == "user":
                    tur = obj.get("toolUseResult")
                    content = (obj.get("message") or {}).get("content") or []
                    if not isinstance(content, list):
                        continue
                    if any(not isinstance(part, dict) or part.get("type") != "tool_result" for part in content):
                        prompt_number += 1
                    for tr in content:
                        if not isinstance(tr, dict) or tr.get("type") != "tool_result":
                            continue
                        rec = by_id.get(tr.get("tool_use_id") or "")
                        if not rec:
                            continue
                        is_err = bool(tr.get("is_error"))
                        interrupted = bool(isinstance(tur, dict) and tur.get("interrupted"))
                        out_text = ""
                        if isinstance(tur, dict) and ("stdout" in tur or "stderr" in tur):
                            so = tur.get("stdout") or ""
                            se = tur.get("stderr") or ""
                            if so and se:
                                out_text = so + ("" if so.endswith("\n") else "\n") + se
                            else:
                                out_text = so or se
                        if not out_text:
                            out_text = _claude_result_text(tr.get("content"))

                        exit_code = None
                        if isinstance(tur, dict) and tur.get("exitCode") is not None:
                            try:
                                exit_code = int(tur["exitCode"])
                            except Exception:
                                exit_code = None
                        if exit_code is None:
                            exit_code = 1 if is_err else 0

                        err_msg = ""
                        if interrupted:
                            err_msg = "Command interrupted"
                        elif is_err:
                            err_msg = out_text.splitlines()[0][:240] if out_text else "Command failed"

                        rec["status"] = "cancelled" if interrupted else ("error" if is_err else "completed")
                        rec["exitCode"] = exit_code
                        rec["output"] = out_text
                        rec["error"] = err_msg
                        rec["endTs"] = ts or rec["ts"]
                        if rec["ts"] and rec["endTs"]:
                            rec["durationMs"] = max(0, rec["endTs"] - rec["ts"])
                        if isinstance(tur, dict) and tur.get("backgroundTaskId"):
                            rec["shellId"] = str(tur["backgroundTaskId"])
                            rec["background"] = True
    except OSError:
        pass

    for rec in ordered_records:
        commands_out.append(_finalize_record(rec))


_AG_USER_STEP = 14
_AG_TOOL_STEP = 132
_AG_EXIT_RE = re.compile(r"Command exited with code (-?\d+)")
_AG_OUTPUT_MARKER = "Command output:\n"


def _ag_step_command(payload: bytes) -> dict[str, Any] | None:
    top_5 = _pb_first(payload, 5)
    call = _pb_first(top_5, 4)
    if not call or _pb_text(_pb_first(call, 2)) != "run_command":
        return None
    args: dict[str, Any] = {}
    try:
        parsed = json.loads(_pb_text(_pb_first(call, 3)) or "{}")
        if isinstance(parsed, dict):
            args = parsed
    except Exception:
        pass
    result = _pb_first(_pb_first(payload, 140), 2)
    result_text = _pb_text(_pb_first(result, 1))
    detail = _pb_first(_pb_first(_pb_first(result, 3), 10), 3)
    command = args.get("CommandLine")
    if not isinstance(command, str) or not command:
        command = _pb_text(_pb_first(detail, 1))
    exit_code = _pb_first(detail, 3, 0)
    if exit_code is None:
        m = _AG_EXIT_RE.search(result_text)
        exit_code = int(m.group(1)) if m else None
    elif exit_code >= 1 << 63:
        exit_code -= 1 << 64
    if detail is not None and _pb_first(detail, 4) is not None:
        output = _pb_text(_pb_first(detail, 4))
    elif _AG_OUTPUT_MARKER in result_text:
        output = result_text.split(_AG_OUTPUT_MARKER, 1)[1]
    else:
        output = ""
    desc = args.get("toolSummary")
    return {
        "callId": _pb_text(_pb_first(call, 1)) or None,
        "command": command,
        "description": desc if isinstance(desc, str) else "",
        "cwd": _pb_text(_pb_first(detail, 2)),
        "exitCode": exit_code,
        "output": output.replace("\r\n", "\n"),
        "hasResult": result is not None,
        "start": _pb_timestamp_ms(_pb_first(top_5, 6)) or _pb_timestamp_ms(_pb_first(top_5, 1)) or 0,
        "end": _pb_timestamp_ms(_pb_first(top_5, 8)),
    }


def collect_antigravity_commands(
    sess: dict[str, Any],
    idx: StoreIndex,
    commands_out: list[dict[str, Any]],
    seq_counter: list[int],
) -> None:
    ag_dir = idx.ag_dir()
    if not ag_dir:
        return
    sid = sess["id"]
    conv_db = os.path.join(ag_dir, "conversations", f"{sid}.db")
    if not os.path.isfile(conv_db):
        return
    sess_cwd = sess.get("cwd") or ""
    sess_title = sess.get("title") or ""
    term = sess.get("terminal")
    is_sub = bool(sess.get("is_subagent"))
    sub_src = sess.get("subagentSource")

    try:
        conn = sqlite3.connect(f"file:{conv_db}?mode=ro", uri=True, timeout=5.0)
    except sqlite3.Error:
        return
    try:
        rows = conn.execute(
            "SELECT idx, step_type, status, step_payload FROM steps WHERE step_type IN (?, ?) ORDER BY idx",
            (_AG_USER_STEP, _AG_TOOL_STEP),
        ).fetchall()
    except sqlite3.Error:
        rows = []
    finally:
        conn.close()

    prompt_number = 0
    for step_idx, step_type, step_status, payload in rows:
        if step_type == _AG_USER_STEP:
            prompt_number += 1
            continue
        if not payload:
            continue
        try:
            step = _ag_step_command(bytes(payload))
        except Exception:
            continue
        if not step or not step["command"]:
            continue

        if step_status == 3:
            status = "completed"
            err = ""
        elif step_status == 2:
            status = "running"
            err = ""
        elif step_status == 6:
            status = "rejected"
            err = "Command was rejected"
        else:
            status = "error"
            err = f"Antigravity step status {step_status}"

        running = status == "running"
        end_ts = None if running or status == "rejected" else step["end"]
        ts = int(step["start"] or 0)
        duration_ms = max(0, end_ts - ts) if (end_ts is not None and ts) else None
        seq_counter[0] += 1
        cid_part = step["callId"] or f"step{step_idx}"
        commands_out.append(
            _finalize_record(
                {
                    "id": f"antigravity:{sid}:{cid_part}",
                    "callId": step["callId"],
                    "seq": seq_counter[0],
                    "ts": ts,
                    "endTs": end_ts,
                    "durationMs": duration_ms,
                    "provider": "antigravity",
                    "sessionId": sid,
                    "sessionTitle": sess_title,
                    "terminal": term,
                    "isSubagent": is_sub,
                    "subagentSource": sub_src,
                    "toolName": "run_command",
                    "command": step["command"],
                    "description": step["description"],
                    "output": "" if running else step["output"],
                    "error": err,
                    "status": status,
                    "exitCode": None if running or status == "rejected" else step["exitCode"],
                    "cwd": step["cwd"] or sess_cwd,
                    "timeout": None,
                    "pid": None,
                    "shellId": None,
                    "truncated": False,
                    "model": None,
                    "turnId": str(prompt_number or 1),
                    "possiblePaths": [],
                    "background": False,
                }
            )
        )


def _strip_full_output(rec: dict[str, Any]) -> dict[str, Any]:
    out = dict(rec)
    out.pop("output", None)
    return out


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def run_extract(payload: dict[str, Any]) -> dict[str, Any]:
    candidates = payload.get("candidates") or []
    preferred_term = payload.get("preferredTerminal")
    scope = payload.get("scope") or "focused"
    selected_id = payload.get("selectedCommand")
    only_id = payload.get("onlyCommand")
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

        raw_commands: list[dict[str, Any]] = []
        seq_counter = [0]

        for s in included_sessions:
            if s["provider"] == "opencode":
                collect_opencode_commands(s, idx, raw_commands, seq_counter)
            elif s["provider"] == "copilot":
                collect_copilot_commands(s, idx, raw_commands, seq_counter)
            elif s["provider"] == "claude":
                collect_claude_commands(s, idx, raw_commands, seq_counter)
            elif s["provider"] == "antigravity":
                collect_antigravity_commands(s, idx, raw_commands, seq_counter)

        raw_commands.sort(key=lambda c: (int(c.get("ts") or 0), int(c.get("seq") or 0)))
        for i, cmd in enumerate(raw_commands):
            cmd["index"] = i + 1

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

        if only_id:
            match = next((c for c in raw_commands if c["id"] == only_id), None)
            return {
                "resolvedSessions": resolved_out,
                "tabSessions": list(tab_sessions_map.values()),
                "command": match,
            }

        chosen = None
        if selected_id:
            chosen = next((c for c in raw_commands if c["id"] == selected_id), None)
        if chosen is None and raw_commands:
            chosen = raw_commands[0]

        return {
            "resolvedSessions": resolved_out,
            "tabSessions": list(tab_sessions_map.values()),
            "commands": [_strip_full_output(c) for c in raw_commands],
            "selectedCommand": chosen["id"] if chosen else None,
            "command": chosen,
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
