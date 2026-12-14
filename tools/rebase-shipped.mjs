import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { guardedPath, resolveWriteHome } from './lib/guard.mjs';
import { rewrite } from './lib/rename.mjs';
import { indexLayout } from './layout-diff.mjs';

const toolRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const map = JSON.parse(fs.readFileSync(path.join(toolRoot, 'tools/rename-map.json')));
const provenance = JSON.parse(fs.readFileSync(path.join(toolRoot, 'provenance.json')));
const liveHome = path.join(os.userInfo().homedir, '.config/herdr-app');

function files(dir, prefix = '') {
  const result = [];
  for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
    const name = path.join(prefix, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symlink in input: ${name}`);
    if (entry.isDirectory()) result.push(...files(dir, name));
    else if (entry.isFile()) result.push(name);
  }
  return result;
}
function binary(data) {
  if (data.includes(0)) return true;
  try { new TextDecoder('utf-8', { fatal: true }).decode(data); return false; } catch { return true; }
}
function normalise(data, file, oldName, id) {
  if (data.includes(0)) return data;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); } catch { return data; }
  if (/\.(?:[cm]?js|json)$/i.test(file)) {
    text = rewrite(text, { ...map, mods: { ...map.mods, [oldName]: id } }, { kind: file.endsWith('.json') ? 'json' : 'js' });
  }
  return Buffer.from(text.replaceAll(`mods/${oldName}/`, `mods/${id}/`));
}
function merge(ours, base, theirs) {
  // git merge-file only takes paths, so stage the three inputs on disk. Passing
  // /dev/fd/N fails on Linux, where pipe stdio is a socketpair that open() rejects.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-merge-'));
  let inputs;
  try {
    inputs = [ours, base, theirs].map((data, i) => {
      const file = path.join(dir, ['ours', 'base', 'theirs'][i]);
      fs.writeFileSync(file, data);
      return file;
    });
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', ...inputs], { stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    child.stdout.on('data', x => out.push(x)); child.stderr.on('data', x => err.push(x));
    child.on('error', reject);
    child.on('close', code => Number.isInteger(code) && code >= 0 && code <= 127 ? resolve({ conflict: code !== 0, data: Buffer.concat(out) }) : reject(new Error(Buffer.concat(err).toString() || `git merge-file failed (${code})`)));
  }).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}
function real(p) {
  const tail = [];
  for (p = path.resolve(p); !fs.existsSync(p); p = path.dirname(p)) tail.unshift(path.basename(p));
  return path.join(fs.realpathSync(p), ...tail);
}
function overlaps(a, b) { a = real(a); b = real(b); return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep); }
function layout(repo, oldFile, newFile) {
  const old = indexLayout(JSON.parse(fs.readFileSync(oldFile)));
  const current = JSON.parse(fs.readFileSync(newFile));
  const next = indexLayout(current);
  const overlay = JSON.parse(fs.readFileSync(path.join(repo, 'herdr-plus/overlay.json')));
  const references = new Set([overlay.root, ...(overlay.requires ?? []), ...Object.keys(overlay.nodes ?? {}), ...(overlay.remove ?? []), ...Object.keys(overlay.children ?? {}), ...Object.values(overlay.children ?? {}).flatMap(x => x ?? []), ...(overlay.insert ?? []).flatMap(x => [x.parent, x.after])].filter(Boolean));
  const missing = [...references].filter(id => !next.has(id) && !(overlay.insert ?? []).some(x => x.id === id));
  const added = (current.children ?? []).map(x => x.id).filter(id => !old.has(id));
  console.log(`Missing overlay node ids: ${missing.join(', ') || '(none)'}`);
  console.log(`New top-level node ids: ${added.join(', ') || '(none)'}`);
}
async function main() {
  const args = process.argv.slice(2), opts = {};
  while (args.length) {
    const key = args.shift();
    if (key === '--write' || key === '--layout') opts[key] = true;
    else if (['--mod', '--old', '--new', '--out', '--repo'].includes(key) && args.length && !args[0].startsWith('--')) opts[key] = args.shift();
    else throw new Error(`Invalid argument: ${key}`);
  }
  if (!opts['--old'] || !opts['--new'] || (!opts['--layout'] && !opts['--mod'])) throw new Error('Usage: --mod <id> --old <dir> --new <dir> [--out <dir>] [--repo <root>] [--write], or --layout --old <file> --new <file>');
  const repo = path.resolve(opts['--repo'] ?? toolRoot);
  if (opts['--layout']) return layout(repo, opts['--old'], opts['--new']);
  const id = opts['--mod'];
  if (!/^herdr-plus-[a-z0-9-]+$/.test(id)) throw new Error('Invalid mod id');
  const old = path.resolve(opts['--old']), next = path.resolve(opts['--new']), ours = path.join(repo, id, 'mods', id);
  const output = path.resolve(opts['--out'] ?? path.join(repo, '.local/rebase', id));
  if (opts['--write']) {
    resolveWriteHome({ home: output });
    if (overlaps(output, liveHome)) throw new Error('Refusing to write to the live Herdr home');
    for (const input of [old, next, ours]) if (overlaps(output, input)) throw new Error('Output must not overlap any input');
  }
  const oldName = provenance.mods[id]?.upstream?.path === '.' ? provenance.mods[id].oldId : path.basename(provenance.mods[id]?.upstream?.path ?? old);
  const entries = [new Set(files(old)), new Set(files(next)), new Set(files(ours))];
  const names = [...new Set(entries.flatMap(x => [...x]))].sort();
  let conflicts = 0;
  console.log('File\tOutcome');
  for (const name of names) {
    const [hasBase, hasNew, hasOurs] = entries.map(x => x.has(name));
    const base = hasBase ? normalise(fs.readFileSync(path.join(old, name)), name, oldName, id) : Buffer.alloc(0);
    const theirs = hasNew ? normalise(fs.readFileSync(path.join(next, name)), name, oldName, id) : Buffer.alloc(0);
    const local = hasOurs ? fs.readFileSync(path.join(ours, name)) : Buffer.alloc(0);
    let data = local, status;
    if (!hasNew && hasBase) status = 'removed upstream';
    else if (!hasBase && !hasOurs) { status = 'added upstream'; data = theirs; }
    else if (!hasBase && !hasNew) status = 'unchanged';
    else if (!hasOurs && hasBase && base.equals(theirs)) status = 'unchanged';
    else if (local.equals(theirs) || base.equals(theirs)) status = 'unchanged';
    else if (base.equals(local)) { status = 'auto-merged'; data = theirs; }
    else if ([base, local, theirs].some(binary)) { status = 'CONFLICT (binary; kept ours)'; conflicts++; }
    else {
      const merged = await merge(local, base, theirs);
      data = merged.data; status = merged.conflict ? 'CONFLICT' : 'auto-merged';
      if (merged.conflict) conflicts++;
    }
    console.log(`${name}\t${status}`);
    if (opts['--write'] && (hasOurs || hasNew && (!hasBase || !base.equals(theirs)))) {
      const target = guardedPath(output, name);
      if (!real(target).startsWith(real(output) + path.sep) || overlaps(target, liveHome) || [old, next, ours].some(input => overlaps(target, input))) throw new Error('Unsafe output path');
      fs.mkdirSync(guardedPath(output, path.dirname(name)), { recursive: true });
      fs.writeFileSync(target, data);
    }
  }
  console.log(`Summary: ${names.length} files, ${conflicts} conflicts`);
  if (conflicts) process.exitCode = 1;
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
