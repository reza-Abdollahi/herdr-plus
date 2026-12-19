// Derived from munza/herdr-mods (better-files), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// A file in the centre pane, read-only, following the file as it changes on disk. Editing
// belongs in the code editor it can open.
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Editor, EditorState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { appHome, closeOverlay, exec, focused, layout, panes, readTextFile, setShared, settings, shared, spaces, theme, window, writeTextFile } from "herdr";
import {
  baseName,
  buildRows,
  fileLinesOf,
  findFileMatches,
  formatText,
  hunkKey,
  isFormattable,
  isImage,
  isMarkdown,
  languageOf,
  markdownBlocks,
  moveFileMatch,
  parentOf,
  parseHunks,
  relativeToRoot,
  resolvePath,
  viewerPathBase,
  viewable,
  wrapCount,
  wrapRuns,
} from "../files/model.js";
import { WHOLE_FILE_LINES, highlightLines, languageOf as lexerLanguage, syntaxColors, tokenizeLine } from "../syntax.js";
import { viewerEntries } from "../actions/open.js";
import { foundEditors } from "../actions/outside.js";
import { fileIcon, isLight } from "../files/file-icons.js";
import { TEXT, FileIcon, Markdown, Message, MenuButton, TextButton, codeFont, codeSize } from "./ui.js";
import { RADIUS, stroke, strokeColor } from "../_kit/ui-tokens.js";

const CHAR_WIDTH = 0.62; // Of the code font's size, to size the sideways scroll.
const LINE_COLUMNS = 6; // The number column and a margin, in the same units.
const WRAP_FALLBACK_COLUMNS = 100; // Until the view has said how wide it is.
const rowHeight = () => Math.round(codeSize() * 1.6);
const REMOVED_ROW = 8;
const NO_HUNKS = [];

// $1 the file, $2 its copy, $3 the copy of what this tab showed before. No file name reaches
// the script itself, and only the cache's own copies are ever removed.
const COPY_IMAGE = `[ -z "$3" ] || rm -f -- "$3"; mkdir -p -- "$(dirname -- "$2")" && { cmp -s -- "$1" "$2" || cp -- "$1" "$2"; }`;

export const viewerMethods = {
  // What this tab shows: the registry, then what it was opened with, after a restart.
  viewerEntry() {
    return viewerEntries()[this.viewerId] ?? null;
  },

  // Runs as the tab opens, which is when the focused tab is its own.
  claimTab() {
    const entry = this.viewerEntry();
    const where = this.tabSpaces();
    const holds = (other) => Boolean(other.tab) && !this.wrongTab(other, where);
    // A tab recorded from another space isn't this one, so it keeps looking for its own.
    if (entry && holds(entry)) return;
    const space = entry?.space ?? this.viewerSpace;
    const tab = focused()?.tab;
    if (!tab || !panes().some((p) => p.tab === tab && p.mod === "herdr-plus-files")) return;
    // Focus can sit in another space while this tab opens; that space's tab isn't this one.
    if ((where.get(tab) ?? space) !== space) return;
    const rest = Object.entries(viewerEntries()).filter(([id]) => id !== this.viewerId).map(([, other]) => other);
    // A tab reopened behind another one must not take that one's place.
    if (rest.some((other) => holds(other) && other.tab === tab)) return;
    if (entry?.others?.includes(tab)) return;
    // Nor may it take the tab of a viewer here asked for after it, which hasn't claimed one yet.
    const unclaimed = (other) => (other.tab ? !holds(other) : this.viewerIsLive(other));
    const newer = (other) => other.space === space && (other.at ?? 0) > (entry?.at ?? 0) && unclaimed(other);
    if (rest.some((other) => newer(other) && other.others && !other.others.includes(tab))) return;
    // A click skips a viewer while its tab is wrong, so the space may have a new shared tab
    // by now; then this one becomes a tab you keep, leaving one shared tab per space.
    const sharedHere = rest.some(
      (other) => other.space === space && other.preview && this.viewerIsLive(other) && !this.wrongTab(other, where),
    );
    this.setViewer(this.viewerId, {
      tab,
      space,
      file: entry?.file ?? this.viewerFile,
      preview: (entry?.preview ?? false) && !sharedHere,
    });
  },

  syncViewer(cx) {
    if (!this.overlay) this.claimTab();
    const file = this.viewerEntry()?.file ?? this.viewerFile;
    if (!file) return;
    if (file.path !== this.file?.path) {
      this.previewScrollState = {};
      this.searchOpen = false;
      this.searchInput.set_value("");
      this.searchMatches = [];
      this.searchIndex = -1;
      this.file = file;
      this.text = undefined;
      this.savedText = undefined;
      this.truncated = false;
      this.problem = null;
      this.code?.release();
      this.code = null;
      this.editing = false;
      this.editCode?.release();
      this.editCode = null;
      this.dirty = false;
      this.saving = false;
      this.saveError = null;
      this.externalChange = false;
      this.editorFocused = false;
      this.hunks = [];
      this.openHunks = new Set();
      this.readFile(cx);
      this.readHunks(cx);
      cx.notify();
    }
    this.publishHead();
  },

  // Asked on every check, not just when the text changes: a commit clears marks without
  // touching the file.
  readHunks(cx) {
    const file = this.file;
    if (!file || !this.gutterOn || this.diffing || isImage(file.path)) return;
    this.diffing = true;
    cx.spawn(async (cx) => {
      const git = (args) =>
        exec("git", ["--no-optional-locks", ...args], { cwd: file.root, on: file.on }).catch(() => null);
      let marks = [];
      const status = await git(["status", "--porcelain=v1", "--", file.path]);
      if (status?.code === 0 && status.stdout.startsWith("??")) {
        marks = [{ line: 0, count: Infinity, kind: "added", oldStart: 0, old: [] }];
      } else if (status?.code === 0 && status.stdout.trim()) {
        const diff = await git(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U0", "HEAD", "--", file.path]);
        if (diff?.code === 0) marks = parseHunks(diff.stdout);
      }
      this.diffing = false;
      if (this.file?.path !== file.path) return;
      if (JSON.stringify(marks) !== JSON.stringify(this.hunks)) {
        this.hunks = marks;
        cx.notify();
      }
    });
  },

  // Only a real change touches the view, so the place you're reading stays put.
  readFile(cx) {
    const file = this.file;
    if (file && isImage(file.path)) return this.readImage(cx);
    if (!file || this.reading) return;
    this.reading = true;
    cx.spawn(async (cx) => {
      let shown;
      try {
        shown = viewable(await readTextFile(file.path, { on: file.on }));
      } catch {
        shown = { problem: "This file can't be shown: it's too large, or can't be read." };
      }
      this.reading = false;
      if (this.file?.path !== file.path) return;
      if (this.editing) {
        if (shown.problem || shown.truncated) {
          this.externalChange = true;
        } else if (shown.text !== this.savedText) {
          if (!this.dirty && this.editCode) {
            this.savedText = shown.text;
            this.text = shown.text;
            this.editCode.set_value(shown.text);
            this.externalChange = false;
          } else {
            this.externalChange = true;
          }
        }
        cx.notify();
        return;
      }
      this.truncated = Boolean(shown.truncated);
      if (shown.problem) {
        this.problem = shown.problem;
        this.text = undefined;
        this.savedText = undefined;
        this.code?.release();
        this.code = null;
      } else if (shown.text !== this.text) {
        this.problem = null;
        this.text = shown.text;
        this.savedText = shown.text;
        this.externalChange = false;
        if (!this.gutterOn) {
          if (this.code) this.code.set_value(this.displayText());
          else this.code = this.newCode(file, this.displayText());
        }
        if (this.searchOpen && this.searchInput.value()) this.updateFileSearch(cx, false, true);
      }
      this.readMarkdownImages(cx);
      // Format and split the new text here, so the redraw that follows only draws it.
      if (this.text !== undefined && !this.editing) this.fileLines();
      cx.notify();
    });
  },

  newCode(file, value, readonly = true) {
    const t = theme();
    return EditorState.new({
      language: languageOf(file.path),
      readonly,
      value,
      soft_wrap: this.wrapOn(),
      font_family: codeFont(),
      font_size: codeSize(),
      syntax: {
        keyword: t.ansi5,
        string: t.ansi2,
        comment: t.dim,
        function: t.ansi4,
        type: t.ansi3,
        number: t.ansi1,
        constant: t.ansi6,
        boolean: t.ansi6,
        operator: t.ansi6,
        "string.escape": t.ansi6,
      },
    });
  },

  // Wrap and Format are chosen per tab and kept in the registry, else the settings. An
  // overlay has no registry entry of its own, so it keeps them here.
  viewOption(key, fallback) {
    const chosen = this.overlay ? this.viewOptions?.[key] : this.viewerEntry()?.[key];
    return chosen ?? fallback ?? false;
  },

  setViewOption(key, value, cx) {
    if (this.overlay) this.viewOptions = { ...this.viewOptions, [key]: value };
    else this.setViewer(this.viewerId, { [key]: value });
    if (key === "wrap") {
      this.code?.set_soft_wrap(value);
      this.editCode?.set_soft_wrap(value);
    } else if (this.code && this.text !== undefined) this.code.set_value(this.displayText());
    if (key === "format" && this.searchOpen && this.searchInput.value()) this.updateFileSearch(cx);
    else if (this.searchOpen && this.searchMatches.length) this.revealFileMatch();
    cx.notify();
  },

  wrapOn() {
    return this.viewOption("wrap", this.wrapDefault);
  },

  formatWanted() {
    return Boolean(this.file && isFormattable(this.file.path) && this.viewOption("format", this.formatDefault));
  },

  // Formatted once per version of the file, like its lines.
  formatResult() {
    if (!this.formatOut || this.formatFrom !== this.text || this.formatPath !== this.file.path) {
      this.formatFrom = this.text;
      this.formatPath = this.file.path;
      this.formatOut = this.truncated ? { problem: "Can't format: file is too large to show whole." } : formatText(this.file.path, this.text ?? "");
    }
    return this.formatOut;
  },

  // What the file view shows: the file, or its pretty-printed form while Format is on. The
  // editor always works on the file itself.
  displayText() {
    if (this.text === undefined || this.editing || !this.formatWanted()) return this.text;
    return this.formatResult().text ?? this.text;
  },

  // Git's changes are line numbers in the file on disk, so they mean nothing on its formatted form.
  activeHunks() {
    return this.formatApplied() ? NO_HUNKS : (this.hunks ?? NO_HUNKS);
  },

  formatApplied() {
    return this.text !== undefined && !this.editing && this.formatWanted() && this.formatResult().text !== undefined;
  },

  // Characters that fit on a screen row next to the number column, for the file's font.
  wrapColumns() {
    if (!this.linesWidth) return WRAP_FALLBACK_COLUMNS;
    const free = this.linesWidth - 3 - codeSize() * 3.5 - 14;
    return Math.max(20, Math.floor(free / (codeSize() * CHAR_WIDTH)));
  },

  canEdit() {
    return Boolean(
      this.file &&
      !this.file.on &&
      !isImage(this.file.path) &&
      !this.problem &&
      !this.truncated &&
      this.text !== undefined,
    );
  },

  isFocusedViewer() {
    if (this.editorFocused) return true;
    const f = focused();
    const tab = this.viewerEntry()?.tab;
    if (!tab || f?.tab !== tab) return false;
    const myPane = panes().find((p) => p.mod === "herdr-plus-files" && p.tab === tab)?.pane;
    return !f.pane || !myPane || f.pane === myPane;
  },

  canSearch() {
    return Boolean(this.file && !isImage(this.file.path) && !this.problem && this.text !== undefined);
  },

  openFileSearch(cx) {
    if (!this.canSearch()) return;
    this.searchOpen = true;
    this.searchInput.focus();
    const query = this.searchInput.value();
    this.searchInput.set_selected_range({ start: 0, end: query.length });
    cx.notify();
  },

  closeFileSearch(cx) {
    this.searchOpen = false;
    this.searchInput.set_value("");
    this.searchMatches = [];
    this.searchIndex = -1;
    if (this.editing) this.editCode?.focus();
    else this.viewerFocus.focus();
    cx.notify();
  },

  // `keep`: the text changed under a search that's already settled (the file was rewritten, or
  // editing began), so stay on the match you're looking at instead of going back to the first.
  updateFileSearch(cx, navigate = true, keep = false) {
    const text = this.editing && this.editCode ? this.editCode.value() : (this.displayText() ?? "");
    this.searchMatches = findFileMatches(text, this.searchInput.value());
    const count = this.searchMatches.length;
    this.searchIndex = !count ? -1 : keep && this.searchIndex >= 0 ? Math.min(this.searchIndex, count - 1) : 0;
    if (navigate) this.revealFileMatch();
    cx.notify();
  },

  stepFileSearch(step, cx) {
    this.searchIndex = moveFileMatch(this.searchIndex, step, this.searchMatches.length);
    this.revealFileMatch();
    cx.notify();
  },

  revealFileMatch() {
    const match = this.searchMatches[this.searchIndex];
    if (!match) return;
    if (this.editing && this.editCode) {
      this.editCode.set_selected_range({ start: match.start, end: match.end });
      return;
    }
    const cols = this.wrapOn() ? this.wrapColumns() : 0;
    const rows = this.screenRows(this.fileLines(), cols);
    const seg = cols ? Math.floor(match.displayColumn / cols) : 0;
    const row = rows.findIndex(
      (item) => item.type === "line" && item.number === match.line + 1 && (!cols || item.seg === seg),
    );
    if (row >= 0) this.searchScroll.scroll_to_item(row, "center");
    if (!cols) this.hScroll.scroll_to_item(1);
  },

  startEdit(cx) {
    if (!this.canEdit() || this.editing) return;
    if (this.viewerEntry()?.preview) this.setViewer(this.viewerId, { preview: false });
    this.savedText = this.text;
    this.editCode?.release();
    this.editCode = this.newCode(this.file, this.text, false);
    this.editCode.on("change", (_e, cx) => {
      if (!this.editCode) return;
      if (this.searchOpen && this.searchInput.value()) this.updateFileSearch(cx, false);
      const nextDirty = this.editCode.value() !== this.savedText;
      if (nextDirty !== this.dirty || this.saveError) {
        this.dirty = nextDirty;
        this.saveError = null;
        cx.notify();
      }
    });
    this.editCode.on("focus", (_e, cx) => {
      this.editorFocused = true;
      cx.notify();
    });
    this.editCode.on("blur", (_e, cx) => {
      this.editorFocused = false;
      cx.notify();
    });
    this.editing = true;
    this.dirty = false;
    this.saveError = null;
    this.externalChange = false;
    if (this.searchOpen && this.searchInput.value()) this.updateFileSearch(cx);
    this.editCode.focus();
    cx.notify();
  },

  stopEdit(cx) {
    if (!this.editing) return;
    const hadExternal = this.externalChange;
    this.editing = false;
    this.dirty = false;
    this.saving = false;
    this.saveError = null;
    this.externalChange = false;
    this.editorFocused = false;
    this.editCode?.release();
    this.editCode = null;
    if (this.code && this.text !== undefined) this.code.set_value(this.displayText());
    if (this.searchOpen && this.searchInput.value()) this.updateFileSearch(cx);
    if (hadExternal) this.readFile(cx);
    this.readHunks(cx);
    cx.notify();
  },

  saveFile(cx) {
    if (!this.editing || !this.editCode || this.saving) return;
    const nextText = this.editCode.value();
    if (nextText === this.savedText) return;
    const file = this.file;
    const expected = this.savedText ?? null;
    this.saving = true;
    this.saveError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(file.path, nextText, expected);
        if (this.file?.path !== file.path) return;
        this.savedText = nextText;
        this.text = nextText;
        if (this.code) this.code.set_value(this.displayText());
        this.dirty = this.editCode ? this.editCode.value() !== nextText : false;
        this.externalChange = false;
        this.readHunks(cx);
      } catch (e) {
        if (this.file?.path !== file.path) return;
        this.saveError = `Could not save: ${e?.message || String(e)}.`;
      } finally {
        this.saving = false;
        cx.notify();
      }
    });
  },

  reloadFromDisk(cx) {
    if (!this.editing || !this.file) return;
    const file = this.file;
    this.saveError = null;
    cx.spawn(async (cx) => {
      try {
        const shown = viewable(await readTextFile(file.path, { on: file.on }));
        if (this.file?.path !== file.path) return;
        if (shown.problem || shown.truncated) {
          this.stopEdit(cx);
          this.readFile(cx);
          return;
        }
        this.text = shown.text;
        this.savedText = shown.text;
        this.editCode?.set_value(shown.text);
        this.dirty = false;
        this.externalChange = false;
        this.readHunks(cx);
      } catch (e) {
        this.saveError = `Could not reload: ${e?.message || String(e)}.`;
      }
      cx.notify();
    });
  },

  // What the pane's header row says, the same row a diff uses: file, folder, and whether
  // this is the shared tab.
  viewerHead() {
    const file = this.file;
    if (!file) return null;
    const name = baseName(file.path);
    const folder = file.path.slice(file.root.length + 1, -name.length - 1);
    const picture = fileIcon(this.fileIcons, file.path, { light: isLight(theme().background) });
    return {
      title: this.editing && this.dirty ? `• ${name}` : name,
      detail: [
        folder,
        this.editing ? "Editing" : this.viewerEntry()?.preview ? "Preview" : null,
        this.formatApplied() ? "Formatted" : null,
        this.text !== undefined && !this.editing && this.formatWanted() && !this.formatApplied()
          ? this.formatResult().problem
          : null,
      ]
        .filter(Boolean)
        .join(" · "),
      // color: a full-colour picture, which Better Changes' pane header draws untinted.
      ...(picture ? { icon: picture, color: true } : { icon: "mods/herdr-plus-files/icons/file.svg" }),
    };
  },

  publishHead() {
    // Never onto a tab in another space: that one has its own viewer.
    const entry = this.viewerEntry();
    const tab = entry && !this.wrongTab(entry) ? entry.tab : null;
    const pane = tab && panes().find((p) => p.mod === "herdr-plus-files" && p.tab === tab)?.pane;
    const head = this.viewerHead();
    if (!pane || !head) return;
    const heads = shared("pane-heads") ?? {};
    if (JSON.stringify(heads[pane]) !== JSON.stringify(head))
      setShared("pane-heads", { ...heads, [pane]: head });
  },

  // Better Changes' pane header shows a published title. With any other header, the file
  // draws its own row, so there's always exactly one.
  headerShowsTitle() {
    const find = (node) =>
      node?.content?.pane?.header?.content?.mod ?? (node?.children ?? []).map(find).find(Boolean);
    return find(layout()) === "better-changes";
  },

  // The file as rows, the way Better Changes draws a diff. Herdr's editor can't mark a line,
  // and marks laid over it slid as it scrolled, but here a line's colour is part of its row.
  linesView() {
    const lines = this.fileLines();
    const runs = this.lineRuns(lines);
    const cols = this.wrapOn() ? this.wrapColumns() : 0;
    const rows = this.screenRows(lines, cols);
    const height = rowHeight();
    const sized = this.rowsMemo.removed
      ? rows.map((row) => (row.type === "removed" ? REMOVED_ROW : height))
      : height;
    const listId = `viewer-lines-${this.viewerId}-${this.file.path}`;
    const list = v_virtual_list(
      listId,
      rows.length,
      sized,
      (i) => rows[i].key,
      (range) => rows.slice(range.start, range.end).map((row) => this.fileRow(row, runs, cols)),
    )
      .track_scroll(this.searchScroll)
      // A handler per list, not per row: Herdr's virtual lists allow no handlers in a row.
      .on_item_click((key, cx) => this.toggleChange(rows.find((row) => row.key === key), cx))
      .size_full();
    if (!cols && this.widestOf !== lines) {
      this.widestOf = lines;
      this.widest = lines.reduce((most, line) => Math.max(most, line.length), 0);
    }
    const widest = cols ? 0 : this.widest;
    return div()
      .id("viewer-lines")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .relative()
      .font_family(codeFont())
      .text_size(codeSize())
      .on_size_change((size, cx) => {
        const width = size.width / (settings()?.zoom || 1);
        if (Math.abs(width - (this.linesWidth ?? 0)) < 1) return;
        this.linesWidth = width;
        if (this.wrapOn()) cx.notify();
      })
      .child(
        cols
          ? div().id("viewer-wrap").size_full().child(list)
          : div()
              .id("viewer-x")
              .size_full()
              .overflow_x_scrollbar()
              .track_scroll(this.hScroll)
              .child(
                div()
                  .w_full()
                  .min_w(Math.max(300, (widest * CHAR_WIDTH + LINE_COLUMNS) * codeSize()))
                  .h_full()
                  .child(list),
              )
              // Where the current match is, so a match far along a long line can be scrolled to.
              .child(this.matchMarker()),
      )
      .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0());
  },

  // Every row of the file, built once per version: a render must stay short, and a file
  // Herdr rewrites often is rebuilt on every change but not on every redraw.
  screenRows(lines, cols) {
    const hunks = this.activeHunks();
    const memo = this.rowsMemo;
    if (memo && memo.lines === lines && memo.hunks === hunks && memo.open === this.openHunks && memo.cols === cols)
      return memo.rows;
    const rows = this.visualRows(buildRows(lines, hunks, this.openHunks), cols);
    this.rowsMemo = { lines, hunks, open: this.openHunks, cols, rows, removed: rows.some((row) => row.type === "removed") };
    return rows;
  },

  // A one-pixel-high strip over the current match, the second child of the sideways scroll
  // area: scroll_to_item on it brings the match into view horizontally.
  matchMarker() {
    const match = this.searchOpen ? this.searchMatches[this.searchIndex] : null;
    const width = codeSize() * CHAR_WIDTH;
    return div()
      .absolute()
      .top(0)
      .left(match ? 3 + codeSize() * 3.5 + match.displayColumn * width : 0)
      .w(match ? match.displayLength * width + 40 : 1)
      .h(1);
  },

  // With wrapping, a line becomes one list row per screen row, so every row keeps the one
  // height and the list never needs a size for each. Each remembers its line (`source`).
  visualRows(rows, cols) {
    if (!cols) return rows;
    const out = [];
    for (const row of rows) {
      if (row.type === "removed") {
        out.push(row);
        continue;
      }
      const count = wrapCount(row.text.length, cols);
      if (count === 1) {
        out.push(row);
        continue;
      }
      for (let seg = 0; seg < count; seg++) out.push({ ...row, key: `${row.key}~${seg}`, source: row, seg });
    }
    return out;
  },

  // A line's screen rows, cut once: a long line's rows are drawn one by one as it scrolls.
  wrappedLine(row, cols, lineRuns, match, build) {
    const memo = this.wrapMemo;
    const same =
      memo &&
      memo.lines === this.lines &&
      memo.runs === lineRuns &&
      memo.hunks === this.hunks &&
      memo.cols === cols &&
      memo.path === this.file.path;
    if (!same || memo.cut.size > 200)
      this.wrapMemo = { lines: this.lines, runs: lineRuns, hunks: this.hunks, cols, path: this.file.path, cut: new Map() };
    const cut = this.wrapMemo.cut;
    const kept = cut.get(row.key);
    if (kept && kept.match === match) return kept.parts;
    const parts = build();
    cut.set(row.key, { match, parts });
    return parts;
  },

  // Only a change that replaced something has anything to open.
  toggleChange(row, cx) {
    if (!row?.hunk?.old.length) return;
    const key = hunkKey(row.hunk);
    const open = new Set(this.openHunks);
    if (!open.delete(key)) open.add(key);
    this.openHunks = open;
    cx.notify();
  },

  // Split once per version of the file: rows are drawn on every scroll.
  fileLines() {
    const text = this.displayText();
    if (this.linesOf !== text) {
      this.lines = fileLinesOf(text ?? "");
      this.linesOf = text;
    }
    return this.lines;
  },

  // Coloured once per version too, top to bottom, so a comment or string opened on one
  // line is still one on the next. A huge file, or one the lexer fails on, gets no runs
  // here: its rows are coloured one at a time as they're drawn (`rowRuns`). The runs are
  // kept only once they're complete, so a row never shows another file's text.
  lineRuns(lines) {
    // Keyed on the path too: two files with the same text share `lines`, not a language.
    if (this.runsFor !== lines || this.runsPath !== this.file.path) {
      let runs = null;
      if (lines.length <= WHOLE_FILE_LINES) {
        try {
          runs = highlightLines(lines, lexerLanguage(this.file.path));
        } catch {}
      }
      this.runs = runs;
      this.runsFor = lines;
      this.runsPath = this.file.path;
    }
    return this.runs;
  },

  // One row's runs: from the whole-file pass when there is one, else that line on its own.
  rowRuns(row, lineRuns) {
    const runs = lineRuns?.[row.number - 1];
    if (runs) return runs;
    try {
      return tokenizeLine(row.text, lexerLanguage(this.file.path)).runs;
    } catch {
      return [{ text: row.text, kind: null }];
    }
  },

  fileRow(row, lineRuns, cols = 0) {
    const t = theme();
    if (row.type === "removed")
      return h_flex()
        .id(`viewer-${row.key}`)
        .h(REMOVED_ROW)
        .w_full()
        .items_center()
        .cursor_pointer()
        .child(div().h(2).w_full().bg(t.ansi1));
    const old = row.type === "old";
    const open = row.hunk && this.openHunks.has(hunkKey(row.hunk));
    // A line whose old version is showing reads as what replaced it.
    const color = old
      ? t.ansi1
      : row.hunk
        ? { added: t.ansi2, changed: open ? t.ansi2 : t.ansi3 }[row.hunk.kind]
        : null;
    const SYNTAX = syntaxColors(t);
    const line = row.source ?? row;
    const current = line.type === "line" && this.searchOpen ? this.searchMatches[this.searchIndex] : null;
    const match = current && current.line === line.number - 1 ? current : null;
    const highlight = () => {
      const runs = old ? [{ text: line.text, kind: "old" }] : this.rowRuns(line, lineRuns);
      let offset = 0;
      return runs.flatMap((run) => {
        const start = offset;
        offset += run.text.length;
        if (!match || match.line !== line.number - 1) return [run];
        const from = Math.max(0, match.displayColumn - start);
        const to = Math.min(run.text.length, match.displayColumn + match.displayLength - start);
        if (from >= to) return [run];
        return [
          { ...run, text: run.text.slice(0, from) },
          { ...run, text: run.text.slice(from, to), match: true },
          { ...run, text: run.text.slice(to) },
        ].filter((part) => part.text);
      });
    };
    const shown = cols ? (this.wrappedLine(line, cols, lineRuns, match, () => wrapRuns(highlight(), cols))[row.seg ?? 0] ?? []) : highlight();
    const first = !row.seg;
    return h_flex()
      .id(`viewer-${row.key}`)
      .h(rowHeight())
      .w_full()
      .items_center()
      .when(Boolean(color), (el) => el.bg(`${color?.slice(0, 7)}26`))
      .when(Boolean(row.hunk?.old.length), (el) => el.cursor_pointer())
      .child(
        div()
          .id(color && !old && first ? `viewer-mark-${row.number - 1}` : `viewer-bar-${row.key}`)
          .w(3)
          .h_full()
          .flex_none()
          .when(Boolean(color), (el) => el.bg(color)),
      )
      .child(
        div()
          .w(codeSize() * 3.5)
          .pr(codeSize())
          .flex_none()
          .text_right()
          .text_color(t.dim)
          .child(first ? String(row.number) : ""),
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .whitespace_nowrap()
          .children(
            shown.map((run) =>
              div()
                .flex_none()
                .whitespace_nowrap()
                .text_color(run.kind === "old" ? t.ansi1 : (SYNTAX[run.kind] ?? t.foreground))
                .when(Boolean(run.match), (el) => el.bg(t.selection))
                .child(run.text || " "),
            ),
          ),
      );
  },

  // Herdr only loads images from under its own folder, so the file is shown through a copy
  // in this mod's cache. Saving over the copy updates what's on screen, which is how a
  // changed image refreshes. Each file a tab shows gets its own name, for the same reason.
  readImage(cx) {
    const file = this.file;
    if (file.on || this.reading) return;
    if (this.imageFor !== file.path) {
      this.imageFor = file.path;
      this.imageSerial = (this.imageSerial ?? 0) + 1;
      this.imageOld = this.imageCopy;
      const ext = file.path.split(".").pop().toLowerCase();
      this.imageCopy = `mods/herdr-plus-files/cache/${this.viewerId}-${this.imageSerial}.${ext}`;
      this.imageShown = null;
    }
    const copy = this.imageCopy;
    const old = this.imageOld ? `${appHome()}/${this.imageOld}` : "";
    this.imageOld = null;
    this.reading = true;
    cx.spawn(async (cx) => {
      const result = await exec(
        "sh",
        ["-c", COPY_IMAGE, "copy-image", file.path, `${appHome()}/${copy}`, old],
        {},
      ).catch(() => null);
      this.reading = false;
      if (this.file?.path !== file.path) return;
      const problem = result?.code === 0 ? null : "This file is no longer available.";
      const shown = problem ? null : copy;
      if (problem !== this.problem || shown !== this.imageShown) {
        this.problem = problem;
        this.imageShown = shown;
        cx.notify();
      }
    });
  },

  // Another machine's file isn't on this one to load.
  imageView() {
    if (this.file.on) return Message("Images on another machine can't be shown here.");
    if (this.problem) return Message(this.problem);
    if (!this.imageShown) return Message("Loading…");
    return h_flex()
      .id("viewer-image")
      .flex_1()
      .min_h(0)
      .min_w(0)
      .p(16)
      .child(image(this.imageShown).flex_1().min_w(0).h_full());
  },

  // Preview or Code, chosen per tab and kept in the registry, else the setting.
  markdownView() {
    return this.viewerEntry()?.markdown ?? this.markdownDefault ?? "preview";
  },

  showsPreview() {
    return Boolean(this.file && isMarkdown(this.file.path)) && this.markdownView() === "preview" &&
      !(this.searchOpen && this.searchInput.value());
  },

  // Split once per version of the file, like the code view's lines.
  previewBlocks() {
    const key = `${this.file.path}\0${this.text}`;
    if (this.blocksOf !== key) {
      this.blocksOf = key;
      this.blocks = markdownBlocks(this.text ?? "", parentOf(this.file.path));
    }
    return this.blocks;
  },

  // A Markdown file's pictures, copied into the cache the way the image viewer does, each
  // under its own name for as long as the tab is open. Checked whenever the file is.
  readMarkdownImages(cx) {
    const file = this.file;
    if (!file || file.on || !isMarkdown(file.path) || this.text === undefined) return;
    this.markdownCopies ??= new Map();
    this.markdownShown ??= new Map();
    this.markdownCopying ??= new Set();
    for (const { path } of this.previewBlocks().filter((block) => block.type === "image")) {
      if (this.markdownCopying.has(path)) continue;
      if (!this.markdownCopies.has(path))
        this.markdownCopies.set(path, `mods/herdr-plus-files/cache/${this.viewerId}-m${this.markdownCopies.size + 1}.${path.split(".").pop().toLowerCase()}`);
      const copy = this.markdownCopies.get(path);
      this.markdownCopying.add(path);
      cx.spawn(async (cx) => {
        const result = await exec("sh", ["-c", COPY_IMAGE, "copy-image", path, `${appHome()}/${copy}`, ""], {}).catch(() => null);
        this.markdownCopying.delete(path);
        const shown = result?.code === 0;
        if (this.markdownShown.get(path) !== shown) {
          this.markdownShown.set(path, shown);
          cx.notify();
        }
      });
    }
  },

  // A web link opens in the browser, and a link to a file here opens it like a click in
  // the tree. Anchors and other schemes do nothing.
  followLink(url, cx) {
    if (/^https?:\/\//i.test(url)) return cx.open_url(url);
    const file = this.file;
    const path = resolvePath(parentOf(file.path), url);
    if (!path || path === file.path) return;
    const root = path.startsWith(`${file.root}/`) ? file.root : parentOf(path);
    this.openFile({ path, root, on: file.on ?? null }, cx);
  },

  previewImage(block) {
    const name = block.alt || baseName(block.path);
    if (this.file.on) return Message(`${name}: images on another machine can't be shown here.`);
    const shown = this.markdownShown?.get(block.path);
    if (shown === false) return Message(`${name} isn't available.`);
    if (!shown) return Message("Loading…");
    return image(this.markdownCopies.get(block.path)).max_w_full().flex_none();
  },

  previewView() {
    return v_flex()
      .id("viewer-preview")
      .track_scroll(this.previewScroll)
      .relative()
      .flex_1()
      .min_h(0)
      .min_w(0)
      .overflow_y_scrollbar()
      .px(24)
      .py(16)
      .gap(12)
      // A one-pixel marker lets scroll_to_item restore an otherwise read-only offset.
      .child(div().absolute().top(this.previewScrollState?.markerY ?? 0).left(0).w(1).h(1))
      .children(
        this.previewBlocks().map((block, i) =>
          block.type === "image"
            ? this.previewImage(block)
            : Markdown(`viewer-md-${this.viewerId}-${i}`, block.text).on_link_click((url, cx) => this.followLink(url, cx)),
        ),
      );
  },

  fileSearchControl() {
    if (!this.canSearch()) return div();
    if (!this.searchOpen)
      return TextButton({ id: "viewer-find", label: "Find", onClick: (cx) => this.openFileSearch(cx) });
    const t = theme();
    const count = this.searchMatches.length;
    const query = this.searchInput.value();
    const status = !query ? "" : count ? `${this.searchIndex + 1}/${count}` : "No matches";
    return h_flex()
      .id("viewer-find-controls")
      .gap(3)
      .items_center()
      .track_focus(this.searchFocus)
      .on_key_down((event, cx) => {
        if (event.key === "escape") {
          cx.stop_propagation();
          this.closeFileSearch(cx);
        }
      })
      .child(stroke(Input.new(this.searchInput).id("viewer-find-input").w(145).h(22).px(6).rounded(RADIUS.sm), t)
        .bg(t.input).text_size(TEXT.caption).text_color(t.foreground)
        .accessibility_label("Find in file"))
      .child(div().text_size(TEXT.caption).text_color(t.dim).child(status))
      .child(TextButton({ id: "viewer-find-prev", label: "↑", disabled: !count, onClick: (cx) => this.stepFileSearch(-1, cx) }))
      .child(TextButton({ id: "viewer-find-next", label: "↓", disabled: !count, onClick: (cx) => this.stepFileSearch(1, cx) }))
      .child(TextButton({ id: "viewer-find-close", label: "×", onClick: (cx) => this.closeFileSearch(cx) }));
  },

  explainDiagramControl() {
    const file = this.file;
    if (!file?.path || file.on || isImage(file.path)) return null;
    const dirty = Boolean(this.editing && this.dirty);
    return TextButton({
      id: "viewer-explain-diagram",
      label: dirty ? "Explain with Diagram (save first)" : "Explain with Diagram",
      disabled: dirty,
      onClick: () => {
        if (this.editing && this.dirty) return;
        const space = this.viewerEntry()?.space ?? this.viewerSpace;
        this.explainWithDiagram({ path: file.path, on: null, dir: false }, space);
        if (this.overlay) closeOverlay(this.overlay);
      },
    });
  },

  viewerActions() {
    const file = this.file;
    const preview = this.viewerEntry()?.preview;
    const editors = file?.on ? [] : foundEditors();
    const showFinder = Boolean(file?.path && !file.on && window()?.platform === "macos");
    const markdown = Boolean(file && isMarkdown(file.path));
    const previewing = this.showsPreview();
    const explainButton = this.explainDiagramControl();
    const showView = (view) => (cx) => {
      this.setViewer(this.viewerId, { markdown: view });
      cx.notify();
    };
    const shows = this.canSearch() && !previewing;
    const wrapButton = shows
      ? TextButton({
          id: "viewer-wrap-toggle",
          label: "Wrap",
          active: this.wrapOn(),
          onClick: (cx) => this.setViewOption("wrap", !this.wrapOn(), cx),
        })
      : null;
    const formatButton =
      shows && file && isFormattable(file.path)
        ? TextButton({
            id: "viewer-format-toggle",
            label: "Format",
            active: this.formatApplied(),
            onClick: (cx) => this.setViewOption("format", !this.formatWanted(), cx),
          })
        : null;
    if (this.editing)
      return h_flex()
        .id("viewer-actions")
        .gap(6)
        .items_center()
        .child(this.fileSearchControl())
        .when(Boolean(wrapButton), (el) => el.child(wrapButton))
        .when(Boolean(explainButton), (el) => el.child(explainButton))
        .when(this.externalChange || Boolean(this.saveError), (el) =>
          el.child(
            TextButton({
              id: "viewer-reload",
              label: "Reload",
              onClick: (cx) => this.reloadFromDisk(cx),
            }),
          ),
        )
        .child(
          TextButton({
            id: "viewer-save",
            label: this.saving ? "Saving…" : "Save",
            primary: this.dirty,
            disabled: !this.dirty || this.saving,
            onClick: (cx) => this.saveFile(cx),
          }),
        )
        .child(
          TextButton({
            id: "viewer-edit-done",
            label: this.dirty ? "Discard" : "Done",
            onClick: (cx) => this.stopEdit(cx),
          }),
        );
    // Only changes that replaced something have old lines to show.
    const openable = this.gutterOn && !previewing ? this.activeHunks().filter((hunk) => hunk.old.length).map(hunkKey) : [];
    const allOpen = openable.length > 0 && openable.every((key) => this.openHunks.has(key));
    return h_flex()
      .id("viewer-actions")
      .gap(6)
      .items_center()
      .when(Boolean(explainButton), (el) => el.child(explainButton))
      .when(markdown, (el) =>
        el.child(
          h_flex()
            .id("viewer-view")
            .gap(2)
            .child(TextButton({ id: "viewer-view-preview", label: "Preview", active: previewing, onClick: showView("preview") }))
            .child(TextButton({ id: "viewer-view-code", label: "Code", active: !previewing, onClick: showView("code") })),
        ),
      )
      .when(Boolean(formatButton), (el) => el.child(formatButton))
      .when(Boolean(wrapButton), (el) => el.child(wrapButton))
      .when(openable.length > 0, (el) =>
        el.child(
          TextButton({
            id: "viewer-show-old",
            label: "Expand all",
            active: allOpen,
            onClick: (cx) => {
              this.openHunks = new Set(allOpen ? [] : openable);
              cx.notify();
            },
          }),
        ),
      )
      .when(this.canEdit(), (el) =>
        el.child(
          TextButton({
            id: "viewer-edit",
            label: "Edit",
            onClick: (cx) => this.startEdit(cx),
          }),
        ),
      )
      .child(this.fileSearchControl())
      .when(Boolean(preview), (el) =>
        el.child(
          TextButton({
            id: "viewer-keep",
            label: "Keep tab",
            onClick: (cx) => {
              this.setViewer(this.viewerId, { preview: false });
              cx.notify();
            },
          }),
        ),
      )
      .when(editors.length > 0 || showFinder, (el) =>
        el.child(
          this.chooser({
            id: "viewer-open-in",
            accessibilityLabel: "Open in an editor or show in Finder",
            width: 200,
            trigger: MenuButton({ id: "viewer-open-in-trigger", label: "Open in" }),
            choices: [
              ...editors.map((e) => ({ id: e.bundle, label: e.name })),
              ...(showFinder ? [{ id: "show-in-finder", label: "Show in Finder" }] : []),
            ],
            onChoose: (id) => {
              if (id === "show-in-finder") this.revealInFinder(file.path);
              else this.openInEditor(editors.find((e) => e.bundle === id), file.path);
            },
          }),
        ),
      );
  },

  // Both paths remain available in preview, code, edit, and image views. The tooltip
  // exposes a long path when the row is clipped; clicking copies the complete value.
  viewerPaths() {
    if (!this.file?.path) return div();
    const t = theme();
    const base = viewerPathBase(this.file, spaces().find((space) => space.id === this.viewerSpace));
    const relative = relativeToRoot(this.file.path, base.root);
    const row = (id, label, value, hint) => h_flex()
      .id(id)
      .h(22)
      .min_w(0)
      .items_center()
      .gap(8)
      .child(div().w(112).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
        .when(Boolean(value), (el) => el.cursor_pointer().tooltip(`${hint}\n${value}\nClick to copy`)
          .accessibility_label(`${label}: ${value}. Click to copy`)
          .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(value); }))
        .child(value ?? "Unavailable"));
    return v_flex()
      .id("viewer-paths")
      .flex_none()
      .min_w(0)
      .px(10)
      .py(3)
      .border_b(1)
      .border_color(strokeColor(t))
      .text_size(TEXT.caption)
      .child(row("viewer-absolute-path", "Absolute path", this.file.path, "Absolute path"))
      .child(row("viewer-relative-path", base.label, relative, `Root: ${base.root ?? "unknown"}`));
  },

  viewerView() {
    const t = theme();
    const head = this.viewerHead();
    const inHeader = !this.overlay && this.headerShowsTitle();
    const root = v_flex()
      .id("better-files-viewer")
      .track_focus(this.viewerFocus)
      .on_key_down((event, cx) => {
        if (event.keystroke === "cmd-f" && this.canSearch()) {
          cx.stop_propagation();
          this.openFileSearch(cx);
        }
      })
      .relative()
      .size_full()
      .min_w(0)
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body);
    if (!inHeader && head)
      root.child(
        h_flex()
          .id("viewer-bar")
          .h(30)
          .flex_none()
          .px(10)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(strokeColor(t))
          .text_size(TEXT.small)
          .child(
            FileIcon({ icons: this.fileIcons, path: this.file.path, color: t.dim, t }),
          )
          .child(div().flex_none().truncate().max_w(260).font_medium().child(head.title))
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(head.detail))
          .child(this.viewerActions())
          .when(Boolean(this.overlay), (el) => el.child(TextButton({
            id: "viewer-close", label: "Close", onClick: () => closeOverlay(this.overlay),
          }))),
      );
    if (this.file) root.child(this.viewerPaths());
    if (this.editing && this.saveError) root.child(Message(this.saveError, true));
    else if (this.editing && this.externalChange)
      root.child(Message("This file changed on disk while you were editing. Save will fail unless you Reload first."));
    if (this.file && isImage(this.file.path)) root.child(this.imageView());
    else if (this.editing && this.editCode)
      root.child(
        v_flex()
          .id("viewer-editor-wrap")
          .flex_1()
          .min_h(0)
          .track_focus(this.editFocus)
          .on_key_down((event, cx) => {
            if (event.keystroke === "cmd-s" || event.keystroke === "ctrl-s") {
              cx.stop_propagation();
              this.saveFile(cx);
            } else if (event.keystroke === "escape" && !this.dirty) {
              cx.stop_propagation();
              this.stopEdit(cx);
            }
          })
          .child(Editor.new(this.editCode).flex_1().min_h(0)),
      );
    else if (this.problem) root.child(Message(this.problem));
    else if (this.text === undefined) root.child(Message(head ? "Loading…" : "This tab has no file."));
    else if (this.showsPreview()) root.child(this.previewView());
    else if (this.gutterOn || (this.searchOpen && this.searchInput.value())) root.child(this.linesView());
    else root.child(v_flex().flex_1().min_h(0).child(Editor.new(this.code).flex_1().min_h(0)));
    // There's no row of its own to sit in, so the actions float over the file's corner.
    // On the file's own colour, nearly opaque, so the text under it fades out without a box.
    if (inHeader)
      root.child(
        div()
          .absolute()
          .top(56)
          .right(18)
          .p(3)
          .rounded(RADIUS.md)
          .bg(`${t.background.slice(0, 7)}E6`)
          .child(this.viewerActions()),
      );
    return root;
  },
};
