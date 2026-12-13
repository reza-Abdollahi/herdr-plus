#!/usr/bin/env python3
import argparse
import datetime
import json
import os
import re
import sqlite3
import urllib.parse


BOILERPLATE_RE = re.compile(
    r"<(?:system-reminder|memories|current_datetime|local-command-caveat|command-name)>.*?</(?:system-reminder|memories|current_datetime|local-command-caveat|command-name)>",
    re.IGNORECASE | re.DOTALL,
)
PREFILTER_SPLIT_RE = re.compile(r'["\\\n\r\t/\b\f]|[^\x20-\x7e]')


def expand_home(rel_path: str) -> str:
    base = os.environ.get("HERDR_SESSIONS_HOME")
    if base:
        stripped = rel_path[2:] if rel_path.startswith("~/") else rel_path.lstrip("~")
        return os.path.join(base, stripped)
    return os.path.expanduser(rel_path)


def unquote(val: str) -> str:
    val = val.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        inner = val[1:-1]
        if val[0] == '"':
            inner = inner.replace('\\"', '"').replace("\\\\", "\\")
        else:
            inner = inner.replace("''", "'")
        return inner
    return val


def parse_iso_ms(text: str):
    if not text:
        return None
    try:
        dt = datetime.datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def clean_searchable_text(text: str) -> str:
    if not text or not isinstance(text, str):
        return ""
    if "<" in text:
        return BOILERPLATE_RE.sub("", text)
    return text


def find_snippet(text: str, query_lower: str):
    cleaned = clean_searchable_text(text)
    if not cleaned:
        return None
    idx = cleaned.lower().find(query_lower)
    if idx < 0:
        return None
    line_start = cleaned.rfind("\n", 0, idx)
    line_start = 0 if line_start < 0 else line_start + 1
    line_end = cleaned.find("\n", idx)
    line_end = len(cleaned) if line_end < 0 else line_end
    line = " ".join(cleaned[line_start:line_end].split())
    if not line:
        line = " ".join(cleaned.split())
    if len(line) <= 120:
        return line
    m_idx = line.lower().find(query_lower)
    if m_idx < 0:
        m_idx = 0
    center = m_idx + len(query_lower) // 2
    half = 58
    start = max(0, center - half)
    end = start + 118
    if end > len(line):
        end = len(line)
        start = max(0, end - 118)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(line) else ""
    budget = 120 - len(prefix) - len(suffix)
    slice_text = line[start : start + budget].strip()
    return f"{prefix}{slice_text}{suffix}"[:120]


def best_prefilter_token(query_lower: str) -> str:
    tokens = PREFILTER_SPLIT_RE.split(query_lower)
    return max(tokens, key=len, default="")


def iter_strings(val):
    if isinstance(val, str):
        if val:
            yield val
    elif isinstance(val, list):
        for item in val:
            yield from iter_strings(item)
    elif isinstance(val, dict):
        for v in val.values():
            yield from iter_strings(v)


def match_first_snippet(values, query_lower: str):
    for val in values:
        for text in iter_strings(val):
            snippet = find_snippet(text, query_lower)
            if snippet:
                return snippet
    return None


def collect_opencode(cutoff_ms: int, sessions: list):
    candidates = [
        expand_home("~/.local/share/opencode/opencode.db"),
        expand_home("~/Library/Application Support/opencode/opencode.db"),
    ]
    db_path = next((p for p in candidates if os.path.exists(p)), None)
    if not db_path:
        return
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        for table in ("session_v2", "session"):
            try:
                rows = conn.execute(
                    f"SELECT id, title, directory, time_created, time_updated "
                    f"FROM {table} "
                    "WHERE parent_id IS NULL AND time_archived IS NULL AND time_created >= ? "
                    "ORDER BY time_created DESC LIMIT 500",
                    (cutoff_ms,),
                ).fetchall()
                for sid, title, cwd, tc, tu in rows:
                    cwd = cwd or ""
                    sessions.append({
                        "provider": "opencode",
                        "id": sid,
                        "title": (title or "").strip() or "Untitled session",
                        "cwd": cwd,
                        "cwd_exists": bool(cwd and os.path.isdir(cwd)),
                        "created_ms": int(tc),
                        "updated_ms": int(tu or tc),
                    })
                break
            except sqlite3.OperationalError:
                continue
        conn.close()
    except Exception:
        pass


def extract_opencode_message_values(mtype: str, data: dict):
    if not isinstance(data, dict):
        return []
    if mtype == "user":
        return [data.get("text")]
    if mtype == "assistant":
        vals = []
        for part in data.get("content") or []:
            if not isinstance(part, dict):
                continue
            ptype = part.get("type")
            if ptype in ("text", "reasoning"):
                vals.append(part.get("text"))
            elif ptype == "tool":
                state = part.get("state") or {}
                vals.append(part.get("name"))
                vals.append(state.get("input"))
                vals.append(state.get("content"))
                vals.append(state.get("error"))
        return vals
    if mtype == "compaction":
        return [data.get("summary")]
    if mtype == "shell":
        return [data.get("command"), data.get("output")]
    return []


def extract_opencode_part_values(ptype: str, data: dict):
    if not isinstance(data, dict):
        return []
    if ptype in ("text", "reasoning"):
        return [data.get("text")]
    if ptype == "tool":
        state = data.get("state") or {}
        return [data.get("name"), data.get("tool"), state.get("input"), state.get("content"), state.get("error")]
    if ptype == "compaction":
        return [data.get("summary")]
    return [data.get("text"), data.get("content")]


def search_opencode(cutoff_ms: int, query_lower: str, prefilter_token: str, starred_ids: set, matches: dict, matched_sessions: list):
    candidates = [
        expand_home("~/.local/share/opencode/opencode.db"),
        expand_home("~/Library/Application Support/opencode/opencode.db"),
    ]
    db_path = next((p for p in candidates if os.path.exists(p)), None)
    if not db_path:
        return
    starred_list = sorted(starred_ids)
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        sess_table = None
        cand_by_id = {}
        for table in ("session_v2", "session"):
            try:
                if starred_list:
                    ph = ",".join("?" for _ in starred_list)
                    sql = (
                        f"SELECT id, title, directory, time_created, time_updated "
                        f"FROM {table} "
                        f"WHERE parent_id IS NULL AND time_archived IS NULL AND (time_created >= ? OR id IN ({ph})) "
                        f"ORDER BY time_created DESC"
                    )
                    params = [cutoff_ms, *starred_list]
                else:
                    sql = (
                        f"SELECT id, title, directory, time_created, time_updated "
                        f"FROM {table} "
                        "WHERE parent_id IS NULL AND time_archived IS NULL AND time_created >= ? "
                        "ORDER BY time_created DESC"
                    )
                    params = [cutoff_ms]
                rows = conn.execute(sql, params).fetchall()
                sess_table = table
                for sid, title, cwd, tc, tu in rows:
                    cwd = cwd or ""
                    cand_by_id[sid] = {
                        "provider": "opencode",
                        "id": sid,
                        "title": (title or "").strip() or "Untitled session",
                        "cwd": cwd,
                        "cwd_exists": bool(cwd and os.path.isdir(cwd)),
                        "created_ms": int(tc),
                        "updated_ms": int(tu or tc),
                    }
                break
            except sqlite3.OperationalError:
                continue

        if not sess_table or not cand_by_id:
            conn.close()
            return

        or_starred = f"OR s.id IN ({','.join('?' for _ in starred_list)})" if starred_list else ""
        base_params = [cutoff_ms, *starred_list]

        if sess_table == "session_v2":
            msg_sql = (
                "SELECT m.session_id, m.type, m.data "
                "FROM session_message m "
                "JOIN session_v2 s ON m.session_id = s.id "
                f"WHERE s.parent_id IS NULL AND s.time_archived IS NULL AND (s.time_created >= ? {or_starred}) "
                "AND m.type IN ('user', 'assistant', 'compaction', 'shell')"
            )
            msg_params = list(base_params)
            if prefilter_token:
                msg_sql += " AND instr(lower(m.data), ?) > 0"
                msg_params.append(prefilter_token)
            msg_sql += " ORDER BY m.time_created DESC"
            try:
                for sid, mtype, raw_data in conn.execute(msg_sql, msg_params):
                    key = f"opencode:{sid}"
                    if key in matches or sid not in cand_by_id:
                        continue
                    try:
                        data = json.loads(raw_data)
                    except Exception:
                        continue
                    vals = extract_opencode_message_values(mtype, data)
                    snippet = match_first_snippet(vals, query_lower)
                    if snippet:
                        matches[key] = snippet
                        matched_sessions.append(cand_by_id[sid])
            except sqlite3.OperationalError:
                pass

            # Forward-compatible check for session_part if populated
            try:
                has_parts = conn.execute("SELECT 1 FROM session_part LIMIT 1").fetchone()
                if has_parts:
                    part_sql = (
                        "SELECT p.session_id, p.type, p.data "
                        "FROM session_part p "
                        "JOIN session_v2 s ON p.session_id = s.id "
                        f"WHERE s.parent_id IS NULL AND s.time_archived IS NULL AND (s.time_created >= ? {or_starred})"
                    )
                    part_params = list(base_params)
                    if prefilter_token:
                        part_sql += " AND instr(lower(p.data), ?) > 0"
                        part_params.append(prefilter_token)
                    part_sql += " ORDER BY p.time_created DESC"
                    for sid, ptype, raw_data in conn.execute(part_sql, part_params):
                        key = f"opencode:{sid}"
                        if key in matches or sid not in cand_by_id:
                            continue
                        try:
                            data = json.loads(raw_data)
                        except Exception:
                            continue
                        vals = extract_opencode_part_values(ptype, data)
                        snippet = match_first_snippet(vals, query_lower)
                        if snippet:
                            matches[key] = snippet
                            matched_sessions.append(cand_by_id[sid])
            except sqlite3.OperationalError:
                pass
        else:
            # Legacy schema: message / part tables
            for tbl, col_type in (("part", "data"), ("message", "data")):
                try:
                    leg_sql = (
                        f"SELECT t.session_id, t.{col_type} "
                        f"FROM {tbl} t "
                        "JOIN session s ON t.session_id = s.id "
                        f"WHERE s.parent_id IS NULL AND s.time_archived IS NULL AND (s.time_created >= ? {or_starred})"
                    )
                    leg_params = list(base_params)
                    if prefilter_token:
                        leg_sql += f" AND instr(lower(t.{col_type}), ?) > 0"
                        leg_params.append(prefilter_token)
                    leg_sql += " ORDER BY t.time_created DESC"
                    for sid, raw_data in conn.execute(leg_sql, leg_params):
                        key = f"opencode:{sid}"
                        if key in matches or sid not in cand_by_id:
                            continue
                        try:
                            data = json.loads(raw_data)
                        except Exception:
                            continue
                        ptype = data.get("type", "") if isinstance(data, dict) else ""
                        vals = extract_opencode_part_values(ptype, data)
                        snippet = match_first_snippet(vals, query_lower)
                        if snippet:
                            matches[key] = snippet
                            matched_sessions.append(cand_by_id[sid])
                except sqlite3.OperationalError:
                    continue

        conn.close()
    except Exception:
        pass


def collect_copilot(cutoff_sec: float, cutoff_ms: int, sessions: list):
    cp_dir = expand_home("~/.copilot/session-state")
    if not os.path.isdir(cp_dir):
        return
    try:
        with os.scandir(cp_dir) as it:
            for entry in it:
                if not entry.is_dir():
                    continue
                ws = os.path.join(entry.path, "workspace.yaml")
                try:
                    st = os.stat(ws)
                except OSError:
                    continue
                if st.st_mtime < cutoff_sec:
                    continue
                data = {}
                try:
                    with open(ws, "r", encoding="utf-8", errors="replace") as f:
                        for line in f:
                            if ":" in line:
                                k, v = line.split(":", 1)
                                data[k.strip()] = unquote(v)
                except OSError:
                    continue
                if (data.get("client_name") or data.get("last_client_name")) != "github/cli":
                    continue
                ms = parse_iso_ms(data.get("created_at", ""))
                if ms is None or ms < cutoff_ms:
                    continue
                title = data.get("name", "").strip()
                if not title:
                    ev = os.path.join(entry.path, "events.jsonl")
                    if not os.path.exists(ev):
                        continue
                    try:
                        with open(ev, "r", encoding="utf-8", errors="replace") as ef:
                            for line in ef:
                                if '"user.message"' not in line:
                                    continue
                                obj = json.loads(line)
                                if obj.get("type") == "user.message":
                                    c = (obj.get("data") or {}).get("content", "")
                                    if isinstance(c, str) and c.strip():
                                        title = c.strip().splitlines()[0][:100]
                                        break
                    except Exception:
                        pass
                    if not title:
                        continue
                ums = parse_iso_ms(data.get("updated_at", "")) or ms
                cwd = data.get("cwd", "")
                sessions.append({
                    "provider": "copilot",
                    "id": data.get("id") or entry.name,
                    "title": title,
                    "cwd": cwd,
                    "cwd_exists": bool(cwd and os.path.isdir(cwd)),
                    "created_ms": ms,
                    "updated_ms": ums,
                })
    except OSError:
        pass


def extract_copilot_event_values(etype: str, d: dict):
    if not isinstance(d, dict):
        return []
    if etype == "user.message":
        c = d.get("content")
        tc = d.get("transformedContent")
        return [c, tc]
    if etype == "assistant.message":
        vals = [d.get("content"), d.get("reasoningBlocks")]
        for req in d.get("toolRequests") or []:
            if isinstance(req, dict):
                vals.append(req.get("name"))
                vals.append(req.get("intentionSummary"))
                vals.append(req.get("arguments"))
        return vals
    if etype == "assistant.fusion_phase_completed":
        return [d.get("content")]
    if etype == "tool.execution_start":
        return [d.get("toolName"), d.get("arguments")]
    if etype == "tool.execution_complete":
        res = d.get("result") or {}
        if isinstance(res, dict):
            return [res.get("content"), res.get("detailedContent")]
        return []
    if etype == "session.compaction_complete":
        return [d.get("summaryContent")]
    if etype == "subagent.started":
        return [d.get("agentName"), d.get("agentDisplayName"), d.get("agentDescription")]
    return []


def search_copilot(cutoff_sec: float, cutoff_ms: int, query_lower: str, prefilter_token: str, starred_ids: set, matches: dict, matched_sessions: list):
    cp_dir = expand_home("~/.copilot/session-state")
    if not os.path.isdir(cp_dir):
        return
    try:
        with os.scandir(cp_dir) as it:
            for entry in it:
                if not entry.is_dir():
                    continue
                ws = os.path.join(entry.path, "workspace.yaml")
                try:
                    st = os.stat(ws)
                except OSError:
                    continue
                maybe_starred = entry.name in starred_ids
                if st.st_mtime < cutoff_sec and not maybe_starred:
                    continue
                data = {}
                try:
                    with open(ws, "r", encoding="utf-8", errors="replace") as f:
                        for line in f:
                            if ":" in line:
                                k, v = line.split(":", 1)
                                data[k.strip()] = unquote(v)
                except OSError:
                    continue
                if (data.get("client_name") or data.get("last_client_name")) != "github/cli":
                    continue
                sid = data.get("id") or entry.name
                is_starred = (sid in starred_ids) or (entry.name in starred_ids)
                ms = parse_iso_ms(data.get("created_at", ""))
                if not is_starred and (ms is None or ms < cutoff_ms):
                    continue
                if ms is None:
                    ms = int(st.st_mtime * 1000)

                title = data.get("name", "").strip()
                snippet = None
                summary = data.get("summary", "").strip()
                if summary:
                    snippet = find_snippet(summary, query_lower)

                ev = os.path.join(entry.path, "events.jsonl")
                if os.path.exists(ev) and (not title or snippet is None):
                    try:
                        with open(ev, "r", encoding="utf-8", errors="replace") as ef:
                            for line in ef:
                                need_title = not title and '"user.message"' in line
                                need_match = snippet is None and (not prefilter_token or prefilter_token in line.lower())
                                if not need_title and not need_match:
                                    continue
                                try:
                                    obj = json.loads(line)
                                except Exception:
                                    continue
                                etype = obj.get("type")
                                d = obj.get("data") or {}
                                if need_title and etype == "user.message":
                                    c = d.get("content", "")
                                    if isinstance(c, str) and c.strip():
                                        title = c.strip().splitlines()[0][:100]
                                if need_match:
                                    vals = extract_copilot_event_values(etype, d)
                                    if vals:
                                        s_hit = match_first_snippet(vals, query_lower)
                                        if s_hit:
                                            snippet = s_hit
                                if title and snippet is not None:
                                    break
                    except OSError:
                        pass

                if snippet is None:
                    continue
                if not title:
                    if not is_starred:
                        continue
                    title = summary[:100] or "Copilot session"

                ums = parse_iso_ms(data.get("updated_at", "")) or ms
                cwd = data.get("cwd", "")
                key = f"copilot:{sid}"
                if key not in matches:
                    matches[key] = snippet
                    matched_sessions.append({
                        "provider": "copilot",
                        "id": sid,
                        "title": title,
                        "cwd": cwd,
                        "cwd_exists": bool(cwd and os.path.isdir(cwd)),
                        "created_ms": ms,
                        "updated_ms": ums,
                    })
    except OSError:
        pass


def load_claude_history_titles() -> dict:
    history_titles = {}
    cl_hist = expand_home("~/.claude/history.jsonl")
    if os.path.exists(cl_hist):
        try:
            with open(cl_hist, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    if not line.strip():
                        continue
                    try:
                        obj = json.loads(line)
                        sid = obj.get("sessionId")
                        disp = (obj.get("display") or "").strip()
                        if sid and disp and sid not in history_titles and not disp.startswith("/"):
                            history_titles[sid] = disp.splitlines()[0][:100]
                    except Exception:
                        pass
        except OSError:
            pass
    return history_titles


def collect_claude(cutoff_sec: float, cutoff_ms: int, sessions: list):
    history_titles = load_claude_history_titles()
    cl_projects = expand_home("~/.claude/projects")
    if not os.path.isdir(cl_projects):
        return
    try:
        with os.scandir(cl_projects) as p_it:
            for proj in p_it:
                if not proj.is_dir():
                    continue
                try:
                    with os.scandir(proj.path) as f_it:
                        for f_entry in f_it:
                            if not f_entry.name.endswith(".jsonl") or not f_entry.is_file():
                                continue
                            try:
                                st = f_entry.stat()
                            except OSError:
                                continue
                            if st.st_mtime < cutoff_sec:
                                continue
                            sid = f_entry.name[:-6]
                            first_ts = None
                            last_ts = None
                            cwd = ""
                            title = ""
                            custom_title = ""
                            has_user = False
                            try:
                                with open(f_entry.path, "r", encoding="utf-8", errors="replace") as f:
                                    for line in f:
                                        if not line.strip():
                                            continue
                                        try:
                                            obj = json.loads(line)
                                        except Exception:
                                            continue
                                        ts_ms = parse_iso_ms(obj.get("timestamp", ""))
                                        if ts_ms is not None:
                                            if first_ts is None or ts_ms < first_ts:
                                                first_ts = ts_ms
                                            if last_ts is None or ts_ms > last_ts:
                                                last_ts = ts_ms
                                        if not cwd and obj.get("cwd"):
                                            cwd = obj.get("cwd")
                                        t = obj.get("type")
                                        if t == "custom-title" and obj.get("customTitle"):
                                            custom_title = str(obj.get("customTitle")).strip()
                                        elif t == "summary" and obj.get("summary") and not custom_title:
                                            custom_title = str(obj.get("summary")).strip()
                                        elif t == "user" and not obj.get("isMeta") and not title:
                                            msg = obj.get("message") or {}
                                            content = msg.get("content")
                                            text = ""
                                            if isinstance(content, str):
                                                text = content
                                            elif isinstance(content, list):
                                                for part in content:
                                                    if isinstance(part, dict) and part.get("type") == "text":
                                                        text = part.get("text", "")
                                                        break
                                            text = (text or "").strip()
                                            if text and not text.startswith("<command-name>") and not text.startswith("<local-command-"):
                                                title = text.splitlines()[0][:100]
                                                has_user = True
                            except OSError:
                                continue
                            final_title = custom_title or title or history_titles.get(sid, "")
                            if not final_title and not has_user:
                                continue
                            if first_ts is None:
                                first_ts = int(st.st_mtime * 1000)
                            if first_ts < cutoff_ms:
                                continue
                            sessions.append({
                                "provider": "claude",
                                "id": sid,
                                "title": final_title or "Claude session",
                                "cwd": cwd,
                                "cwd_exists": bool(cwd and os.path.isdir(cwd)),
                                "created_ms": first_ts,
                                "updated_ms": last_ts or first_ts,
                            })
                except OSError:
                    continue
    except OSError:
        pass


def extract_claude_line_values(t: str, obj: dict):
    if t == "custom-title":
        return [obj.get("customTitle")]
    if t == "summary":
        return [obj.get("summary")]
    if t == "user":
        if obj.get("isMeta"):
            return []
        msg = obj.get("message") or {}
        content = msg.get("content")
        if isinstance(content, str):
            return [content]
        if isinstance(content, list):
            vals = []
            for part in content:
                if isinstance(part, dict):
                    ptype = part.get("type")
                    if ptype == "text":
                        vals.append(part.get("text"))
                    elif ptype == "tool_result":
                        vals.append(part.get("content"))
            return vals
        return []
    if t == "assistant":
        msg = obj.get("message") or {}
        content = msg.get("content")
        if isinstance(content, str):
            return [content]
        if isinstance(content, list):
            vals = []
            for part in content:
                if isinstance(part, dict):
                    ptype = part.get("type")
                    if ptype == "text":
                        vals.append(part.get("text"))
                    elif ptype == "thinking":
                        vals.append(part.get("thinking"))
                    elif ptype == "tool_use":
                        vals.append(part.get("name"))
                        vals.append(part.get("input"))
                    elif ptype == "tool_result":
                        vals.append(part.get("content"))
            return vals
        return []
    return []


def search_claude(cutoff_sec: float, cutoff_ms: int, query_lower: str, prefilter_token: str, starred_ids: set, matches: dict, matched_sessions: list):
    history_titles = load_claude_history_titles()
    cl_projects = expand_home("~/.claude/projects")
    if not os.path.isdir(cl_projects):
        return
    try:
        with os.scandir(cl_projects) as p_it:
            for proj in p_it:
                if not proj.is_dir():
                    continue
                try:
                    with os.scandir(proj.path) as f_it:
                        for f_entry in f_it:
                            if not f_entry.name.endswith(".jsonl") or not f_entry.is_file():
                                continue
                            try:
                                st = f_entry.stat()
                            except OSError:
                                continue
                            sid = f_entry.name[:-6]
                            is_starred = sid in starred_ids
                            if st.st_mtime < cutoff_sec and not is_starred:
                                continue
                            first_ts = None
                            last_ts = None
                            cwd = ""
                            title = ""
                            custom_title = ""
                            has_user = False
                            snippet = None
                            try:
                                with open(f_entry.path, "r", encoding="utf-8", errors="replace") as f:
                                    for line in f:
                                        if not line.strip():
                                            continue
                                        need_meta = (first_ts is None) or (not cwd) or (not custom_title) or (not title)
                                        need_match = (snippet is None) and (not prefilter_token or prefilter_token in line.lower())
                                        if not need_meta and not need_match and '"timestamp"' not in line:
                                            continue
                                        try:
                                            obj = json.loads(line)
                                        except Exception:
                                            continue
                                        ts_ms = parse_iso_ms(obj.get("timestamp", ""))
                                        if ts_ms is not None:
                                            if first_ts is None or ts_ms < first_ts:
                                                first_ts = ts_ms
                                            if last_ts is None or ts_ms > last_ts:
                                                last_ts = ts_ms
                                        if not cwd and obj.get("cwd"):
                                            cwd = obj.get("cwd")
                                        t = obj.get("type")
                                        if t == "custom-title" and obj.get("customTitle"):
                                            custom_title = str(obj.get("customTitle")).strip()
                                        elif t == "summary" and obj.get("summary") and not custom_title:
                                            custom_title = str(obj.get("summary")).strip()
                                        elif t == "user" and not obj.get("isMeta") and not title:
                                            msg = obj.get("message") or {}
                                            content = msg.get("content")
                                            text = ""
                                            if isinstance(content, str):
                                                text = content
                                            elif isinstance(content, list):
                                                for part in content:
                                                    if isinstance(part, dict) and part.get("type") == "text":
                                                        text = part.get("text", "")
                                                        break
                                            text = (text or "").strip()
                                            if text and not text.startswith("<command-name>") and not text.startswith("<local-command-"):
                                                title = text.splitlines()[0][:100]
                                                has_user = True

                                        if need_match and t in ("user", "assistant", "custom-title", "summary"):
                                            vals = extract_claude_line_values(t, obj)
                                            if vals:
                                                s_hit = match_first_snippet(vals, query_lower)
                                                if s_hit:
                                                    snippet = s_hit
                            except OSError:
                                continue

                            if snippet is None:
                                continue
                            final_title = custom_title or title or history_titles.get(sid, "")
                            if not final_title and not has_user and not is_starred:
                                continue
                            if first_ts is None:
                                first_ts = int(st.st_mtime * 1000)
                            if first_ts < cutoff_ms and not is_starred:
                                continue
                            key = f"claude:{sid}"
                            if key not in matches:
                                matches[key] = snippet
                                matched_sessions.append({
                                    "provider": "claude",
                                    "id": sid,
                                    "title": final_title or "Claude session",
                                    "cwd": cwd,
                                    "cwd_exists": bool(cwd and os.path.isdir(cwd)),
                                    "created_ms": first_ts,
                                    "updated_ms": last_ts or first_ts,
                                })
                except OSError:
                    continue
    except OSError:
        pass


def _pb_read_varint(buf: bytes, pos: int):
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
            if ln < 0 or pos + ln > end:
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


def _pb_timestamp_ms(buf: bytes):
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


def _extract_antigravity_created_ms(raw_summary):
    if not raw_summary or not isinstance(raw_summary, (bytes, bytearray)):
        return None
    traj_created = None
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
    return traj_created


def _pb_utf8(chunk: bytes) -> str:
    try:
        return chunk.decode("utf-8")
    except UnicodeDecodeError:
        return ""


def _extract_antigravity_step_values(step_type: int, payload: bytes):
    """Extract user, assistant, and tool text from a serialized step payload."""
    if not payload or not isinstance(payload, (bytes, bytearray)):
        return []
    buf = bytes(payload)
    vals = []
    if step_type == 14:
        for fn, wt, val in _pb_iter_fields(buf):
            if fn == 19 and wt == 2:
                for ufn, uwt, uval in _pb_iter_fields(val):
                    if ufn == 2 and uwt == 2:
                        txt = _pb_utf8(uval)
                        if txt:
                            vals.append(txt)
    elif step_type == 15:
        for fn, wt, val in _pb_iter_fields(buf):
            if fn == 20 and wt == 2:
                for afn, awt, aval in _pb_iter_fields(val):
                    if afn in (1, 3, 8) and awt == 2:
                        txt = _pb_utf8(aval)
                        if txt:
                            vals.append(txt)
    elif step_type == 132:
        for fn, wt, val in _pb_iter_fields(buf):
            if fn == 5 and wt == 2:
                for mfn, mwt, mval in _pb_iter_fields(val):
                    if mfn == 4 and mwt == 2:
                        for cfn, cwt, cval in _pb_iter_fields(mval):
                            if cfn in (2, 3) and cwt == 2:
                                txt = _pb_utf8(cval)
                                if txt:
                                    vals.append(txt)
            elif fn == 140 and wt == 2:
                for rfn, rwt, rval in _pb_iter_fields(val):
                    if rfn == 2 and rwt == 2:
                        for ofn, owt, oval in _pb_iter_fields(rval):
                            if ofn == 1 and owt == 2:
                                txt = _pb_utf8(oval)
                                if txt:
                                    vals.append(txt)
    return vals


def _parse_antigravity_cwd(workspace_uris_raw: str) -> str:
    if not workspace_uris_raw:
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
            parsed = urllib.parse.urlparse(uri)
            path = urllib.parse.unquote(parsed.path)
            if len(path) >= 3 and path[0] == "/" and path[2] == ":" and path[1].isalpha():
                path = path[1:]
            if path:
                return path
        elif os.path.isabs(uri):
            return uri
    return ""


def _load_antigravity_candidates(conn: sqlite3.Connection, cutoff_ms: int, starred_ids: set | None = None):
    """Load non-child, non-archived Antigravity conversation summaries."""
    starred = starred_ids or set()
    archived_ids = set()
    try:
        for (sid,) in conn.execute("SELECT DISTINCT conversation_id FROM conversations_fts WHERE archived = 1"):
            if sid:
                archived_ids.add(sid)
    except sqlite3.OperationalError:
        pass

    rows = conn.execute(
        "SELECT conversation_id, title, preview, step_count, last_modified_time, "
        "workspace_uris, last_user_input_time, raw_summary "
        "FROM conversation_summaries "
        "WHERE (parent_conversation_id IS NULL OR parent_conversation_id = '') "
        "AND COALESCE(nesting_depth, 0) = 0 "
        "ORDER BY last_modified_time DESC"
    ).fetchall()

    results = []
    for sid, title, preview, step_count, last_mod, ws_uris, last_input, raw_summary in rows:
        if not sid or sid in archived_ids:
            continue
        is_starred = sid in starred
        created_ms = (
            _extract_antigravity_created_ms(raw_summary)
            or parse_iso_ms(last_input or "")
            or parse_iso_ms(last_mod or "")
        )
        if created_ms is None:
            continue
        if created_ms < cutoff_ms and not is_starred:
            continue
        raw_title = (title or "").strip()
        raw_preview = (preview or "").strip()
        if (step_count or 0) <= 0 and not raw_title and not raw_preview and not is_starred:
            continue
        final_title = raw_title or (raw_preview.splitlines()[0][:100] if raw_preview else "") or "Antigravity session"
        updated_ms = parse_iso_ms(last_mod or "") or created_ms
        cwd = _parse_antigravity_cwd(ws_uris or "")
        session = {
            "provider": "antigravity",
            "id": sid,
            "title": final_title,
            "cwd": cwd,
            "cwd_exists": bool(cwd and os.path.isdir(cwd)),
            "created_ms": int(created_ms),
            "updated_ms": int(updated_ms),
        }
        results.append((session, int(step_count or 0), raw_title, raw_preview))
    return results


def collect_antigravity(cutoff_ms: int, sessions: list):
    db_path = expand_home("~/.gemini/antigravity-cli/conversation_summaries.db")
    if not os.path.exists(db_path):
        return
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        candidates = _load_antigravity_candidates(conn, cutoff_ms)
        conn.close()
        candidates.sort(key=lambda item: item[0]["created_ms"], reverse=True)
        for session, _, _, _ in candidates[:500]:
            sessions.append(session)
    except Exception:
        pass


def search_antigravity(cutoff_ms: int, query_lower: str, prefilter_token: str, starred_ids: set, matches: dict, matched_sessions: list):
    db_path = expand_home("~/.gemini/antigravity-cli/conversation_summaries.db")
    if not os.path.exists(db_path):
        return
    try:
        conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        candidates = _load_antigravity_candidates(conn, cutoff_ms, starred_ids)
        if not candidates:
            conn.close()
            return

        cand_by_id = {s["id"]: (s, step_count, raw_title, raw_preview) for s, step_count, raw_title, raw_preview in candidates}
        fts_steps = {}

        try:
            for sid, sc in conn.execute("SELECT conversation_id, MAX(step_count) FROM conversations_fts GROUP BY conversation_id"):
                if sid:
                    fts_steps[sid] = int(sc or 0)

            fts_sql = (
                "SELECT conversation_id, title, user_body, agent_body "
                "FROM conversations_fts "
                "WHERE COALESCE(archived, 0) = 0"
            )
            fts_params = []
            if prefilter_token:
                fts_sql += " AND (instr(lower(title), ?) > 0 OR instr(lower(user_body), ?) > 0 OR instr(lower(agent_body), ?) > 0)"
                fts_params.extend([prefilter_token, prefilter_token, prefilter_token])
            for sid, fts_title, user_body, agent_body in conn.execute(fts_sql, fts_params):
                key = f"antigravity:{sid}"
                if key in matches or sid not in cand_by_id:
                    continue
                snippet = match_first_snippet([fts_title, user_body, agent_body], query_lower)
                if snippet:
                    matches[key] = snippet
                    matched_sessions.append(cand_by_id[sid][0])
        except sqlite3.OperationalError:
            pass
        conn.close()

        conv_dir = os.path.join(os.path.dirname(db_path), "conversations")
        prefilter_bytes = prefilter_token.encode("ascii", errors="ignore") if prefilter_token else b""

        for sid, (session, step_count, raw_title, raw_preview) in cand_by_id.items():
            key = f"antigravity:{sid}"
            if key in matches:
                continue
            snippet = match_first_snippet([raw_title, raw_preview], query_lower)
            if snippet:
                matches[key] = snippet
                matched_sessions.append(session)
                continue
            if sid in fts_steps and step_count <= fts_steps[sid]:
                continue
            conv_db = os.path.join(conv_dir, f"{sid}.db")
            if not os.path.exists(conv_db):
                continue
            try:
                c_conn = sqlite3.connect(f"file:{conv_db}?mode=ro", uri=True, timeout=2.0)
                for stype, payload in c_conn.execute(
                    "SELECT step_type, step_payload FROM steps WHERE step_type IN (14, 15, 132) ORDER BY idx DESC"
                ):
                    if not payload:
                        continue
                    if prefilter_bytes and prefilter_bytes not in bytes(payload).lower():
                        continue
                    vals = _extract_antigravity_step_values(stype, payload)
                    if vals:
                        snippet = match_first_snippet(vals, query_lower)
                        if snippet:
                            matches[key] = snippet
                            matched_sessions.append(session)
                            break
                c_conn.close()
            except Exception:
                continue
    except Exception:
        pass


def parse_starred_ids(raw: str) -> dict:
    starred_ids = {"opencode": set(), "copilot": set(), "claude": set(), "antigravity": set()}
    try:
        items = json.loads(raw or "[]")
        if isinstance(items, list):
            for item in items:
                if not isinstance(item, dict):
                    continue
                prov = item.get("provider")
                sid = item.get("id")
                if prov in starred_ids and isinstance(sid, str) and sid:
                    starred_ids[prov].add(sid)
    except Exception:
        pass
    return starred_ids


def main():
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("days", nargs="?", default="30")
    parser.add_argument("--search", dest="search", default=None)
    parser.add_argument("--starred", dest="starred", default="[]")
    args, _ = parser.parse_known_args()

    days = 30
    try:
        days = max(1, int(args.days))
    except (TypeError, ValueError):
        pass

    now_sec = datetime.datetime.now(datetime.timezone.utc).timestamp()
    cutoff_sec = now_sec - days * 86400
    cutoff_ms = int(cutoff_sec * 1000)

    if args.search is None:
        sessions = []
        collect_opencode(cutoff_ms, sessions)
        collect_copilot(cutoff_sec, cutoff_ms, sessions)
        collect_claude(cutoff_sec, cutoff_ms, sessions)
        collect_antigravity(cutoff_ms, sessions)

        sessions.sort(key=lambda s: s["created_ms"], reverse=True)
        print(json.dumps({"sessions": sessions[:500]}, separators=(",", ":")))
        return

    query_lower = args.search.strip().lower()
    if not query_lower:
        print(json.dumps({"matches": {}, "sessions": []}, separators=(",", ":")))
        return

    starred_ids = parse_starred_ids(args.starred)
    prefilter_token = best_prefilter_token(query_lower)
    matches = {}
    matched_sessions = []

    search_opencode(cutoff_ms, query_lower, prefilter_token, starred_ids["opencode"], matches, matched_sessions)
    search_copilot(cutoff_sec, cutoff_ms, query_lower, prefilter_token, starred_ids["copilot"], matches, matched_sessions)
    search_claude(cutoff_sec, cutoff_ms, query_lower, prefilter_token, starred_ids["claude"], matches, matched_sessions)
    search_antigravity(cutoff_ms, query_lower, prefilter_token, starred_ids["antigravity"], matches, matched_sessions)

    matched_sessions.sort(key=lambda s: s["created_ms"], reverse=True)
    print(json.dumps({"matches": matches, "sessions": matched_sessions[:500]}, separators=(",", ":")))


if __name__ == "__main__":
    main()
