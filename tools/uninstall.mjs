import fs from 'node:fs';
import path from 'node:path';
import { resolveWriteHome } from './lib/guard.mjs';
import { hashFile, listFiles, makeDir, safePath, writeFile } from './lib/hash.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const encoded = value => JSON.stringify(value, null, 2) + '\n';
const USAGE = 'Usage: uninstall.mjs --home <dir> [--only <id[,id]>] [--layout] [--force] [--restore-backup] [--i-mean-live]';
function parse(args) {
  if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
  const opts = { only: [] };
  while (args.length) {
    const arg = args.shift();
    if (['--layout', '--force', '--i-mean-live', '--restore-backup'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--home', '--only'].includes(arg) && args.length && !args[0].startsWith('--')) {
      const value = args.shift();
      if (arg === '--only') opts.only.push(...value.split(',')); else opts.home = value;
    } else throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  if (!opts.home) throw new Error('--home is required');
  return opts;
}
function uninstall(opts) {
  const home = resolveWriteHome({ home: opts.home, iMeanLive: opts['i-mean-live'] });
  const manifestPath = safePath(home, '.herdr-plus/installed.json', false);
  if (!fs.existsSync(manifestPath)) { console.log('Nothing installed'); return; }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const selected = opts.only.length || opts.layout ? [...opts.only, ...(opts.layout ? ['layout', ...Object.keys(manifest).filter(id => manifest[id]?.viaLayout)] : [])] : Object.keys(manifest).filter(id => id !== '$meta');
  const selectedSet = new Set(selected);
  const keyFile = safePath(home, 'keys.json', false), settingsFile = safePath(home, 'settings.json', false);
  const keys = fs.existsSync(keyFile) ? JSON.parse(fs.readFileSync(keyFile, 'utf8')) : null;
  const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : null;
  const originalKeys = JSON.stringify(keys), originalSettings = JSON.stringify(settings);
  const removals = [], directories = new Set(), restore = [];
  console.log('Removing recorded unmodified files; modified files are kept unless --force. User data is always kept.');
  for (const id of new Set(selected)) {
    if (id !== 'layout' && !/^herdr-plus-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error(`Invalid mod id: ${id}`);
    const entry = manifest[id];
    if (!entry) { console.log(`skipped ${id}: not recorded`); continue; }
    const remaining = {};
    const userData = entry.userData ?? [];
    for (const [rel, hash] of Object.entries(entry.files ?? {})) {
      if (id === 'layout' ? rel !== 'layouts/herdr-plus.json' : !rel.startsWith(`mods/${id}/`)) throw new Error(`Invalid recorded path for ${id}: ${rel}`);
      if (id !== 'layout' && userData.some(dir => rel.startsWith(`mods/${id}/${dir}/`))) continue;
      const file = safePath(home, rel, false);
      if (!fs.existsSync(file)) continue;
      if (!fs.statSync(file).isFile()) { remaining[rel] = hash; console.warn(`kept non-file ${rel}`); continue; }
      if (!opts.force && hashFile(file) !== hash) { remaining[rel] = hash; console.warn(`kept modified ${rel}`); continue; }
      removals.push(rel);
      let dir = path.dirname(rel);
      while (dir !== '.' && dir !== 'mods' && dir !== 'layouts') { directories.add(dir); dir = path.dirname(dir); }
    }
    for (const binding of entry.keys ?? []) {
      const stillOwned = Object.entries(manifest).some(([owner, other]) => !selectedSet.has(owner) && Array.isArray(other?.keys) && other.keys.some(item => item.section === binding.section && item.key === binding.key && same(item.value, binding.value)));
      if (!stillOwned && keys?.[binding.section] && Object.hasOwn(keys[binding.section], binding.key) && same(keys[binding.section][binding.key], binding.value)) delete keys[binding.section][binding.key];
    }
    for (const item of entry.settings ?? []) {
      const parts = item.path;
      if (!Array.isArray(parts) || parts[0] !== 'layouts' || parts[1] !== 'herdr-plus' || parts.length < 3) throw new Error('Invalid recorded settings path');
      let parent = settings;
      for (const part of parts.slice(0, -1)) parent = parent?.[part];
      const key = parts.at(-1);
      if (parent && Object.hasOwn(parent, key) && same(parent[key], item.value)) delete parent[key];
    }
    if (Object.keys(remaining).length) manifest[id] = { ...entry, files: remaining, keys: [], settings: [] };
    else delete manifest[id];
    if (!Object.keys(remaining).length) restore.push({ id, userData });
  }
  const meta = manifest.$meta ?? {};
  for (const section of meta.createdSections ?? []) if (keys?.[section] && Object.keys(keys[section]).length === 0) delete keys[section];
  for (const parts of [...(meta.createdSettingsPaths ?? [])].reverse()) {
    let parent = settings;
    for (const part of parts.slice(0, -1)) parent = parent?.[part];
    const key = parts.at(-1), value = parent?.[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0) delete parent[key];
  }
  for (const rel of removals) { fs.unlinkSync(safePath(home, rel)); console.log(`removed ${rel}`); }
  for (const dir of [...directories].sort((a, b) => b.length - a.length)) {
    const abs = safePath(home, dir, false);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory() && fs.readdirSync(abs).length === 0) fs.rmdirSync(safePath(home, dir));
  }
  if (opts['restore-backup'] && !restore.length) console.log('--restore-backup: nothing to restore. It only restores items this run removed.');
  if (opts['restore-backup']) {
    const backupDir = safePath(home, '.herdr-plus/backup', false);
    const backups = fs.existsSync(backupDir) ? fs.readdirSync(backupDir).sort((a, b) => {
      const parse = name => { const match = name.match(/^(.*Z)(?:-(\d+))?$/); return [match?.[1] ?? name, Number(match?.[2] ?? 0)]; };
      const [at, an] = parse(a), [bt, bn] = parse(b);
      return bt.localeCompare(at) || bn - an;
    }) : [];
    for (const { id, userData } of restore) {
      const rel = id === 'layout' ? 'layouts/herdr-plus.json' : `mods/${id}`;
      const sourceRel = backups.map(name => `.herdr-plus/backup/${name}/${rel}`).find(name => fs.existsSync(safePath(home, name, false)));
      if (!sourceRel) continue;
      const source = safePath(home, sourceRel, false);
      const names = fs.statSync(source).isDirectory() ? listFiles(source, { ignore: () => false }) : [''];
      for (const name of names) {
        if (id !== 'layout' && userData.includes(name.split('/')[0])) continue;
        const from = name ? `${sourceRel}/${name}` : sourceRel, to = name ? `${rel}/${name}` : rel;
        if (fs.existsSync(safePath(home, to, false))) { console.warn(`kept existing ${to}; backup not restored`); continue; }
        makeDir(home, path.dirname(to));
        fs.renameSync(safePath(home, from), safePath(home, to));
        console.log(`restored ${to}`);
      }
    }
  }
  function updateJson(rel, value, before) {
    if (JSON.stringify(value) === before) return;
    if (meta.created?.[rel] && value && Object.keys(value).length === 0) {
      fs.unlinkSync(safePath(home, rel)); delete meta.created[rel];
    } else if (value !== null) writeFile(home, rel, encoded(value));
  }
  updateJson('keys.json', keys, originalKeys);
  updateJson('settings.json', settings, originalSettings);
  writeFile(home, '.herdr-plus/installed.json', encoded(manifest));
  console.log(`Summary: removed ${removals.length} recorded files`);
}
try { uninstall(parse(process.argv.slice(2))); } catch (error) { console.error(error.message); process.exitCode = 1; }
