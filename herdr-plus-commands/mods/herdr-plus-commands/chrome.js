// UI components for session-commands (sidebar + detail pane), matching
// session-changes / gitview look, feel, typography, and theme colors.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import {
  commandFirstLine,
  formatBytes,
  formatDuration,
  formatTime,
  statusMeta,
} from "./model.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const GV_ICONS = "mods/herdr-plus-commands/icons";
const HEADER_H = 42;
export const CMD_ROW = 50;
export const PROMPT_DIVIDER_H = 24;
const MONO = "JetBrains Mono";

export const PROVIDERS = {
  opencode: { key: "opencode", label: "OpenCode", icon: "mods/herdr-plus-commands/icons/opencode.svg", tint: true },
  copilot: { key: "copilot", label: "Copilot", icon: "mods/herdr-plus-commands/icons/copilot.svg", tint: true },
  claude: { key: "claude", label: "Claude", icon: "mods/herdr-plus-commands/icons/claude.svg", tint: true },
  antigravity: { key: "antigravity", label: "Antigravity", icon: "mods/herdr-plus-commands/icons/antigravity.svg", tint: true },
};

export function providerIcon(providerKey, size, color) {
  const p = PROVIDERS[providerKey];
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).size(size).flex_none();
}

export function iconButton(t, id, iconPath, tip, onPress, { size = 22, glyph = null, active = false } = {}) {
  return div()
    .id(id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.sm)
    .cursor_pointer()
    .when(active, (e) => e.bg(t.selected).text_color(t.foreground))
    .when(!active, (e) => e.text_color(t.muted).hover((s) => s.bg(t.raised).text_color(t.foreground)))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    })
    .child(glyph ? div().text_size(13).child(glyph) : svg(iconPath).size(Math.round(size * 0.62)));
}

export function pill(t, text, { accent = false, warn = false, err = false, ok = false, id, tooltip = null, onPress } = {}) {
  const p = div()
    .flex_none()
    .px(6)
    .py(1)
    .rounded(RADIUS.sm)
    .text_size(10.5)
    .when(accent, (e) => e.bg(t.accent).text_color(t.accent_foreground))
    .when(!accent && err, (e) => stroke(e, t, "error").text_color(t.ansi1))
    .when(!accent && !err && warn, (e) => stroke(e, t, "error").text_color(t.blocked))
    .when(!accent && !err && !warn && ok, (e) => stroke(e, t, "active").text_color(t.ansi2))
    .when(!accent && !err && !warn && !ok, (e) => stroke(e, t).text_color(t.muted))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .child(text);
  if (!onPress) return p;
  return p
    .id(id)
    .cursor_pointer()
    .hover((s) => s.bg(t.raised).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    });
}

export const spinner = (t, on = true) =>
  on
    ? div().flex_none().w(10).text_color(t.dim).frames(SPINNER, 90).child(SPINNER[0])
    : div().flex_none().w(10);

function bar(t) {
  return h_flex()
    .h(HEADER_H)
    .flex_none()
    .pl(14)
    .pr(8)
    .gap(7)
    .items_center()
    .border_b(1)
    .border_color(strokeColor(t));
}

export function commandsHeader(t, h) {
  const title = h.sessionTitle || "Session Commands";
  const prov = h.provider ? providerIcon(h.provider, 13, t.muted) : null;
  return bar(t)
    .when(Boolean(prov), (e) => e.child(prov))
    .child(
      div()
        .id("cmd-session-title")
        .flex_1()
        .min_w(0)
        .truncate()
        .font_semibold()
        .when(Boolean(h.sessionTooltip), (e) => e.tooltip(h.sessionTooltip))
        .child(title),
    )
    .when(Boolean(h.scopePill), (e) =>
      e.child(
        pill(t, h.scopePill, {
          id: "cmd-scope-pill",
          tooltip: h.scopeTip ?? "Switch active tab session",
          onPress: h.onScope,
        }),
      ),
    )
    .when(h.running > 0, (e) =>
      e.child(pill(t, `${h.running} running`, { warn: true })),
    )
    .when(h.failed > 0, (e) =>
      e.child(
        pill(t, `${h.failed} failed`, {
          id: "cmd-failed-pill",
          err: true,
          accent: h.failedOnly,
          tooltip: h.failedOnly ? "Showing failed only (f) — click to show all" : "Filter failed commands (f)",
          onPress: h.onToggleFailed,
        }),
      ),
    )
    .child(pill(t, `${h.total} cmd${h.total === 1 ? "" : "s"}`))
    .child(spinner(t, h.loading))
    .child(
      iconButton(
        t,
        "cmd-goals",
        null,
        (h.goalMode ? "Goals mode on — click to show raw commands (e)" : "Raw commands — click to show goals (e)") +
          (h.costTip ? `\n${h.costTip}` : ""),
        h.onToggleGoals,
        { glyph: "✦", active: Boolean(h.goalMode) },
      ),
    )
    .child(
      iconButton(
        t,
        "cmd-order",
        null,
        h.reverse ? "Newest first — click for chronological order (o)" : "Chronological order — click for newest first (o)",
        h.onToggleOrder,
        { glyph: h.reverse ? "↓" : "↑", active: h.reverse },
      ),
    )
    .child(iconButton(t, "cmd-refresh", null, "Refresh (r)", h.onRefresh, { glyph: "↻" }));
}

export function searchBar(t, { inputState, query, typing, onClear }) {
  return div()
    .flex_none()
    .px(10)
    .py(7)
    .border_b(1)
    .border_color(strokeColor(t))
    .child(
      stroke(h_flex()
        .id("cmd-search-box")
        .h(28)
        .px(9)
        .gap(6)
        .items_center()
        .rounded(RADIUS.sm), t, typing)
        .cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg("mods/herdr-plus-commands/icons/search.svg").size(13).flex_none().text_color(t.dim))
        .child(Input.new(inputState).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
        .when(Boolean(query), (el) =>
          el.child(
            div()
              .id("cmd-search-clear")
              .px(4)
              .rounded(RADIUS.sm)
              .cursor_pointer()
              .text_size(12)
              .text_color(t.dim)
              .hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => onClear(cx))
              .child("×"),
          ),
        ),
    );
}

export function renderCommandRow(row, ctx) {
  const { t, font } = ctx;
  const cmd = row.cmd;
  const meta = row.meta ?? statusMeta(cmd);
  const on = row.key === ctx.selected;
  const firstLine = commandFirstLine(cmd.command);
  const goalMode = Boolean(ctx.goalMode);
  const goalEntry = goalMode ? (ctx.goalFor?.(cmd.id) ?? null) : null;
  const goalText = goalEntry?.state === "ready" && goalEntry.text
    ? goalEntry.text
    : (typeof goalEntry === "string" && goalEntry ? goalEntry : null);
  const primaryText = goalMode ? (goalText ?? (cmd.description || firstLine)) : firstLine;
  const primaryMono = !goalMode || (!goalText && !cmd.description);
  const primaryColor = !goalMode || goalText ? t.foreground : t.muted;
  const dur = formatDuration(cmd.durationMs);
  const outLine = cmd.outputPreview
    ? cmd.outputPreview.replace(/\s+/g, " ").trim()
    : cmd.error
      ? cmd.error.replace(/\s+/g, " ").trim()
      : meta.running
        ? "Waiting for response…"
        : cmd.description
          ? cmd.description
          : "(no output)";
  const hasRealOut = Boolean(cmd.outputPreview || cmd.error);
  const tipParts = [
    `#${cmd.index} · ${meta.label}`,
    goalText ? `goal: ${goalText}` : null,
    cmd.command.length > 260 ? `${cmd.command.slice(0, 260)}…` : cmd.command,
    cmd.cwd ? `cwd: ${cmd.cwd}` : null,
  ].filter(Boolean);

  const commandContent = v_flex()
    .h(CMD_ROW)
    .flex_none()
    .mx(6)
    .px(8)
    .py(5)
    .gap(2)
    .justify_center()
    .rounded(RADIUS.sm)
    .cursor_pointer()
    .tooltip(tipParts.join("\n"))
    .when(on, (e) => e.bg(ctx.focused ? t.selected : t.hover))
    .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((e, cx) => ctx.onClick(row, e, cx))
    .child(
      h_flex()
        .w_full()
        .min_w(0)
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_none()
            .min_w(20)
            .text_size(10.5)
            .font_family(font)
            .text_color(t.dim)
            .child(`#${cmd.index}`),
        )
        .child(
          meta.running
            ? h_flex()
                .flex_none()
                .w(12)
                .items_center()
                .justify_center()
                .child(svg("mods/herdr-plus-commands/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
            : div()
                .flex_none()
                .w(12)
                .text_size(11.5)
                .font_semibold()
                .text_color(t[meta.colorKey] ?? t.muted)
                .child(meta.glyph),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .when(primaryMono, (e) => e.font_family(font))
            .text_size(12)
            .text_color(primaryColor)
            .child(primaryText),
        )
        .when(Boolean(cmd.isSubagent), (e) =>
          e.child(
            stroke(div()
              .flex_none()
              .px(4)
              .py(0.5)
              .rounded(RADIUS.sm), t)
              .text_size(9.5)
              .text_color(t.dim)
              .child("sub"),
          ),
        )
        .when(meta.failed && cmd.exitCode !== null && cmd.exitCode !== undefined, (e) =>
          e.child(
            div()
              .flex_none()
              .px(4)
              .py(0.5)
              .rounded(RADIUS.sm)
              .bg(`${t.ansi1}22`)
              .text_size(10)
              .text_color(t.ansi1)
              .child(`exit ${cmd.exitCode}`),
          ),
        )
        .when(Boolean(dur), (e) =>
          e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(dur)),
        ),
    )
    .child(
      h_flex()
        .w_full()
        .min_w(0)
        .pl(26)
        .gap(6)
        .items_center()
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .when(hasRealOut, (e) => e.font_family(font).text_color(cmd.error && !cmd.outputPreview ? t.ansi1 : t.muted))
            .when(!hasRealOut, (e) => e.text_color(t.dim))
            .text_size(11)
            .child(outLine),
        )
        .when((cmd.outputLines ?? 0) > 1, (e) =>
          e.child(div().flex_none().text_size(10).text_color(t.dim).child(`${cmd.outputLines}L`)),
        ),
    );

  return v_flex()
    .id(row.key)
    .h(CMD_ROW + (row.showPromptDivider ? PROMPT_DIVIDER_H : 0))
    .flex_none()
    .when(row.showPromptDivider, (e) =>
      e.child(
        h_flex()
          .h(PROMPT_DIVIDER_H)
          .flex_none()
          .px(14)
          .gap(8)
          .items_center()
          .child(div().h(1).flex_1().bg(t.border))
          .child(div().text_size(10).font_semibold().text_color(t.dim).child(row.promptLabel ?? "Prompt"))
          .child(div().h(1).flex_1().bg(t.border)),
      ),
    )
    .child(commandContent);
}

export function detailHeader(t, view, { loading, onPrev, onNext, canPrev, canNext, onClose }) {
  const meta = view ? statusMeta(view) : null;
  const title = view
    ? (view.description || commandFirstLine(view.command))
    : "Command Detail";
  return bar(t)
    .when(!view, (e) => e.child(div().flex_1().font_semibold().text_color(t.muted).child("Command Detail")))
    .when(Boolean(view), (e) =>
      e
        .child(pill(t, `#${view.index}`, { accent: false }))
        .child(
          pill(t, `${meta.glyph} ${meta.label}`, {
            ok: !meta.failed && !meta.running,
            err: meta.failed && meta.colorKey === "ansi1",
            warn: meta.running || meta.colorKey === "blocked",
          }),
        )
        .child(
          div()
            .id("cmd-detail-title")
            .flex_1()
            .min_w(0)
            .truncate()
            .font_semibold()
            .text_color(t.foreground)
            .tooltip(view.command)
            .child(title),
        ),
    )
    .when(Boolean(view), (e) =>
      e
        .child(
          iconButton(t, "cmd-prev", null, "Previous command (K)", onPrev, {
            glyph: canPrev ? "‹" : "‹",
          }).when(!canPrev, (x) => x.text_color(t.dim)),
        )
        .child(
          iconButton(t, "cmd-next", null, "Next command (J)", onNext, {
            glyph: "›",
          }).when(!canNext, (x) => x.text_color(t.dim)),
        ),
    )
    .child(spinner(t, loading))
    .when(Boolean(onClose), (e) =>
      e.child(iconButton(t, "cmd-detail-close", `${GV_ICONS}/x.svg`, "Close detail pane", onClose)),
    );
}

function infoItem(t, id, label, value, { tooltip = null, mono = false, onPress = null, color = null } = {}) {
  const el = stroke(h_flex()
    .flex_none()
    .px(7)
    .py(2)
    .gap(5)
    .items_center()
    .rounded(RADIUS.sm), t)
    .bg(t.background)
    .text_size(11)
    .when(Boolean(tooltip), (x) => x.tooltip(tooltip))
    .child(div().text_color(t.dim).child(label))
    .child(
      div()
        .max_w(260)
        .truncate()
        .when(mono, (x) => x.font_family(MONO))
        .text_color(color ?? t.foreground)
        .child(value),
    );
  if (!onPress) return el;
  return el
    .id(id)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).border_color(strokeColor(t, "field")))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    });
}

export function metadataStrip(t, view, { onCopyCwd, onCopyCallId, onOpenPath }) {
  if (!view) return null;
  const prov = PROVIDERS[view.provider];
  const started = formatTime(view.ts);
  const ended = formatTime(view.endTs);
  const dur = formatDuration(view.durationMs);
  const timeText = started
    ? ended && ended !== started
      ? `${started} → ${ended}${dur ? ` (${dur})` : ""}`
      : `${started}${dur ? ` (${dur})` : ""}`
    : dur || "—";

  const items = [];
  items.push(
    stroke(h_flex()
      .flex_none()
      .px(7)
      .py(2)
      .gap(5)
      .items_center()
      .rounded(RADIUS.sm), t)
      .bg(t.background)
      .text_size(11)
      .tooltip(`${prov?.label ?? view.provider}: ${view.sessionTitle || view.sessionId}`)
      .when(Boolean(prov), (x) => x.child(providerIcon(view.provider, 12, t.muted)))
      .child(div().max_w(180).truncate().text_color(t.foreground).child(view.sessionTitle || view.sessionId))
      .when(Boolean(view.isSubagent), (x) =>
        x.child(div().text_size(10).text_color(t.dim).child(view.subagentSource ? `sub:${view.subagentSource}` : "sub")),
      ),
  );

  if (view.cwd) {
    items.push(
      infoItem(t, "cmd-meta-cwd", "cwd", view.cwdDisplay || view.cwd, {
        mono: true,
        tooltip: `${view.cwd}\nClick to copy`,
        onPress: (cx) => onCopyCwd?.(view.cwd, cx),
      }),
    );
  }

  items.push(
    infoItem(t, "cmd-meta-time", "time", timeText, {
      mono: true,
      tooltip: view.ts ? new Date(view.ts).toLocaleString() : null,
    }),
  );

  if (view.toolName) {
    items.push(
      infoItem(t, "cmd-meta-tool", "tool", view.model ? `${view.toolName} · ${view.model}` : view.toolName),
    );
  }

  if (view.pid) {
    items.push(infoItem(t, "cmd-meta-pid", "pid", String(view.pid), { mono: true }));
  }
  if (view.shellId) {
    items.push(infoItem(t, "cmd-meta-shellid", "shell", String(view.shellId), { mono: true }));
  }
  if (view.timeout) {
    items.push(infoItem(t, "cmd-meta-timeout", "timeout", formatDuration(view.timeout), { mono: true }));
  }
  if (view.background) {
    items.push(infoItem(t, "cmd-meta-bg", "mode", "background"));
  }
  if (view.turnId !== null && view.turnId !== undefined && view.turnId !== "") {
    items.push(infoItem(t, "cmd-meta-turn", "turn", String(view.turnId), { mono: true }));
  }
  if (view.callId) {
    items.push(
      infoItem(t, "cmd-meta-callid", "call", view.callId, {
        mono: true,
        tooltip: `${view.callId}\nClick to copy`,
        onPress: (cx) => onCopyCallId?.(view.callId, cx),
      }),
    );
  }
  for (let i = 0; i < (view.possiblePaths ?? []).length && i < 6; i++) {
    const p = view.possiblePaths[i];
    const short = p.split("/").pop() || p;
    items.push(
      infoItem(t, `cmd-meta-path-${i}`, "path", short, {
        mono: true,
        tooltip: `${p}\nClick to open or copy`,
        onPress: (cx) => onOpenPath?.(p, cx),
      }),
    );
  }

  return h_flex()
    .flex_none()
    .w_full()
    .flex_wrap()
    .px(14)
    .py(8)
    .gap(6)
    .bg(t.surface)
    .border_b(1)
    .border_color(strokeColor(t))
    .children(items);
}

export function sectionHeader(t, id, title, { subtitle = null, warn = null, actions = [] } = {}) {
  return h_flex()
    .id(id)
    .h(28)
    .flex_none()
    .px(14)
    .gap(8)
    .items_center()
    .bg(t.raised)
    .border_b(1)
    .border_color(strokeColor(t))
    .child(div().text_size(11).font_semibold().text_color(t.muted).child(title))
    .when(Boolean(subtitle), (e) => e.child(div().text_size(11).text_color(t.dim).child(subtitle)))
    .when(Boolean(warn), (e) => e.child(pill(t, warn, { warn: true })))
    .child(div().flex_1())
    .children(actions);
}

export function actionPill(t, id, label, tip, onPress, { active = false } = {}) {
  return stroke(div()
    .id(id)
    .flex_none()
    .px(7)
    .py(1.5)
    .rounded(RADIUS.sm), t, active)
    .when(active, (e) => e.bg(t.selected).text_color(t.foreground))
    .when(!active, (e) => e.bg(t.background).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .text_size(11)
    .cursor_pointer()
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    })
    .child(label);
}

export function statsSummary(view) {
  if (!view) return null;
  const parts = [];
  const lines = view.outputLines ?? 0;
  const bytes = view.outputBytes ?? 0;
  if (lines > 0 || bytes > 0) {
    parts.push(`${lines} line${lines === 1 ? "" : "s"}`);
    parts.push(formatBytes(bytes));
  }
  return parts.join(" · ") || null;
}

// ---- keycaps & footer ------------------------------------------------------

const SYMBOL = {
  enter: "⏎", escape: "esc", tab: "⇥", up: "↑", down: "↓", left: "←", right: "→",
  space: "␣", pageup: "PgUp", pagedown: "PgDn", home: "Home", end: "End",
};
const capText = (k) => SYMBOL[k] ?? k;

export function keycap(t, k, { size = 10.5 } = {}) {
  const sym = k.length > 1 && capText(k).length === 1;
  return stroke(div()
    .flex_none()
    .min_w(16)
    .h(16)
    .px(4)
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.sm), t)
    .bg(t.raised)
    .when(!sym, (e) => e.font_family(MONO))
    .text_size(sym ? size + 1 : size)
    .text_color(t.foreground)
    .child(capText(k));
}

function keyChip(t, entry) {
  return h_flex()
    .flex_none()
    .gap(4)
    .items_center()
    .child(h_flex().flex_none().gap(2).children(entry.caps.map((k) => keycap(t, k))))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(entry.label));
}

const chipWidth = (e) =>
  e.caps.reduce((w, k) => w + Math.max(16, capText(k).length * 6.4 + 10) + 2, 0) + 4 + e.label.length * 6;

export function footer(t, { flash, chips = [], width = 0, onKeys, id = "cmd-keys-button" }) {
  let room = (width || 300) - 28 - 30;
  const shown = [];
  for (const c of chips) {
    const w = chipWidth(c) + 12;
    if (w > room) break;
    room -= w;
    shown.push(c);
  }
  return h_flex()
    .h(28)
    .flex_none()
    .px(14)
    .gap(12)
    .items_center()
    .border_t(1)
    .border_color(strokeColor(t))
    .text_size(11)
    .child(
      flash
        ? div().flex_1().min_w(0).truncate().text_color(t.blocked).child(flash)
        : h_flex().flex_1().min_w(0).gap(12).overflow_hidden().children(shown.map((c) => keyChip(t, c))),
    )
    .child(
      div()
        .id(id)
        .flex_none()
        .cursor_pointer()
        .rounded(RADIUS.sm)
        .hover((s) => s.bg(t.hover))
        .tooltip("All keys (?)")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onKeys?.(cx);
        })
        .child(keycap(t, "?")),
    );
}
