import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { listMods } from './lib/deps.mjs';
import { hashFile, ignored, listFiles, safePath, writeFile } from './lib/hash.mjs';
import { isLiveHome } from './lib/guard.mjs';

const defaultRepo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const idPattern = /^herdr-plus-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const quote = s => `'${String(s).replaceAll("'", "'\\''")}'`;
const usage = 'Usage: home-status.mjs --home <dir> [--repo <dir>] [--only <id[,id]>] [--json] | --home <dir> [--repo <dir>] --pull <id[,id]> [--apply] [--force]';

function parse(args) {
  const opts = { repo: defaultRepo, only: [], pull: [] };
  while (args.length) {
    const arg = args.shift();
    if (arg === '--help' || arg === '-h') { console.log(usage); process.exit(0); }
    if (['--json', '--apply', '--force'].includes(arg)) opts[arg.slice(2)] = true;
    else if (['--home', '--repo', '--only', '--pull'].includes(arg) && args.length && !args[0].startsWith('--')) {
      const value = args.shift();
      if (arg === '--only' || arg === '--pull') opts[arg.slice(2)].push(...value.split(','));
      else opts[arg.slice(2)] = value;
    } else throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  if (!opts.home) throw new Error('--home is required');
  if (opts.only.some(id => !idPattern.test(id)) || opts.pull.some(id => !idPattern.test(id))) throw new Error('Invalid mod id');
  if (opts.only.length && opts.pull.length) throw new Error('--only and --pull cannot be combined');
  if (!opts.pull.length && (opts.apply || opts.force)) throw new Error('--apply and --force require --pull');
  if (opts.pull.length && opts.json) throw new Error('--json is only available for status');
  return opts;
}

function readVersion(root) {
  const file = safePath(root, 'mod.json', false);
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).version ?? null; }
  catch { return '<invalid mod.json>'; }
}

function compare(home, repo, id, entry, mod) {
  const folder = mod?.folder ?? path.join(repo, id, 'mods', id);
  const repoRel = path.relative(repo, folder);
  safePath(repo, repoRel, false);
  const homeRel = `mods/${id}`, homeDir = safePath(home, homeRel, false);
  const declared = mod?.manifest.plus?.userData ?? [], saved = entry.userData ?? [];
  if (!Array.isArray(declared) || !Array.isArray(saved)) throw new Error(`Invalid plus.userData for ${id}`);
  const userData = [...new Set([...saved, ...declared])];
  if (userData.some(x => typeof x !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(x))) throw new Error(`Invalid plus.userData for ${id}`);
  const filter = { ignore: (name, rel) => ignored(name) || (!rel.includes(path.sep) && userData.includes(name)) };
  const paths = root => fs.existsSync(root) ? listFiles(root, filter) : [];
  const repoFiles = new Set(paths(folder)), homeFiles = new Set(paths(homeDir)), recorded = {};
  for (const [key, hash] of Object.entries(entry.files ?? {})) {
    const prefix = `${homeRel}/`;
    if (!key.startsWith(prefix)) throw new Error(`Invalid recorded path for ${id}: ${key}`);
    const rel = key.slice(prefix.length);
    if (!rel || rel.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`Invalid recorded path for ${id}: ${key}`);
    safePath(homeDir, rel, false);
    if (rel.split('/').some(part => ignored(part)) || userData.includes(rel.split('/')[0])) continue;
    recorded[rel] = hash;
  }
  const files = [...new Set([...Object.keys(recorded), ...homeFiles, ...repoFiles])].sort().map(rel => {
    const installed = recorded[rel] ?? null;
    const homeHash = homeFiles.has(rel) ? hashFile(safePath(homeDir, rel, false)) : null;
    const repoHash = repoFiles.has(rel) ? hashFile(safePath(folder, rel, false)) : null;
    let state;
    if (homeHash === installed && repoHash === installed) state = 'in-sync';
    else if (installed === null && repoHash === null) state = 'home-only';
    else if (installed === null && homeHash === null) state = 'repo-only';
    else if (homeHash === installed) state = 'repo-changed';
    else if (repoHash === installed) state = 'home-changed';
    else state = 'both-changed';
    return { path: rel, state, installed, home: homeHash, repo: repoHash };
  });
  return { id, folder: repoRel.split(path.sep).join('/'), repoVersion: readVersion(folder), homeVersion: readVersion(homeDir), files };
}

function status(opts) {
  const home = path.resolve(opts.home), repo = path.resolve(opts.repo);
  const manifestPath = safePath(home, '.herdr-plus/installed.json', false);
  if (!fs.existsSync(manifestPath)) throw new Error(`No installed manifest: ${manifestPath}`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const ids = [...new Set(opts.pull.length ? opts.pull : opts.only.length ? opts.only : Object.keys(manifest).filter(id => id !== '$meta' && id !== 'layout'))].sort();
  const mods = listMods(repo);
  const results = ids.map(id => {
    if (!idPattern.test(id)) throw new Error(`Invalid mod id: ${id}`);
    if (!manifest[id]) throw new Error(`Not recorded as installed: ${id}`);
    const mod = mods.get(id);
    const folder = safePath(repo, `${id}/mods/${id}`, false);
    if (!mod && (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory())) return { id, status: 'not-in-repo', files: [] };
    return compare(home, repo, id, manifest[id], mod);
  });
  return { home, repo, mods: results, skipped: manifest.layout ? ['layout (not a mod; not compared)'] : [], inSync: results.every(mod => mod.files.every(file => file.state === 'in-sync')) };
}

function show(result) {
  console.log('MOD / FILE\tSTATE');
  for (const mod of result.mods) {
    if (mod.status === 'not-in-repo') { console.log(`${mod.id}: not in this repo (use --repo <companion repo> for it)`); continue; }
    console.log(`${mod.id} (repo ${mod.repoVersion ?? 'missing'}, home ${mod.homeVersion ?? 'missing'})`);
    for (const file of mod.files) console.log(`  ${file.path}\t${file.state}`);
    const states = new Set(mod.files.map(f => f.state));
    if (states.has('repo-changed') || states.has('repo-only')) console.log(`  Install: node tools/install.mjs --home ${quote(result.home)} --repo ${quote(result.repo)} --only ${mod.id} --force${isLiveHome(result.home) ? ' --i-mean-live' : ''}`);
    if (states.has('home-changed') || states.has('home-only')) console.log(`  Pull: node tools/home-status.mjs --home ${quote(result.home)} --repo ${quote(result.repo)} --pull ${mod.id} --apply`);
    if (states.has('both-changed')) console.log('  Conflict: resolve by hand');
    if (mod.files.some(f => f.state === 'home-changed' && f.home === null)) console.log('  Home deletion: resolve by hand');
    if (mod.files.some(f => f.path.startsWith('_kit/') && f.state !== 'in-sync')) console.log('  _kit/: regenerate with node tools/sync-kit.mjs');
  }
  for (const item of result.skipped) console.log(`Skipped: ${item}`);
  if (!result.mods.length) console.log('No installed mods recorded.');
}

function git(repo, args) {
  const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`git failed: ${result.error?.message ?? result.stderr.trim()}`);
  return result.stdout;
}

function pull(result, opts) {
  const repo = fs.realpathSync(result.repo), home = fs.realpathSync(result.home);
  const within = (a, b) => a === b || a.startsWith(b + path.sep);
  if (within(repo, home) || within(home, repo) || isLiveHome(repo)) throw new Error('Repo and home must be separate; refusing to write in a Herdr home');
  const gitRoot = fs.realpathSync(git(repo, ['rev-parse', '--show-toplevel']).trim());
  if (gitRoot !== repo) throw new Error('--repo must be the root of a git working tree');
  const actions = [];
  for (const mod of result.mods) {
    if (mod.status === 'not-in-repo') throw new Error(`${mod.id}: not in this repo (use --repo <companion repo> for it)`);
    const modFolder = mod.folder.split('/')[0];
    const dirty = git(repo, ['status', '--porcelain', '--untracked-files=all', '--', modFolder]);
    if (dirty && !opts.force) throw new Error(`Uncommitted changes in ${modFolder}; commit or use --force`);
    for (const file of mod.files) {
      if (file.state === 'both-changed') throw new Error(`${mod.id}/${file.path}: both-changed; resolve by hand${file.path.startsWith('_kit/') ? '; regenerate with node tools/sync-kit.mjs' : ''}`);
      if (!['home-changed', 'home-only'].includes(file.state)) continue;
      if (file.path.startsWith('_kit/')) throw new Error(`${mod.id}/${file.path}: regenerate with node tools/sync-kit.mjs; do not pull _kit/`);
      if (file.home === null) throw new Error(`${mod.id}/${file.path}: deleted in home; resolve by hand`);
      actions.push({ mod, file });
    }
  }
  for (const { mod, file } of actions) {
    console.log(`${opts.apply ? 'pull' : 'plan: pull'} ${mod.id}/${file.path}`);
    if (opts.apply) {
      const source = safePath(home, `mods/${mod.id}/${file.path}`, false);
      writeFile(repo, `${mod.folder}/${file.path}`, fs.readFileSync(source), { mode: fs.statSync(source).mode & 0o777 });
    }
  }
  if (!actions.length) console.log('No home changes to pull.');
  if (!opts.apply) console.log('Dry run; add --apply to copy files.');
  for (const mod of result.mods) {
    const folder = mod.folder.split('/')[0];
    console.log(`Review: git -C ${quote(repo)} status --short -- ${quote(folder)}`);
    console.log(`Test: node tools/run-tests.mjs ${quote(folder)}`);
  }
  console.log('Verify: node tools/verify.mjs');
  console.log('The installed manifest was not changed; install the reviewed repo files to update it.');
}

try {
  const opts = parse(process.argv.slice(2)), result = status(opts);
  if (opts.pull.length) pull(result, opts);
  else if (opts.json) console.log(JSON.stringify(result, null, 2));
  else show(result);
  if (!result.inSync) process.exitCode = 1;
} catch (error) { console.error(error.message); process.exitCode = 1; }
