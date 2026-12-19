// Derived from munza/herdr-mods (better-files), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// What the folder, Git and editors say, as plain data. No drawing and no side effects.
export const PER_FOLDER = 500;
export const TOTAL_ROWS = 5000;
export const MAX_CHARS = 1000000;

// Editors found by app ID: a Nix or per-user install isn't in /Applications.
// More can be added under `settings.editors` in mod.json.
export const EDITORS = [
  { name: "Zed", bundle: "dev.zed.Zed" },
  { name: "VS Code", bundle: "com.microsoft.VSCode" },
  { name: "Cursor", bundle: "com.todesktop.230313mzl4w4u92" },
  { name: "Windsurf", bundle: "com.exafunction.windsurf" },
  { name: "Sublime Text", bundle: "com.sublimetext.4" },
  { name: "Nova", bundle: "com.panic.Nova" },
];

const LANGUAGES = {
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  toml: "yaml",
  jsonc: "json",
  svelte: "html",
  vue: "html",
};

export const baseName = (path) => path.split("/").pop();
export const parentOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";

// Relative to the viewer's browsing root, not necessarily the Git repository root.
// An unknown or non-absolute root cannot produce an unambiguous relative path.
export function relativeToRoot(path, root) {
  if (typeof path !== "string" || typeof root !== "string" || !path.startsWith("/") || !root.startsWith("/")) return null;
  const partsOf = (value) => {
    const parts = [];
    for (const part of value.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return parts;
  };
  const file = partsOf(path);
  const base = partsOf(root);
  let common = 0;
  while (common < file.length && common < base.length && file[common] === base[common]) common++;
  return [...base.slice(common).map(() => ".."), ...file.slice(common)].join("/") || ".";
}

// Prefer the space folder when it contains the file on the same machine. Directly
// opened files often use their parent as the viewer root; keep that as a fallback.
export function viewerPathBase(file, space) {
  if (!file) return { root: null, label: "Relative to root" };
  const relative = relativeToRoot(file.path, space?.folder);
  if ((file.on ?? null) === (space?.machine ?? null) && relative !== null && relative !== ".." && !relative.startsWith("../"))
    return { root: space.folder, label: "Relative to space" };
  return { root: file.root, label: "Relative to root" };
}

const extOf = (path) => {
  const name = baseName(path);
  return name.includes(".") ? name.split(".").pop().toLowerCase() : "";
};
const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"]);
export const isImage = (path) => IMAGES.has(extOf(path));
export const isMarkdown = (path) => ["md", "markdown"].includes(extOf(path));

// A link or image source in a Markdown file as an absolute path, from the file's folder.
// Web addresses and other schemes aren't paths, so they come back null.
export function resolvePath(folder, link) {
  let rel = String(link ?? "").replace(/^file:\/\//, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(rel)) return null;
  rel = rel.replace(/[?#].*$/, "");
  try {
    rel = decodeURIComponent(rel);
  } catch {}
  if (!rel) return null;
  const parts = rel.startsWith("/") ? [""] : folder.split("/");
  for (const part of rel.split("/")) {
    if (part === "..") parts.length > 1 && parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/") || "/";
}

// Track a preview's last visible position across tab changes. On return the native
// scroll area may report zero before it lays out, so do not overwrite the saved offset.
export function samplePreviewScroll(state, active, offset, viewportHeight) {
  const returning = active && state.active === false;
  if (!returning && (active || state.active === true) && Number.isFinite(offset)) {
    state.y = Math.max(0, offset);
    if (viewportHeight > 0) state.viewportHeight = viewportHeight;
  }
  state.active = active;
  if (returning && state.y > 0 && state.viewportHeight > 0) {
    state.markerY = state.y + state.viewportHeight - 1;
    return true;
  }
  return false;
}

// A line that is only an image, not indented under a list item: `![alt](src)` or `![alt](<src> "title")`.
const IMAGE_LINE = /^!\[([^\]]*)\]\(\s*(?:<([^>]*)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

// Markdown as blocks for the preview: Herdr's TextView draws the text, and an image on a
// line of its own, from this computer, becomes an image block so it can be shown through
// the cache like the image viewer. Code fences are kept whole, so an image in one stays text.
// shortcut: an image inside a paragraph, list or table, or from the web, is left to TextView;
// split those out too if they need to show.
export function markdownBlocks(text, folder) {
  const blocks = [];
  let lines = [];
  let fence = null;
  const flush = () => {
    if (lines.some((line) => line.trim())) blocks.push({ type: "text", text: lines.join("\n") });
    lines = [];
  };
  for (const line of String(text ?? "").split("\n")) {
    const opens = FENCE.exec(line);
    if (fence) {
      if (opens && opens[1][0] === fence[0] && opens[1].length >= fence.length && !line.slice(opens[0].length).trim()) fence = null;
    } else if (opens) fence = opens[1];
    else {
      const image = IMAGE_LINE.exec(line);
      const path = image && resolvePath(folder, image[2] ?? image[3]);
      if (path && isImage(path)) {
        flush();
        blocks.push({ type: "image", alt: image[1], path });
        continue;
      }
    }
    lines.push(line);
  }
  flush();
  return blocks;
}

export function languageOf(path) {
  const name = baseName(path);
  const ext = name.includes(".") ? name.split(".").pop() : "txt";
  return LANGUAGES[ext] ?? ext;
}

// Directories first, each kind by name, the way a file browser reads.
export function sortEntries(entries) {
  return [...entries].sort(
    (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name),
  );
}

// `git status --porcelain=v1 -z`, keyed by absolute path. `staged` is true when the only
// change is in the index, which is where a diff of it has to look.
export function parseStatus(stdout, top) {
  const marks = {};
  for (const entry of stdout.split("\0").filter(Boolean).slice(0, TOTAL_ROWS)) {
    const xy = entry.slice(0, 2);
    const untracked = xy === "??";
    marks[`${top}/${entry.slice(3)}`] = {
      mark: untracked || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M",
      staged: !untracked && xy[0] !== " " && xy[1] === " ",
    };
  }
  return marks;
}

// `git diff -U0` as changes, by 0-based line in the file as it is now, each with the old
// lines it replaced. A hunk with new lines and none removed is added; with both, changed;
// with only removed lines, there's no line to colour, so it marks the place they were.
export function parseHunks(diff) {
  const hunks = [];
  let current = null;
  for (const text of diff.split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (header) {
      const [, oldStart, removed, start, added] = header;
      const gone = removed === undefined ? 1 : Number(removed);
      const fresh = added === undefined ? 1 : Number(added);
      current = {
        line: fresh ? Number(start) - 1 : Number(start),
        count: fresh,
        kind: !fresh ? "removed" : gone ? "changed" : "added",
        oldStart: Number(oldStart),
        old: [],
      };
      hunks.push(current);
    } else if (current && text.startsWith("-")) current.old.push(text.slice(1));
  }
  return hunks;
}

const cleanLine = (line) => line.replace(/\r$/, "").replace(/\t/g, "    ");
// Most files have no tabs or carriage returns, so one native scan saves cleaning every line.
export const fileLinesOf = (text) => {
  const lines = text.split("\n");
  return /[\r\t]/.test(text) ? lines.map(cleanLine) : lines;
};

// How many screen rows a line of `length` characters takes when cut every `cols` characters.
export const wrapCount = (length, cols) => Math.max(1, Math.ceil(length / cols));

// A line's coloured runs cut into screen rows of at most `cols` characters, keeping each
// run's colour. Always at least one row, so an empty line still has a place to stand.
export function wrapRuns(runs, cols) {
  const rows = [[]];
  let used = 0;
  for (const run of runs) {
    let rest = run.text;
    while (rest.length) {
      if (used >= cols) {
        rows.push([]);
        used = 0;
      }
      const part = rest.slice(0, cols - used);
      rows[rows.length - 1].push({ ...run, text: part });
      used += part.length;
      rest = rest.slice(part.length);
    }
  }
  return rows;
}

const FORMATTABLE = new Set(["json", "geojson", "har", "webmanifest"]);
export const isFormattable = (path) => FORMATTABLE.has(extOf(path));

// JSON re-indented with two spaces, token by token, so numbers, string escapes and key
// order come out exactly as written. Empty objects and arrays stay on one line. The text
// is cut into tokens in one native pass: the script has a time limit per render.
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g;
function prettyJson(text) {
  const tokens = text.match(JSON_TOKEN) ?? [];
  const lines = ["\n"];
  const out = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const c = token.charCodeAt(0);
    if (c === 123 || c === 91) {
      const next = tokens[i + 1];
      if (next === (c === 123 ? "}" : "]")) {
        out.push(token, next);
        i++;
      } else {
        depth++;
        lines[depth] ??= `\n${"  ".repeat(depth)}`;
        out.push(token, lines[depth]);
      }
    } else if (c === 125 || c === 93) {
      depth--;
      out.push(lines[depth] ?? "\n", token);
    } else if (c === 44) out.push(",", lines[depth]);
    else if (c === 58) out.push(": ");
    else out.push(token);
  }
  return out.join("");
}

// What the Format button shows: the file's text pretty-printed, or why it can't be. The
// file on disk is never touched.
export function formatText(path, text) {
  if (!isFormattable(path)) return { problem: "This kind of file can't be formatted." };
  const source = text.replace(/^\uFEFF/, "");
  try {
    JSON.parse(source);
  } catch {
    return { problem: "Can't format: not valid JSON." };
  }
  return { text: prettyJson(source) };
}

// Search literal text, keeping UTF-16 offsets for the editor and display columns for the
// viewer (which expands each tab to four spaces). The input is single-line.
export function findFileMatches(text, query) {
  if (!query || /[\r\n]/.test(query)) return [];
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(escaped, "gi");
  const matches = [];
  let line = 0;
  let lineStart = 0;
  let scanned = 0;
  let displayColumn = 0;
  let match;
  while ((match = pattern.exec(text))) {
    while (scanned < match.index) {
      const char = text[scanned++];
      if (char === "\n") {
        line++;
        lineStart = scanned;
        displayColumn = 0;
      } else displayColumn += char === "\t" ? 4 : 1;
    }
    const column = match.index - lineStart;
    matches.push({
      start: match.index,
      end: match.index + match[0].length,
      line,
      column,
      displayColumn,
      displayLength: match[0].replace(/\t/g, "    ").length,
    });
  }
  return matches;
}

export const moveFileMatch = (index, step, count) => count ? (index + step + count) % count : -1;

// What to draw, top to bottom: the file's lines, and where a change is open, the lines it
// replaced. A closed removal is a thin row of its own, so it can be clicked without a line.
export function buildRows(lines, hunks, open) {
  const covering = new Map();
  const startingAt = new Map();
  const removedAt = new Map();
  for (const hunk of hunks) {
    if (hunk.kind === "removed") removedAt.set(Math.min(hunk.line, lines.length), hunk);
    else {
      startingAt.set(hunk.line, hunk);
      for (let i = hunk.line; i < Math.min(hunk.line + (hunk.count ?? lines.length), lines.length); i++)
        covering.set(i, hunk);
    }
  }
  const rows = [];
  const oldRows = (hunk) =>
    hunk.old.forEach((text, n) =>
      rows.push({
        key: `old-${hunk.oldStart + n}`,
        type: "old",
        number: hunk.oldStart + n,
        text: cleanLine(text),
        hunk,
      }),
    );
  for (let i = 0; i <= lines.length; i++) {
    const removal = removedAt.get(i);
    if (removal) {
      if (open.has(hunkKey(removal))) oldRows(removal);
      else rows.push({ key: `removed-${i}`, type: "removed", hunk: removal });
    }
    const starting = startingAt.get(i);
    if (starting && open.has(hunkKey(starting))) oldRows(starting);
    if (i < lines.length)
      rows.push({ key: `line-${i}`, type: "line", number: i + 1, text: lines[i], hunk: covering.get(i) });
  }
  return rows;
}

export const hunkKey = (hunk) => `${hunk.kind}-${hunk.oldStart}`;

// A folder holds a change if any changed file is inside it.
export const holdsChange = (marks, folder) =>
  Object.keys(marks).some((path) => path.startsWith(`${folder}/`));

// Read-only view text: what can't be shown says why.
export function viewable(text) {
  if (text === null) return { problem: "This file is no longer available." };
  if (text.includes("\0")) return { problem: "This is a binary file, so there's no text to show." };
  return text.length > MAX_CHARS
    ? { text: `${text.slice(0, MAX_CHARS)}\n… (file truncated)`, truncated: true }
    : { text, truncated: false };
}
