// UI components for session-changes (sidebar + diff pane), matching gitview /
// gitview-diff's look, feel, typography, and colors.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { LETTER_COLOR } from "./model.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const GV_ICONS = "mods/herdr-plus-edits/icons";
const HEADER_H = 42;
export const LIST_ROW = 28;
export const DIFF_ROW = 18;
const INDENT = 16;

export const PROVIDERS = {
  opencode: { key: "opencode", label: "OpenCode", icon: "mods/herdr-plus-edits/icons/opencode.svg", tint: true },
  copilot: { key: "copilot", label: "Copilot", icon: "mods/herdr-plus-edits/icons/copilot.svg", tint: true },
  claude: { key: "claude", label: "Claude", icon: "mods/herdr-plus-edits/icons/claude.svg", tint: true },
};

export function providerIcon(providerKey, size, color) {
  const p = PROVIDERS[providerKey];
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).size(size).flex_none();
}

export function iconButton(t, id, iconPath, tip, onPress, { size = 22, glyph = null } = {}) {
  return div()
    .id(id)
    .size(size)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(6)
    .cursor_pointer()
    .text_color(t.muted)
    .hover((s) => s.bg(t.raised).text_color(t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPress(cx);
    })
    .child(glyph ? div().text_size(13).child(glyph) : svg(iconPath).size(Math.round(size * 0.62)));
}

export function lineCounts(t, add, del) {
  const n = (text, color) => div().flex_none().text_size(11).text_color(color).child(text);
  return [add > 0 ? n(`+${add}`, t.ansi2) : null, del > 0 ? n(`−${del}`, t.ansi1) : null].filter(Boolean);
}

export function pill(t, text, { accent = false, warn = false, id, tooltip = null, onPress } = {}) {
  const p = div()
    .flex_none()
    .px(6)
    .py(1)
    .rounded(5)
    .text_size(10.5)
    .when(accent, (e) => e.bg(t.accent).text_color(t.accent_foreground))
    .when(!accent && warn, (e) => e.border_1().border_color(t.blocked).text_color(t.blocked))
    .when(!accent && !warn, (e) => e.border_1().border_color(t.border).text_color(t.muted))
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

export function pathLabel(t, display, { folder = true, bold = false, size, grow = true } = {}) {
  const s = String(display ?? "");
  const slash = s.lastIndexOf("/");
  const dir = slash >= 0 ? s.slice(0, slash + 1) : "";
  const name = slash >= 0 ? s.slice(slash + 1) : s;
  return h_flex()
    .when(grow, (e) => e.flex_1())
    .when(!grow, (e) => e.flex_shrink(1))
    .min_w(0)
    .overflow_hidden()
    .when(Boolean(size), (e) => e.text_size(size))
    .when(folder && Boolean(dir), (e) =>
      e.child(div().flex_shrink(100).min_w(0).truncate().text_color(t.dim).child(dir)),
    )
    .child(
      div()
        .flex_shrink(1)
        .min_w(24)
        .truncate()
        .text_color(t.foreground)
        .when(bold, (e) => e.font_semibold())
        .child(name || s),
    );
}

export const letter = (t, l, size = 11) =>
  div()
    .w(14)
    .flex_none()
    .text_size(size)
    .font_semibold()
    .text_color(t[LETTER_COLOR[l]] ?? t.muted)
    .child(l ?? "");

function bar(t) {
  return h_flex()
    .h(HEADER_H)
    .flex_none()
    .pl(14)
    .pr(8)
    .gap(7)
    .items_center()
    .border_b(1)
    .border_color(t.border);
}

export function filesHeader(t, h) {
  const title = h.sessionTitle || "Session Edits";
  const prov = h.provider ? providerIcon(h.provider, 13, t.muted) : null;
  return bar(t)
    .when(Boolean(prov), (e) => e.child(prov))
    .child(
      div()
        .id("sc-session-title")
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
          id: "sc-scope-pill",
          tooltip: h.scopeTip ?? "Switch active tab session",
          onPress: h.onScope,
        }),
      ),
    )
    .children(lineCounts(t, h.add, h.del))
    .child(pill(t, `${h.files} file${h.files === 1 ? "" : "s"}`))
    .child(spinner(t, h.loading))
    .child(
      iconButton(
        t,
        "sc-tree",
        `${GV_ICONS}/${h.tree ? "list" : "list-tree"}.svg`,
        h.tree ? "Show as list (t)" : "Show as tree (t)",
        h.onTree,
      ),
    )
    .when(Boolean(h.onDiagram), (e) => e.child(iconButton(t, "sc-diagram", "mods/herdr-plus-edits/icons/diagram.svg", "Change Diagrams", h.onDiagram)))
    .child(iconButton(t, "sc-refresh", null, "Refresh (r)", h.onRefresh, { glyph: "↻" }));
}

export function searchBar(t, { inputState, query, typing, onClear }) {
  return div()
    .flex_none()
    .px(10)
    .py(7)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .id("sc-search-box")
        .h(28)
        .px(9)
        .gap(6)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(typing ? t.accent : t.border)
        .cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg("mods/herdr-plus-edits/icons/search.svg").size(13).flex_none().text_color(t.dim))
        .child(Input.new(inputState).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
        .when(Boolean(query), (el) =>
          el.child(
            div()
              .id("sc-search-clear")
              .px(4)
              .rounded(4)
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

export function renderListRow(row, ctx) {
  const { t } = ctx;
  const on = row.key === ctx.selected;
  const base = h_flex()
    .id(row.key)
    .h(LIST_ROW)
    .flex_none()
    .mx(6)
    .pl(8 + row.depth * INDENT)
    .pr(8)
    .gap(7)
    .items_center()
    .rounded(7)
    .cursor_pointer()
    .when(on, (e) => e.bg(ctx.focused ? t.selected : t.hover))
    .when(!on, (e) => e.hover((s) => s.bg(t.hover)))
    .on_click((e, cx) => ctx.onClick(row, e, cx));

  if (row.kind === "dir") {
    return base
      .child(svg(`${GV_ICONS}/chevron-${row.collapsed ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
      .child(svg(`${GV_ICONS}/folder.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(row.name))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(String(row.count)));
  }

  const f = row.file;
  const leafName = row.display.includes("/") ? row.display.slice(row.display.lastIndexOf("/") + 1) : row.display;
  return base
    .tooltip(f.path)
    .when(ctx.tree, (e) => e.child(div().w(12).flex_none()))
    .child(letter(t, f.status))
    .child(pathLabel(t, ctx.tree ? leafName : row.display, { folder: !ctx.tree }))
    .when(f.edits > 1, (e) =>
      e.child(
        div()
          .flex_none()
          .px(5)
          .py(0.5)
          .rounded(4)
          .bg(t.raised)
          .text_size(10)
          .text_color(t.muted)
          .child(`${f.edits}×`),
      ),
    )
    .when(Boolean(f.subagent), (e) =>
      e.child(
        div()
          .flex_none()
          .px(4)
          .py(0.5)
          .rounded(4)
          .border_1()
          .border_color(t.border)
          .text_size(9.5)
          .text_color(t.dim)
          .child("sub"),
      ),
    )
    .children(lineCounts(t, f.add, f.del));
}

function segmented(t, preview, onPick, compact) {
  const seg = (label, on, value) =>
    div()
      .id(`sc-show-${label.toLowerCase()}`)
      .px(compact ? 4 : 7)
      .h(20)
      .flex()
      .items_center()
      .rounded(5)
      .text_size(11)
      .cursor_pointer()
      .when(on, (e) => e.bg(t.raised).text_color(t.foreground))
      .when(!on, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => onPick(value, cx));
  return h_flex()
    .flex_none()
    .p(1)
    .gap(1)
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .tooltip("Diff or Preview (m)")
    .child(seg("Diff", !preview, false).child(compact ? svg(`${GV_ICONS}/diff.svg`).size(13).text_color(!preview ? t.foreground : t.muted) : "Diff"))
    .child(seg("Preview", preview, true).child(compact ? svg(`${GV_ICONS}/eye.svg`).size(13).text_color(preview ? t.foreground : t.muted) : "Preview"));
}

export function diffHeader(t, view, { loading, onClose, rich }) {
  return bar(t)
    .when(!view, (e) => e.child(div().flex_1().font_semibold().text_color(t.muted).child("Session Diff")))
    .when(Boolean(view), (e) =>
      e
        .child(letter(t, view.status, 12))
        .child(
          pathLabel(t, view.display || view.path, { bold: true })
            .id("sc-diff-path")
            .tooltip(view.path),
        )
        .children(lineCounts(t, view.add, view.del))
        .child(pill(t, `${view.edits} edit${view.edits === 1 ? "" : "s"}`))
        .when(Boolean(view.subagent), (x) => x.child(pill(t, "sub-agent")))
        .when(Boolean(view.diskModified), (x) =>
          x.child(pill(t, "disk changed", { warn: true, tooltip: "File on disk differs from session end state" })),
        )
        .when(Boolean(view.transient), (x) =>
          x.child(pill(t, "transient", { warn: true, tooltip: "Created and deleted during this session" })),
        )
        .when(Boolean(view.partial), (x) =>
          x.child(pill(t, "partial", { warn: true, tooltip: "Some pre-edit context or line numbers were not recorded in session" })),
        ),
    )
    .when(Boolean(view && rich), (e) => e.child(segmented(t, rich.preview, rich.onPick, rich.compact)))
    .child(spinner(t, loading))
    .when(Boolean(onClose), (e) => e.child(iconButton(t, "sc-diff-close", `${GV_ICONS}/x.svg`, "Close the diff", onClose)));
}

// ---- diff row rendering (matching gitview-diff/diffview.js) ----------------

const CHAR_W = 7.3;
export function contentWidth(diff) {
  let max = 0;
  for (const row of diff?.rows ?? []) {
    let n = 0;
    for (const s of row.s ?? []) n += (s[0] ?? "").length;
    if (n > max) max = n;
  }
  return Math.ceil(max * CHAR_W) + 24;
}

function roleColor(c, t) {
  switch (c) {
    case "red": return t.ansi1;
    case "green": return t.ansi2;
    case "@ins": return `${t.ansi2}26`;
    case "@del": return `${t.ansi1}26`;
    case "@ins_emph": return `${t.ansi2}5c`;
    case "@del_emph": return `${t.ansi1}5c`;
    case "@gutter": return t.dim;
    case "@fold": return t.raised;
    case "@fold_fg": return t.muted;
    default: return c;
  }
}

const MIN_CONTRAST = 3.5;
const legible = new Map();

function rgba(hex) {
  const h = String(hex).replace("#", "");
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1];
}

function over(top, under) {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1);
}

function luminance(c) {
  const f = (x) => {
    x /= 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const toHex = (c) => `#${c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

function readable(fg, behind, t) {
  const key = `${fg}|${behind.join(",")}|${t.background}|${t.foreground}`;
  if (legible.has(key)) return legible.get(key);
  let out = fg;
  const f = rgba(fg), base = rgba(t.background), ink = rgba(t.foreground);
  if (f && base && ink) {
    const bg = behind.map(rgba).filter(Boolean).reduce((under, top) => over(top, under), base);
    let c = f;
    for (let step = 1; step <= 20 && contrast(c, bg) < MIN_CONTRAST; step++) {
      c = [0, 1, 2].map((i) => f[i] + (ink[i] - f[i]) * step / 20).concat(1);
    }
    out = c === f ? fg : toHex(c);
  }
  if (legible.size > 4000) legible.clear();
  legible.set(key, out);
  return out;
}

function cursorTint(t, focused) {
  return `${String(t.foreground).slice(0, 7)}${focused ? "1a" : "0f"}`;
}

export function renderDiffRow(item, ctx) {
  const { t } = ctx;
  if (item.cut) {
    return div()
      .h(DIFF_ROW)
      .flex_none()
      .px(14)
      .text_color(t.dim)
      .child(`diff cut at ${String(item.cut).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} lines`);
  }
  const { row, index } = item;
  const cursor = index === ctx.cursor ? cursorTint(t, ctx.focused) : null;
  return h_flex()
    .id(`scd${index}`)
    .relative()
    .w_full()
    .h(DIFF_ROW)
    .flex_none()
    .overflow_hidden()
    .when(row.k === "fold", (e) => e.cursor_pointer())
    .when(Boolean(row.bg), (e) => e.bg(roleColor(row.bg, t)))
    .when(Boolean(cursor), (e) =>
      e
        .child(div().absolute().inset_0().bg(cursor))
        .child(div().absolute().top_0().bottom_0().left_0().w(2).bg(ctx.focused ? t.accent : t.dim)),
    )
    .on_mouse_down("left", (e, cx) => ctx.onDown(index, e, cx))
    .children(
      (row.s ?? []).map(([text, fg, bg]) => {
        const own = Boolean(bg) && bg !== row.bg;
        const behind = [row.bg && roleColor(row.bg, t), cursor, own && roleColor(bg, t)].filter(Boolean);
        const span = div().flex_none().child(String(text ?? "").replace(/ /g, "\u00a0"));
        const resolvedFg = fg ? readable(roleColor(fg, t), behind, t) : t.foreground;
        return span.text_color(resolvedFg).when(own, (e) => e.bg(roleColor(bg, t)));
      }),
    );
}

// ---- keycaps & footer ------------------------------------------------------

const SYMBOL = {
  enter: "⏎", escape: "esc", tab: "⇥", up: "↑", down: "↓", left: "←", right: "→",
  space: "␣", pageup: "PgUp", pagedown: "PgDn", home: "Home", end: "End",
};
const capText = (k) => SYMBOL[k] ?? k;
const MONO = "JetBrains Mono";
const symbolic = (k) => k.length > 1 && capText(k).length === 1;

export function keycap(t, k, { size = 10.5 } = {}) {
  return div()
    .flex_none()
    .min_w(16)
    .h(16)
    .px(4)
    .flex()
    .items_center()
    .justify_center()
    .rounded(4)
    .border_1()
    .border_color(t.border)
    .bg(t.raised)
    .when(!symbolic(k), (e) => e.font_family(MONO))
    .text_size(symbolic(k) ? size + 1 : size)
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

export function footer(t, { flash, chips = [], width = 0, onKeys, id = "sc-keys-button" }) {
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
    .border_color(t.border)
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
        .rounded(4)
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
