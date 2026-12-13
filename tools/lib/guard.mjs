// Live-home guard and write audit shared by every tool (plan amendments A4, A5).
// Tools may READ the live Herdr home; they must never WRITE to it unless --i-mean-live is given.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const LIVE_HOME = path.join(os.homedir(), ".config", "herdr-app");

function real(p) {
  let cur = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(cur)) {
    tail.unshift(path.basename(cur));
    const up = path.dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return path.join(fs.realpathSync(cur), ...tail);
}

export function isLiveHome(p) {
  const target = real(p);
  const known = [LIVE_HOME, path.join(os.userInfo().homedir, '.config', 'herdr-app')];
  if (known.some(p => { const live = real(p); return target === live || target.startsWith(live + path.sep); })) return true;
  const shipped = JSON.parse(fs.readFileSync(new URL('../shipped-mods.json', import.meta.url), 'utf8'));
  for (let dir = target;; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'herdr.d.ts')) &&
        (fs.existsSync(path.join(dir, 'layouts', 'main.json')) || shipped.some(id => fs.existsSync(path.join(dir, 'mods', id))))) return true;
    if (path.dirname(dir) === dir) break;
  }
  return false;
}

/** Resolve the Herdr home a tool should write to. Throws when it is the live home without consent. */
export function resolveWriteHome({ home, env = process.env, iMeanLive = false } = {}) {
  const chosen = home ?? env.HERDR_APP_HOME ?? null;
  if (!chosen) {
    throw new Error("No Herdr home given. Pass --home <dir> (or set HERDR_APP_HOME). Refusing to default to the live home.");
  }
  if (isLiveHome(chosen) && !iMeanLive) {
    throw new Error(`Refusing to write to the live Herdr home (${LIVE_HOME}). Pass --i-mean-live only if you really mean it.`);
  }
  return path.resolve(chosen);
}

/** Write-audit: every path a tool writes is appended to the log named by HERDR_PLUS_AUDIT (if set). */
export function auditWrite(file, { env = process.env } = {}) {
  const log = env.HERDR_PLUS_AUDIT;
  if (log) fs.appendFileSync(log, `${new Date().toISOString()}\t${path.resolve(file)}\n`);
}

/** Refuse to write outside `root` (path traversal) and record the write. */
export function guardedPath(root, rel, opts) {
  const abs = path.resolve(root, rel);
  const relToRoot = path.relative(path.resolve(root), abs);
  if (relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
    throw new Error(`Refusing to write outside ${root}: ${rel}`);
  }
  auditWrite(abs, opts);
  return abs;
}
