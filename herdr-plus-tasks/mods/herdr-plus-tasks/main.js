import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, exec, focused, hc, layout, props, readTextFile, spaces, terminals, theme, window } from "herdr";
import { RADIUS, stroke } from "./_kit/ui-tokens.js";

const MOD = "herdr-plus-tasks";
const REFRESH_MS = 3000;
const CONFIG_TTL_MS = 30000;
const CONFIG_CACHE_MAX = 32;
const PROVIDERS = ["opencode", "copilot", "claude", "claude-code"];

export function usesAlternateOpenCodeService(argv) {
  if (!Array.isArray(argv)) return false;
  return argv.some((raw) => {
    const arg = String(raw).trim();
    return arg === "--standalone" || arg.startsWith("--standalone=")
      || arg === "--server" || arg.startsWith("--server=")
      || arg === "--attach" || arg.startsWith("--attach=");
  });
}

function sanitizeError(error) {
  const line = String(error?.message ?? error ?? "Unavailable").split("\n").map((s) => s.trim()).filter(Boolean).at(-1) || "Unavailable";
  return line.length > 240 ? `${line.slice(0, 237)}…` : line;
}

const tasksScriptPath = () => `${appHome()}/mods/${MOD}/tasks.py`;
const promptsScriptPath = () => `${appHome()}/mods/herdr-plus-prompts/prompts.py`;

export const REMOTE_BOOTSTRAP = [
  "import sys, types",
  "prompts_src, tasks_src, payload = sys.argv[1], sys.argv[2], sys.argv[3]",
  "mod = types.ModuleType('prompts')",
  "mod.__file__ = 'prompts.py'",
  "sys.modules['prompts'] = mod",
  "exec(compile(prompts_src, 'prompts.py', 'exec'), mod.__dict__)",
  "sys.argv = ['tasks.py', payload]",
  "exec(compile(tasks_src, 'tasks.py', 'exec'), {'__name__': '__main__', '__file__': 'tasks.py'})",
].join("\n");

let remotePromptsScript;
let remoteTasksScript;

// The layout names the block that hosts this mod (for example "agent-tasks"); that id is not the mod id.
function slotPath(node, trail = []) {
  if (!node) return null;
  const here = [...trail, node];
  if (node.content?.mod === MOD) return here;
  for (const child of node.children ?? []) {
    const found = slotPath(child, here);
    if (found) return found;
  }
  return null;
}

export function providerOf(agent, term) {
  const values = [agent?.program?.key, agent?.app, term?.program?.key, term?.app, term?.report?.app]
    .map((value) => String(value ?? "").toLowerCase());
  const found = PROVIDERS.find((name) => values.includes(name));
  if (found) return found === "claude-code" ? "claude" : found;
  const argv = [...(term?.foreground?.argv ?? []), ...(term?.argv ?? [])].map((value) => String(value).split("/").at(-1).toLowerCase());
  const byArgv = PROVIDERS.find((name) => argv.includes(name)) ?? null;
  return byArgv === "claude-code" ? "claude" : byArgv;
}

export function summarizeTasks(tasks) {
  const list = Array.isArray(tasks) ? tasks : [];
  const total = list.length;
  const completed = list.filter((item) => item?.status === "completed").length;
  const remaining = total - completed;
  const percent = total > 0 ? (completed === total ? 100 : Math.floor((completed * 100) / total)) : null;
  return { total, completed, remaining, percent };
}

export function emptyMessage(provider, configState) {
  const empty = "No checklist found in this session.";
  if (provider === "opencode") {
    if (configState === "off") {
      return `${empty} OpenCode task tracking is off. Set experimental.todo: true to enable native tasks.`;
    }
    if (configState === "unknown") {
      return `${empty} If task tracking is disabled, OpenCode uses experimental.todo: true to enable native tasks.`;
    }
  }
  if (provider === "claude") {
    return `${empty} Some Claude models require CLAUDE_CODE_ENABLE_TODO_TOOLS=1 for native tasks.`;
  }
  return empty;
}

function statusMeta(status, t) {
  if (status === "completed") {
    return { label: "Done", color: t.done, icon: "mods/herdr-plus-tasks/icons/circle-check.svg" };
  }
  if (status === "in_progress") {
    return { label: "In progress", color: t.working, icon: "mods/herdr-plus-tasks/icons/spinner.svg" };
  }
  if (status === "blocked") {
    return { label: "Blocked", color: t.blocked, icon: "mods/herdr-plus-tasks/icons/square.svg" };
  }
  return { label: "Pending", color: t.dim, icon: "mods/herdr-plus-tasks/icons/square.svg" };
}

export default class AgentTasks extends View {
  init(_props, cx) {
    this.overlay = props()?.overlay;
    this.requestedKey = null;
    this.loadedKey = null;
    this.inFlight = false;
    this.pendingRefresh = false;
    this.loadedAt = 0;
    this.requestId = 0;
    this.data = null;
    this.error = null;
    this.configCache = new Map();
    if (checking()) return;
    cx.timer.every(REFRESH_MS, (cx) => {
      if (window()?.visible && this.shown()) this.refresh(cx, true);
    });
    this.refresh(cx);
  }

  shown() {
    if (this.overlay) return true;
    const path = slotPath(layout());
    return Boolean(path && path.every((node, i) => !node.hidden && (node.type !== "stack" || node.active === path[i + 1]?.id)));
  }

  cachedConfig(machine, directory) {
    if (!directory) return null;
    const cacheKey = `${machine ?? ""}|${directory}`;
    const entry = this.configCache.get(cacheKey);
    if (!entry) return null;
    if (Date.now() - entry.at >= CONFIG_TTL_MS) {
      this.configCache.delete(cacheKey);
      return null;
    }
    return entry.state;
  }

  storeConfig(machine, directory, state) {
    if (!directory || (state !== "enabled" && state !== "off" && state !== "unknown")) return;
    const cacheKey = `${machine ?? ""}|${directory}`;
    if (this.configCache.has(cacheKey)) this.configCache.delete(cacheKey);
    else if (this.configCache.size >= CONFIG_CACHE_MAX) {
      const oldest = this.configCache.keys().next().value;
      if (oldest !== undefined) this.configCache.delete(oldest);
    }
    this.configCache.set(cacheKey, { state, at: Date.now() });
  }

  target() {
    const focus = focused();
    if (!focus?.tab) return null;
    const allTerminals = terminals();
    const inTab = agents().filter((agent) => agent.tab === focus.tab);
    const preferred = focus.terminal ?? focus.agent;
    const focusedAgent = preferred ? inTab.find((item) => item.address === preferred) ?? null : null;
    const focusedTerm = preferred ? allTerminals.find((item) => item.address === preferred) ?? null : null;

    let agent = focusedAgent;
    let term = focusedTerm;
    if (focusedAgent) {
      term = allTerminals.find((item) => item.address === focusedAgent.address) ?? focusedTerm;
    } else if (focusedTerm && (focusedTerm.program?.agent || focusedTerm.app || providerOf(null, focusedTerm))) {
      // Focused terminal is an agent (possibly unsupported); never fall back to another pane's agent.
      agent = {
        address: focusedTerm.address,
        space: focus.space,
        app: focusedTerm.app,
        program: focusedTerm.program,
        title: focusedTerm.title,
      };
    } else {
      const supported = inTab.filter((item) => {
        const candidateTerm = allTerminals.find((t) => t.address === item.address) ?? null;
        return Boolean(providerOf(item, candidateTerm));
      });
      if (supported.length !== 1) return null;
      agent = supported[0];
      term = allTerminals.find((item) => item.address === agent.address) ?? null;
    }

    const provider = providerOf(agent, term);
    const machine = spaces().find((space) => space.id === (agent.space ?? focus.space))?.machine
      ?? (agent.address.includes("/") ? agent.address.split("/")[0] : null);
    const title = agent.title || term?.title || agent.program?.name || "Agent";
    const cwd = term?.foreground?.cwd ?? term?.cwd ?? "";
    const key = `${machine ?? ""}/${agent.address}|${provider ?? "unsupported"}|${title}|${cwd}`;
    return {
      key,
      address: agent.address,
      machine,
      provider,
      title,
      cwd,
      argv: term?.foreground?.argv ?? term?.argv ?? [],
      titles: [agent.title, term?.title].filter((value) => typeof value === "string" && value),
    };
  }

  refresh(cx, poll = false, force = false) {
    if (checking() || window()?.visible === false || !this.shown()) return;
    const target = this.target();
    const key = target?.key ?? null;
    const changed = key !== this.requestedKey;
    if (changed) {
      this.requestedKey = key;
      this.loadedKey = null;
      this.data = null;
      this.error = null;
      this.loadedAt = 0;
      this.requestId++;
    }
    if (!target || !target.provider) return;
    if (this.inFlight) {
      if (changed || force || this.loadedKey !== key) this.pendingRefresh = true;
      return;
    }
    if (!changed && !force && this.loadedKey === key && (!poll || Date.now() - this.loadedAt < REFRESH_MS)) return;

    const id = ++this.requestId;
    this.inFlight = true;
    this.pendingRefresh = false;
    this.loadedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const info = await hc(["get", target.address, "--json"]);
        if (info.code !== 0) throw new Error(sanitizeError(info.stderr || info.stdout || `hc get exited ${info.code}`));
        if (this.requestId !== id || this.requestedKey !== key || (this.target()?.key ?? null) !== key) return;

        const term = JSON.parse(info.stdout || "{}");
        const fg = term.foreground ?? {};
        const cwd = fg.cwd ?? term.cwd ?? target.cwd;
        const argv = fg.argv ?? term.argv ?? target.argv;
        const altService = target.provider === "opencode" && usesAlternateOpenCodeService(argv);
        const cachedDir = this.data?.key === key ? this.data?.session?.directory : null;
        const cachedState = target.provider === "opencode" && !altService
          ? this.cachedConfig(target.machine, cachedDir || cwd)
          : null;

        const payload = JSON.stringify({
          provider: target.provider,
          pid: fg.pid ?? term.pid ?? null,
          argv,
          cwd,
          titles: [term.status?.title, term.title, ...target.titles].filter((v) => typeof v === "string" && v),
          statusTitle: typeof term.status?.title === "string" ? term.status.title : null,
          records: term.records ?? null,
          skipConfigLookup: target.provider === "opencode" && !altService && cachedState !== null,
        });

        let result;
        if (target.machine) {
          remotePromptsScript ??= await readTextFile(promptsScriptPath());
          remoteTasksScript ??= await readTextFile(tasksScriptPath());
          if (!remotePromptsScript || !remoteTasksScript) {
            throw new Error("Could not read the task reader scripts.");
          }
          result = await exec(
            "python3",
            ["-B", "-c", REMOTE_BOOTSTRAP, remotePromptsScript, remoteTasksScript, payload],
            { on: target.machine, timeout: 15000 },
          );
        } else {
          result = await exec("python3", ["-B", tasksScriptPath(), payload], { timeout: 15000 });
        }

        if (result.code !== 0) throw new Error(sanitizeError(result.stderr || result.stdout || `python3 exited ${result.code}`));
        const parsed = JSON.parse(result.stdout || "{}");
        if (!parsed.ok) throw new Error(sanitizeError(parsed.error || "Could not read tasks for this session."));

        if (this.requestId !== id || this.requestedKey !== key || (this.target()?.key ?? null) !== key) return;

        let configState = altService ? "unknown" : (parsed.configState ?? "unknown");
        if (target.provider === "opencode" && !altService) {
          const dir = parsed.session?.directory || cwd;
          if ((parsed.tasks?.length ?? 0) === 0) {
            if (configState === "unknown" && cachedState !== null && dir === (cachedDir || cwd)) {
              configState = cachedState;
            } else {
              this.storeConfig(target.machine, dir, configState);
            }
          }
        }

        const tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
        this.loadedKey = key;
        this.data = {
          key,
          provider: target.provider,
          session: parsed.session ?? { id: "", title: target.title },
          source: parsed.source ?? "",
          configState,
          tasks,
          summary: summarizeTasks(tasks),
        };
        this.error = null;
      } catch (error) {
        if (this.requestId === id && this.requestedKey === key && (this.target()?.key ?? null) === key) {
          this.loadedKey = key;
          this.error = sanitizeError(error);
          this.data = null;
        }
      } finally {
        this.inFlight = false;
        const shouldFollowUp = this.pendingRefresh;
        this.pendingRefresh = false;
        if (this.requestedKey === key || shouldFollowUp) cx.notify();
        if (shouldFollowUp && window()?.visible !== false && this.shown()) this.refresh(cx, false, true);
      }
    });
  }

  render(cx) {
    this.refresh(cx);
    const t = theme();
    const target = this.target();
    const key = target?.key ?? null;
    const data = this.data?.key === key ? this.data : null;
    const summary = data ? summarizeTasks(data.tasks) : null;

    const sessionLabel = data?.session
      ? (data.session.id
        ? `${data.session.title || target?.title || "Session"} · ${data.session.id}`
        : (data.session.title || target?.title || ""))
      : target?.title ?? "";

    const headerBadge = summary?.total ? `${summary.completed}/${summary.total} · ${summary.percent}%` : "";
    const sourceLabel = data?.source === "chat" ? "From chat"
      : data?.source === "copilot-plan" || data?.source === "claude-plan" ? "From plan file" : "";

    const message = !target
      ? (agents().some((agent) => agent.tab === focused()?.tab)
        ? "Focus an agent to see its tasks."
        : "No agent in this tab yet.")
      : !target.provider
        ? "Tasks supports OpenCode, Claude Code, and GitHub Copilot sessions."
        : this.error || (data ? (summary.total ? "" : emptyMessage(target.provider, data.configState)) : "Loading tasks…");

    const base = v_flex()
      .id("at-root")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_size(12);
    const root = this.overlay ? base : stroke(base.rounded(RADIUS.md).overflow_hidden(), t);
    return root
      .child(
        h_flex().id("at-header").h(32).flex_none().px(12).gap(8).items_center()
          .child(div().flex_1().font_medium().text_color(t.dim).child("Tasks"))
          .when(Boolean(sourceLabel), (el) => el.child(div().id("at-source").text_size(10.5).text_color(t.muted).child(sourceLabel)))
          .when(Boolean(headerBadge), (el) => el.child(div().id("at-header-count").text_size(10.5).text_color(t.dim).child(headerBadge))),
      )
      .when(Boolean(sessionLabel), (el) =>
        el.child(div().id("at-session").px(12).pb(5).flex_none().text_size(10.5).truncate().text_color(t.dim).tooltip(sessionLabel).child(sessionLabel)),
      )
      .when(Boolean(summary?.total), (el) =>
        el.child(
          v_flex().id("at-progress-wrap").px(12).pb(8).gap(4).flex_none()
            .child(
              h_flex().id("at-summary").justify_between().items_center().text_size(11)
                .child(div().text_color(t.foreground).child(`${summary.completed}/${summary.total} completed`))
                .child(
                  div().text_color(summary.total > 0 && summary.remaining === 0 ? t.done : t.dim)
                    .child(summary.total > 0 ? `${summary.remaining} remaining · ${summary.percent}%` : `${summary.remaining} remaining`),
                ),
            )
            .when(summary.total > 0, (wrap) =>
              wrap.child(
                div().id("at-progress-track").w_full().h(6).rounded(RADIUS.xs).bg(t.raised).overflow_hidden()
                  .child(div().id("at-progress-fill").h_full().w(`${summary.percent}%`).rounded(RADIUS.xs).bg(summary.total > 0 && summary.remaining === 0 ? t.done : t.accent)),
              ),
            ),
        ),
      )
      .when(Boolean(message), (el) =>
        el.child(div().id("at-message").px(12).py(7).text_size(11).whitespace_normal().text_color(this.error ? t.blocked : t.dim).child(message)),
      )
      .when(Boolean(data?.tasks.length), (el) =>
        el.child(
          v_flex().id("at-list").flex_1().min_h(0).px(6).pb(6).gap(3).overflow_y_scrollbar().mode("always")
            .children(data.tasks.map((task, index) => {
              const meta = statusMeta(task.status, t);
              const glyph = svg(meta.icon).size(13).flex_none().text_color(meta.color);
              return h_flex()
                .id(`at-task-${index}-${task.id}`)
                .px(8)
                .py(5)
                .gap(7)
                .rounded(RADIUS.sm)
                .flex_none()
                .items_start()
                .bg(t.surface)
                .child(div().pt(2).flex_none().child(task.status === "in_progress" ? glyph.spin(900) : glyph))
                .child(
                  v_flex().flex_1().min_w(0).gap(2)
                    .child(
                      div().text_size(11.5).whitespace_normal()
                        .when(task.status === "completed", (node) => node.text_color(t.muted).line_through())
                        .when(task.status !== "completed", (node) => node.text_color(t.foreground))
                        .child(task.title),
                    )
                    .child(div().text_size(9.5).text_color(meta.color).child(meta.label)),
                );
            })),
        ),
      );
  }
}
