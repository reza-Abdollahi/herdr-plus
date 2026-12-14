import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, checking, exec, focused, hc, props, readTextFile, run, spaces, terminals, theme, window } from "herdr";
import { RADIUS, stroke } from "./_kit/ui-tokens.js";

const MOD = "herdr-plus-prompts";
const REFRESH_MS = 3000;
const scriptPath = () => `${appHome()}/mods/${MOD}/prompts.py`;
let remoteScript;

const PROVIDERS = ["opencode", "copilot", "claude", "claude-code"];
const SCREEN_MAX_PAGES = 300;

export function providerOf(agent, term) {
  const values = [agent?.program?.key, agent?.app, term?.program?.key, term?.app, term?.report?.app]
    .map((value) => String(value ?? "").toLowerCase());
  const found = PROVIDERS.find((name) => values.includes(name));
  if (found) return found === "claude-code" ? "claude" : found;
  const argv = [...(term?.foreground?.argv ?? []), ...(term?.argv ?? [])].map((value) => String(value).split("/").at(-1).toLowerCase());
  const byArgv = PROVIDERS.find((name) => argv.includes(name)) ?? null;
  return byArgv === "claude-code" ? "claude" : byArgv;
}

const normalize = (text) => String(text ?? "").replace(/\s+/gu, " ").trim();

function promptVisibleWithContext(screen, text, visible) {
  const rows = String(screen ?? "").split("\n");
  return rows.some((row, index) =>
    visible(row, text) && rows.slice(0, index).some((before) => before.trim()),
  );
}

// Copilot draws each prompt as "❯ <first line>", wrapped or cut to the pane width, sometimes with a time on the right.
export function copilotPromptVisible(screen, promptText) {
  const first = normalize(String(promptText ?? "").split("\n").find((line) => line.trim()) ?? "");
  if (!first) return false;
  return String(screen ?? "").split("\n").some((line) => {
    const at = line.indexOf("❯ ");
    if (at < 0) return false;
    const row = normalize(
      line
        .slice(at + 2)
        .replace(/[\s│┃█▌▐╹╻]+$/u, "")
        .replace(/\s{2,}\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AaPp][Mm])?$/u, "")
        .replace(/[\s…]+$/u, ""),
    );
    return row.length >= Math.min(first.length, 12) && (first.startsWith(row) || row.startsWith(first));
  });
}

// Claude Code draws a user prompt as "❯ <first line>" and a bash input as "! <command>",
// wrapped or cut to the pane width.
export function claudePromptVisible(screen, promptText) {
  const first = normalize(String(promptText ?? "").split("\n").find((line) => line.trim()) ?? "");
  if (!first) return false;
  return String(screen ?? "").split("\n").some((line) => {
    const trimmed = line.replace(/\s+$/u, "");
    const row = trimmed.startsWith("❯ ") ? trimmed.slice(2) : trimmed.startsWith("! ") ? trimmed : null;
    if (row === null) return false;
    const text = normalize(row.replace(/[\s…]+$/u, ""));
    return text.length >= Math.min(first.length, 12) && (first.startsWith(text) || text.startsWith(first));
  });
}

function preview(text) {
  const line = String(text ?? "").replace(/\s+/gu, " ").trim();
  return line.length > 180 ? `${line.slice(0, 177)}…` : line;
}

function timeLabel(value) {
  if (!value) return "";
  try {
    return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export default class AgentPrompts extends View {
  init(_props, cx) {
    this.requestedKey = null;
    this.loadingKey = null;
    this.loadedAt = 0;
    this.requestId = 0;
    this.data = null;
    this.error = null;
    this.jumping = false;
    if (checking()) return;
    cx.timer.every(REFRESH_MS, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  target() {
    const focus = focused();
    if (!focus?.tab) return null;
    const inTab = agents().filter((agent) => agent.tab === focus.tab);
    const preferred = focus.terminal ?? focus.agent;
    let agent = inTab.find((item) => item.address === preferred) ?? null;
    if (!agent && inTab.length === 1) agent = inTab[0];
    if (!agent) return null;

    const term = terminals().find((item) => item.address === agent.address) ?? null;
    const provider = providerOf(agent, term);
    const machine = spaces().find((space) => space.id === agent.space)?.machine
      ?? (agent.address.includes("/") ? agent.address.split("/")[0] : null);
    const title = agent.title || term?.title || agent.program?.name || "Agent";
    const key = `${machine ?? ""}/${agent.address}|${title}|${term?.foreground?.cwd ?? term?.cwd ?? ""}`;
    return {
      key,
      address: agent.address,
      machine,
      provider,
      title,
      cwd: term?.foreground?.cwd ?? term?.cwd ?? "",
      argv: term?.foreground?.argv ?? term?.argv ?? [],
      titles: [agent.title, term?.title].filter((value) => typeof value === "string" && value),
    };
  }

  refresh(cx) {
    if (checking() || window()?.visible === false) return;
    const target = this.target();
    const key = target?.key ?? null;
    if (key !== this.requestedKey) {
      this.requestedKey = key;
      this.data = null;
      this.error = null;
      this.loadedAt = 0;
      this.requestId++;
    }
    if (!target || !target.provider || this.loadingKey === key || Date.now() - this.loadedAt < REFRESH_MS) return;

    const id = ++this.requestId;
    this.loadingKey = key;
    this.loadedAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        let request = { titles: target.titles, cwd: target.cwd, argv: target.argv };
        if (target.provider === "copilot" || target.provider === "claude") {
          // terminals() has no process ID; Copilot and Claude Code key their session by it.
          const info = await hc(["get", target.address]);
          if (info.code !== 0) throw new Error((info.stderr || info.stdout || `hc get exited ${info.code}`).trim());
          const fg = JSON.parse(info.stdout || "{}").foreground ?? {};
          request = target.provider === "claude"
            ? { provider: "claude", pid: fg.pid, argv: fg.argv ?? target.argv, cwd: target.cwd }
            : { provider: "copilot", pid: fg.pid, argv: fg.argv ?? target.argv };
        }
        const payload = JSON.stringify(request);
        let result;
        if (target.machine) {
          remoteScript ??= await readTextFile(scriptPath());
          if (!remoteScript) throw new Error("Could not read the prompt reader script.");
          result = await exec("python3", ["-c", remoteScript, payload], { on: target.machine, timeout: 15000 });
        } else {
          result = await exec("python3", [scriptPath(), payload], { timeout: 15000 });
        }
        if (result.code !== 0) throw new Error((result.stderr || result.stdout || `python3 exited ${result.code}`).trim());
        const parsed = JSON.parse(result.stdout || "{}");
        if (!parsed.ok) throw new Error(parsed.error || "Could not read this session.");
        if (this.requestId === id && this.requestedKey === key) {
          this.data = { key, prompts: parsed.prompts ?? [], session: parsed.session };
          this.error = null;
        }
      } catch (error) {
        if (this.requestId === id && this.requestedKey === key) this.error = String(error?.message ?? error);
      } finally {
        if (this.loadingKey === key) this.loadingKey = null;
        if (this.requestedKey === key) cx.notify();
      }
    });
  }

  jump(target, index, cx) {
    if (this.jumping || this.data?.key !== target.key || this.target()?.key !== target.key) return;
    const prompts = this.data.prompts;
    if (!prompts?.[index]) return;
    this.jumping = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        run("pane.focus", { terminal: target.address });
        const press = async (key) => {
          if (this.target()?.key !== target.key) throw new Error("Focus changed; navigation stopped.");
          const result = await hc(["keys", target.address, key]);
          if (result.code !== 0) throw new Error((result.stderr || result.stdout || `hc keys exited ${result.code}`).trim());
          await cx.sleep(100);
        };
        if (target.provider === "copilot") {
          await this.screenJump(target, prompts[index].text, press, (ms) => cx.sleep(ms), ["end", "end"], copilotPromptVisible, "Copilot timeline");
          return;
        }
        if (target.provider === "claude") {
          await this.screenJump(target, prompts[index].text, press, (ms) => cx.sleep(ms), ["ctrl+end"], claudePromptVisible, "Claude transcript");
          return;
        }
        const previousCount = prompts.length - 1 - index;
        // OpenCode's previous-user action can load older messages asynchronously.
        // Batching these keys drops steps at page boundaries; give each action a
        // foreground render before dispatching the next one.
        for (const key of ["alt+end", ...Array(previousCount).fill("ctrl+alt+p")]) await press(key);
      } catch (error) {
        this.error = `Could not jump to that prompt: ${String(error?.message ?? error)}`;
      } finally {
        this.jumping = false;
        cx.notify();
      }
    });
  }

  // Neither Copilot nor Claude Code has a jump-to-prompt key: go to the bottom, then page up
  // until the prompt row has transcript context above it. This avoids mistaking a pinned prompt
  // at the top of the screen for the prompt's position in the transcript.
  async screenJump(target, text, press, wait, bottomKeys, visible, where) {
    const screen = async () => {
      const result = await hc(["read", target.address]);
      if (result.code !== 0) throw new Error((result.stderr || result.stdout || `hc read exited ${result.code}`).trim());
      return result.stdout;
    };
    for (const key of bottomKeys) await press(key);
    let current = await screen();
    let reachedTop = false;
    for (let page = 0; page < SCREEN_MAX_PAGES; page++) {
      if (promptVisibleWithContext(current, text, visible)) return;
      await press("pageup");
      let next = await screen();
      if (next === current) {
        await wait(400);
        next = await screen();
        if (next === current) {
          reachedTop = true;
          break;
        }
      }
      current = next;
    }
    // At the start of the conversation there may be no earlier row to show. If PageUp no longer
    // changes the screen, accept the prompt there; otherwise the selected prompt was not found.
    if (reachedTop && visible(current, text)) return;
    throw new Error(`the prompt was not found in the ${where}.`);
  }

  render(cx) {
    this.refresh(cx);
    const t = theme();
    const target = this.target();
    const key = target?.key ?? null;
    const data = this.data?.key === key ? this.data : null;
    const message = !target
      ? (agents().some((agent) => agent.tab === focused()?.tab) ? "Focus one agent to see its prompts." : "No agent in this tab yet.")
      : !target.provider
        ? "Prompt navigation supports OpenCode, Claude Code and GitHub Copilot sessions."
        : this.error || (data ? (data.prompts.length ? "" : "No prompts in this session yet.") : "Loading prompts…");

    const base = v_flex()
      .id("ap-root")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_size(12);
    const root = props()?.overlay ? base : stroke(base.rounded(RADIUS.md).overflow_hidden(), t);
    return root
      .child(h_flex().id("ap-header").h(32).flex_none().px(12).gap(8).items_center()
        .child(div().flex_1().font_medium().text_color(t.dim).child("Prompts"))
        .when(Boolean(data), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(String(data.prompts.length))))
        .when(this.jumping, (el) => el.child(div().text_size(10).text_color(t.accent).child("Jumping…"))))
      .when(Boolean(target), (el) => el.child(div().px(12).pb(5).flex_none().text_size(10.5).truncate().text_color(t.dim).child(target.title)))
      .when(Boolean(message), (el) => el.child(div().px(12).py(7).text_size(11).text_color(this.error ? t.blocked : t.dim).child(message)))
      .when(Boolean(data?.prompts.length), (el) => el.child(v_flex().id("ap-list").flex_1().min_h(0).px(6).pb(5).gap(2).overflow_y_scrollbar().mode("always")
        .children(data.prompts.map((prompt, index) => h_flex()
          .id(`ap-prompt-${prompt.id}`)
          .min_h(34)
          .flex_none()
          .px(6)
          .py(4)
          .gap(7)
          .rounded(RADIUS.sm)
          .items_start()
          .cursor_pointer()
          .when(this.jumping, (el) => el.text_color(t.dim))
          .when(!this.jumping, (el) => el.text_color(t.foreground))
          .hover((el) => el.bg(t.hover))
          .tooltip(prompt.text)
          .on_click((_event, cx) => {
            cx.stop_propagation();
            this.jump(target, index, cx);
          })
          .child(div().w(20).flex_none().text_size(10).text_color(t.dim).child(String(index + 1)))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(div().text_size(11).truncate().child(preview(prompt.text)))
            .child(div().text_size(9.5).text_color(t.dim).child(timeLabel(prompt.time))))))));
  }
}
