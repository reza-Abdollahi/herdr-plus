import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWriteHome } from './lib/guard.mjs';
import { listMods, resolveDeps } from './lib/deps.mjs';
import { hashFile, hashTree, ignored, listFiles, makeDir, safePath, sha256, writeFile } from './lib/hash.mjs';
import { mergeKeys, mergeSettings } from './lib/jsonmerge.mjs';
import { ensureNpmDeps, missingNpmDeps, npmDirs } from './lib/npm-deps.mjs';
import { applyLayout } from './build-layout.mjs';

const defaultRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file, fallback = {}) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
const encoded = value => JSON.stringify(value, null, 2) + '\n';

function parse(args) {
  if (args.includes('--help') || args.includes('-h')) { console.log('Usage: install.mjs --home <dir> [--layout | --only <id[,id]>] [--repo <dir>] [--force] [--dry-run] [--allow-snapshot] [--no-deps] [--i-mean-live]'); process.exit(0); }
  const opts = { repo: defaultRepo, only: [] };
  while (args.length) {
    const arg = args.shift();
    if (['--layout', '--dry-run', '--force', '--i-mean-live', '--allow-snapshot', '--no-deps'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--home', '--repo', '--only'].includes(arg) && args.length && !args[0].startsWith('--')) {
      const value = args.shift();
      if (arg === '--only') opts.only.push(...value.split(',')); else opts[arg.slice(2)] = value;
    } else throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  if (!opts.home) throw new Error('--home is required');
  if (!opts.layout && !opts.only.length) throw new Error('Specify --only or --layout');
  if (opts.only.some(id => !id)) throw new Error('Empty mod id');
  return opts;
}

function compatWarning(repo, home) {
  const compat = path.join(repo, 'COMPAT.md');
  if (!fs.existsSync(compat)) return;
  const text = fs.readFileSync(compat, 'utf8');
  const expected = text.match(/(?:app|herdr)[^\n\d]{0,40}(\d+\.\d+\.\d+)/i)?.[1];
  if (!expected) return;
  for (const candidate of ['herdr.d.ts', 'package.json']) {
    const file = safePath(home, candidate, false);
    if (!fs.existsSync(file)) continue;
    const data = fs.readFileSync(file, 'utf8');
    const found = candidate === 'package.json' ? JSON.parse(data).version : data.match(/(?:app|herdr|version)[^\n\d]{0,40}(\d+\.\d+\.\d+)/i)?.[1];
    if (found && found !== expected) console.warn(`Warning: ${candidate} version ${found} differs from tested ${expected}`);
  }
}

function install(opts) {
  const home = resolveWriteHome({ home: opts.home, iMeanLive: opts['i-mean-live'] });
  if (fs.existsSync(home) && !fs.statSync(home).isDirectory()) throw new Error(`Not a home directory: ${home}`);
  const repo = path.resolve(opts.repo), all = listMods(repo);
  const mods = resolveDeps(all, opts.layout ? [...all.keys()] : opts.only);
  const manifestPath = safePath(home, '.herdr-plus/installed.json', false);
  const manifest = readJson(manifestPath);
  const originalManifest = JSON.stringify(manifest);
  manifest.$meta ??= { created: {} };
  manifest.$meta.created ??= {};
  const actions = [], counts = { installed: 0, unchanged: 0, skipped: 0 }, conflicts = [];

  for (const mod of mods) {
    const rel = `mods/${mod.id}`, dest = safePath(home, rel, false);
    const previous = manifest[mod.id];
    const declared = mod.manifest.plus?.userData ?? [], saved = previous?.userData ?? [];
    if (!Array.isArray(declared) || !Array.isArray(saved)) throw new Error(`Invalid plus.userData for ${mod.id}`);
    const userData = [...new Set([...saved, ...declared])];
    if (userData.some(x => typeof x !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(x))) throw new Error(`Invalid plus.userData for ${mod.id}`);
    const filter = { ignore: (name, rel) => ignored(name) || (!rel.includes(path.sep) && userData.includes(name)) };
    const sourceFiles = listFiles(mod.folder, filter);
    let unchanged = false;
    if (fs.existsSync(dest)) {
      if (!fs.statSync(dest).isDirectory()) throw new Error(`Existing target is not a directory: ${rel}`);
      for (const dir of userData) {
        const data = safePath(home, `${rel}/${dir}`, false);
        if (fs.existsSync(data)) {
          if (!fs.statSync(data).isDirectory()) throw new Error(`User data is not a directory: ${dir}`);
          listFiles(data, { ignore: () => false });
        }
      }
      unchanged = hashTree(dest, filter) === hashTree(mod.folder, filter);
      if (!unchanged && !opts.force) throw new Error(`Refusing to overwrite existing folder ${rel}; use --force`);
    }
    const entry = manifest[mod.id] = { version: mod.manifest.version ?? '', files: {}, keys: previous?.keys ?? [], settings: previous?.settings ?? [], viaLayout: opts.layout ? previous ? !!previous.viaLayout : true : false, userData };
    for (const file of sourceFiles) {
      const key = `${rel}/${file}`;
      if (!unchanged || Object.hasOwn(previous?.files ?? {}, key)) entry.files[key] = hashFile(path.join(mod.folder, file));
    }
    actions.push({ type: unchanged ? 'unchanged' : 'copy', rel, mod, sourceFiles, userData, backup: !unchanged && fs.existsSync(dest), npm: npmDirs(sourceFiles) });
    counts[unchanged ? 'unchanged' : 'installed']++;
  }

  let layoutEntry;
  if (opts.layout) {
    const layoutDir = path.join(repo, 'herdr-plus');
    const snapshot = path.join(layoutDir, 'layouts/herdr-plus.json');
    let content = fs.readFileSync(snapshot);
    const main = safePath(home, 'layouts/main.json', false), overlay = path.join(layoutDir, 'overlay.json');
    if (fs.existsSync(main) && fs.existsSync(overlay)) {
      try { content = Buffer.from(encoded(applyLayout(readJson(main), readJson(overlay)))); }
      catch (error) {
        if (!opts['allow-snapshot']) throw new Error(`Layout overlay could not be applied: ${error.message}. Use --allow-snapshot to use the 0.1.21 snapshot.`);
        console.warn(`WARNING: layout overlay could not be applied (${error.message}); using committed 0.1.21 snapshot`);
      }
    }
    const rel = 'layouts/herdr-plus.json', dest = safePath(home, rel, false);
    const exists = fs.existsSync(dest);
    const unchanged = exists && fs.statSync(dest).isFile() && hashFile(dest) === sha256(content);
    if (exists && !unchanged && !opts.force) throw new Error(`Refusing to overwrite existing layout ${rel}; use --force`);
    const previous = manifest.layout;
    layoutEntry = manifest.layout = { version: previous?.version ?? '1', files: !unchanged || Object.hasOwn(previous?.files ?? {}, rel) ? { [rel]: sha256(content) } : {}, keys: previous?.keys ?? [], settings: previous?.settings ?? [] };
    actions.push({ type: unchanged ? 'unchanged' : 'layout', rel, content, backup: exists && !unchanged });
    counts[unchanged ? 'unchanged' : 'installed']++;
  }

  const keyPath = safePath(home, 'keys.json', false), settingsPath = safePath(home, 'settings.json', false);
  const hadKeys = fs.existsSync(keyPath), hadSettings = fs.existsSync(settingsPath);
  let keys = readJson(keyPath), settings = readJson(settingsPath);
  const originalKeys = JSON.stringify(keys), originalSettings = JSON.stringify(settings);
  function addKeys(entry, fragment) {
    manifest.$meta.createdSections ??= [];
    for (const section of Object.keys(fragment)) if (!Object.hasOwn(keys, section) && !manifest.$meta.createdSections.includes(section)) manifest.$meta.createdSections.push(section);
    const result = mergeKeys(keys, fragment);
    keys = result.merged;
    entry.keys.push(...result.added);
    for (const [section, bindings] of Object.entries(fragment)) {
      for (const [key, value] of Object.entries(bindings)) {
        if (JSON.stringify(keys[section]?.[key]) !== JSON.stringify(value)) continue;
        const alreadyOwned = Object.values(manifest).some(item => item && Array.isArray(item.keys) && item.keys.some(binding => binding.section === section && binding.key === key && JSON.stringify(binding.value) === JSON.stringify(value)));
        if (alreadyOwned && !entry.keys.some(binding => binding.section === section && binding.key === key && JSON.stringify(binding.value) === JSON.stringify(value))) entry.keys.push({ section, key, value });
      }
    }
    conflicts.push(...result.conflicts);
  }
  if (opts.layout) {
    const layoutDir = path.join(repo, 'herdr-plus');
    addKeys(layoutEntry, readJson(path.join(layoutDir, 'keys.json')));
    const defaults = readJson(path.join(layoutDir, 'settings.json'));
    manifest.$meta.createdSettingsPaths ??= [];
    if (defaults.layouts?.['herdr-plus']) {
      if (!Object.hasOwn(settings, 'layouts')) manifest.$meta.createdSettingsPaths.push(['layouts']);
      if (!Object.hasOwn(settings.layouts ?? {}, 'herdr-plus')) manifest.$meta.createdSettingsPaths.push(['layouts', 'herdr-plus']);
    }
    const result = mergeSettings(settings, defaults);
    settings = result.merged;
    layoutEntry.settings.push(...result.added);
    manifest.$meta.createdSettingsPaths.push(...result.created);
  }
  for (const mod of mods) {
    const bindings = mod.manifest.plus?.keys ?? {};
    if (Object.keys(bindings).length) addKeys(manifest[mod.id], { [opts.layout ? 'layout:herdr-plus' : 'global']: bindings });
  }
  const keysChanged = originalKeys !== JSON.stringify(keys), settingsChanged = originalSettings !== JSON.stringify(settings);
  if (keysChanged && !hadKeys) manifest.$meta.created['keys.json'] = true;
  if (settingsChanged && !hadSettings) manifest.$meta.created['settings.json'] = true;
  compatWarning(repo, home);
  for (const action of actions) console.log(`${opts['dry-run'] ? 'plan: ' : ''}${action.type === 'unchanged' ? 'unchanged' : 'install'} ${action.rel}${action.backup ? ' (backup existing)' : ''}`);
  for (const conflict of conflicts) console.warn(`Key conflict ${conflict.section} ${conflict.key}: keeping ${JSON.stringify(conflict.existing)}, wanted ${JSON.stringify(conflict.wanted)}`);
  if (opts['dry-run'] && !opts['no-deps']) {
    for (const action of actions) {
      if (!action.npm?.length) continue;
      if (action.backup || missingNpmDeps({ home, rel: action.rel, dirs: action.npm }).length) console.log(`plan: npm packages for ${action.rel} (${action.npm.join(', ')})`);
    }
  }
  console.log(`Summary: installed ${counts.installed}, unchanged ${counts.unchanged}, skipped ${counts.skipped}, key conflicts ${conflicts.length}`);
  if (opts['dry-run']) return;

  if (!fs.existsSync(home)) fs.mkdirSync(safePath(home, '.'));
  let backupRoot;
  for (const action of actions) {
    if (action.type === 'unchanged') continue;
    if (action.backup) {
      if (!backupRoot) {
        const base = `.herdr-plus/backup/${new Date().toISOString().replaceAll(':', '-')}`;
        backupRoot = base;
        for (let n = 1; fs.existsSync(safePath(home, backupRoot, false)); n++) backupRoot = `${base}-${n}`;
      }
      const target = `${backupRoot}/${action.rel}`;
      makeDir(home, path.dirname(target));
      fs.renameSync(safePath(home, action.rel), safePath(home, target));
    }
    if (action.type === 'copy') {
      for (const file of action.sourceFiles) {
        const source = path.join(action.mod.folder, file);
        writeFile(home, `${action.rel}/${file}`, fs.readFileSync(source), { mode: fs.statSync(source).mode & 0o777 });
      }
      if (action.backup) for (const dir of action.userData) {
        const from = safePath(home, `${backupRoot}/${action.rel}/${dir}`, false);
        if (!fs.existsSync(from)) continue;
        if (!fs.statSync(from).isDirectory()) throw new Error(`User data is not a directory: ${dir}`);
        makeDir(home, `${action.rel}/${dir}`);
        for (const file of listFiles(from, { ignore: () => false })) {
          const source = path.join(from, file);
          writeFile(home, `${action.rel}/${dir}/${file}`, fs.readFileSync(source), { mode: fs.statSync(source).mode & 0o777 });
        }
      }
    } else writeFile(home, action.rel, action.content);
  }
  if (keysChanged) writeFile(home, 'keys.json', encoded(keys));
  if (settingsChanged) writeFile(home, 'settings.json', encoded(settings));
  if (originalManifest !== JSON.stringify(manifest)) writeFile(home, '.herdr-plus/installed.json', encoded(manifest));
  if (!opts['no-deps']) {
    for (const action of actions) {
      if (action.npm?.length) ensureNpmDeps({ home, rel: action.rel, dirs: action.npm, backupRel: action.backup ? backupRoot : undefined });
    }
  }
}

try { install(parse(process.argv.slice(2))); } catch (error) { console.error(error.message); process.exitCode = 1; }
