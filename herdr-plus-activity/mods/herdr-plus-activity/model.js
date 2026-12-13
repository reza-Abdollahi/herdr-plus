export const GROUPS = [
  { id: "readOnly", label: "Read only", fill: "#28678b", text: "#ffffff" },
  { id: "changedOnly", label: "Changed only", fill: "#e3bd46", text: "#251c08" },
  { id: "both", label: "Read & changed", fill: "#24754e", text: "#ffffff" },
  { id: "deleted", label: "Deleted", fill: "#a43d50", text: "#ffffff" },
];
export const MAP_LIMIT = 80;

const count = (n) => Number.isSafeInteger(n) && n > 0 ? n : 0;
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const cleanLabel = (label) => label.replace(/["\\<>&%\u0000-\u001f\u007f\u2028\u2029]/g, (char) => ({
  '"': '”', '\\': '＼', '<': '‹', '>': '›', '&': '＆', '%': '％',
})[char] ?? "�");

export function activityModel(result) {
  const cwd = (result.session?.cwd ?? "").replace(/\/+$/, "");
  const prefix = cwd || result.session?.cwd === "/" ? `${cwd}/` : null;
  const counts = Object.fromEntries(GROUPS.map(({ id }) => [id, 0]));
  const files = [];
  for (const { path, reads: rawReads, edits: rawEdits, deleted, project } of result.files ?? []) {
    const reads = count(rawReads), edits = count(rawEdits);
    if (!path || !reads && !edits) continue;
    const category = deleted === true ? "deleted" : reads && edits ? "both" : reads ? "readOnly" : "changedOnly";
    const relative = prefix && path.startsWith(prefix);
    const label = relative ? path.slice(prefix.length) : path;
    const slash = label.lastIndexOf("/");
    const folder = !relative && path.startsWith("/") ? "Outside workspace" : slash < 0 ? "Workspace root" : label.slice(0, slash);
    counts[category]++;
    files.push({ path, label, folder, name: label.slice(slash + 1), category, reads, edits, weight: reads + edits, project });
  }
  files.sort((a, b) => b.weight - a.weight || compare(a.label, b.label));
  return { files, counts };
}

export function mermaidSource(files, limit = MAP_LIMIT, grouping = "folders") {
  if (!files.length) return "";
  const visible = files.slice(0, limit);
  const groupBy = (items, key) => {
    const groups = new Map();
    for (const item of items) {
      const id = key(item);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(item);
    }
    return groups;
  };
  const lines = ["treemap-beta"];
  const addFolders = (items, folder, indent = "") => {
    for (const [dir, children] of groupBy(items, folder)) {
      lines.push(`${indent}"${cleanLabel(dir)}":::folder`);
      for (const { name, weight, category } of children) {
        lines.push(`${indent}  "${cleanLabel(name)}": ${weight}:::${category}`);
      }
    }
  };
  if (grouping === "projects" && visible.some((file) => file.project)) {
    for (const [key, children] of groupBy(visible, (file) => file.project?.key ?? null)) {
      const label = key === null ? "No project" : children[0].project.label;
      lines.push(`"${cleanLabel(label)}":::project`);
      addFolders(children, (file) => file.project?.folder === "." ? "Project root" : file.project?.folder ?? file.folder, "  ");
    }
    lines.push("", "classDef project fill:#1b2938,stroke:#8da5ba,color:#f8fafc;");
  } else {
    addFolders(visible, (file) => file.folder);
  }
  lines.push("", "classDef folder fill:#253343,stroke:#64748b,color:#f8fafc;");
  for (const { id, fill, text } of GROUPS) lines.push(`classDef ${id} fill:${fill},stroke:${fill},color:${text};`);
  return lines.join("\n") + "\n";
}

const providers = { opencode: "opencode", copilot: "copilot", claude: "claude", "claude-code": "claude" };

function sessionId(term, provider) {
  const records = Object.keys(term?.records ?? {});
  const valid = (id) => typeof id === "string" && (provider === "opencode"
    ? /^ses_[\w-]+$/.test(id) : /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id));
  const recorded = records.filter(valid);
  if (recorded.length === 1) return recorded[0];
  for (const argv of [term?.foreground?.argv, term?.argv]) {
    if (!Array.isArray(argv)) continue;
    for (let i = 0; i < argv.length; i++) {
      const match = /^(?:-s|--session|--resume|--session-id)(?:=(.*))?$/.exec(argv[i]);
      const id = match && (match[1] ?? argv[i + 1]);
      if (valid(id)) return id;
    }
  }
  return null;
}

export function sessionCandidates(tab, panes, terms, folder) {
  const byAddress = new Map(terms.map((term) => [term.address, term]));
  const candidates = [];
  const seen = new Set();
  const add = (address, term, pane = null) => {
    const provider = [pane?.program?.key, term?.program?.key, term?.report?.app, pane?.app]
      .map((key) => Object.hasOwn(providers, key) ? providers[key] : null).find(Boolean);
    if (!provider) return false;
    const created = term?.created_at ?? term?.started_at;
    const time = typeof created === "number" ? created : Date.parse(created ?? "");
    candidates.push({
      terminal: address, provider, sessionId: sessionId(term, provider),
      titles: [pane?.title, term?.title, term?.report?.title].filter(Boolean),
      cwd: pane?.cwd || term?.cwd || folder || "", createdMs: Number.isFinite(time) ? time : null,
      isSubagent: !pane, parentTerminal: pane ? null : term?.parent,
    });
    return true;
  };
  for (const pane of panes) {
    if (pane.tab === tab && pane.terminal && add(pane.terminal, byAddress.get(pane.terminal), pane)) seen.add(pane.terminal);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const term of terms) {
      if (term.state !== "live" || seen.has(term.address) || !seen.has(term.parent)) continue;
      seen.add(term.address);
      changed = true;
      add(term.address, term);
    }
  }
  return candidates;
}
