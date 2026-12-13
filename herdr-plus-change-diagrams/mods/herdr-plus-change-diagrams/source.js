const PATCH_LIMIT = 300000;
const DIFF_FLAGS = ["--patch", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--word-diff=none",
  "--src-prefix=a/", "--dst-prefix=b/", "--submodule=short", "--find-renames"];
const PROVIDERS = new Set(["opencode", "copilot", "claude"]);
const short = (hash) => hash.slice(0, 12);

function sessionId(term, args) {
  const records = Object.keys(term?.records ?? {});
  if (records.length === 1) return records[0];
  for (let i = 0; i < args.length; i++) {
    const flag = /^(--session|--session-id|--resume|-s)(?:=(.+))?$/.exec(args[i]);
    if (flag) {
      const value = flag[2] ?? args[i + 1];
      if (value && !value.startsWith("-")) return value;
    }
  }
  return null;
}

// The Edits launch action supplies its exact scope and candidates. A standalone
// panel uses all recorded sessions in the current tab, including descendants.
export function tabSession(tabPanes, terminals, cwd) {
  const byAddress = new Map(terminals.map((term) => [term.address, term]));
  const children = new Map();
  for (const term of terminals) {
    if (term.state !== "live" || !term.parent) continue;
    if (!children.has(term.parent)) children.set(term.parent, []);
    children.get(term.parent).push(term.address);
  }
  const seen = new Set();
  const candidates = [];
  const queue = tabPanes.map((pane) => ({ address: pane.terminal, pane }));
  for (const { address, pane } of queue) {
    if (!address || seen.has(address)) continue;
    seen.add(address);
    const term = byAddress.get(address);
    const args = [...(term?.foreground?.argv ?? []), ...(term?.argv ?? [])].filter((arg) => typeof arg === "string");
    const provider = [pane?.program?.key, term?.status?.app, term?.agent, pane?.app,
      ...args.map((arg) => arg.split(/[\\/]/).pop()?.toLowerCase()),
    ].map((value) => value === "claude-code" ? "claude" : value).find((value) => PROVIDERS.has(value));
    if (provider) candidates.push({
      terminal: address, provider, sessionId: sessionId(term, args),
      titles: [pane?.title, term?.title, term?.status?.title].filter(Boolean),
      cwd: pane?.cwd || term?.cwd || cwd || "", createdMs: term?.created_at ?? term?.started_at ?? null,
      isSubagent: !pane, parentTerminal: pane ? null : term?.parent ?? null,
    });
    for (const child of children.get(address) ?? []) queue.push({ address: child });
  }
  return { scope: "tab", candidates };
}

export async function sessionEvidence({ exec, readTextFile, appHome }, { session, machine, pathFilter }) {
  if (!session?.candidates?.length) throw new Error("No supported agent session in this tab. Open Change Diagrams from Edits to use its selected scope.");
  const script = `${appHome()}/mods/herdr-plus-edits/extract_session_changes.py`;
  const payload = JSON.stringify({ ...session, mode: "changeDiagram", pathFilter });
  const args = machine ? ["-c", await readTextFile(script), payload] : [script, payload];
  if (machine && !args[1]) throw new Error("Could not read the Edits extractor.");
  const result = await exec("python3", args, { on: machine, timeout: 45000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not read the session edits.");
  const data = JSON.parse(result.stdout);
  if (data.error) throw new Error(data.error);
  if (!data.sessions?.length) throw new Error("Edits could not match the tab to a recorded agent session.");
  const partial = data.evidence.some((file) => file.partial);
  const scope = session.scope === "tab" ? "All in tab" : session.scope === "focused" ? "Focused agent" : "Selected session";
  return {
    source: "Session edits", before: "Before the recorded edits", after: "After the recorded edits",
    scope: `${scope} · ${data.sessions.map(({ provider, title, id }) => `${provider}: ${title || id}`).join("; ")}`,
    evidence: data.evidence, omitted: data.omitted, partial,
  };
}

function gitPatches(output) {
  let length = 0;
  let omitted = 0;
  const evidence = [];
  for (const patch of output.split(/(?=^diff --git )/m)) {
    if (!patch.trim()) continue;
    const size = JSON.stringify(patch).length + 1;
    if (size + length > PATCH_LIMIT) {
      omitted++;
      continue;
    }
    length += size;
    evidence.push(patch);
  }
  return { evidence, omitted };
}

export async function gitEvidence({ exec }, { source, cwd, machine, ref, base, pathFilter }) {
  if (!cwd) throw new Error("Open a tab or space in a Git repository first.");
  const call = (args, dir = cwd) => exec("git", ["--no-pager", "--literal-pathspecs", ...args], { cwd: dir, on: machine, timeout: 25000 });
  const root = await call(["rev-parse", "--show-toplevel"]);
  if (root.code !== 0) throw new Error("This folder is not a Git working tree. Try Session edits for changes outside Git.");
  const repo = root.stdout.replace(/\r?\n$/, "");
  const git = async (args) => {
    const result = await call(args, repo);
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Could not read the Git comparison.");
    return result.stdout;
  };
  const paths = pathFilter ? ["--", pathFilter] : ["--"];
  if (source === "commit") {
    const resolved = await call(["rev-parse", "--verify", "--end-of-options", `${ref || "HEAD"}^{commit}`], repo);
    if (resolved.code !== 0) throw new Error(`Git could not resolve ${ref || "HEAD"} to a commit.`);
    const commit = resolved.stdout.trim();
    // Read the commit headers; rev-list hides the true parents at shallow boundaries.
    const headers = (await git(["cat-file", "commit", commit])).split("\n\n", 1)[0];
    const [parent, secondParent] = Array.from(headers.matchAll(/^parent ([0-9a-f]+)$/gm), (match) => match[1]);
    if (parent) {
      const object = await call(["cat-file", "-e", `${parent}^{commit}`], repo);
      if (object.code !== 0) throw new Error("The first parent is missing from this checkout. Choose a commit with a locally available parent.");
    }
    const patch = await git(parent ? ["diff", ...DIFF_FLAGS, parent, commit, ...paths]
      : ["diff-tree", "--root", "--no-commit-id", "-r", ...DIFF_FLAGS, commit, ...paths]);
    return { source: "Git history", before: parent ? `${short(parent)}${secondParent ? " (first parent)" : ""}` : "Empty tree",
      after: short(commit), scope: repo, ...gitPatches(patch) };
  }
  const revision = base || "HEAD";
  const start = await call(["rev-parse", "--verify", "--quiet", "--end-of-options", `${revision}^{commit}`], repo);
  if (start.code !== 0 && base) throw new Error("Git could not resolve the comparison base. Reopen the Changes panel and try again.");
  const hash = start.stdout.trim();
  const args = hash ? ["diff", ...DIFF_FLAGS, hash, ...paths] : ["diff", "--cached", ...DIFF_FLAGS, ...paths];
  return { source: "Git working tree", before: hash ? `${base ? "Merge base" : "HEAD"} (${short(hash)})` : "Empty tree (no commits yet)",
    after: hash ? "Working tree (tracked files)" : "Index (staged files)", scope: repo, ...gitPatches(await git(args)) };
}
