// The demo world and the shot list. Imported by run.mjs.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { doCmd, herdr, sleep, home, appHome, base, out, only, args, env } from "./capture.mjs";

const code = (name) => path.join(home, "code", name);
const agent = path.join(base, "fake-agent.sh");
const focus = args.includes("--focus");

async function buildWorld(resume = false) {
  const example = path.join(appHome, "mods/herdr-plus-scheduler/examples/daily-prompt.js");
  const job = path.join(appHome, "mods/herdr-plus-scheduler/jobs/dependency-check.js");
  fs.mkdirSync(path.dirname(job), { recursive: true });
  fs.writeFileSync(job, fs.readFileSync(example, "utf8").replaceAll("~/code/my-repo", "~/code/acme-shop").replace("my-repo", "acme-shop"));
  const spaces = [
    { name: "acme-shop", folder: code("acme-shop"), argv: [agent, "claude", "working", "Add guest checkout", "Reading src/cart.js and src/checkout.js ...", ...(resume ? ["--resume", "a0000000-0000-4000-8000-000000000001"] : [])] },
    { name: "notes-app", folder: code("notes-app"), argv: [agent, "copilot", "blocked", "Fix flaky cart test", "Allow running npm test in notes-app?", ...(resume ? ["--resume", "b0000000-0000-4000-8000-000000000002"] : [])] },
    { name: "docs-site", folder: code("docs-site"), argv: [agent, "opencode", "done", "Document the search API", "Done: 3 pages updated.", ...(resume ? ["-s", "ses_demo3"] : [])] },
  ];
  for (const s of spaces) { doCmd("space.new", { name: s.name, folder: s.folder, argv: s.argv }); await sleep(1800); }
  doCmd("space.select", { index: 1 });
  await sleep(1500);
}

async function bindSessions() {
  // The session-reading panels follow the focused agent's session id: relaunch acme-shop's agent with --resume <id>.
  const first = space();
  if (!first) return;
  doCmd("space.close", { id: first.id, confirmed: true });
  await sleep(1500);
  doCmd("space.new", { name: "acme-shop", folder: code("acme-shop"), argv: [agent, "claude", "working", "Add guest checkout", "Reading src/cart.js and src/checkout.js ...", "--resume", "a0000000-0000-4000-8000-000000000001"] });
  await sleep(2000);
  const all = JSON.parse(herdr("ls").stdout ?? "{}").spaces ?? [];
  const mine = all.find((s) => s.name === "acme-shop");
  if (mine) doCmd("space.move", { id: mine.id, index: 1 });
  doCmd("space.select", { index: 1 });
  await sleep(1500);
}

const state = () => JSON.parse(herdr("status").stdout ?? "{}");
const space = () => JSON.parse(herdr("ls").stdout ?? "{}").spaces?.find((s) => s.active);

const agentTerminal = () => space()?.tabs?.[0]?.terminals?.[0]?.terminal;

async function selectSpace(name) {
  const all = JSON.parse(herdr("ls").stdout ?? "{}").spaces ?? [];
  const index = all.findIndex((item) => item.name === name);
  if (index >= 0) {
    doCmd("space.select", { index: index + 1 });
    await sleep(900);
  }
}

async function panel(child, wait = focus ? 6000 : 3000, focusAgent = true) {
  const terminal = agentTerminal();
  if (terminal && focusAgent) doCmd("pane.focus", { terminal });
  doCmd("layout.select", { stack: "panel-body", child });
  doCmd("layout.show", { id: "panel" });
  await sleep(wait);
}
async function hidePanel() { doCmd("layout.hide", { id: "panel" }); await sleep(1200); }
async function closeOverlays() {
  for (let i = 0; i < 4; i++) {
    const overlays = state().overlays ?? [];
    if (!overlays.length) break;
    for (const o of overlays) doCmd("overlay.close", o.id ? { id: o.id } : undefined);
    await sleep(600);
  }
}

async function viewer(file, name) {
  const s = space();
  doCmd("tab.new", { name, space: s.id, mod: "herdr-plus-files", focus: true, props: { mode: "viewer", viewer: `v-${name}`, space: s.id, file: { path: file, root: path.dirname(file), on: null } } });
  await sleep(3000);
}

async function closeViewers() {
  const s = space();
  for (const tab of s?.tabs ?? []) if (tab.name === "cart.js" || tab.name === "README.md") doCmd("tab.close", { id: tab.id, confirmed: true });
  await sleep(1200);
  doCmd("tab.select", { index: 1 });
  await sleep(800);
}

async function shoot(name) {
  const raw = path.join(out, `${name}.raw.png`);
  const r = herdr("shot", raw);
  if (r.status !== 0) throw new Error(`shot failed for ${name}: ${r.stderr}`);
  const final = path.join(out, `${name}.png`);
  spawnSync("sips", ["--resampleWidth", "1600", raw, "--out", final], { encoding: "utf8" });
  fs.rmSync(raw, { force: true });
  console.log(`shot ${name}`);
}

const PANELS = [
  ["herdr-plus-sessions", "sessions"], ["herdr-plus-edits", "session-changes"], ["herdr-plus-commands", "session-commands"],
  ["herdr-plus-activity", "session-file-activity"], ["herdr-plus-prompts", "agent-prompts"], ["herdr-plus-tasks", "agent-tasks"],
  ["herdr-plus-diagrams", "diagrams"], ["herdr-plus-file-diagrams", "file-diagrams"], ["herdr-plus-change-diagrams", "change-diagrams"],
  ["herdr-plus-scheduler", "scheduler"],
];

const WAIT = { "agent-tasks": 20000, "session-file-activity": 30000, diagrams: 12000, "session-changes": 8000, "session-commands": 8000, "agent-prompts": 8000 };
const SESSION_PANELS = ["sessions", "session-changes", "session-commands", "session-file-activity", "agent-prompts", "agent-tasks", "diagrams"];
const SESSION_FOLDERS = new Set(PANELS.filter(([, block]) => SESSION_PANELS.includes(block)).map(([folder]) => folder));
async function sessionsPanel() {
  // Show, hide and show again: each time the panel becomes visible it reads the session stores once more.
  await panel("sessions", 7000);
  await hidePanel();
  await panel("sessions", 9000);
}

const SHOTS = [
  { folder: "herdr-plus-sessions", focus: true, run: sessionsPanel },
  { folder: "herdr-plus", focus: true, run: async () => { await panel("sessions", 2500); }, after: bindSessions },
  ...PANELS.filter(([folder]) => folder !== "herdr-plus-sessions").map(([folder, block]) => ({
    folder,
    focus: SESSION_PANELS.includes(block),
    run: async () => {
      if (folder === "herdr-plus-activity") await selectSpace("docs-site");
      await panel(block, WAIT[block]);
    },
  })),
  { folder: "herdr-plus-files", after: closeViewers, run: async () => { await viewer(path.join(code("acme-shop"), "src/cart.js"), "cart.js"); await panel("files", undefined, false); } },
  { folder: "herdr-plus-md-links", after: closeViewers, run: async () => { await hidePanel(); await viewer(path.join(code("acme-shop"), "README.md"), "README.md"); } },
  { folder: "herdr-plus-kanban", keepOverlay: true, run: async () => { await hidePanel(); doCmd("mod.open", { name: "herdr-plus-kanban" }); await sleep(3000); }, after: closeOverlays },
  { folder: "herdr-plus-quick-open", keepOverlay: true, run: async () => { await hidePanel(); doCmd("mod.open", { name: "herdr-plus-quick-open" }); await sleep(3000); }, after: closeOverlays },
  { folder: "herdr-plus-tabs", run: async () => { await panel("files"); doCmd("herdr-plus-tabs.group:group-agent"); await sleep(2000); }, after: closeOverlays },
  { folder: "herdr-plus-pane", run: async () => { await hidePanel(); doCmd("pane.split", { direction: "right", argv: [agent, "copilot", "idle", "Review the checkout PR", "Waiting for your review."] }); await sleep(2500); } },
  { folder: "herdr-plus-pin", run: async () => { await hidePanel(); doCmd("pane.split", { direction: "right", argv: [agent, "copilot", "idle", "Review the checkout PR", "Waiting for your review."] }); await sleep(2500); doCmd("herdr-plus-pane.pin"); await sleep(12000); } },
  { folder: "herdr-plus-spaces", run: async () => { doCmd("space.select", { index: 1 }); await hidePanel(); } },
  { folder: "herdr-plus-agents", run: async () => {
    await hidePanel();
    if (only.length && !only.includes("herdr-plus-pin")) {
      doCmd("pane.split", { direction: "right", argv: [agent, "copilot", "idle", "Review the checkout PR", "Waiting for your review."] });
      await sleep(2500);
      doCmd("herdr-plus-pane.pin");
      await sleep(12000);
    }
  } },
  { folder: "herdr-plus-chrome", run: async () => { await hidePanel(); await sleep(5000); } },
  { folder: "herdr-plus-usage", run: async () => { await hidePanel(); } },
];

export async function runShots() {
  await buildWorld();
  await closeOverlays();
  if (only.length && !only.includes("herdr-plus") && only.some((folder) => SESSION_FOLDERS.has(folder))) await bindSessions();
  for (const s of SHOTS) {
    if (only.length && !only.includes(s.folder)) continue;
    if (s.focus && !focus) { console.log(`skip ${s.folder} (needs --focus)`); continue; }
    await closeOverlays();
    await s.run();
    if (!s.keepOverlay) await closeOverlays();
    await shoot(s.folder);
    await s.after?.();
  }
}
