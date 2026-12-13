// Data model for session-changes: smart cross-folder display paths, flat &
// collapsible directory tree row builders, selection/navigation state, and
// shared view helpers. No GPUI/DOM drawing here so unit tests run directly in Node.

export const LETTER_COLOR = { M: "blocked", A: "ansi2", D: "ansi1" };

export function isDark(hex) {
  const n = parseInt(String(hex).slice(1, 7), 16);
  if (Number.isNaN(n)) return true;
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) < 128;
}

function trimTrailingSlash(p) {
  if (!p || p === "/") return p || "";
  return p.replace(/\/+$/, "");
}

// Smart display path:
// 1. Relative to session/tab baseCwd when inside it.
// 2. ~/... when inside homeDir.
// 3. Full absolute path otherwise.
export function displayPath(absPath, baseCwd = null, homeDir = null) {
  if (!absPath) return "";
  const cwd = trimTrailingSlash(baseCwd);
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

function splitTreeParts(display) {
  if (!display) return [""];
  if (display.startsWith("~/")) {
    const rest = display.slice(2).split("/").filter(Boolean);
    return ["~", ...rest];
  }
  if (display.startsWith("/")) {
    const rest = display.slice(1).split("/").filter(Boolean);
    if (rest.length <= 1) return [display];
    return ["/" + rest[0], ...rest.slice(1)];
  }
  return display.split("/").filter(Boolean);
}

function buildTree(entries) {
  const root = { dirs: new Map(), files: [] };
  for (const item of entries) {
    const parts = splitTreeParts(item.display);
    let node = root;
    for (const dir of parts.slice(0, -1)) {
      if (!node.dirs.has(dir)) node.dirs.set(dir, { dirs: new Map(), files: [] });
      node = node.dirs.get(dir);
    }
    node.files.push(item);
  }
  return root;
}

function countTree(node) {
  let n = node.files.length;
  for (const d of node.dirs.values()) n += countTree(d);
  return n;
}

function emitTree(node, depth, prefix, collapsed, out) {
  const dirs = [...node.dirs.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (let [name, child] of dirs) {
    while (child.files.length === 0 && child.dirs.size === 1) {
      const [[inner, next]] = [...child.dirs.entries()];
      name = `${name}/${inner}`;
      child = next;
    }
    const path = prefix ? `${prefix}${name}/` : `${name}/`;
    const key = `d:${path}`;
    const folded = collapsed.has(key);
    out.push({ kind: "dir", key, path, name, depth, collapsed: folded, count: countTree(child) });
    if (!folded) emitTree(child, depth + 1, path, collapsed, out);
  }
  const files = [...node.files].sort((a, b) => a.display.localeCompare(b.display));
  for (const item of files) {
    out.push({ kind: "file", key: `f:${item.file.path}`, file: item.file, display: item.display, depth });
  }
}

export function listRows(files, { tree = false, collapsed = new Set(), query = "", baseCwd = null, homeDir = null } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  const entries = [];
  for (const file of files ?? []) {
    const display = displayPath(file.path, baseCwd, homeDir);
    if (q && !display.toLowerCase().includes(q) && !file.path.toLowerCase().includes(q)) continue;
    entries.push({ file, display });
  }
  if (!tree) {
    return entries.map((item) => ({
      kind: "file",
      key: `f:${item.file.path}`,
      file: item.file,
      display: item.display,
      depth: 0,
    }));
  }
  const out = [];
  emitTree(buildTree(entries), 0, "", collapsed, out);
  return out;
}

export function fileOrder(files, opts = {}) {
  return listRows(files, { ...opts, collapsed: new Set() }).filter((r) => r.kind === "file");
}

export function parentDirs(display) {
  const parts = splitTreeParts(display).slice(0, -1);
  const out = [];
  for (let i = 1; i <= parts.length; i++) {
    out.push(`d:${parts.slice(0, i).join("/")}/`);
  }
  return out;
}

export function lineTotals(files) {
  let add = 0;
  let del = 0;
  for (const f of files ?? []) {
    add += f.add ?? 0;
    del += f.del ?? 0;
  }
  return { add, del };
}

export class FileList {
  constructor(files = [], { baseCwd = null, homeDir = null, tree = false, query = "" } = {}) {
    this.filesList = files;
    this.baseCwd = baseCwd;
    this.homeDir = homeDir;
    this.tree = tree;
    this.query = query;
    this.selected = null; // row key ("f:<abs>" or "d:<dir>")
    this.collapsed = new Set();
    this.rows = [];
    this.rebuild(tree, query);
  }

  rebuild(tree = this.tree, query = this.query) {
    this.tree = tree;
    this.query = query;
    this.rows = listRows(this.filesList, {
      tree: this.tree,
      collapsed: this.collapsed,
      query: this.query,
      baseCwd: this.baseCwd,
      homeDir: this.homeDir,
    });
  }

  update(files, { baseCwd = this.baseCwd, homeDir = this.homeDir } = {}) {
    const was = this.selected;
    const prevIdx = this.selectedIndex();
    this.filesList = files ?? [];
    this.baseCwd = baseCwd;
    this.homeDir = homeDir;
    this.rebuild(this.tree, this.query);
    if (!was || this.row()) return;
    const isDir = was.startsWith("d:");
    if (!isDir) {
      const moved = this.rows.find((r) => r.key === was);
      if (moved) return this.select(moved);
    }
    const near = this.rows.slice(Math.max(0, prevIdx)).find((r) => r.kind === "file")
      ?? this.rows.findLast((r) => r.kind === "file")
      ?? this.rows[0]
      ?? null;
    this.select(near);
  }

  select(row) {
    this.selected = row ? row.key : null;
  }

  isSelected(row) {
    return Boolean(row && this.selected === row.key);
  }

  filesCount() {
    return this.filesList.length;
  }

  totals() {
    return lineTotals(this.filesList);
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

  shownFile() {
    const r = this.row();
    return r?.kind === "file" ? r : (this.rows.find((x) => x.kind === "file") ?? null);
  }

  selectIntoFolder() {
    if (!this.selected?.startsWith("d:") || this.row()) return;
    const prefix = this.selected.slice(2);
    const hit = this.rows.find((r) => r.kind === "file" && r.display.startsWith(prefix)) ?? null;
    this.select(hit);
  }

  findFile(absPath) {
    if (!absPath) return null;
    let row = this.rows.find((r) => r.kind === "file" && r.file.path === absPath);
    if (!row && this.tree) {
      const hidden = listRows(this.filesList, {
        tree: true,
        query: this.query,
        baseCwd: this.baseCwd,
        homeDir: this.homeDir,
      }).find((r) => r.kind === "file" && r.file.path === absPath);
      if (!hidden) return null;
      for (const dk of parentDirs(hidden.display)) this.collapsed.delete(dk);
      this.rebuild(this.tree, this.query);
      row = this.rows.find((r) => r.kind === "file" && r.file.path === absPath);
    }
    return row ?? null;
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

  toggleFold(row) {
    if (!row || row.kind !== "dir") return;
    if (row.collapsed) this.collapsed.delete(row.key);
    else this.collapsed.add(row.key);
    this.rebuild(this.tree, this.query);
  }

  parent(row) {
    const at = this.rows.indexOf(row);
    for (let i = at - 1; i >= 0; i--) {
      if (this.rows[i].kind === "dir" && this.rows[i].depth < row.depth) return this.rows[i];
    }
    return null;
  }

  stepFile(currentPath, delta) {
    const order = fileOrder(this.filesList, {
      tree: this.tree,
      query: this.query,
      baseCwd: this.baseCwd,
      homeDir: this.homeDir,
    });
    const at = order.findIndex((r) => r.file.path === currentPath);
    const next = at >= 0 ? order[at + delta] : null;
    return next ? this.findFile(next.file.path) : null;
  }

  viewFor(row, line = null) {
    if (!row || row.kind !== "file") return null;
    return {
      path: row.file.path,
      display: row.display,
      status: row.file.status,
      add: row.file.add,
      del: row.file.del,
      edits: row.file.edits,
      subagent: Boolean(row.file.subagent),
      subagentSources: row.file.subagentSources ?? [],
      diskModified: Boolean(row.file.diskModified),
      transient: Boolean(row.file.transient),
      partial: Boolean(row.file.partial),
      first_change: row.file.first_change ?? 1,
      rev: row.file.rev,
      line,
    };
  }
}

export const sameFile = (a, b) => Boolean(a && b) && a.path === b.path;

export const sameShown = (a, b) =>
  sameFile(a, b) &&
  ["rev", "add", "del", "edits", "status", "subagent", "diskModified", "transient", "partial"].every(
    (k) => a[k] === b[k],
  );
