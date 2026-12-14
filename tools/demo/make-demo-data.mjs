#!/usr/bin/env node
// Generate fictional provider stores only inside a disposable HOME.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { guardedPath } from "../lib/guard.mjs";

const args = process.argv.slice(2);
let requestedHome;
let force = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--home" && args[i + 1] && !args[i + 1].startsWith("--") && !requestedHome) requestedHome = args[++i];
  else if (args[i] === "--force" && !force) force = true;
  else throw new Error("Usage: node tools/demo/make-demo-data.mjs --home <scratch-dir> [--force]");
}
if (!requestedHome) throw new Error("Pass --home <scratch-dir>; no default is safe.");

// Resolve existing ancestors, including symlinks, before checking the target.
function realTarget(p) {
  let current = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(current)) {
    tail.unshift(path.basename(current));
    const parent = path.dirname(current);
    if (parent === current) throw new Error("Cannot resolve home path");
    current = parent;
  }
  return path.join(fs.realpathSync(current), ...tail);
}
function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}
const home = realTarget(requestedHome);
// os.homedir() can be overridden by HOME; the account database gives the real home.
const realHome = realTarget(os.userInfo().homedir);
for (const candidate of new Set([home, path.resolve(requestedHome)])) {
  if (within(candidate, realHome)) throw new Error("Refusing the real home or one of its ancestors.");
  const rel = path.relative(realHome, candidate);
  if (!rel.startsWith(".." + path.sep) && !path.isAbsolute(rel) && rel.split(path.sep)[0].startsWith(".")) {
    throw new Error("Refusing a path inside a real home dotfolder.");
  }
}
// Do not allow guard's optional audit log to write outside this scratch home.
const target = (rel) => guardedPath(home, rel, { env: {} });
if (fs.existsSync(home) && !fs.statSync(home).isDirectory()) throw new Error("Home must be a directory.");
if (fs.existsSync(home) && fs.readdirSync(home).length && !force) throw new Error("Home is not empty; pass --force to back up its contents first.");
fs.mkdirSync(target("."), { recursive: true });
if (force && fs.readdirSync(home).length) {
  const metadata = target(".herdr-plus");
  if (fs.existsSync(metadata) && (fs.lstatSync(metadata).isSymbolicLink() || !fs.statSync(metadata).isDirectory())) {
    throw new Error("Refusing unsafe .herdr-plus backup directory.");
  }
  const backupRoot = target(".herdr-plus/backup");
  if (fs.existsSync(backupRoot) && (fs.lstatSync(backupRoot).isSymbolicLink() || !fs.statSync(backupRoot).isDirectory())) {
    throw new Error("Refusing unsafe backup directory.");
  }
  let n = 0;
  while (fs.existsSync(target(`.herdr-plus/backup/demo-${n}`))) n++;
  const backup = target(`.herdr-plus/backup/demo-${n}`);
  fs.mkdirSync(backup, { recursive: true });
  for (const entry of fs.readdirSync(home)) {
    if (entry === ".herdr-plus") continue;
    fs.renameSync(target(entry), target(`.herdr-plus/backup/demo-${n}/${entry}`));
  }
}
function write(rel, data) {
  const file = target(rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
}
const jsonl = (items) => items.map((item) => JSON.stringify(item)).join("\n") + "\n";
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const day = 86400000;
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_") && !["HOME", "XDG_CONFIG_HOME", "HERDR_PLUS_AUDIT"].includes(key)));
Object.assign(gitEnv, { HOME: home, XDG_CONFIG_HOME: target(".empty-config"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" });
function git(repo, args, date) {
  const env = { ...gitEnv };
  if (date) env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = iso(date);
  return execFileSync("git", ["-c", "user.name=Demo User", "-c", "user.email=demo@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "init.templateDir=", ...args], { cwd: target(repo), env, stdio: "pipe" });
}
const repos = [
  { name: "acme-shop", label: "Acme Shop", old: 'export const message = "Welcome to Acme Shop";\n', updated: 'export const message = "Welcome to Acme Shop checkout";\n' },
  { name: "notes-app", label: "Acme Notes", old: 'export const message = "Your notes";\n', updated: 'export const message = "Your pinned notes";\n' },
  { name: "docs-site", label: "Acme Docs", old: 'export const message = "Acme API guide";\n', updated: 'export const message = "Acme search API guide";\n' },
];
for (const repo of repos) {
  const root = `code/${repo.name}`;
  fs.mkdirSync(target(root), { recursive: true });
  git(root, ["init", "--quiet"]);
  const commits = [
    ["README.md", `# ${repo.label}\n\nA fictional Acme demo project.\n`, "Start the Acme demo"],
    ["package.json", JSON.stringify({ name: repo.name, private: true, version: "1.0.0", scripts: { test: "node --test" } }, null, 2) + "\n", "Add project metadata"],
    ["src/app.js", repo.old, "Add the application entry point"],
    ["legacy.txt", "Old demo notes\n", "Record the initial notes"],
  ];
  commits.forEach(([file, text, message], index) => {
    write(`${root}/${file}`, text);
    git(root, ["add", "--", file]);
    git(root, ["commit", "--quiet", "-m", message], now - (14 - index * 2) * day);
  });
  write(`${root}/src/app.js`, repo.updated);
  if (repo.name === "docs-site") {
    git(root, ["add", "src/app.js"]);
    git(root, ["commit", "--quiet", "-m", "Document the search API"], now - 5 * day);
  } else {
    write(`${root}/src/feature.js`, `export const feature = "${repo.label} preview";\n`);
    fs.unlinkSync(target(`${root}/legacy.txt`));
  }
}

for (const [file, text] of [
  ["src/api/search.js", "export function searchIndex(query) { return query.trim(); }\n"],
  ["src/search/index.js", "export function normalizeQuery(value) { return value.trim(); }\n"],
  ["src/pricing/tax.js", "export const taxRate = 0.15;\n"],
  ["src/components/ResultList.js", "export function renderResults(items) { return items; }\n"],
  ["tests/search.test.js", "// Fictional Acme Docs search tests.\n"],
  ["docs/search.md", "# Search API\n\nSearches the fictional Acme Docs catalogue.\n"],
  ["src/legacy/cache.js", "export const oldSearchCache = new Map();\n"],
]) write(`code/docs-site/${file}`, text);

const scenarios = [
  ["Add guest checkout", 0], ["Fix flaky cart test", 0],
  ["Draft release notes", 1], ["Document the search API", 2],
];
const sessions = [];
const history = [];
const oc = [];
for (let i = 0; i < scenarios.length; i++) {
  const [title, repoIndex] = scenarios[i];
  const repo = repos[repoIndex];
  const cwd = target(`code/${repo.name}`);
  const file = path.join(cwd, "src/app.js");
  const oldLine = repo.old.trimEnd();
  const newLine = repo.updated.trimEnd();
  const time = now - (i + 1) * day;
  const timestamp = iso(time);
  const prompts = [`${title} for the fictional Acme demo.`, "Please check the changes and summarize the result."];
  const answer = `Updated the fictional ${repo.label} example and checked the changes.`;
  const tasks = [{ id: "1", content: "Update the demo example", status: "completed" }, { id: "2", content: "Review the next steps", status: "pending" }];
  const uuid = (prefix) => `${prefix}0000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
  const clId = uuid("a");
  const cpId = uuid("b");
  const ocId = `ses_demo${i + 1}`;
  const slug = cwd.replace(/[^A-Za-z0-9]/g, "-");
  const cl = (type, message, extra = {}) => ({ type, timestamp, cwd, sessionId: clId, ...extra, ...(message ? { message } : {}) });
  const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
  const result = (id, value) => cl("user", { content: [{ type: "tool_result", tool_use_id: id, content: "Done", is_error: false }] }, { toolUseResult: value });
  const clRecords = [
    cl("custom-title", null, { customTitle: title }),
    cl("ai-title", null, { aiTitle: title }),
    cl("user", { content: prompts[0] }, { uuid: "prompt-1" }),
    cl("assistant", { content: [tool("edit-1", "Edit", { file_path: file, old_string: oldLine, new_string: newLine })], stop_reason: "tool_use" }),
    result("edit-1", { filePath: file, originalFile: repo.old }),
    cl("assistant", { content: [tool("shell-1", "Bash", { command: "npm test" })], stop_reason: "tool_use" }),
    result("shell-1", { stdout: "All tests passed\n", stderr: "", interrupted: false }),
    cl("assistant", { id: "answer-1", content: [{ type: "text", text: "The demo change is ready for review." }], stop_reason: "end_turn" }),
    cl("user", { content: prompts[1] }, { uuid: "prompt-2" }),
    cl("assistant", { content: [tool("shell-2", "Bash", { command: "git status" })], stop_reason: "tool_use" }),
    result("shell-2", { stdout: "Demo changes ready\n", stderr: "", interrupted: false }),
    cl("assistant", { id: "answer-2", content: [{ type: "text", text: answer }], stop_reason: "end_turn" }),
  ];
  write(`.claude/projects/${slug}/${clId}.jsonl`, jsonl(clRecords));
  history.push({ sessionId: clId, display: title, project: cwd, timestamp: time });
  tasks.forEach((task) => write(`.claude/tasks/${clId}/${task.id}.json`, JSON.stringify({ id: task.id, subject: task.content, status: task.status }) + "\n"));

  const cpRoot = `.copilot/session-state/${cpId}`;
  write(`${cpRoot}/workspace.yaml`, `id: ${cpId}\nname: ${JSON.stringify(title)}\ncwd: ${JSON.stringify(cwd)}\nclient_name: github/cli\ncreated_at: ${timestamp}\nupdated_at: ${timestamp}\n`);
  const event = (type, data, id) => ({ type, timestamp, id, data });
  const cpTool = (id, name, input, output, shell = false) => [
    event("tool.execution_start", { toolCallId: id, toolName: name, arguments: input }, `${id}-start`),
    event("tool.execution_complete", { toolCallId: id, success: true, result: { content: output }, ...(shell ? { shellExecution: { exitCode: 0 } } : {}) }, `${id}-end`),
  ];
  const cpEvents = [
    event("user.message", { content: prompts[0] }, "prompt-1"),
    ...cpTool("read-1", "view", { path: file }, repo.old),
    ...cpTool("edit-1", "edit", { path: file, old_str: oldLine, new_str: newLine }, "Updated"),
    ...cpTool("shell-1", "bash", { command: "npm test" }, "All tests passed\n", true),
    event("assistant.message", { content: "The demo change is ready for review." }, "answer-1"),
    event("assistant.turn_end", {}, "end-1"),
    event("user.message", { content: prompts[1] }, "prompt-2"),
    ...cpTool("shell-2", "bash", { command: "git status" }, "Demo changes ready\n", true),
    event("assistant.message", { content: answer }, "answer-2"),
    event("assistant.turn_end", {}, "end-2"),
  ];
  write(`${cpRoot}/events.jsonl`, jsonl(cpEvents));
  write(`${cpRoot}/plan.md`, "# Demo tasks\n\n- [x] Update the demo example\n- [ ] Review the next steps\n");

  const activityTools = repo.name === "docs-site" ? [
    { type: "tool", name: "read", id: "read-app", state: { status: "completed", input: { filePath: file }, output: repo.old } },
    { type: "tool", name: "read", id: "read-api", state: { status: "completed", input: { filePath: path.join(cwd, "src/api/search.js") }, output: "export function searchIndex(query) { return query.trim(); }" } },
    { type: "tool", name: "read", id: "read-tests", state: { status: "completed", input: { filePath: path.join(cwd, "tests/search.test.js") }, output: "// Fictional Acme Docs search tests." } },
    { type: "tool", name: "read", id: "read-docs", state: { status: "completed", input: { filePath: path.join(cwd, "docs/search.md") }, output: "# Search API\n\nSearches the fictional Acme Docs catalogue." } },
    { type: "tool", name: "read", id: "read-index", state: { status: "completed", input: { filePath: path.join(cwd, "src/search/index.js") }, output: "export function normalizeQuery(value) { return value.trim(); }" } },
    { type: "tool", name: "edit", id: "edit-index", state: { status: "completed", input: { filePath: path.join(cwd, "src/search/index.js"), oldString: "return value.trim();", newString: "return value.trim().toLowerCase();" }, metadata: { filediff: { before: "export function normalizeQuery(value) { return value.trim(); }\n", after: "export function normalizeQuery(value) { return value.trim().toLowerCase(); }\n" } } } },
    { type: "tool", name: "edit", id: "edit-tax", state: { status: "completed", input: { filePath: path.join(cwd, "src/pricing/tax.js"), oldString: "0.15", newString: "0.16" }, metadata: { filediff: { before: "export const taxRate = 0.15;\n", after: "export const taxRate = 0.16;\n" } } } },
    { type: "tool", name: "apply_patch", id: "delete-cache", state: { status: "completed", input: { patchText: `*** Begin Patch
*** Delete File: src/legacy/cache.js
*** End Patch` }, output: "Updated src/legacy/cache.js" } },
  ] : [];
  const ocTools = [
    ...activityTools,
    { type: "tool", name: "edit", id: "edit-1", state: { status: "completed", input: { filePath: file, oldString: oldLine, newString: newLine }, metadata: { filediff: { before: repo.old, after: repo.updated } } } },
    { type: "tool", name: "shell", id: "shell-1", state: { status: "completed", input: { command: "npm test" }, metadata: { exit: 0 }, output: "All tests passed\n" } },
    { type: "tool", name: "todowrite", id: "todo-1", state: { status: "completed", input: { todos: tasks } } },
    { type: "tool", name: "shell", id: "shell-2", state: { status: "completed", input: { command: "git status" }, metadata: { exit: 0 }, output: "Demo changes ready\n" } },
  ];
  oc.push({ id: ocId, title, cwd, time, prompts, answer, tools: ocTools });
  sessions.push({ title, claude: clId, copilot: cpId, opencode: ocId });
}
write(".claude/history.jsonl", jsonl(history));
const db = target(".local/share/opencode/opencode.db");
fs.mkdirSync(path.dirname(db), { recursive: true });
// Schema follows herdr-plus-sessions/tests/search.test.mjs and prompts/tests.
const seed = String.raw`
import json, sqlite3, sys
db, rows = sys.argv[1], json.load(sys.stdin)
conn = sqlite3.connect(db)
conn.executescript('''
CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, time_archived INTEGER, title TEXT, directory TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL, seq INTEGER NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE session_part (message_id TEXT NOT NULL, session_id TEXT NOT NULL, ordinal INTEGER NOT NULL, type TEXT NOT NULL, call_id TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (message_id, ordinal));
''')
for row in rows:
    sid, ts = row['id'], row['time']
    conn.execute('INSERT INTO session_v2 VALUES (?,NULL,NULL,?,?,?,?)', (sid,row['title'],row['cwd'],ts,ts+10000))
    messages = [
        ('user', {'text':row['prompts'][0], 'time':{'created':ts}}),
        ('assistant', {'content': row['tools'][:3] + [{'type':'text','text':'The demo change is ready for review.'}], 'finish':'stop', 'time':{'created':ts+1000,'completed':ts+2000}}),
        ('user', {'text':row['prompts'][1], 'time':{'created':ts+3000}}),
        ('assistant', {'content': row['tools'][3:] + [{'type':'text','text':row['answer']}], 'finish':'stop', 'time':{'created':ts+4000,'completed':ts+5000}}),
    ]
    for seq, (kind, data) in enumerate(messages):
        mid = sid + '-m' + str(seq)
        conn.execute('INSERT INTO session_message VALUES (?,?,?,?,?,?,?)', (mid,sid,kind,seq,ts+seq*1000,ts+seq*1000,json.dumps(data)))
        for ordinal, part in enumerate(data.get('content', [])):
            conn.execute('INSERT INTO session_part VALUES (?,?,?,?,?,?,?,?)', (mid,sid,ordinal,part['type'],part.get('id'),ts+seq*1000,ts+seq*1000,json.dumps(part)))
conn.commit()
conn.close()
`;
execFileSync("python3", ["-c", seed, db], { input: JSON.stringify(oc), env: gitEnv, stdio: ["pipe", "pipe", "pipe"] });
write(".demo-data.json", JSON.stringify({ fictional: true, sessions }, null, 2) + "\n");
console.log(`Created fictional demo data in ${home}: 3 repositories, 4 sessions each for Claude, Copilot, and OpenCode.`);
