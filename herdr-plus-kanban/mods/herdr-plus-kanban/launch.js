import { appHome, exec, hc, home, knownAgents, machines, panes, readTextFile, run, setShared, shared, spaces, terminals } from "herdr";

export const KNOWN_AGENTS_KEY = "new-menu.agents";
export const KNOWN_MODELS_KEY = "herdr-plus-kanban.models";

const FALLBACK_OPENCODE_MODELS = [
  "github-copilot/claude-opus-5.5",
  "github-copilot/claude-sonnet-5.5",
  "github-copilot/claude-fable-5.2",
  "github-copilot/gemini-4-argon",
  "github-copilot/gemini-4-hydrogen",
  "github-copilot/gpt-6.2-sol",
  "github-copilot/claude-haiku-5.5",
];

const FALLBACK_COPILOT_MODELS = [
  "claude-opus-5.5",
  "claude-sonnet-5.5",
  "claude-fable-5.2",
  "gemini-4-argon",
  "gemini-4-hydrogen",
  "gemini-4-carbon",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-sol",
  "gpt-5.6-sol",
  "claude-haiku-5.5",
  "grok-4.7",
];

export async function execOpencode(args = [], options = {}) {
  return exec(
    "/bin/sh",
    [
      "-c",
      'export PATH="$HOME/.opencode/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; exec opencode "$@"',
      "sh",
      ...args,
    ],
    options,
  );
}

export function hasCachedModels(machine = null) {
  const where = machine ?? "";
  const cachedMap = shared(KNOWN_MODELS_KEY);
  return Array.isArray(cachedMap?.[where]) && cachedMap[where].length > 0;
}

export async function loadModels(machine = null) {
  const where = machine ?? "";
  const res = await execOpencode(["models"], { on: machine ?? null, timeout: 15000 });
  if (res.code !== 0) {
    throw new Error(res.stderr?.trim() || "Failed to load models from opencode.");
  }
  const lines = (res.stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l.includes("/") && !/\s/.test(l));
  const unique = [...new Set(lines)];
  const prev = shared(KNOWN_MODELS_KEY);
  setShared(KNOWN_MODELS_KEY, { ...(prev && typeof prev === "object" ? prev : {}), [where]: unique });
  return unique;
}

export function getModelsForAgent(agentKey, machine = null) {
  const key = (agentKey ?? "").toLowerCase();
  const where = machine ?? "";
  const cachedMap = shared(KNOWN_MODELS_KEY);
  const cached = Array.isArray(cachedMap?.[where]) ? cachedMap[where] : [];

  if (key === "opencode") {
    const raw = cached.length > 0 ? cached : FALLBACK_OPENCODE_MODELS;
    const filtered = raw.filter((m) => m !== "github-copilot/auto");
    const order = ["github-copilot/", "anthropic/", "openai/", "google/", "opencode/"];
    const rank = (m) => {
      const idx = order.findIndex((p) => m.startsWith(p));
      return idx === -1 ? order.length : idx;
    };
    const sorted = [...filtered].sort((a, b) => rank(a) - rank(b));
    return [{ id: "auto", label: "Auto" }, ...sorted.map((m) => ({ id: m, label: m }))];
  }

  if (key === "copilot") {
    const gh = cached
      .filter((m) => m.startsWith("github-copilot/") && m !== "github-copilot/auto")
      .map((m) => m.slice("github-copilot/".length));
    const list = gh.length > 0 ? gh : FALLBACK_COPILOT_MODELS;
    return [{ id: "auto", label: "Auto" }, ...list.map((m) => ({ id: m, label: m }))];
  }

  if (key === "claude" || key === "claude-code") {
    return [
      { id: "auto", label: "Auto" },
      { id: "sonnet", label: "sonnet" },
      { id: "opus", label: "opus" },
      { id: "fable", label: "fable" },
      { id: "haiku", label: "haiku" },
    ];
  }

  if (key === "codex") {
    return [
      { id: "auto", label: "Auto" },
      { id: "gpt-5.3-codex", label: "gpt-5.3-codex" },
      { id: "gpt-6.2-sol", label: "gpt-6.2-sol" },
      { id: "gpt-6.1-sol", label: "gpt-6.1-sol" },
    ];
  }

  return [{ id: "auto", label: "Auto" }];
}

const QUICK_SKIPPED_TIERS = new Set(["fable", "astra"]);
const QUICK_CLAUDE_ORDER = ["opus", "sonnet", "haiku"];
const QUICK_FAMILY_ORDER = ["openai", "anthropic", "gemini"];

function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function parseCopilotModel(name) {
  let m = /^claude-([a-z]+)-(\d+(?:\.\d+)*)$/.exec(name);
  if (m) return { family: "anthropic", line: m[1], version: m[2] };
  m = /^(gpt|gemini)-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(name);
  if (m) return { family: m[1] === "gpt" ? "openai" : "gemini", line: m[3], version: m[2] };
  return null;
}

// Pills for GitHub Copilot models (opencode and copilot agents): OpenAI, then
// Anthropic, then Gemini; only the latest version of each line; no fable/astra;
// lines whose newest version is an older major than the family's newest are dropped.
// Returns null when no Copilot model is recognised so callers keep the old behavior.
export function getQuickModels(agentKey, models) {
  const key = (agentKey ?? "").toLowerCase();
  if (key !== "opencode" && key !== "copilot") return null;
  const prefix = key === "opencode" ? "github-copilot/" : "";
  const latest = new Map();
  for (const m of models) {
    if (m.id === "auto" || !m.id.startsWith(prefix)) continue;
    const info = parseCopilotModel(m.id.slice(prefix.length));
    if (!info || QUICK_SKIPPED_TIERS.has(info.line)) continue;
    const k = `${info.family}/${info.line}`;
    const cur = latest.get(k);
    if (!cur || compareVersions(info.version, cur.info.version) > 0) latest.set(k, { model: m, info });
  }
  if (latest.size === 0) return null;
  const newestMajor = {};
  for (const { info } of latest.values()) {
    newestMajor[info.family] = Math.max(newestMajor[info.family] ?? 0, parseInt(info.version, 10));
  }
  for (const [k, { info }] of latest) {
    if (parseInt(info.version, 10) < newestMajor[info.family]) latest.delete(k);
  }
  const rank = (e) => {
    const r = QUICK_FAMILY_ORDER.indexOf(e.info.family);
    return r === -1 ? QUICK_FAMILY_ORDER.length : r;
  };
  return [...latest.values()]
    .sort((a, b) => {
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (a.info.family === "anthropic") {
        const ia = QUICK_CLAUDE_ORDER.indexOf(a.info.line);
        const ib = QUICK_CLAUDE_ORDER.indexOf(b.info.line);
        return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.info.line.localeCompare(b.info.line);
      }
      return compareVersions(b.info.version, a.info.version) || a.info.line.localeCompare(b.info.line);
    })
    .map((e) => e.model);
}

export function getCachedAgents(machine = null) {
  const where = machine ?? "";
  const map = shared(KNOWN_AGENTS_KEY);
  return Array.isArray(map?.[where]) ? map[where] : [];
}

export async function loadAgents(machine = null) {
  const where = machine ?? "";
  const list = await knownAgents({ on: machine ?? null });
  const prev = shared(KNOWN_AGENTS_KEY);
  setShared(KNOWN_AGENTS_KEY, { ...(prev && typeof prev === "object" ? prev : {}), [where]: list });
  return list;
}

export function spaceLiveFolder(space, paneList = panes()) {
  if (!space) return "";
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  return paneList.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd || space.folder || "";
}

export function appendPromptArgs(argv, agentKey, task) {
  if (!task) return argv;
  const key = (agentKey ?? "").toLowerCase();
  if (key === "opencode") {
    argv.push("--prompt", task);
  } else if (key === "copilot") {
    argv.push("-i", task);
  } else {
    argv.push(task);
  }
  return argv;
}

export function resolveLaunchFlags(agentKey, baseArgv, sessionProfile, model = "auto", task = "") {
  const argv = Array.isArray(baseArgv) ? [...baseArgv] : [];
  const key = (agentKey ?? "").toLowerCase();
  if (sessionProfile === "autopilot-allow-all") {
    if (key === "copilot") {
      if (!argv.includes("--allow-all")) argv.push("--allow-all");
    } else if (key === "claude" || key === "claude-code") {
      if (!argv.includes("--dangerously-skip-permissions")) argv.push("--dangerously-skip-permissions");
    } else if (key === "codex") {
      if (!argv.includes("--full-auto")) argv.push("--full-auto");
    } else if (key === "opencode") {
      if (!argv.includes("--auto")) argv.push("--auto");
    }
  }
  if (model && model !== "auto") {
    if (key === "copilot" || key === "claude" || key === "claude-code" || key === "codex") {
      if (!argv.includes("--model")) argv.push("--model", model);
    }
  }
  return appendPromptArgs(argv, agentKey, task);
}

export function buildKickoffPrompt(boardId, card) {
  return [
    "The user started this task from their Herdr Agent Board.",
    `Task title: ${card.title}`,
    "Task details:",
    card.description || "(No extra details provided)",
    "",
    `Board ID: ${boardId}. Card ID: ${card.id}. Run ID: ${card.runId}.`,
    "Work only on this task. If you need user input or approval, ask clearly in the terminal.",
    "When the whole goal is reached and the work can be closed, run the command below before your final response. Do not run it when you ask a question or report partial progress.",
    "The board moves this card back to In progress whenever you start a new turn. So run it again before your final response in any later turn that leaves the goal reached.",
    "Replace <summary> with one short plain-text sentence about the outcome, without quotes or $:",
    'hc label "$HC_TERMINAL_ID" "herdr-plus-kanban.goal=$(date +%s)" "herdr-plus-kanban.summary=<summary>"',
  ].join("\n");
}

export function slug(value) {
  const normalized = (value ?? "").normalize("NFC").toLowerCase();
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (name) return name;
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return `branch-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

async function git(cwd, args, on, timeout) {
  const r = await exec("git", args, { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
}

async function resolveWorktreesRoot(machine) {
  let userHome = home();
  if (machine) {
    let result;
    try {
      result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: machine });
    } catch {}
    if (!result || result.code !== 0 || !result.stdout.trim()) {
      result = await exec("powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"], { on: machine });
    }
    if (result.code !== 0 || !result.stdout.trim()) {
      throw new Error("Could not find the remote home folder.");
    }
    userHome = result.stdout.trim().replace(/\\/g, "/");
  }
  const raw = await readTextFile(`${appHome()}/settings.json`);
  const directory = (raw === null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) {
    throw new Error("worktrees.directory must be a non-empty path.");
  }
  let path = directory.replace(/\\/g, "/");
  if (path === "~" || path.startsWith("~/")) {
    path = userHome.replace(/\\/g, "/").replace(/\/$/, "") + path.slice(1);
  }
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) {
    throw new Error("worktrees.directory must be an absolute path or start with ~/.");
  }
  return path.replace(/\/+$/, "");
}

async function repoOf(folder, on) {
  const top = await git(folder, ["rev-parse", "--show-toplevel"], on);
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on);
  if (!top.ok || !common.ok) return null;
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  return { top: top.out, main, name: main.split("/").pop(), linked: main !== top.out };
}

async function createWorktreeForCard(card, machine) {
  const allSpaces = spaces();
  const selectedSpace = card.spaceId ? allSpaces.find((s) => s.id === card.spaceId) : null;
  const activeSpace = allSpaces.find((s) => s.active);
  const baseFolder = card.folder || spaceLiveFolder(selectedSpace) || spaceLiveFolder(activeSpace) || home();
  if (!baseFolder) throw new Error("Choose a folder or space in a git repository for worktree mode.");

  const repo = await repoOf(baseFolder, machine);
  if (!repo) throw new Error(`${baseFolder} is not in a git repository.`);

  const root = await resolveWorktreesRoot(machine);
  const customBranch = (card.worktreeBranch ?? "").trim();
  const branch = customBranch || `kanban/${card.id.slice(0, 8)}-${slug(card.title).slice(0, 32)}`;
  const worktreePath = `${root}/${repo.name}/${slug(branch)}`;

  const exists = (await git(repo.main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], machine)).ok;
  const addArgs = exists ? ["worktree", "add", worktreePath, branch] : ["worktree", "add", "-b", branch, worktreePath, "HEAD"];
  const addResult = await git(repo.top, addArgs, machine, 600_000);
  if (!addResult.ok) {
    throw new Error(addResult.err || "git worktree add failed.");
  }

  return { worktreePath, branch };
}

function bindingForPane(pane, spaceList = spaces()) {
  const owner = pane && spaceList.find((sp) => sp.tabs.some((tb) => tb.id === pane.tab));
  return pane?.terminal && owner ? {
    terminal: pane.terminal, paneId: pane.pane, tabId: pane.tab,
    spaceId: owner.id, machine: owner.machine ?? null,
  } : null;
}

const tabNameFor = (card) => `${card.title.slice(0, 50)} [${card.id.slice(0, 8)}]`;

async function openTaskTab(boardId, card, { tabName, targetSpace, machine, folder, argv }, cx) {
  const before = new Set(spaces().flatMap((sp) => sp.tabs.map((tb) => tb.id)));
  const args = { argv, focus: false, ...(folder ? { folder } : {}) };
  if (targetSpace) run("tab.new", { ...args, name: tabName, space: targetSpace.id });
  else run("space.new", { ...args, tab: tabName, machine: machine ?? "" });

  for (let i = 0; i < 50; i++) {
    await cx.sleep(60);
    const list = spaces();
    const tabs = list.filter((sp) => (sp.machine ?? null) === machine && (!targetSpace || sp.id === targetSpace.id))
      .flatMap((sp) => sp.tabs).filter((tb) => !before.has(tb.id) && tb.name === tabName);
    const candidates = tabs.length === 1 ? panes().filter((p) => p.tab === tabs[0].id && p.terminal) : [];
    const binding = candidates.length === 1 && bindingForPane(candidates[0], list);
    if (!binding) continue;
    try {
      await hc(["label", binding.terminal, `herdr-plus-kanban.board=${boardId}`,
        `herdr-plus-kanban.card=${card.id}`, `herdr-plus-kanban.run=${card.runId}`]);
    } catch { /* The exact tab and terminal IDs are also saved. */ }
    return binding;
  }
  throw new Error("Timed out waiting for the agent tab. Check Herdr for the tab before trying again.");
}

function validSessionId(agentKey, id) {
  const provider = agentKey === "claude-code" ? "claude" : agentKey;
  const valid = provider === "opencode" ? /^ses_[\da-z]+$/i :
    ["copilot", "claude", "codex"].includes(provider) ? /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i : null;
  return typeof id === "string" && Boolean(valid?.test(id));
}

export function savedSessionId(agentKey, terminal) {
  const provider = agentKey === "claude-code" ? "claude" : agentKey;
  const argv = terminal?.argv ?? [];
  const flags = provider === "opencode" ? ["-s", "--session"] :
    provider === "copilot" ? ["--session-id", "--resume", "-r"] :
    provider === "claude" ? ["--session-id", "--resume", "-r"] : [];
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--prompt" || arg === "-i" || arg === "--interactive") break;
    const flag = flags.find((f) => arg === f || arg.startsWith(`${f}=`));
    if (!flag) continue;
    const id = arg === flag ? argv[i + 1] : arg.slice(flag.length + 1);
    if (validSessionId(agentKey, id)) return id;
  }
  const ids = Object.entries(terminal?.records ?? {}).filter(([id, rec]) =>
    validSessionId(agentKey, id) && (rec?.app === provider || (provider === "claude" && rec?.app === "claude-code")));
  return ids.length === 1 ? ids[0][0] : "";
}

export async function reopenCardSession(boardId, card, cx) {
  const machine = card.machine ?? null;
  const machineState = machines().find((m) => (m.name ?? null) === machine);
  if (machine && machineState?.layout !== "ready") throw new Error(`Machine ${machine} is not available.`);

  let sessionId = validSessionId(card.agentKey, card.sessionId) ? card.sessionId : "";
  let folder = card.sessionFolder;
  if ((!sessionId || !folder) && card.terminal) {
    const res = await hc(["get", card.terminal, "--json"]);
    if (res.code === 0) {
      const old = JSON.parse(res.stdout);
      if (old.labels?.["herdr-plus-kanban.board"] === boardId && old.labels?.["herdr-plus-kanban.card"] === card.id &&
          old.labels?.["herdr-plus-kanban.run"] === card.runId) {
        sessionId ||= savedSessionId(card.agentKey, old);
        folder ||= old.cwd;
      }
    }
  }
  if (!sessionId) throw new Error("The original session ID could not be verified. No new session was started. Check the Sessions panel.");

  const live = terminals().filter((t) => t.state === "live" &&
    (t.address.includes("/") ? t.address.split("/")[0] : null) === machine &&
    !(t.foreground?.argv?.length === 2 && t.foreground.argv[1] === "-li") &&
    savedSessionId(card.agentKey, t) === sessionId);
  if (live.length > 1) throw new Error("More than one terminal has this session open. Select the original in Herdr.");
  if (live.length === 1) {
    const binding = bindingForPane(panes().find((p) => p.terminal === live[0].address));
    return { ...(binding || { terminal: live[0].address, machine }), sessionId, sessionFolder: folder || live[0].cwd };
  }

  let argv;
  switch (card.agentKey) {
    case "opencode": {
      // -s can create a session if the ID is missing. Verify existence first.
      const res = await execOpencode(["api", "get", `/api/session/${sessionId}`], { cwd: folder || undefined, on: machine, timeout: 15000 });
      const parsed = res.code === 0 ? JSON.parse(res.stdout) : null;
      const session = parsed?.data ?? parsed;
      if (session?.id !== sessionId) throw new Error("The original OpenCode session was not found. No new session was started.");
      folder ||= session.location?.directory;
      argv = ["opencode", "-s", sessionId];
      break;
    }
    case "copilot": argv = ["copilot", `--resume=${sessionId}`]; break;
    case "claude": case "claude-code": argv = ["claude", "--resume", sessionId]; break;
    case "codex": argv = ["codex", "resume", sessionId]; break;
    default: throw new Error("This agent does not support reopening from the board.");
  }
  if (!folder) throw new Error("The original session folder could not be verified. No tab was opened.");
  const targetSpace = spaces().find((sp) => sp.id === card.spaceId && (sp.machine ?? null) === machine);
  const binding = await openTaskTab(boardId, card, { tabName: tabNameFor(card), targetSpace, machine, folder, argv }, cx);
  return { ...binding, sessionId, sessionFolder: folder };
}

export async function startCardSession(boardId, card, cx) {
  const allSpaces = spaces();
  const selectedSpace = card.spaceId ? allSpaces.find((s) => s.id === card.spaceId) : null;
  const machine = card.machine ?? selectedSpace?.machine ?? null;
  const activeSpace = allSpaces.find((s) => s.active && (s.machine ?? null) === (machine ?? null));
  const tabName = tabNameFor(card);
  const argv = resolveLaunchFlags(card.agentKey, card.agentArgv, card.sessionProfile, card.model);
  const task = buildKickoffPrompt(boardId, card);

  let worktreePath = "";
  if (card.launchMode === "worktree") {
    const wt = await createWorktreeForCard(card, machine);
    worktreePath = wt.worktreePath;
  }

  const launchFolder = worktreePath || card.folder || spaceLiveFolder(selectedSpace) || spaceLiveFolder(activeSpace) || (machine ? undefined : home());
  const agentKeyLower = (card.agentKey ?? "").toLowerCase();
  if (agentKeyLower === "opencode" && !savedSessionId("opencode", { argv })) {
    const [provAndId, variant] = (card.model || "auto").split("#");
    const slashIdx = provAndId.indexOf("/");
    const providerID = slashIdx > 0 ? provAndId.slice(0, slashIdx) : "github-copilot";
    const modelId = slashIdx > 0 ? provAndId.slice(slashIdx + 1) : provAndId;
    const modelRef = { providerID, id: modelId, ...(variant ? { variant } : {}) };
    try {
      const res = await execOpencode(
        ["api", "post", "/api/session", "-d", JSON.stringify({ title: tabName, ...(provAndId !== "auto" ? { model: modelRef } : {}) })],
        { cwd: launchFolder, on: machine ?? null, timeout: 15000 },
      );
      if (res.code === 0 && res.stdout) {
        const parsed = JSON.parse(res.stdout);
        const sessionId = parsed?.id || parsed?.data?.id;
        if (validSessionId("opencode", sessionId)) argv.push("-s", sessionId);
      }
    } catch {
      // Older versions may not support this API. Use the live session record instead.
    }
  }
  if (["copilot", "claude", "claude-code"].includes(agentKeyLower) && !savedSessionId(agentKeyLower, { argv })) {
    // The run ID is a UUID. Allocate it at launch so very fast tab closes don't lose the agent ID.
    argv.push("--session-id", card.runId);
  }

  appendPromptArgs(argv, card.agentKey, task);

  const matchingFolderSpace = card.folder ? allSpaces.find((s) => (s.machine ?? null) === machine &&
    (s.folder === card.folder || spaceLiveFolder(s) === card.folder)) : null;
  const targetSpace = worktreePath ? null : selectedSpace ?? matchingFolderSpace ?? activeSpace;
  const folder = worktreePath || card.folder || (agentKeyLower === "opencode" && savedSessionId("opencode", { argv }) ? launchFolder : undefined);
  const binding = await openTaskTab(boardId, card, { tabName, targetSpace, machine, folder, argv }, cx);
  const term = terminals().find((t) => t.address === binding.terminal);
  return { ...binding, sessionId: savedSessionId(card.agentKey, term) || savedSessionId(card.agentKey, { argv }),
    sessionFolder: term?.cwd || folder || spaceLiveFolder(targetSpace) };
}

export function openAgent(card) {
  const paneList = panes();
  const pane = paneList.find((p) => (card.terminal && p.terminal === card.terminal) || (card.paneId && p.pane === card.paneId));
  if (pane) {
    const owner = spaces().find((sp) => (sp.tabs ?? []).some((tb) => tb.id === pane.tab));
    if (owner) run("space.select", { id: owner.id });
    run("tab.select", { id: pane.tab });
    run("pane.focus", { pane: pane.pane });
    return true;
  }
  if (card.terminal && terminals().some((t) => t.address === card.terminal)) {
    run("terminal.peek", { terminal: card.terminal });
    return true;
  }
  return false;
}

export function recoverAgent(card) {
  const shortId = `[${card.id.slice(0, 8)}]`;
  const termList = terminals();
  const paneList = panes();
  const spaceList = spaces();

  const labeledTerm = termList.find((t) => t?.labels?.["herdr-plus-kanban.card"] === card.id || (card.runId && t?.labels?.["herdr-plus-kanban.run"] === card.runId));
  if (labeledTerm?.address) {
    const pane = paneList.find((p) => p.terminal === labeledTerm.address);
    const owner = pane ? spaceList.find((sp) => (sp.tabs ?? []).some((tb) => tb.id === pane.tab)) : null;
    return {
      terminal: labeledTerm.address,
      paneId: pane?.pane ?? "",
      tabId: pane?.tab ?? "",
      spaceId: owner?.id ?? card.spaceId ?? "",
    };
  }

  for (const sp of spaceList) {
    for (const tb of sp.tabs ?? []) {
      if (tb.name?.includes(shortId)) {
        const pane = paneList.find((p) => p.tab === tb.id && p.terminal);
        if (pane) {
          return {
            terminal: pane.terminal,
            paneId: pane.pane,
            tabId: tb.id,
            spaceId: sp.id,
          };
        }
      }
    }
  }

  const titlePane = paneList.find((p) => p.terminal && p.title?.includes(shortId));
  if (titlePane) {
    const owner = spaceList.find((sp) => (sp.tabs ?? []).some((tb) => tb.id === titlePane.tab));
    return {
      terminal: titlePane.terminal,
      paneId: titlePane.pane,
      tabId: titlePane.tab,
      spaceId: owner?.id ?? card.spaceId ?? "",
    };
  }

  return null;
}
