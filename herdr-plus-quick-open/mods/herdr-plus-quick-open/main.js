import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { checking, closeOverlay, exec, props, run, spaces, theme } from "herdr";
import { SEARCH } from "./search.js";
import { RADIUS, stroke } from "./_kit/ui-tokens.js";

const basename = (path) => path.split("/").pop() || path;
const parent = (path) => path.slice(0, path.lastIndexOf("/")) || "/";

// Module memory survives closing the popup, but never writes search text to disk.
export class QueryMemory {
  constructor(ttl = 15 * 60 * 1000) {
    this.ttl = ttl;
    this.entries = new Map();
  }

  remember(key, phrase, now = Date.now()) {
    for (const [id, entry] of this.entries) {
      if (now - entry.at >= this.ttl) this.entries.delete(id);
    }
    if (!key) return;
    if (!phrase.trim()) this.entries.delete(key);
    else this.entries.set(key, { phrase, at: now });
  }

  recall(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return "";
    if (now - entry.at < 0 || now - entry.at >= this.ttl) {
      this.entries.delete(key);
      return "";
    }
    return entry.phrase;
  }
}

const queryMemory = new QueryMemory();

export function filenameParts(name, ranges = []) {
  const parts = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push({ text: name.slice(at, start), matched: false });
    if (end > start) parts.push({ text: name.slice(start, end), matched: true });
    at = end;
  }
  if (at < name.length) parts.push({ text: name.slice(at), matched: false });
  return parts;
}

export default class QuickOpen extends View {
  init(_props, cx) {
    const space = spaces().find((s) => s.active);
    this.space = space?.id;
    this.machine = space?.machine ?? null;
    this.folder = space?.folder ?? "";
    this.items = [];
    this.index = 0;
    this.serial = 0;
    this.loading = false;
    this.error = this.space ? null : "Open a space first.";
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Type a file name or path…" });
    this.input.on("change", (_e, cx) => this.schedule(cx));
    this.input.on("submit", (_e, cx) => this.activate(this.items[this.index], cx));
    // Space IDs are machine-qualified, so remote/local phrases cannot leak across spaces.
    const phrase = checking() ? "" : queryMemory.recall(this.space);
    if (phrase) {
      this.input.set_value(phrase);
      this.input.set_selected_range({ start: 0, end: phrase.length });
      this.schedule(cx);
    }
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
  }

  schedule(cx) {
    const token = ++this.serial;
    const query = this.input.value().trim();
    if (!checking()) queryMemory.remember(this.space, this.input.value());
    this.items = [];
    this.index = 0;
    this.error = null;
    this.limited = false;
    this.unreadable = 0;
    this.loading = Boolean(query && this.space);
    cx.notify();
    if (!query || !this.space || checking()) return;
    cx.timer.after(300, (cx) => {
      if (token !== this.serial) return;
      cx.spawn(async (cx) => {
        try {
          const r = await exec("python3", ["-c", SEARCH, this.folder, query], { on: this.machine, timeout: 12000 });
          if (token !== this.serial) return;
          if (r.code !== 0) throw new Error(r.stderr || "File search failed.");
          const result = JSON.parse(r.stdout);
          this.items = [
            ...(result.folders ?? []).map((path) => ({ path, folder: true })),
            ...result.files.map((path) => ({ path, folder: false, ranges: result.file_matches?.[path] ?? [] })),
          ];
          this.root = result.root;
          this.limited = result.limited;
          this.unreadable = result.unreadable;
          this.error = result.error ?? null;
        } catch (e) {
          if (token !== this.serial) return;
          this.error = `Cannot search: ${e.message ?? String(e)} (python3 is required on the space's machine).`;
        }
        this.loading = false;
        cx.notify();
      });
    });
  }

  activate(item, cx) {
    if (!item) return;
    if (item.folder) {
      const path = `${item.path.replace(/\/+$/, "")}/`;
      this.input.set_value(path);
      this.input.set_selected_range({ start: path.length, end: path.length });
      this.input.focus();
      this.schedule(cx);
      return;
    }
    const path = item.path;
    if (!path || !this.space) return;
    const viewer = `quick-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const file = { path, root: parent(path), on: this.machine };
    closeOverlay(props().overlay);
    run("tab.new", { name: basename(path), space: this.space, mod: "herdr-plus-files", props: { mode: "viewer", viewer, space: this.space, file } });
  }

  close() {
    this.serial++;
    if (this.input && !checking()) queryMemory.remember(this.space, this.input.value());
    this.input?.release();
  }

  render() {
    const t = theme();
    const query = this.input.value().trim();
    const message = this.error || (this.loading ? "Searching…" : !query ? "Type a name to search, or paste a file path." : !this.items.length ? "No matching files or folders." : "");
    return v_flex().id("quick-open").track_focus(this.handle).w_full().min_h(0).p(18).gap(10).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); return; }
        if (e.key === "tab" && !e.modifiers.shift && this.items[this.index]?.folder) {
          this.activate(this.items[this.index], cx);
          cx.stop_propagation();
          return;
        }
        if ((e.key === "down" || e.key === "up") && this.items.length) {
          const step = e.key === "down" ? 1 : -1;
          this.index = (this.index + step + this.items.length) % this.items.length;
          this.scroll.scroll_to_item(this.index);
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(h_flex().items_center().child(div().flex_1().font_semibold().text_size(15).text_color(t.foreground).child("Open file"))
        .child(div().id("quick-open-close").px(6).py(2).rounded(RADIUS.sm).text_color(t.dim).cursor_pointer().on_click(() => closeOverlay(props().overlay)).child("Esc")))
      .child(stroke(h_flex().h(36).flex_none().px(10).gap(8).items_center().rounded(RADIUS.md), t, "active").bg(t.background)
        .child(svg("mods/herdr-plus-quick-open/icons/search.svg").size(15).text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).truncate().child(`Space folder: ${this.folder || "~"}${this.machine ? ` · ${this.machine}` : ""}`))
      .when(Boolean(message), (el) => el.child(div().py(10).text_color(t.muted).child(message)))
      .when(this.items.length > 0, (el) => el.child(v_flex().id("quick-open-results").h(Math.min(360, this.items.length * 38)).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(this.items.map((item, i) => h_flex().id(`quick-open-${i}`).h(38).flex_none().px(10).gap(10).items_center().rounded(RADIUS.sm).cursor_pointer()
          .when(i === this.index, (row) => row.bg(t.hover)).hover((row) => row.bg(t.hover))
          .on_click((_e, cx) => this.activate(item, cx))
          .child(svg(item.folder ? "mods/herdr-plus-quick-open/icons/folder.svg" : "mods/herdr-plus-quick-open/icons/file.svg").size(14).flex_none().text_color(item.folder ? t.accent : t.dim))
          .child(h_flex().min_w(0).overflow_hidden().children(filenameParts(`${basename(item.path)}${item.folder ? "/" : ""}`, item.ranges).map((part) =>
            div().text_color(part.matched || !item.ranges?.length ? t.foreground : t.muted)
              .when(part.matched, (span) => span.font_bold()).child(part.text))))
          .child(div().flex_1().truncate().text_size(11).text_color(t.dim).child(parent(item.path)))))))
      .when(this.limited || this.unreadable, (el) => el.child(div().text_size(11).text_color(t.muted).child([
        this.limited ? "Search stopped at 200 results or 8 seconds; refine your query." : "",
        this.unreadable ? `${this.unreadable} folder(s) could not be read.` : "",
      ].filter(Boolean).join(" "))))
      .child(div().text_size(11).text_color(t.dim).child("↑ ↓ select · Tab enter folder · Enter open · Esc close · .git folders skipped"));
  }
}
