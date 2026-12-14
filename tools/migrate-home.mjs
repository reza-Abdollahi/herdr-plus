#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resolveWriteHome } from './lib/guard.mjs';
import { listMods, resolveDeps } from './lib/deps.mjs';
import { hashFile, listFiles, makeDir, safePath, writeFile } from './lib/hash.mjs';
import { rewrite } from './lib/rename.mjs';
import { mergeKeys } from './lib/jsonmerge.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const map = JSON.parse(fs.readFileSync(path.join(root, 'tools/rename-map.json')));
const shippedMods = new Set(JSON.parse(fs.readFileSync(path.join(root, 'tools/shipped-mods.json'))));
const encoded = value => JSON.stringify(value, null, 2) + '\n';
const excluded = name => ['node_modules', '__pycache__', '.DS_Store'].includes(name);
const exists = file => fs.existsSync(file);
const get = (home, rel) => safePath(home, rel, false);
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const q = s => `'${s.replaceAll("'", "'\\''")}'`;

function parse(args) {
  const o = { repo: root };
  while (args.length) {
    const a = args.shift();
    if (['--apply', '--remove-old', '--i-mean-live'].includes(a)) o[a.slice(2)] = true;
    else if (['--home', '--repo', '--private-repo', '--undo'].includes(a) && args.length && !args[0].startsWith('--')) o[a.slice(2)] = args.shift();
    else if (a === '--help') { console.log('Usage: migrate-home.mjs --home <dir> [--repo <dir>] [--private-repo <dir>] [--apply] [--remove-old] [--i-mean-live] | --home <dir> --undo <backup-dir> [--i-mean-live]'); process.exit(0); }
    else throw new Error(`Unknown or incomplete option: ${a}`);
  }
  if (!o.home) throw new Error('--home is required');
  if (o['remove-old'] && !o.apply) throw new Error('--remove-old requires --apply');
  if (o.undo && (o.apply || o['remove-old'])) throw new Error('--undo cannot be combined with --apply or --remove-old');
  return o;
}

// Every candidate is recorded before the installer or migration writes anything.
function inventory(home, rel, result, ignore = () => false) {
  const file = get(home, rel);
  if (!exists(file)) return;
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink()) throw new Error(`Refusing symlink: ${file}`);
  if (stat.isDirectory()) {
    result.dirs[rel] = stat.mode & 0o777;
    for (const entry of fs.readdirSync(file).sort()) if (!ignore(entry)) inventory(home, path.join(rel, entry), result, ignore);
  } else if (stat.isFile()) result.files[rel] = stat.mode & 0o777;
  else throw new Error(`Unsupported file: ${file}`);
}

function treeSignature(home, rel) {
  const tree = { files: {}, dirs: {} };
  inventory(home, rel, tree);
  return JSON.stringify({
    dirs: Object.entries(tree.dirs).map(([name, mode]) => [name.slice(rel.length), mode]),
    files: Object.entries(tree.files).map(([name, mode]) => [name.slice(rel.length), mode, hashFile(get(home, name))]),
  });
}

function hasRemovable(home, rel) {
  const dir = get(home, rel);
  if (!fs.statSync(dir).isDirectory()) return { changed: true, canEmpty: true };
  let canEmpty = true, changed = false;
  for (const entry of fs.readdirSync(dir)) {
    if (excluded(entry)) { canEmpty = false; continue; }
    const child = path.join(rel, entry), stat = fs.lstatSync(get(home, child));
    if (stat.isSymbolicLink()) throw new Error(`Refusing symlink: ${child}`);
    if (stat.isDirectory()) {
      const state = hasRemovable(home, child);
      changed ||= state.changed;
      canEmpty &&= state.canEmpty;
    } else changed = true;
  }
  return { changed: changed || canEmpty, canEmpty };
}

function removeFile(home, rel) {
  const file = get(home, rel);
  if (exists(file)) { if (!fs.lstatSync(file).isFile()) throw new Error(`Not a file: ${file}`); fs.unlinkSync(safePath(home, rel)); }
}
function removeEmpty(home, rel) {
  const dir = get(home, rel);
  if (exists(dir) && fs.statSync(dir).isDirectory() && !fs.readdirSync(dir).length) fs.rmdirSync(safePath(home, rel));
}

// Only discard the listed leftovers; symlinks and other entries keep the mod directory.
function ignoredModTree(home, rel) {
  if (!exists(get(home, rel))) return null;
  const tree = { files: {}, dirs: {} };
  function visit(dir) {
    for (const entry of fs.readdirSync(get(home, dir), { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (entry.isSymbolicLink() || entry.name === 'node_modules') return false;
      if (entry.isDirectory() && ['__pycache__', '.pytest_cache'].includes(entry.name)) {
        try { inventory(home, child, tree); } catch { return false; }
      } else if (entry.isDirectory()) {
        if (!fs.readdirSync(get(home, child)).length || !visit(child)) return false;
        tree.dirs[child] = fs.statSync(get(home, child)).mode & 0o777;
      } else if (entry.isFile() && ['.DS_Store', 'gpui-kit.d.ts', 'jsconfig.json'].includes(entry.name)) {
        inventory(home, child, tree);
      } else return false;
    }
    return true;
  }
  return visit(rel) ? tree : null;
}
function depth(a, b) { return b.split(path.sep).length - a.split(path.sep).length; }
function undo(home, backup) {
  const rel = path.relative(home, path.resolve(backup));
  if (!rel.startsWith('.herdr-plus/backup/migrate-') || rel.includes('..')) throw new Error('Backup must be a migration backup inside the selected home');
  const record = json(get(home, path.join(rel, 'migration.json')));
  if (record.version !== 1 || !Array.isArray(record.createdFiles) || !record.before?.files || !record.before?.dirs || !Array.isArray(record.createdDirs)) throw new Error('Invalid migration record');
  // Validate all paths and backup files before changing the home.
  for (const item of [...record.createdFiles, ...record.createdDirs, ...Object.keys(record.before.files), ...Object.keys(record.before.dirs)]) {
    if (!item || item.startsWith('.herdr-plus/backup/') || path.isAbsolute(item)) throw new Error(`Invalid record path: ${item}`);
    get(home, item);
  }
  for (const item of Object.keys(record.before.files)) if (!fs.statSync(get(home, path.join(rel, item))).isFile()) throw new Error(`Missing backup: ${item}`);
  for (const item of record.createdFiles) removeFile(home, item);
  for (const item of Object.keys(record.before.dirs).sort((a, b) => -depth(a, b))) makeDir(home, item);
  for (const [item, mode] of Object.entries(record.before.files)) {
    writeFile(home, item, fs.readFileSync(get(home, path.join(rel, item))), { mode });
    fs.chmodSync(safePath(home, item), mode);
  }
  for (const [item, mode] of Object.entries(record.before.dirs)) fs.chmodSync(safePath(home, item), mode);
  for (const item of record.createdDirs.sort(depth)) removeEmpty(home, item);
  console.log(`Restored migration from ${path.resolve(backup)}. Backup retained.`);
}

function translate(value, ids, context, changes, at = '') {
  if (Array.isArray(value)) return value.map((v, i) => translate(v, ids, context, changes, `${at}/${i}`));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      const newKey = context === 'settings' && Object.hasOwn(ids, key) && !Object.hasOwn(value, ids[key]) ? ids[key] : key;
      if (newKey !== key) changes.push(`${at}/${key} -> ${newKey}`);
      out[newKey] = translate(val, ids, context, changes, `${at}/${key}`);
    }
    return out;
  }
  if (typeof value !== 'string') return value;
  const eligible = context === 'settings' || /(?:^|\/)(?:content\/mod|props\/.*(?:mod|include)|props\/mod|props\/include)(?:\/\d+)?$/i.test(at);
  let next = eligible && Object.hasOwn(ids, value) ? ids[value] : value;
  if (context === 'keys' || (context === 'layout' && at.includes('/props/'))) next = JSON.parse(rewrite(JSON.stringify(next), { mods: ids, private: {}, sharedKeys: {} }, { kind: 'json' }));
  if (next !== value) changes.push(`${at}: ${value} -> ${next}`);
  return next;
}

function translateKeys(value, ids, changes, report = false) {
  const keys = translate(value, ids, 'keys', changes);
  for (const [old, next] of Object.entries(ids)) {
    const from = `mod:${old}`, to = `mod:${next}`;
    if (from === to || !Object.hasOwn(keys, from)) continue;
    const result = mergeKeys(keys, { [to]: keys[from] });
    const remaining = {};
    for (const conflict of result.conflicts) {
      remaining[conflict.key] = keys[from][conflict.key];
      if (report) console.warn(`Key section conflict ${from} -> ${to} ${conflict.key}: keeping both`);
    }
    if (Object.keys(remaining).length) result.merged[from] = remaining;
    else delete result.merged[from];
    changes.push(`keys ${from} -> ${to}${result.conflicts.length ? ' (conflicts kept in old section)' : ''}`);
    Object.assign(keys, result.merged);
    if (!Object.hasOwn(result.merged, from)) delete keys[from];
  }
  return keys;
}

function translateSnapshot(value, ids, changes, at = '') {
  if (Array.isArray(value)) return value.map((v, i) => translateSnapshot(v, ids, changes, `${at}/${i}`));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (key === 'mod' && typeof val === 'string' && Object.hasOwn(ids, val)) {
      out[key] = ids[val];
      if (out[key] !== val) changes.push(`${at}/mod: ${val} -> ${out[key]}`);
    } else out[key] = translateSnapshot(val, ids, changes, `${at}/${key}`);
  }
  return out;
}

function installer(home, repo, ids, opts, dry) {
  const args = [path.join(root, 'tools/install.mjs'), '--home', home, '--repo', repo, '--only', ids.join(',')];
  if (dry) args.push('--dry-run');
  if (opts['i-mean-live']) args.push('--i-mean-live');
  const r = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  if (r.status !== 0) throw new Error(`Installer failed for ${repo}${r.error ? `: ${r.error.message}` : ''}`);
  return r.stdout;
}

function layoutBlocks(value, result = []) {
  if (!value || typeof value !== 'object') return result;
  if (value.type === 'block' && typeof value.id === 'string') result.push(value);
  for (const child of Object.values(value)) layoutBlocks(child, result);
  return result;
}

function wireToolbar(layout, reference, installed, rel) {
  const blocks = layoutBlocks(layout), actions = [];
  if (!blocks.some(block => block.content?.mod === 'herdr-plus-tabs')) return actions;
  for (const block of blocks) {
    const source = reference.get(block.id), plus = source?.content?.props?.plus;
    if (typeof block.content?.mod !== 'string' || !plus || typeof plus !== 'object' || Array.isArray(plus)) continue;
    const content = block.content;
    if (!Object.hasOwn(content, 'props')) content.props = {};
    const props = content.props;
    if (!props || typeof props !== 'object' || Array.isArray(props)) { actions.push(`${rel}: ${block.id} has non-object props; kept as is`); continue; }
    const isTabs = block.id === 'tabs' && content.mod === 'herdr-plus-tabs';
    const includes = isTabs && Array.isArray(plus.include) ? plus.include.filter(id => typeof id === 'string' && installed(id)) : [];
    if (!Object.hasOwn(props, 'plus')) {
      props.plus = structuredClone(plus);
      if (isTabs && Array.isArray(props.plus.include)) props.plus.include = includes;
      actions.push(`${rel}: add plus wiring to ${block.id}`);
    } else if (isTabs && props.plus && typeof props.plus === 'object' && !Array.isArray(props.plus) && includes.length) {
      if (!Object.hasOwn(props.plus, 'include')) {
        props.plus.include = [...new Set(includes)];
        actions.push(`${rel}: add tabs include ${props.plus.include.join(', ')}`);
      } else if (Array.isArray(props.plus.include)) {
        const missing = includes.filter(id => !props.plus.include.includes(id));
        if (missing.length) {
          props.plus.include.push(...new Set(missing));
          actions.push(`${rel}: add tabs include ${missing.join(', ')}`);
        }
      } else actions.push(`${rel}: tabs include is not an array; kept as is`);
    }
  }
  return actions;
}

function toolbarWarnings(home, layouts, keys, mods, ids) {
  const bindings = new Set(), blocks = [], repoIds = new Set(mods.map(mod => mod.id));
  function keyValues(value) {
    if (typeof value === 'string') bindings.add(value);
    else if (value && typeof value === 'object') for (const child of Object.values(value)) keyValues(child);
  }
  function layoutNodes(value) {
    if (!value || typeof value !== 'object') return;
    if (typeof value.id === 'string') bindings.add(value.id);
    if (typeof value.id === 'string' && typeof value.content?.mod === 'string') blocks.push(value);
    for (const child of Object.values(value)) layoutNodes(child);
  }
  keyValues(keys);
  for (const layout of layouts) layoutNodes(layout);
  const tabs = Object.entries(ids).filter(([, next]) => next === 'herdr-plus-tabs').flat();
  const warnings = new Set();
  for (const block of blocks) {
    const id = block.content.mod;
    if (repoIds.has(id) || shippedMods.has(id) || block.content.props?.plus?.toolbar || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id)) continue;
    if (!tabs.some(tabsId => bindings.has(`${tabsId}.panel:${block.id}`))) continue;
    try {
      const file = get(home, `mods/${id}/mod.json`);
      if (exists(file) && !json(file).plus?.toolbar) warnings.add(`WARN ${id} has no plus.toolbar: its tab-bar button will not appear; add a plus.toolbar to its mod.json (see docs/extend.md)`);
    } catch (error) {
      warnings.add(`WARN ${id}: could not inspect mod.json: ${error.message}`);
    }
  }
  return [...warnings];
}

function migrate(o) {
  const home = resolveWriteHome({ home: o.home, iMeanLive: o['i-mean-live'] });
  if (o.undo) return undo(home, o.undo);
  if (!exists(home) || !fs.statSync(home).isDirectory()) throw new Error('Home must be an existing directory');
  const privateRepo = o['private-repo'] ? path.resolve(o['private-repo']) : null;
  // A companion repo lists its own old-to-new ids in tools/rename-map.private.json ({ "mods": { "<old>": "<new>" } }) and holds one folder per mod.
  const privateFile = privateRepo && path.join(privateRepo, 'tools/rename-map.private.json');
  const privateMods = privateFile && exists(privateFile) ? json(privateFile).mods ?? {} : {};
  const privateIds = privateRepo ? fs.readdirSync(privateRepo).filter(d => /^herdr-plus-[a-z0-9-]+$/.test(d) && exists(path.join(privateRepo, d, 'mods', d))) : [];
  const ids = { ...map.mods, ...privateMods };
  const repos = [{ repo: path.resolve(o.repo), ids: Object.values(map.mods) }];
  if (privateRepo) repos.push({ repo: privateRepo, ids: privateIds });
  if (privateRepo && !Object.keys(privateMods).length) console.warn('The companion repo has no tools/rename-map.private.json; old private ids and data will not be renamed or removed.');
  const installed = exists(get(home, '.herdr-plus/installed.json')) ? json(get(home, '.herdr-plus/installed.json')) : {};
  let installNeeded = false;
  const mods = [];
  console.log('1. Detect existing mods, data, settings, bindings, layouts and installer manifest.');
  for (const [old, next] of Object.entries(ids)) {
    for (const dir of ['mods', 'data']) if (exists(get(home, `${dir}/${old}`))) console.log(`   found ${dir}/${old}${exists(get(home, `${dir}/${next}`)) ? `; ${dir}/${next} exists` : ''}`);
  }
  for (const item of repos) {
    item.mods = resolveDeps(listMods(item.repo), item.ids);
    mods.push(...item.mods);
    const out = installer(home, item.repo, item.ids, o, true);
    if (/^plan: install /m.test(out) || item.mods.some(mod => !installed[mod.id])) installNeeded = true;
  }
  const keyFile = get(home, 'keys.json');
  const oldKeys = exists(keyFile) ? json(keyFile) : {};
  let keys = oldKeys;
  for (const mod of mods) {
    const result = mergeKeys(keys, { global: mod.manifest.plus?.keys ?? {} });
    if (result.added.length) installNeeded = true;
    keys = result.merged;
  }
  const referenceBlocks = new Map();
  for (const block of layoutBlocks(json(path.join(path.resolve(o.repo), 'herdr-plus/layouts/herdr-plus.json')))) {
    if (referenceBlocks.has(block.id)) referenceBlocks.set(block.id, null);
    else referenceBlocks.set(block.id, block);
  }
  const repoIds = new Set(mods.map(mod => mod.id));
  const installedMod = id => repoIds.has(id) || (/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id) && exists(get(home, `mods/${id}/mod.json`)));
  const changes = [], wiring = [], updates = new Map(), dataCopies = [], removed = [], dataTargets = new Map(), plannedLayouts = [];
  const consider = (rel, fn) => {
    const file = get(home, rel);
    if (!exists(file)) return;
    const value = json(file), next = fn(value);
    if (JSON.stringify(value) !== JSON.stringify(next)) updates.set(rel, encoded(next));
  };
  consider('keys.json', value => translateKeys(value, ids, changes, true));
  consider('settings.json', value => translate(value, ids, 'settings', changes));
  const layouts = get(home, 'layouts');
  if (exists(layouts)) for (const name of fs.readdirSync(layouts).sort()) if (name.endsWith('.json')) consider(`layouts/${name}`, value => {
    const next = translate(value, ids, 'layout', changes);
    wiring.push(...wireToolbar(next, referenceBlocks, installedMod, `layouts/${name}`));
    plannedLayouts.push(next);
    return next;
  });
  const warnings = toolbarWarnings(home, plannedLayouts, translateKeys(oldKeys, ids, []), mods, ids);
  consider('shared.json', value => {
    const next = { ...value };
    for (const [old, v] of Object.entries(value)) {
      let target = map.sharedKeys[old];
      if (!target) {
        const id = Object.keys(ids).sort((a, b) => b.length - a.length).find(id => old.startsWith(id + '.'));
        if (id) target = ids[id] + old.slice(id.length);
      }
      if (!target || target === old) continue;
      if (Object.hasOwn(next, target)) {
        if (JSON.stringify(next[target]) !== JSON.stringify(v)) { console.warn(`   shared conflict ${old} -> ${target}; keeping both`); continue; }
      } else next[target] = v;
      changes.push(`shared ${old} -> ${target}`);
      if (o['remove-old']) delete next[old];
    }
    return next;
  });
  const data = get(home, 'data'), oldIds = Object.keys(ids).sort((a, b) => b.length - a.length);
  if (exists(data)) for (const name of fs.readdirSync(data).sort()) {
    if (name.endsWith('.lock') || name.includes('.tmp.')) continue;
    const old = oldIds.find(id => name === id || name.startsWith(`${id}-`) || name.startsWith(`${id}.`));
    if (!old) continue;
    const from = `data/${name}`, to = `data/${ids[old]}${name.slice(old.length)}`;
    if (from === to) continue;
    dataTargets.set(from, to);
    if (!exists(get(home, to))) dataCopies.push({ from, to });
    else if (treeSignature(home, from) !== treeSignature(home, to)) console.log(`   preserving ${from}: destination differs`);
    if (o['remove-old'] && (!exists(get(home, to)) || treeSignature(home, from) === treeSignature(home, to)) && hasRemovable(home, from).changed) removed.push(from);
  }
  const snapshotFiles = new Map();
  if (exists(data)) for (const entry of fs.readdirSync(data, { withFileTypes: true })) {
    if (!entry.name.includes('workspace') || !entry.name.endsWith('.json')) continue;
    const rel = `data/${entry.name}`, file = get(home, rel);
    if (entry.isFile()) snapshotFiles.set(rel, file);
  }
  for (const { from, to } of dataCopies) {
    const name = path.basename(to);
    if (name.includes('workspace') && name.endsWith('.json') && fs.statSync(get(home, from)).isFile()) snapshotFiles.set(to, get(home, from));
  }
  for (const [rel, file] of snapshotFiles) {
    let value;
    try { value = json(file); } catch (error) { throw new Error(`Invalid workspace snapshot ${file}: ${error.message}`); }
    const next = translateSnapshot(value, ids, changes, rel);
    if (JSON.stringify(value) !== JSON.stringify(next)) updates.set(rel, encoded(next));
  }
  if (o['remove-old']) for (const old of oldIds) {
    const rel = `mods/${old}`;
    if (!exists(get(home, rel))) continue;
    if (hasRemovable(home, rel).changed || ignoredModTree(home, rel)) removed.push(rel);
    else console.log(`   Keeping ${rel}: non-ignorable files remain`);
  }
  for (const change of changes) console.log(`   ${change}`);
  console.log('2. Back up files and record undo actions before writing.');
  console.log('3. Install new mods without changing the layout.');
  console.log(`4. Copy data entries: ${dataCopies.map(x => `${x.from} -> ${x.to}`).join(', ') || 'none'}.`);
  console.log('5. Copy mapped shared keys without overwriting existing values.');
  console.log('6. Rewrite old commands and merge suggested bindings without replacing conflicts.');
  console.log('7. Rewrite mod references in layouts, settings, and workspace snapshots.');
  console.log('8. Wire the toolbar using matching blocks in the repo layout.');
  for (const action of wiring) console.log(`   ${action}`);
  if (!wiring.length) console.log('   No toolbar wiring changes.');
  console.log(`9. ${o['remove-old'] ? `Remove backed-up old items: ${removed.join(', ') || 'none'}` : 'Keep old mods, data and shared keys'}.`);
  if (o['remove-old'] && removed.some(rel => rel.startsWith('mods/'))) console.log('   Old mod cleanup may delete __pycache__ and .DS_Store; these are not backed up.');
  // Existing old shared keys are intentionally retained without --remove-old.
  const work = installNeeded || updates.size || dataCopies.length || removed.length;
  if (!o.apply || !work) for (const warning of warnings) console.warn(warning);
  if (!work) { console.log('10. Summary: no changes needed.'); return; }
  if (!o.apply) { console.log('10. Summary: dry run; no files written.'); return; }

  const before = { files: {}, dirs: {} }, candidates = new Set(['keys.json', '.herdr-plus/installed.json', ...updates.keys()]);
  for (const mod of mods) candidates.add(`mods/${mod.id}`);
  for (const rel of removed) candidates.add(rel);
  for (const rel of candidates) inventory(home, rel, before, excluded);
  const createdFiles = new Set(), createdDirs = new Set();
  function candidateFile(rel) {
    if (!Object.hasOwn(before.files, rel) && !exists(get(home, rel))) createdFiles.add(rel);
    for (let dir = path.dirname(rel); dir !== '.' && dir !== ''; dir = path.dirname(dir)) if (!exists(get(home, dir))) createdDirs.add(dir);
  }
  for (const rel of ['keys.json', '.herdr-plus/installed.json', ...updates.keys()]) candidateFile(rel);
  for (const mod of mods) for (const rel of listFiles(mod.folder)) candidateFile(`mods/${mod.id}/${rel}`);
  for (const { from, to } of dataCopies) {
    const tree = { files: {}, dirs: {} }; inventory(home, from, tree);
    for (const file of Object.keys(tree.files)) candidateFile(to + file.slice(from.length));
    for (const dir of Object.keys(tree.dirs)) createdDirs.add(to + dir.slice(from.length));
  }
  let backup = `.herdr-plus/backup/migrate-${new Date().toISOString().replaceAll(':', '-')}`;
  for (let n = 1; exists(get(home, backup)); n++) backup = `.herdr-plus/backup/migrate-${new Date().toISOString().replaceAll(':', '-')}-${n}`;
  const record = { version: 1, actions: { install: repos.map(x => ({ repo: x.repo, ids: x.ids })), updates: [...updates.keys()], dataCopies, removed, changes, wiring }, before, createdFiles: [...createdFiles], createdDirs: [...createdDirs] };
  for (const rel of Object.keys(before.dirs)) makeDir(home, `${backup}/${rel}`);
  for (const [rel, mode] of Object.entries(before.files)) writeFile(home, `${backup}/${rel}`, fs.readFileSync(get(home, rel)), { mode });
  writeFile(home, `${backup}/migration.json`, encoded(record));
  const command = `node ${q(path.join(root, 'tools/migrate-home.mjs'))} --home ${q(home)} --undo ${q(get(home, backup))}${o['i-mean-live'] ? ' --i-mean-live' : ''}`;
  console.log(`Undo command: ${command}`);
  try {
    for (const item of repos) installer(home, item.repo, item.ids, o, false);
    for (const { from, to } of dataCopies) {
      if (exists(get(home, to))) throw new Error(`Data destination appeared during migration: ${to}`);
      const tree = { files: {}, dirs: {} }; inventory(home, from, tree);
      for (const dir of Object.keys(tree.dirs)) makeDir(home, to + dir.slice(from.length));
      for (const [file, mode] of Object.entries(tree.files)) {
        const target = to + file.slice(from.length);
        writeFile(home, target, fs.readFileSync(get(home, file)), { mode });
        fs.chmodSync(safePath(home, target), mode);
      }
      for (const [dir, mode] of Object.entries(tree.dirs).reverse()) fs.chmodSync(safePath(home, to + dir.slice(from.length)), mode);
    }
    // The installer may have added bindings; translate its result, not the pre-install copy.
    if (exists(keyFile)) {
      const value = json(keyFile), next = translateKeys(value, ids, []);
      if (JSON.stringify(value) !== JSON.stringify(next)) writeFile(home, 'keys.json', encoded(next));
    }
    for (const [rel, text] of updates) if (rel !== 'keys.json') writeFile(home, rel, text);
    for (const warning of warnings) console.warn(warning);
    if (o['remove-old']) {
      for (const mod of mods) if (!exists(get(home, `mods/${mod.id}`))) throw new Error(`New mod missing: ${mod.id}`);
      for (const rel of removed) {
        const to = dataTargets.get(rel);
        if (to && (!exists(get(home, to)) || treeSignature(home, rel) !== treeSignature(home, to))) { console.log(`   Keeping ${rel}: destination no longer matches`); continue; }
        const tree = { files: {}, dirs: {} }; inventory(home, rel, tree, excluded);
        for (const file of Object.keys(tree.files)) removeFile(home, file);
        for (const dir of Object.keys(tree.dirs).sort(depth)) removeEmpty(home, dir);
        if (rel.startsWith('mods/') && exists(get(home, rel))) {
          const ignored = ignoredModTree(home, rel);
          if (ignored) {
            for (const file of Object.keys(ignored.files)) removeFile(home, file);
            for (const dir of Object.keys(ignored.dirs).sort(depth)) removeEmpty(home, dir);
            removeEmpty(home, rel);
          }
        }
        if (exists(get(home, rel))) console.log(`   Keeping ${rel}: non-ignorable or excluded files remain`);
      }
    }
    console.log(`10. Summary: migration complete. Backup: ${get(home, backup)}`);
    for (const rel of removed.filter(rel => rel.startsWith('mods/') && !exists(get(home, rel)))) {
      const id = rel.slice('mods/'.length);
      console.log(`NOTE: If an open tab still uses ${id}, restore it temporarily:\n  cp -R ${q(get(home, `${backup}/${rel}`))} ${q(get(home, rel))}\n  Close the old tabs, then delete ${q(get(home, rel))}.`);
    }
    console.log(`Undo command: ${command}`);
  } catch (error) { throw new Error(`${error.message}\nMigration may be partial. Undo with: ${command}`); }
}

try { migrate(parse(process.argv.slice(2))); } catch (error) { console.error(error.message); process.exitCode = 1; }
