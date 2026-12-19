// Data model for session-commands: chronological command list, search & status
// filtering, selection/navigation, and formatting helpers. Pure JS (no GPUI).

export function isDark(hex) {
  const n = parseInt(String(hex).slice(1, 7), 16);
  if (Number.isNaN(n)) return true;
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 128;
}

function trimTrailingSlash(p) {
  if (!p || p === "/") return p || "";
  return p.replace(/\/+$/, "");
}

export function displayPath(absPath, baseCwd = null, homeDir = null) {
  if (!absPath) return "";
  const cwd = trimTrailingSlash(baseCwd);
  if (cwd && absPath === cwd) return ".";
  if (cwd && absPath.startsWith(cwd + "/")) {
    return absPath.slice(cwd.length + 1);
  }
  const home = trimTrailingSlash(homeDir);
  if (home && absPath === home) return "~";
  if (home && absPath.startsWith(home + "/")) {
    return "~/" + absPath.slice(home.length + 1);
  }
  return absPath;
}

export function formatDuration(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`;
  const totalSec = Math.round(sec);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
}

export function formatTime(ms) {
  if (!ms || Number.isNaN(ms)) return "";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatCost(usd) {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}

function costTotals(buckets) {
  const goalsCalls = buckets?.goals?.calls ?? 0;
  const explainCalls = buckets?.explain?.calls ?? 0;
  const goalsCost = Number.isFinite(buckets?.goals?.cost) ? buckets.goals.cost : 0;
  const explainCost = Number.isFinite(buckets?.explain?.cost) ? buckets.explain.cost : 0;
  return { goalsCalls, explainCalls, goalsCost, explainCost, calls: goalsCalls + explainCalls, cost: goalsCost + explainCost };
}

const callsLabel = (n) => `${n} call${n === 1 ? "" : "s"}`;

// With `tab`: this chat's total first, then the all-chats total when other chats spent too.
export function costSummary(store, tab) {
  const all = costTotals(store);
  if (tab === undefined) {
    if (all.calls <= 0) return null;
    const line = `AI cost ${formatCost(all.cost)} · ${callsLabel(all.calls)}`;
    return all.goalsCalls > 0 && all.explainCalls > 0
      ? `${line}\ngoals ${formatCost(all.goalsCost)} (${all.goalsCalls}) · explain ${formatCost(all.explainCost)} (${all.explainCalls})`
      : line;
  }
  if (all.calls <= 0) return null;
  const mine = costTotals(store?.tabs?.[tab]);
  const lines = [];
  if (mine.calls > 0) {
    lines.push(`This chat: ${formatCost(mine.cost)} · ${callsLabel(mine.calls)}`);
    if (mine.goalsCalls > 0 && mine.explainCalls > 0) {
      lines.push(`goals ${formatCost(mine.goalsCost)} (${mine.goalsCalls}) · explain ${formatCost(mine.explainCost)} (${mine.explainCalls})`);
    }
  } else {
    lines.push("This chat: no AI calls yet");
  }
  if (all.calls > mine.calls) lines.push(`All chats: ${formatCost(all.cost)} · ${callsLabel(all.calls)}`);
  return lines.join("\n");
}

export function commandFirstLine(command) {
  const raw = String(command ?? "").trim();
  if (!raw) return "(empty command)";
  const lines = raw.split(/\r?\n/);
  const first = lines[0].replace(/\s+/g, " ").trim();
  if (lines.length > 1) return `${first} ↵`;
  return first || "(empty command)";
}

export function statusMeta(cmd) {
  const status = cmd?.status ?? "completed";
  const exitCode = cmd?.exitCode ?? null;
  if (status === "running" || status === "pending" || status === "in_progress") {
    return {
      glyph: "◌",
      colorKey: "working",
      label: status === "pending" ? "pending" : "running",
      failed: false,
      running: true,
    };
  }
  if (status === "cancelled" || status === "rejected") {
    return { glyph: "⊘", colorKey: "blocked", label: status, failed: true, running: false };
  }
  if (status === "error" || (exitCode !== null && exitCode !== 0)) {
    return {
      glyph: "✗",
      colorKey: "ansi1",
      label: exitCode !== null ? `exit ${exitCode}` : "error",
      failed: true,
      running: false,
    };
  }
  return {
    glyph: "✓",
    colorKey: "ansi2",
    label: exitCode === 0 ? "exit 0" : "ok",
    failed: false,
    running: false,
  };
}

function promptKeyFor(cmd) {
  if (cmd?.turnId === null || cmd?.turnId === undefined || String(cmd.turnId).trim() === "") return null;
  return JSON.stringify([cmd.provider ?? "", cmd.sessionId ?? cmd.terminal ?? "", String(cmd.turnId)]);
}

export function listCommandRows(commands, { query = "", failedOnly = false, reverse = false, baseCwd = null, homeDir = null, goals = null } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  const promptLabels = new Map();
  const promptCounts = new Map();
  for (const cmd of commands ?? []) {
    const key = promptKeyFor(cmd);
    if (!key || promptLabels.has(key)) continue;
    const sessionKey = JSON.stringify([cmd.provider ?? "", cmd.sessionId ?? cmd.terminal ?? ""]);
    const ordinal = Number(cmd.turnId);
    const sequence = promptCounts.get(sessionKey) ?? 0;
    const number = Number.isSafeInteger(ordinal) && ordinal > 0 ? ordinal : sequence + 1;
    promptCounts.set(sessionKey, Math.max(sequence, number));
    promptLabels.set(key, `Prompt ${number}`);
  }

  const filtered = [];
  for (const cmd of commands ?? []) {
    const meta = statusMeta(cmd);
    if (failedOnly && !meta.failed) continue;
    const cwdDisplay = displayPath(cmd.cwd, baseCwd, homeDir);
    if (q) {
      const goalText = goals && typeof goals === "object"
        ? (goals instanceof Map ? goals.get(cmd.id) : goals[cmd.id])
        : null;
      const hay = [
        `#${cmd.index}`,
        cmd.command,
        cmd.description,
        goalText,
        cmd.outputPreview,
        cmd.outputSnippet,
        cmd.error,
        cmd.cwd,
        cwdDisplay,
        cmd.sessionTitle,
        cmd.toolName,
      ]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
      if (!hay.includes(q)) continue;
    }
    filtered.push({
      kind: "command",
      key: cmd.id,
      cmd,
      meta,
      cwdDisplay,
      promptKey: promptKeyFor(cmd),
      promptLabel: promptLabels.get(promptKeyFor(cmd)) ?? null,
    });
  }
  if (reverse) filtered.reverse();
  let previousPrompt = null;
  for (const row of filtered) {
    row.showPromptDivider = Boolean(row.promptKey && row.promptKey !== previousPrompt);
    previousPrompt = row.promptKey;
  }
  return filtered;
}

export class CommandList {
  constructor(commands = [], { baseCwd = null, homeDir = null, query = "", failedOnly = false, reverse = false, goals = null } = {}) {
    this.commandsList = commands;
    this.baseCwd = baseCwd;
    this.homeDir = homeDir;
    this.query = query;
    this.failedOnly = failedOnly;
    this.reverse = reverse;
    this.goals = goals;
    this.selected = null;
    this.rows = [];
    this.rebuild(query, failedOnly, reverse);
  }

  setGoals(goals) {
    this.goals = goals ?? null;
    if (String(this.query ?? "").trim()) {
      this.rebuild(this.query, this.failedOnly, this.reverse);
    }
  }

  rebuild(query = this.query, failedOnly = this.failedOnly, reverse = this.reverse) {
    this.query = query;
    this.failedOnly = failedOnly;
    this.reverse = reverse;
    this.rows = listCommandRows(this.commandsList, {
      query: this.query,
      failedOnly: this.failedOnly,
      reverse: this.reverse,
      baseCwd: this.baseCwd,
      homeDir: this.homeDir,
      goals: this.goals,
    });
  }

  update(commands, { baseCwd = this.baseCwd, homeDir = this.homeDir } = {}) {
    const was = this.selected;
    const prevIdx = this.selectedIndex();
    this.commandsList = commands ?? [];
    this.baseCwd = baseCwd;
    this.homeDir = homeDir;
    this.rebuild(this.query, this.failedOnly, this.reverse);
    if (!was || this.row()) return;
    const near = this.rows[Math.min(Math.max(0, prevIdx), Math.max(0, this.rows.length - 1))] ?? null;
    this.select(near);
  }

  select(row) {
    this.selected = row ? row.key : null;
  }

  selectById(id) {
    const row = this.rows.find((r) => r.key === id) ?? null;
    this.selected = row ? row.key : null;
    return row;
  }

  totalCount() {
    return this.commandsList.length;
  }

  failedCount() {
    let n = 0;
    for (const c of this.commandsList) {
      if (statusMeta(c).failed) n++;
    }
    return n;
  }

  runningCount() {
    let n = 0;
    for (const c of this.commandsList) {
      if (statusMeta(c).running) n++;
    }
    return n;
  }

  index(row) {
    return row ? this.rows.findIndex((r) => r.key === row.key) : -1;
  }

  selectedIndex() {
    return this.selected ? this.rows.findIndex((r) => r.key === this.selected) : -1;
  }

  row() {
    return this.selected ? (this.rows.find((r) => r.key === this.selected) ?? null) : null;
  }

  shownCommand() {
    return this.row() ?? this.rows[0] ?? null;
  }

  step(delta) {
    if (!this.rows.length) return null;
    const at = this.selectedIndex();
    if (at < 0) return this.rows[delta > 0 ? 0 : this.rows.length - 1];
    return this.rows[Math.min(this.rows.length - 1, Math.max(0, at + delta))];
  }

  edge(last) {
    return this.rows.length ? this.rows[last ? this.rows.length - 1 : 0] : null;
  }

  stepCommand(currentId, delta) {
    const at = this.rows.findIndex((r) => r.key === currentId);
    if (at < 0) return null;
    return this.rows[at + delta] ?? null;
  }

  viewFor(row) {
    if (!row?.cmd) return null;
    const c = row.cmd;
    return {
      id: c.id,
      index: c.index,
      callId: c.callId ?? null,
      ts: c.ts ?? 0,
      endTs: c.endTs ?? null,
      durationMs: c.durationMs ?? null,
      provider: c.provider,
      sessionId: c.sessionId,
      sessionTitle: c.sessionTitle ?? "",
      terminal: c.terminal ?? null,
      isSubagent: Boolean(c.isSubagent),
      subagentSource: c.subagentSource ?? null,
      toolName: c.toolName ?? "shell",
      command: c.command ?? "",
      description: c.description ?? "",
      error: c.error ?? "",
      status: c.status ?? "completed",
      exitCode: c.exitCode ?? null,
      failed: Boolean(c.failed),
      cwd: c.cwd ?? "",
      cwdDisplay: row.cwdDisplay ?? "",
      timeout: c.timeout ?? null,
      pid: c.pid ?? null,
      shellId: c.shellId ?? null,
      truncated: Boolean(c.truncated),
      outputLines: c.outputLines ?? 0,
      outputBytes: c.outputBytes ?? 0,
      outputPreview: c.outputPreview ?? "",
      model: c.model ?? null,
      turnId: c.turnId ?? null,
      possiblePaths: c.possiblePaths ?? [],
      background: Boolean(c.background),
      rev: c.rev ?? "",
    };
  }
}

export function latestCommandRow(list, newestFirst = false) {
  return list?.edge(!newestFirst) ?? null;
}

export const sameCommand = (a, b) => Boolean(a && b) && a.id === b.id;

export const sameShown = (a, b) =>
  sameCommand(a, b) &&
  ["rev", "status", "exitCode", "outputBytes", "endTs", "index"].every((k) => a[k] === b[k]);
