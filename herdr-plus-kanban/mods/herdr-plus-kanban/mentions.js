import { exec, home, machines, panes, spaces } from "herdr";
import { execOpencode, spaceLiveFolder } from "./launch.js";
import { SEARCH } from "./file-search.js";

const MAX_GIT_FILES = 5000;
const MAX_NONGIT_FILES = 2000;
const MAX_HOME_FILES = 500;
export const FILE_SEARCH_BATCH_SIZE = 256;
const MAX_FILE_SUGGESTIONS = 40;

export function agentFamily(agentKey) {
  const key = (agentKey ?? "").trim().toLowerCase();
  return key === "claude-code" ? "claude" : key;
}

export function skillSigilForAgent(agentKey, typedSigil = "@") {
  const family = agentFamily(agentKey);
  if (!family) return typedSigil === "/" ? "/" : "@";
  if (family === "copilot" || family === "claude") return "/";
  if (family === "codex") return "$";
  return "@";
}

export function triggerCapabilities(agentKey, sigil) {
  const family = agentFamily(agentKey);
  if (sigil === "@") {
    if (!family || family === "opencode") return { files: true, skills: true };
    if (family === "copilot") return { files: true, skills: false };
    return null;
  }
  if (sigil === "/") {
    return !family || family === "copilot" || family === "claude"
      ? { files: false, skills: true }
      : null;
  }
  if (sigil === "$") {
    return family === "codex" ? { files: false, skills: true } : null;
  }
  return null;
}

export function isValidSkillId(id) {
  if (typeof id !== "string" || !id || id.length > 200) return false;
  if (/[\s/\\\x00-\x1f\x7f]/.test(id)) return false;
  if (id === "." || id === "..") return false;
  return !/^[@$]/.test(id);
}

export function isValidRelativeFilePath(relPath) {
  if (typeof relPath !== "string" || !relPath || relPath.length > 1000) return false;
  if (/[\x00-\x1f\x7f\\]/.test(relPath)) return false;
  if (relPath.startsWith("/") || relPath.endsWith("/")) return false;
  if (relPath === "~" || relPath.startsWith("~/") || /^[A-Za-z]:/.test(relPath) || /^file:/i.test(relPath)) return false;
  if (relPath.includes("//")) return false;
  return relPath.split("/").every((seg) => seg !== "" && seg !== "." && seg !== ".." && seg.toLowerCase() !== ".git");
}

export function formatFileReference(relPath) {
  if (!isValidRelativeFilePath(relPath)) {
    throw new Error(`Invalid workspace-relative file path: ${relPath}`);
  }
  if (/[\s()[\]{}<>,;"']/.test(relPath)) {
    return `@"${relPath.replace(/"/g, '\\"')}"`;
  }
  return `@${relPath}`;
}

export function formatSkillReference(skillId, agentKey, typedSigil = "@") {
  if (!isValidSkillId(skillId)) {
    throw new Error(`Invalid skill ID: ${skillId}`);
  }
  return `${skillSigilForAgent(agentKey, typedSigil)}${skillId}`;
}

export function formatPickerSelection(item, agentKey, typedSigil = "@") {
  if (item?.kind === "file") {
    const reference = formatFileReference(item.path);
    return item.folder ? `${reference.startsWith('@"') ? reference.slice(0, -1) : reference}/` : reference;
  }
  if (item?.kind === "skill") return formatSkillReference(item.id, agentKey, typedSigil);
  throw new Error("Unsupported mention picker item.");
}

export function detectTriggerAtCaret(text, selection, agentKey) {
  if (typeof text !== "string" || !selection) return null;
  if (!Number.isInteger(selection.start) || !Number.isInteger(selection.end)) return null;
  if (selection.start !== selection.end) return null;

  const caret = selection.start;
  if (caret <= 0 || caret > text.length) return null;

  if (triggerCapabilities(agentKey, "@")?.files) {
    const quoted = /(?:^|[\s(])(@"((?:\\"|[^"\\\r\n])*))$/.exec(text.slice(0, caret));
    if (quoted && quoted.index + quoted[0].length === caret) {
      const [, literal, query] = quoted;
      return {
        sigil: "@", query: query.replace(/\\"/g, '"'), literal,
        start: caret - literal.length, end: caret, files: true, skills: false,
      };
    }
  }

  let wordStart = caret;
  while (wordStart > 0 && !/[\s()[\]{}<>,;"']/.test(text[wordStart - 1])) {
    wordStart -= 1;
  }
  if (wordStart >= caret) return null;

  const sigil = text[wordStart];
  const caps = triggerCapabilities(agentKey, sigil);
  if (!caps) return null;
  if (wordStart > 0 && !/[\s(]/.test(text[wordStart - 1])) return null;

  const query = text.slice(wordStart + 1, caret);
  if (sigil === "@" && query.includes("@")) return null;
  if (sigil === "/" && (query.includes("/") || query.startsWith("*"))) return null;
  if (sigil === "$" && (/^\d/.test(query) || query.includes("$"))) return null;

  return { sigil, query, start: wordStart, end: caret, files: caps.files, skills: caps.skills };
}

export function replaceTextareaTrigger(textarea, trigger, replacement) {
  if (!textarea || typeof textarea.value !== "function" || typeof textarea.selected_range !== "function") {
    return { ok: false, reason: "missing_textarea" };
  }
  const text = textarea.value();
  const sel = textarea.selected_range();
  if (typeof text !== "string" || !sel || !Number.isInteger(sel.start) || !Number.isInteger(sel.end)) {
    return { ok: false, reason: "invalid_state" };
  }
  if (sel.start !== sel.end) {
    return { ok: false, reason: "non_collapsed_selection" };
  }
  if (!trigger || !Number.isInteger(trigger.start) || !Number.isInteger(trigger.end) ||
      trigger.start < 0 || trigger.end <= trigger.start || trigger.end > text.length) {
    return { ok: false, reason: "invalid_range" };
  }
  if (sel.start !== trigger.end) {
    return { ok: false, reason: "caret_moved" };
  }
  if (typeof trigger.sigil !== "string" || typeof trigger.query !== "string" ||
      text.slice(trigger.start, trigger.end) !== (trigger.literal ?? `${trigger.sigil}${trigger.query}`)) {
    return { ok: false, reason: "trigger_mismatch" };
  }
  textarea.set_selected_range({ start: trigger.start, end: trigger.end });
  textarea.replace(replacement);
  const nextCaret = trigger.start + replacement.length;
  const afterSel = textarea.selected_range();
  if (afterSel && (afterSel.start !== nextCaret || afterSel.end !== nextCaret)) {
    textarea.set_selected_range({ start: nextCaret, end: nextCaret });
  }
  return { ok: true, value: textarea.value(), caret: nextCaret };
}

export function isMachineUnavailable(machine) {
  if (!machine) return false;
  const entry = machines().find((m) => (m.name ?? null) === machine);
  return Boolean(entry && entry.layout === "unavailable");
}

export function effectiveDraftLocation(draft, spaceList = spaces(), paneList = panes()) {
  const selectedSpace = draft?.spaceId ? spaceList.find((s) => s.id === draft.spaceId) : null;
  const machine = draft?.machine ?? selectedSpace?.machine ?? null;
  const activeSpace = spaceList.find((s) => s.active && (s.machine ?? null) === (machine ?? null));
  const folder = (draft?.folder || "").trim()
    || spaceLiveFolder(selectedSpace, paneList)
    || spaceLiveFolder(activeSpace, paneList)
    || (machine ? "" : home());
  return { folder, machine };
}

export function parseSkillFrontmatter(headText) {
  if (typeof headText !== "string") return {};
  const match = headText.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const out = {};
  const lines = match[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    let val = m[2].trim();
    if (val === ">" || val === "|") {
      val = lines[i + 1]?.trim() ?? "";
    } else if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (val === "true") out[key] = true;
    else if (val === "false") out[key] = false;
    else out[key] = val;
  }
  return out;
}

async function fetchOpencodeSkills(folder, machine = null) {
  const endpoint = folder ? `/api/skill?location%5Bdirectory%5D=${encodeURIComponent(folder)}` : "/api/skill";
  try {
    const res = await execOpencode(["api", "get", endpoint], {
      ...(folder ? { cwd: folder } : {}),
      on: machine ?? null,
      timeout: 10000,
    });
    if (res.code !== 0 || !res.stdout) {
      return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: res.stderr?.trim() || "OpenCode skill discovery failed." };
    }
    const parsed = JSON.parse(res.stdout);
    const list = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed) ? parsed : null);
    if (!list) return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: "Invalid OpenCode skill response." };
    const seen = new Set();
    const excludedIds = new Set();
    const skills = [];
    for (const item of list) {
      const id = typeof item?.id === "string" && item.id.trim()
        ? item.id.trim()
        : (typeof item?.name === "string" ? item.name.trim() : "");
      if (!isValidSkillId(id) || seen.has(id)) continue;
      seen.add(id);
      if (item?.disabled === true || item?.hidden === true || item?.enabled === false) {
        excludedIds.add(id);
        continue;
      }
      const desc = typeof item.description === "string" ? item.description.split(/\r?\n/)[0].trim() : "";
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : id;
      skills.push({ kind: "skill", id, name, description: desc });
    }
    return { ok: true, skills, excludedIds, partial: false, error: "" };
  } catch (err) {
    return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: err?.message || "OpenCode skill discovery unavailable." };
  }
}

async function scanFilesystemSkills(family, folder, machine = null) {
  const isCodex = family === "codex";
  const projectDirs = [];
  if (folder) {
    const top = await exec("git", ["rev-parse", "--show-toplevel"], {
      cwd: folder,
      on: machine ?? null,
      timeout: 4000,
    }).catch(() => null);
    let cur = folder.replace(/\/+$/, "") || "/";
    const repoTop = top?.code === 0 && top.stdout?.trim() ? (top.stdout.trim().replace(/\/+$/, "") || "/") : "";
    if (repoTop && (cur === repoTop || cur.startsWith(repoTop === "/" ? "/" : `${repoTop}/`))) {
      for (let i = 0; i < 12; i++) {
        projectDirs.push(cur);
        if (cur === repoTop) break;
        const idx = cur.lastIndexOf("/");
        if (idx <= 0) break;
        cur = cur.slice(0, idx);
      }
    } else {
      projectDirs.push(cur);
    }
  }

  const roots = [];
  for (const dir of projectDirs) {
    if (isCodex) {
      roots.push(`${dir}/.agents/skills`, `${dir}/.codex/skills`, `${dir}/.claude/skills`);
    } else {
      roots.push(`${dir}/.claude/skills`, `${dir}/.agents/skills`);
    }
  }
  if (isCodex) {
    roots.push("~/.agents/skills", "~/.codex/skills", "~/.claude/skills");
  } else {
    roots.push("~/.claude/skills", "~/.agents/skills");
  }

  const script = [
    'for root in "$@"; do',
    '  case "$root" in \\~/*) root="${HOME%/}/${root#\\~/}" ;; esac',
    '  [ -d "$root" ] || continue',
    "  n=0",
    '  for d in "$root"/* "$root"/.[!.]*; do',
    '    [ -d "$d" ] && [ -f "$d/SKILL.md" ] || continue',
    "    n=$((n+1))",
    '    [ "$n" -gt 200 ] && break',
    '    base=${d##*/}',
    '    printf "%s\\0%s\\0" "$base" "$(head -c 4096 "$d/SKILL.md" 2>/dev/null)"',
    "  done",
    "done",
  ].join("\n");

  let res;
  try {
    res = await exec("sh", ["-c", script, "kanban-skills", ...roots], { on: machine ?? null, timeout: 6000 });
  } catch (err) {
    return { ok: false, skills: [], excludedIds: new Set(), partial: true, error: err?.message || "Skill scan failed." };
  }
  if (!res || res.code !== 0 || typeof res.stdout !== "string") {
    return { ok: false, skills: [], excludedIds: new Set(), partial: true, error: "Skill scan failed." };
  }

  const fields = res.stdout.split("\0");
  const seen = new Set();
  const excludedIds = new Set();
  const skills = [];

  for (let i = 0; i + 1 < fields.length; i += 2) {
    const dirName = fields[i];
    const headText = fields[i + 1];
    if (!dirName) continue;
    const fm = parseSkillFrontmatter(headText);
    const id = isCodex ? (typeof fm.name === "string" && fm.name ? fm.name : dirName) : dirName;
    if (!isValidSkillId(id) || seen.has(id)) continue;
    seen.add(id);

    const hiddenOrDisabled =
      fm["user-invocable"] === false ||
      fm.enabled === false ||
      fm.disabled === true ||
      fm.hidden === true;
    if (hiddenOrDisabled) {
      excludedIds.add(id);
      continue;
    }

    const desc = typeof fm.description === "string" ? fm.description.split(/\r?\n/)[0].trim() : "";
    const name = typeof fm.name === "string" && fm.name ? fm.name : id;
    skills.push({ kind: "skill", id, name, description: desc });
  }

  return { ok: true, skills, excludedIds, partial: true, error: "" };
}

export async function discoverSkills({ agentKey, folder, machine = null }) {
  const family = agentFamily(agentKey);
  if (isMachineUnavailable(machine)) {
    return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: `Machine ${machine} is unavailable.` };
  }

  if (!family || family === "opencode") {
    return fetchOpencodeSkills(folder, machine);
  }

  if (family === "copilot") {
    try {
      const res = await exec("copilot", ["skill", "list", "--json"], {
        ...(folder ? { cwd: folder } : {}),
        on: machine ?? null,
        timeout: 10000,
      });
      if (res.code !== 0 || !res.stdout) {
        return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: res.stderr?.trim() || "Copilot skill discovery failed." };
      }
      const list = JSON.parse(res.stdout);
      if (!Array.isArray(list)) {
        return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: "Invalid Copilot skill list." };
      }
      const seen = new Set();
      const excludedIds = new Set();
      const skills = [];
      for (const entry of list) {
        const id = typeof entry?.name === "string" ? entry.name.trim() : (typeof entry?.id === "string" ? entry.id.trim() : "");
        if (!isValidSkillId(id) || seen.has(id)) continue;
        seen.add(id);
        if (entry?.enabled === false || entry?.disabled === true || entry?.hidden === true) {
          excludedIds.add(id);
          continue;
        }
        const desc = typeof entry.description === "string" ? entry.description.split(/\r?\n/)[0].trim() : "";
        skills.push({ kind: "skill", id, name: id, description: desc });
      }
      return { ok: true, skills, excludedIds, partial: false, error: "" };
    } catch (err) {
      return { ok: false, skills: [], excludedIds: new Set(), partial: false, error: err?.message || "Copilot skill discovery unavailable." };
    }
  }

  if (family === "claude" || family === "codex") {
    return scanFilesystemSkills(family, folder, machine);
  }

  return { ok: true, skills: [], excludedIds: new Set(), partial: true, error: "" };
}

export async function searchWorkspacePaths({ folder, machine = null, query }) {
  if (!folder || isMachineUnavailable(machine)) return { items: [], error: "Search folder unavailable." };
  try {
    const response = await exec("python3", ["-c", SEARCH, folder, query], { on: machine, timeout: 12000 });
    if (response.code !== 0) return { items: [], fallback: true };
    const result = JSON.parse(response.stdout);
    if (result.error) return { items: [], error: result.error };
    const normalize = /^[a-z]:\\|^\\\\/i.test(result.root) ? (path) => path.replace(/\\/g, "/") : (path) => path;
    const prefix = `${normalize(result.root).replace(/\/+$/, "")}/`;
    const toItems = (paths, folder) => paths.flatMap((absolute) => {
      const scoped = normalize(absolute);
      const path = scoped.startsWith(prefix) ? scoped.slice(prefix.length) : "";
      return isValidRelativeFilePath(path)
        ? [{ kind: "file", key: `${folder ? "folder" : "file"}:${path}`, path, folder }] : [];
    });
    const files = toItems(result.files, false);
    const folders = toItems(result.folders, true);
    const folderLimit = MAX_FILE_SUGGESTIONS - Math.min(files.length, MAX_FILE_SUGGESTIONS / 2);
    const items = folders.slice(0, folderLimit).concat(files).slice(0, MAX_FILE_SUGGESTIONS);
    return { items, limited: result.limited || files.length + folders.length > items.length };
  } catch {
    return { items: [], fallback: true };
  }
}

export async function discoverWorkspaceFiles({ folder, machine = null }) {
  if (!folder) {
    return { ok: false, files: [], error: "Choose a task folder first." };
  }
  if (isMachineUnavailable(machine)) {
    return { ok: false, files: [], error: `Machine ${machine} is unavailable.` };
  }

  try {
    const top = await exec("git", ["rev-parse", "--show-toplevel"], {
      cwd: folder,
      on: machine ?? null,
      timeout: 4000,
    }).catch(() => null);

    if (top?.code === 0) {
      const ls = await exec("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
        cwd: folder,
        on: machine ?? null,
        timeout: 5000,
      });
      if (ls.code === 0 && typeof ls.stdout === "string") {
        const seen = new Set();
        const files = [];
        for (const raw of ls.stdout.split("\0")) {
          if (!raw || seen.has(raw) || !isValidRelativeFilePath(raw)) continue;
          seen.add(raw);
          files.push(raw);
          if (files.length >= MAX_GIT_FILES) break;
        }
        return { ok: true, files, error: "" };
      }
    }

    const script = [
      'cd -- "$1" 2>/dev/null || exit 1',
      'cur=$(pwd -P)',
      "depth=4",
      'if [ "$cur" = "$HOME" ] || [ "$cur" = "/" ]; then depth=2; fi',
      'find . -maxdepth "$depth" \\( -name .git -o -name node_modules -o -name .cache -o -name Library -o -name .Trash -o -name .npm -o -name .cargo -o -name .venv \\) -prune -o \\( -type f -o -type l \\) -print0 2>/dev/null',
    ].join("\n");

    const res = await exec("sh", ["-c", script, "kanban-files", folder], {
      cwd: folder,
      on: machine ?? null,
      timeout: 5000,
    });
    if (typeof res.stdout !== "string") {
      return { ok: false, files: [], error: res.stderr?.trim() || "Folder scan unavailable." };
    }

    const normalizedFolder = folder.replace(/\/+$/, "") || "/";
    const isHome = !machine && normalizedFolder === home().replace(/\/+$/, "");
    const cap = isHome || normalizedFolder === "/" ? MAX_HOME_FILES : MAX_NONGIT_FILES;
    const seen = new Set();
    const files = [];
    for (const raw of res.stdout.split("\0")) {
      const rel = raw.startsWith("./") ? raw.slice(2) : raw;
      if (!rel || seen.has(rel) || !isValidRelativeFilePath(rel)) continue;
      seen.add(rel);
      files.push(rel);
      if (files.length >= cap) break;
    }
    // find can report an unreadable subfolder after listing other files successfully.
    if (res.code !== 0 && files.length === 0) {
      return { ok: false, files: [], error: res.stderr?.trim() || "Folder scan unavailable." };
    }
    return { ok: true, files, error: "" };
  } catch (err) {
    return { ok: false, files: [], error: err?.message || "Workspace file discovery unavailable." };
  }
}

function shortlistFiles(paths, query, tokens, cap) {
  if (!query) return paths.slice(0, cap);

  // Keep only the best few candidates in each tier. Sorting the entire catalog in
  // a render callback can run past Herdr's JavaScript deadline.
  const tiers = [[], [], [], [], []];
  for (const path of paths) {
    const lower = path.toLowerCase();
    if (!lower.includes(tokens[0]) || (tokens.length > 1 && !tokens.every((token) => lower.includes(token)))) continue;
    const name = lower.slice(lower.lastIndexOf("/") + 1);
    const tier = lower === query || name === query ? 0
      : name.startsWith(query) ? 1
      : name.includes(query) ? 2
      : lower.startsWith(query) ? 3 : 4;
    if (tiers[tier].length < cap) tiers[tier].push(path);
  }
  return tiers.flat().slice(0, cap);
}

export async function searchWorkspaceFileCatalog(paths, query, betweenBatches) {
  const tokens = query.split(/\s+/);
  let matches = [];
  for (let offset = 0; offset < paths.length; offset += FILE_SEARCH_BATCH_SIZE) {
    if (offset > 0 && !await betweenBatches()) return null;
    // The top results from previous batches are enough to compare with this one.
    matches = shortlistFiles(matches.concat(paths.slice(offset, offset + FILE_SEARCH_BATCH_SIZE)),
      query, tokens, MAX_FILE_SUGGESTIONS);
  }
  return matches;
}

export function filterPickerItems(query, filePaths, skillData, { files = false, skills = false } = {}) {
  const rawQ = (query ?? "").trim();
  const q = rawQ.toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const cap = files && skills ? 25 : MAX_FILE_SUGGESTIONS;

  let fileItems = [];
  if (files && Array.isArray(filePaths)) {
    fileItems = shortlistFiles(filePaths, q, tokens, cap)
      .map((relPath) => ({
        kind: "file",
        key: `file:${relPath}`,
        path: relPath,
      }));
  }

  let skillItems = [];
  const skillList = Array.isArray(skillData) ? skillData : (Array.isArray(skillData?.skills) ? skillData.skills : []);
  if (skills) {
    const candidates = tokens.length === 0
      ? skillList
      : skillList.filter((s) => {
          const hay = `${s.id} ${s.name ?? ""} ${s.description ?? ""}`.toLowerCase();
          return tokens.every((t) => hay.includes(t));
        });
    skillItems = [...candidates]
      .sort((a, b) => {
        if (!q) return a.id.localeCompare(b.id);
        const aId = a.id.toLowerCase();
        const bId = b.id.toLowerCase();
        const aScore = aId === q ? 0 : aId.startsWith(q) ? 1 : aId.includes(q) ? 2 : 3;
        const bScore = bId === q ? 0 : bId.startsWith(q) ? 1 : bId.includes(q) ? 2 : 3;
        return aScore - bScore || aId.localeCompare(bId);
      })
      .slice(0, cap)
      .map((s) => ({ ...s, kind: "skill", key: `skill:${s.id}` }));

    const incomplete = !Array.isArray(skillData) && Boolean(skillData && (!skillData.ok || skillData.partial));
    const excluded = !Array.isArray(skillData) ? skillData?.excludedIds : null;
    if (incomplete && rawQ && isValidSkillId(rawQ) && !excluded?.has(rawQ) && !skillItems.some((s) => s.id === rawQ)) {
      skillItems.push({
        kind: "skill",
        key: `skill:${rawQ}`,
        id: rawQ,
        name: rawQ,
        description: "Enter exact skill ID",
        custom: true,
      });
    }
  }

  return {
    fileItems,
    skillItems,
    items: [...fileItems, ...skillItems],
  };
}
