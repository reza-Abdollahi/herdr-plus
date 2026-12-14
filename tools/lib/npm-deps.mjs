// npm packages for mods that ship a package-lock.json (for example the diagram helper).
// The repo never contains node_modules, so each install must provide them. A --force reinstall moves the
// old mod folder, node_modules included, into the backup; reuse it when the lockfile is unchanged.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { hashFile, safePath } from './hash.mjs';

/** Folders (relative to the mod, '.' for the mod itself) that hold a package-lock.json. */
export const npmDirs = files => files.filter(file => path.posix.basename(file) === 'package-lock.json').map(file => path.posix.dirname(file));

const where = (rel, dir) => dir === '.' ? rel : `${rel}/${dir}`;

/** Folders of an installed mod that still need their packages. */
export function missingNpmDeps({ home, rel, dirs }) {
  return dirs.filter(dir => !fs.existsSync(path.join(safePath(home, where(rel, dir), false), 'node_modules')));
}

/** Provide node_modules for every folder that lacks it. Returns the folders that could not be set up. */
export function ensureNpmDeps({ home, rel, dirs, backupRel, run = spawnSync, env = process.env, out = console }) {
  const failed = [];
  for (const dir of missingNpmDeps({ home, rel, dirs })) {
    const label = where(rel, dir), folder = safePath(home, label, false), modules = path.join(folder, 'node_modules');
    const kept = backupRel && safePath(home, `${backupRel}/${label}`, false);
    const lock = 'package-lock.json';
    if (kept && fs.existsSync(path.join(kept, 'node_modules')) && fs.existsSync(path.join(kept, lock)) && hashFile(path.join(kept, lock)) === hashFile(path.join(folder, lock))) {
      safePath(home, `${label}/node_modules`);
      fs.renameSync(path.join(kept, 'node_modules'), modules);
      out.log(`restored node_modules in ${label} from the backup`);
      continue;
    }
    out.log(`npm ci in ${label} (this can take a minute)`);
    safePath(home, `${label}/node_modules`);
    // The mods render with an installed Chrome, Edge or Chromium, so skip Puppeteer's own browser download.
    const result = run(env.HERDR_PLUS_NPM || 'npm', ['ci', '--no-audit', '--no-fund'], {
      cwd: folder, env: { ...env, PUPPETEER_SKIP_DOWNLOAD: '1' }, encoding: 'utf8', shell: process.platform === 'win32',
    });
    if (result.status === 0 && fs.existsSync(modules)) continue;
    failed.push(label);
    const reason = result.error?.message ?? String(result.stderr ?? '').trim().split('\n').slice(-3).join(' ');
    out.warn(`Warning: npm ci failed in ${label}: ${reason || `exit ${result.status}`}\n  ${rel} will not work until you run: cd '${folder.replaceAll("'", "'\\''")}' && npm ci`);
  }
  return failed;
}
