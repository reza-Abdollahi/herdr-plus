#!/usr/bin/env node
// One-off, repeatable import of the author's live Herdr mods into this repo, renamed per tools/rename-map.json.
// READS the Herdr home (default: the live one) and WRITES only below --to.
import fs from "node:fs";
import path from "node:path";
import { LIVE_HOME, guardedPath, isLiveHome } from "./lib/guard.mjs";
import { rewrite, findBareOldIds } from "./lib/rename.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const from = path.resolve(opt("--from", LIVE_HOME));
const to = path.resolve(opt("--to", process.cwd()));
const only = opt("--only", "")?.split(",").filter(Boolean) ?? [];
if (isLiveHome(to)) { console.error("Refusing: --to resolves to the live Herdr home."); process.exit(1); }

const map = JSON.parse(fs.readFileSync(new URL("./rename-map.json", import.meta.url), "utf8"));
const SKIP_DIRS = new Set(["node_modules", "__pycache__", ".pytest_cache", ".git"]);
const SKIP_FILE = /(\.orig|\.bak|\.error|\.DS_Store)$|^gpui-kit\.d\.ts$|^jsconfig\.json$|^\.cache-.*\.json$/;
const TEST_FILE = /\.test\.(mjs|js)$|^test_.*\.py$/;
const TEXT = /\.(js|mjs|json|md|py|txt|svg|toml|ya?ml)$/;
const SHIPPED_ICON_OWNERS = new Set(["workspace-chrome", "files", "changes", "pane", "spaces", "agents", "tabs", "sheet-side", "sheet-tabs", "sheet-pane", "menu", "new-menu"]);

function walk(dir, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...walk(path.join(dir, e.name), path.join(rel, e.name))); }
    else if (e.isFile() && !SKIP_FILE.test(e.name)) out.push(path.join(rel, e.name));
  }
  return out;
}

const report = { mods: {}, bare: {}, shippedIcons: {}, foreignAssets: {} };

function put(rel, data) {
  const target = guardedPath(to, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
}

for (const [oldId, newId] of Object.entries(map.mods)) {
  if (only.length && !only.includes(oldId) && !only.includes(newId)) continue;
  const src = path.join(from, "mods", oldId);
  if (!fs.existsSync(src)) { console.error(`missing ${src}`); process.exitCode = 1; continue; }
  const files = walk(src);
  const modFiles = new Set(files.filter((f) => !TEST_FILE.test(path.basename(f)) && !f.split(path.sep).includes("fixtures")));
  const stats = { files: 0, tests: 0, icons: 0 };
  for (const rel of files) {
    const abs = path.join(src, rel);
    const isTest = TEST_FILE.test(path.basename(rel)) || rel.split(path.sep).includes("fixtures");
    const dest = isTest ? path.join(newId, "tests", rel) : path.join(newId, "mods", newId, rel);
    if (!TEXT.test(rel)) { const t = guardedPath(to, dest); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(abs, t); stats[isTest ? "tests" : "files"]++; continue; }
    let text = fs.readFileSync(abs, "utf8");
    text = rewrite(text, map, { kind: rel.endsWith(".json") ? "json" : "js" });
    text = text.replaceAll(`mods/${oldId}/`, `mods/${newId}/`);
    text = text.replace(/mods\/([a-z0-9-]+)\/([A-Za-z0-9_.-]+\.svg)/g, (m, owner, file) => {
      if (!SHIPPED_ICON_OWNERS.has(owner)) return m;
      const iconSrc = path.join(from, "mods", owner, file);
      if (!fs.existsSync(iconSrc)) return m;
      const iconRel = path.join(newId, "mods", newId, "icons", file);
      const target = guardedPath(to, iconRel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(iconSrc, target);
      (report.shippedIcons[newId] ??= new Set()).add(`${owner}/${file}`);
      stats.icons++;
      return `mods/${newId}/icons/${file}`;
    });
    if (isTest) {
      const nonTestTarget = (name) => modFiles.has(name.replace(/^\.\//, "")) ? `../mods/${newId}/${name.replace(/^\.\//, "")}` : null;
      text = text.replace(/new URL\((["'])(\.\/)?([A-Za-z0-9_.\/-]+)\1,\s*import\.meta\.url\)/g, (m, q, dot, name) => { const t = nonTestTarget(name); return t ? `new URL(${q}${t}${q}, import.meta.url)` : m; });
      text = text.replace(/path\.join\(__dirname,\s*(["'])([A-Za-z0-9_.\/-]+)\1\)/g, (m, q, name) => { const t = nonTestTarget(name); return t ? `path.join(__dirname, ${q}${t}${q})` : m; });
      text = text.replace(/from\s+(["'])\.\/([A-Za-z0-9_.\/-]+)\1/g, (m, q, name) => { const t = nonTestTarget(name); return t ? `from ${q}${t}${q}` : m; });
      text = text.replace(/import\((["'])\.\/([A-Za-z0-9_.\/-]+)\1\)/g, (m, q, name) => { const t = nonTestTarget(name); return t ? `import(${q}${t}${q})` : m; });
    }
    for (const m of text.matchAll(/mods\/(gitview[a-z-]*|redline|cockpit|win98)\/[A-Za-z0-9_.\/-]+/g)) (report.foreignAssets[newId] ??= new Set()).add(m[0]);
    const bare = findBareOldIds(text, map);
    if (bare.length) (report.bare[`${newId}/${rel}`] ??= []).push(...bare.map((b) => b.token));
    put(dest, text);
    stats[isTest ? "tests" : "files"]++;
  }
  const modJson = path.join(newId, "mods", newId, "mod.json");
  const mj = JSON.parse(fs.readFileSync(path.join(to, modJson), "utf8"));
  mj.version ??= "0.1.0";
  put(modJson, `${JSON.stringify(mj, null, 2)}\n`);
  report.mods[newId] = stats;
  console.log(`${oldId} -> ${newId}: ${stats.files} files, ${stats.tests} tests, ${stats.icons} icon rewrites`);
}

const reportOut = guardedPath(to, ".local/import-report.json");
fs.mkdirSync(path.dirname(reportOut), { recursive: true });
fs.writeFileSync(reportOut, JSON.stringify(report, (k, v) => (v instanceof Set ? [...v] : v), 2));
console.log(`report: ${reportOut}`);
