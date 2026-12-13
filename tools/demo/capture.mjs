#!/usr/bin/env node
// Library for run.mjs: takes privacy-safe screenshots of Herdr Plus from an ISOLATED scratch Herdr (own HOME, own herdr-core, own app home).
//   node tools/demo/run.mjs [--only <folder,folder>] [--out <dir>] [--keep] [--size 1500x940] [--base /tmp/hpd]
// Nothing of the real Herdr home or the real herdr-core is read or written: the scratch app runs with HOME, XDG_*,
// HERDR_APP_HOME and its core state under <base> (a SHORT path: unix sockets are limited to ~100 bytes).
// Only the processes started here are stopped. Every shot comes from fictional data made by make-demo-data.mjs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { guardedPath } from "../lib/guard.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const base = path.resolve(opt("--base", "/tmp/hpd"));
const out = path.resolve(opt("--out", path.join(base, "shots")));
const only = opt("--only", "")?.split(",").filter(Boolean) ?? [];
const [W, H] = opt("--size", "1500x940").split("x").map(Number);
const realHome = os.userInfo().homedir;
const MARK = path.join(base, ".hp-demo");

if (base.length > 24) throw new Error("--base must be short (socket path limit)");
if (fs.existsSync(base) && !fs.existsSync(MARK)) throw new Error(`${base} exists and is not a demo directory; refusing to touch it`);

const home = path.join(base, "h");
const appHome = path.join(home, ".config", "herdr-app");
const env = {
  ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), XDG_STATE_HOME: path.join(home, ".local/state"),
  XDG_DATA_HOME: path.join(home, ".local/share"), HERDR_APP_HOME: appHome, PATH: `${path.join(home, ".local/bin")}:${process.env.PATH}`,
};
delete env.HC_TERMINAL_SOCKET; delete env.HC_TERMINAL_ID; delete env.HERDR_PLUS_AUDIT;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, a, o = {}) => spawnSync(cmd, a, { env, encoding: "utf8", ...o });
const herdr = (...a) => sh("herdr-app", a);
const doCmd = (name, json) => { const r = herdr("do", name, ...(json ? [JSON.stringify(json)] : [])); if (r.status !== 0) console.error(`  ! ${name} failed: ${(r.stderr || r.stdout).slice(0, 200)}`); return r; };
const status = () => { const r = herdr("status"); try { return JSON.parse(r.stdout); } catch { return null; } };

let appProc = null;
async function waitFor(fn, ms, what) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(400); } throw new Error(`timeout: ${what}`); }

const CART = `// Acme Shop: the shopping cart (fictional demo code).
export function createCart() {
  return { items: [], coupon: null };
}

export function addItem(cart, sku, price, quantity = 1) {
  const existing = cart.items.find((item) => item.sku === sku);
  if (existing) existing.quantity += quantity;
  else cart.items.push({ sku, price, quantity });
  return cart;
}

export function removeItem(cart, sku) {
  cart.items = cart.items.filter((item) => item.sku !== sku);
  return cart;
}

export function subtotal(cart) {
  return cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function total(cart, taxRate = 0.15) {
  const discount = cart.coupon === "WELCOME10" ? subtotal(cart) * 0.1 : 0;
  return Math.round((subtotal(cart) - discount) * (1 + taxRate) * 100) / 100;
}
`;
const CHECKOUT = `import { total } from "./cart.js";

// Guest checkout: no account needed, only an email for the receipt.
export function checkoutAsGuest(cart, email) {
  if (!email.includes("@")) throw new Error("A valid email is required");
  if (cart.items.length === 0) throw new Error("The cart is empty");
  return { email, amount: total(cart), status: "pending" };
}
`;

function enrichDemoRepo() {
  const repo = path.join(home, "code", "acme-shop");
  fs.writeFileSync(path.join(repo, "src", "cart.js"), CART);
  const git = (...a) => spawnSync("git", ["-c", "user.name=Demo User", "-c", "user.email=demo@example.com", ...a], { cwd: repo, encoding: "utf8" });
  git("add", "src/cart.js");
  git("commit", "-m", "Add the shopping cart module");
  fs.writeFileSync(path.join(repo, "src", "checkout.js"), CHECKOUT);
  fs.writeFileSync(path.join(repo, "README.md"), "# Acme Shop\n\nA small demo storefront (fictional).\n\n## Features\n\n- Shopping cart with coupon codes\n- Guest checkout\n- Order summary\n\n## Try it\n\n```sh\nnpm install\nnpm test\n```\n\nSee [the cart](src/cart.js) and [checkout](src/checkout.js) for the main logic.\n");
  fs.writeFileSync(path.join(repo, "src", "cart.js"), `${CART}\nexport function clear(cart) {\n  cart.items = [];\n  cart.coupon = null;\n  return cart;\n}\n`);
}

function setup() {
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  fs.writeFileSync(MARK, "herdr plus demo scratch directory\n");
  const gen = spawnSync(process.execPath, [path.join(root, "tools/demo/make-demo-data.mjs"), "--home", home], { encoding: "utf8" });
  if (gen.status !== 0) throw new Error(`demo data failed: ${gen.stderr}`);
  enrichDemoRepo();
  for (const d of [".local/share", ".local/state", ".local/bin", ".config"]) fs.mkdirSync(path.join(home, d), { recursive: true });
  const core = path.join(realHome, ".local/share/herdr-core");
  fs.symlinkSync(core, path.join(home, ".local/share/herdr-core"));
  fs.symlinkSync(path.join(core, "current/Contents/MacOS/herdr-core"), path.join(home, ".local/bin/hc"));
  fs.mkdirSync(appHome, { recursive: true });
  fs.writeFileSync(path.join(appHome, "seen.json"), JSON.stringify(["frame-welcome", "frame-whatsnew", "frame-feedback", "frame-palette", "frame-settings"]));
  fs.writeFileSync(path.join(appHome, "window.json"), JSON.stringify({ state: "normal", bounds: [30, 30, W, H] }));
  fs.writeFileSync(path.join(appHome, "update-notes.json"), JSON.stringify({ last_run: "0.1.21", presented: ["0.1.17", "0.1.19"] }));
  fs.writeFileSync(path.join(base, "env.sh"), [`export HOME=${home} XDG_CONFIG_HOME=${env.XDG_CONFIG_HOME} XDG_STATE_HOME=${env.XDG_STATE_HOME} XDG_DATA_HOME=${env.XDG_DATA_HOME} HERDR_APP_HOME=${appHome}`, `export PATH=${path.join(home, ".local/bin")}:$PATH`, "unset HC_TERMINAL_SOCKET HC_TERMINAL_ID HERDR_PLUS_AUDIT", ""].join("\n"));
  fs.writeFileSync(path.join(appHome, "shared.json"), JSON.stringify({ "herdr-plus.toolbar.density": "normal", "frame.welcomed": "finished", "workspace.panels": ["files", "changes"] }));
  fs.writeFileSync(path.join(base, "fake-agent.sh"), `#!/bin/sh
# fake-agent.sh <app> <state> <title> <msg> : reports a status (OSC 7501) and prints a few fictional lines
b64() { printf %s "$1" | base64 | tr -d '\\n'; }
printf '\\033]7501;state=%s:app=%s:title=%s:msg=%s\\033\\\\' "$2" "$1" "$(b64 "$3")" "$(b64 "$4")"
printf '\\n  %s · %s\\n\\n  > %s\\n\\n  %s\\n\\n' "$1" "$2" "$3" "$4"
exec sleep 100000
`, { mode: 0o755 });
}

async function launch() {
  const bin = "/Applications/Herdr.app/Contents/MacOS/Herdr";
  const log = fs.openSync(path.join(base, "app.log"), "w");
  appProc = spawn(bin, [], { env, detached: true, stdio: ["ignore", log, log] });
  appProc.unref();
  await waitFor(() => status(), 40_000, "scratch Herdr window");
  await sleep(2500);
}

function seedKanban() {
  const now = new Date().toISOString();
  const card = (id, title, description, status, extra = {}) => ({ id, title, description, agentKey: "claude", agentName: "Claude Code", agentArgv: ["claude"], model: "auto", spaceId: "", folder: path.join(home, "code", "acme-shop"), machine: null, launchMode: "tab", worktreeBranch: "", sessionProfile: "interactive-assisted", status, blockReason: "", blockSource: "", runId: "", terminal: "", paneId: "", tabId: "", activity: "", sessionId: "", sessionFolder: "", liveTitle: "", archived: false, createdAt: now, updatedAt: now, startedAt: "", lastObservedAt: "", monitorError: "", ...extra });
  const board = { version: 1, id: "personal", title: "Agent board", revision: 6, cards: [
    card("k1", "Document the search API", "Write the endpoint reference for /search and add three examples.", "backlog", { folder: path.join(home, "code", "docs-site"), agentKey: "opencode", agentName: "OpenCode" }),
    card("k2", "Add gift-card payments", "Allow a gift code at checkout and show the remaining balance.", "ready"),
    card("k3", "Fix flaky cart test", "The cart total test fails about one run in ten. Find the race.", "ready", { folder: path.join(home, "code", "notes-app"), agentKey: "copilot", agentName: "GitHub Copilot" }),
    card("k4", "Add guest checkout", "Let a visitor pay with only an email address.", "running", { activity: "working", liveTitle: "Add guest checkout" }),
    card("k5", "Draft release notes", "Summarise this week's merged changes for the 1.4 release.", "blocked", { blockReason: "Waiting for the final changelog entry.", blockSource: "user" }),
    card("k6", "Remove the legacy price table", "The table is unused since 1.2; delete it and its migration.", "done"),
  ] };
  const dir = path.join(appHome, "data", "herdr-plus-kanban");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "personal.json"), `${JSON.stringify(board, null, 2)}\n`);
}

function installHerdrPlus() {
  const r = spawnSync(process.execPath, [path.join(root, "tools/install.mjs"), "--home", appHome, "--layout", "--force", "--i-mean-live"], { encoding: "utf8", env: { ...process.env, HERDR_PLUS_AUDIT: "" } });
  if (r.status !== 0) throw new Error(`install failed: ${r.stderr || r.stdout}`);
  seedKanban();
  // The diagram panels list archived generator sessions through a Node helper that needs its npm packages (Chromium is not needed for the panel).
  const helper = path.join(appHome, "mods/herdr-plus-diagrams/helper");
  if (fs.existsSync(path.join(helper, "package-lock.json"))) {
    const npm = spawnSync("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: helper, env: { ...env, PUPPETEER_SKIP_DOWNLOAD: "1", PUPPETEER_SKIP_CHROMIUM_DOWNLOAD: "1" }, encoding: "utf8" });
    if (npm.status !== 0) console.error(`  ! npm ci failed (diagram panels will show an error): ${npm.stderr.slice(0, 200)}`);
  }
}

function killScratch() {
  // Every process started for this demo names the scratch home (the real herdr-core never does).
  const list = spawnSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).stdout.split("\n");
  let killed = 0;
  for (const line of list) {
    const m = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!m || Number(m[1]) === process.pid || !/herdr|Herdr|\/hc\b|\.local\/bin\/hc/.test(m[2])) continue;
    const env = spawnSync("ps", ["eww", "-p", m[1]], { encoding: "utf8" }).stdout;
    // The launchd-started core runs with a sanitised environment but its command line names the scratch hc binary.
    if (m[2].includes(`${home}/.local/`) || env.includes(`HOME=${home} `) || env.includes(`HOME=${home}\n`)) { try { process.kill(Number(m[1])); killed++; } catch {} }
  }
  return killed;
}

async function stop() {
  herdr("do", "app.quit");
  await sleep(1500);
  if (appProc?.pid) { try { process.kill(appProc.pid); } catch {} }
  sh("hc", ["server", "stop"]);
  for (let i = 0; i < 4; i++) { await sleep(1500); if (!killScratch() && i > 0) break; }
}

function frontApp() {
  const r = spawnSync("osascript", ["-e", 'tell application "System Events" to get name of first application process whose frontmost is true'], { encoding: "utf8" });
  return r.stdout.trim() || null;
}
function bringToFront() {
  if (!appProc?.pid) return;
  spawnSync("osascript", ["-e", `tell application "System Events" to set frontmost of (first application process whose unix id is ${appProc.pid}) to true`], { encoding: "utf8" });
}
function restoreFront(name) {
  if (name) spawnSync("osascript", ["-e", `tell application "${name}" to activate`], { encoding: "utf8" });
}

export { frontApp, bringToFront, restoreFront, args, setup, launch, installHerdrPlus, stop, doCmd, herdr, status, sleep, env, home, appHome, base, out, root, W, H, only, waitFor, sh };
