import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { guardedPath, resolveWriteHome } from '../lib/guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const cli = path.join(root, 'tools/rebase-shipped.mjs');
function fixture(t) {
  const tmp = resolveWriteHome({ home: path.join(os.tmpdir(), `rebase-test-${randomUUID()}`) });
  fs.mkdirSync(guardedPath(tmp, '.'), { recursive: true });
  t.after(() => fs.rmSync(guardedPath(tmp, '.'), { recursive: true, force: true }));
  const put = (name, value) => {
    const file = guardedPath(tmp, name);
    fs.mkdirSync(guardedPath(tmp, path.dirname(name)), { recursive: true });
    fs.writeFileSync(file, value);
  };
  for (const dir of ['old', 'new', 'repo/herdr-plus-pane/mods/herdr-plus-pane']) fs.mkdirSync(guardedPath(tmp, dir), { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [cli, '--mod', 'herdr-plus-pane', '--old', path.join(tmp, 'old'), '--new', path.join(tmp, 'new'), '--repo', path.join(tmp, 'repo'), ...args], { encoding: 'utf8' });
  return { tmp, put, run };
}

test('dry run reports unchanged files without writing output', t => {
  const { tmp, put, run } = fixture(t);
  for (const dir of ['old', 'new', 'repo/herdr-plus-pane/mods/herdr-plus-pane']) put(`${dir}/main.js`, 'const mod = "pane";\n');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /unchanged/i);
  assert.equal(fs.existsSync(path.join(tmp, 'repo/.local')), false);
});

test('merges independent changes, copies upstream additions, and keeps upstream removals and local additions', t => {
  const { tmp, put, run } = fixture(t);
  const ours = 'repo/herdr-plus-pane/mods/herdr-plus-pane';
  put('old/a.js', 'one\ntwo\nthree\nfour\nfive\n');
  put('new/a.js', 'one\ntwo\nthree\nfour\nNEW\n');
  put(`${ours}/a.js`, 'OURS\ntwo\nthree\nfour\nfive\n');
  put('new/new.js', 'added\n');
  put('old/gone.js', 'old\n'); put(`${ours}/gone.js`, 'our version\n');
  put(`${ours}/local.js`, 'local\n');
  const out = path.join(tmp, 'output');
  const result = run('--write', '--out', out);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /auto-merged/); assert.match(result.stdout, /added upstream/); assert.match(result.stdout, /removed upstream/);
  assert.equal(fs.readFileSync(path.join(out, 'a.js'), 'utf8'), 'OURS\ntwo\nthree\nfour\nNEW\n');
  assert.equal(fs.readFileSync(path.join(out, 'new.js'), 'utf8'), 'added\n');
  assert.equal(fs.readFileSync(path.join(out, 'gone.js'), 'utf8'), 'our version\n');
  assert.equal(fs.readFileSync(path.join(out, 'local.js'), 'utf8'), 'local\n');
  assert.equal(fs.readFileSync(path.join(tmp, ours, 'a.js'), 'utf8'), 'OURS\ntwo\nthree\nfour\nfive\n');
});

test('conflicts exit 1 and write diff3 markers only to output', t => {
  const { tmp, put, run } = fixture(t);
  const ours = 'repo/herdr-plus-pane/mods/herdr-plus-pane';
  put('old/a.js', 'base\n'); put('new/a.js', 'new\n'); put(`${ours}/a.js`, 'ours\n');
  const out = path.join(tmp, 'output');
  const result = run('--write', '--out', out);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /CONFLICT/);
  assert.match(fs.readFileSync(path.join(out, 'a.js'), 'utf8'), /<<<<<<< ours\nours\n\|\|\|\|\|\|\| base\nbase\n=======\nnew\n>>>>>>> theirs/);
  assert.equal(fs.readFileSync(path.join(tmp, ours, 'a.js'), 'utf8'), 'ours\n');
  const unsafe = run('--write', '--out', path.join(tmp, ours));
  assert.equal(unsafe.status, 1); assert.match(unsafe.stderr, /overlap/);
});

test('normalises shipped mod ids and paths before merging', t => {
  const { tmp, put, run } = fixture(t);
  put('old/mod.json', '{"name":"pane","icon":"mods/pane/icon.svg"}\n');
  put('new/mod.json', '{"name":"pane","icon":"mods/pane/icon.svg"}\n');
  put('repo/herdr-plus-pane/mods/herdr-plus-pane/mod.json', '{"name":"herdr-plus-pane","icon":"mods/herdr-plus-pane/icon.svg"}\n');
  const out = path.join(tmp, 'output');
  const result = run('--write', '--out', out);
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /unchanged/);
  assert.equal(fs.readFileSync(path.join(out, 'mod.json'), 'utf8'), '{"name":"herdr-plus-pane","icon":"mods/herdr-plus-pane/icon.svg"}\n');
});

test('layout reports missing referenced nodes and new top-level nodes', t => {
  const { tmp, put } = fixture(t);
  put('old.json', JSON.stringify({ id: 'root', children: [{ id: 'removed' }, { id: 'existing' }] }));
  put('new.json', JSON.stringify({ id: 'root', children: [{ id: 'existing' }, { id: 'new-node' }] }));
  put('repo/herdr-plus/overlay.json', JSON.stringify({ root: 'root', requires: ['root', 'removed'], insert: [{ id: 'local', parent: 'existing', after: null }] }));
  const result = spawnSync(process.execPath, [cli, '--layout', '--old', path.join(tmp, 'old.json'), '--new', path.join(tmp, 'new.json'), '--repo', path.join(tmp, 'repo')], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Missing overlay node ids: removed/);
  assert.match(result.stdout, /New top-level node ids: new-node/);
  assert.doesNotMatch(result.stdout, /Missing overlay node ids:.*local/);
});

test('baseline generator reports a missing clean source file and does not create an incomplete snapshot', t => {
  const { tmp } = fixture(t);
  const generator = path.join(root, 'tools/migration/make-baselines.mjs');
  const result = spawnSync(process.execPath, [generator, '--source', path.join(tmp, 'old'), '--repo', path.join(tmp, 'repo')], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /missing/i);
  assert.match(result.stderr, /shipped-0\.1\.21\/mods\/pane\/main\.js/);
  assert.equal(fs.existsSync(path.join(tmp, 'repo/baselines')), false);
});

test('every generated baseline has licence and provenance files', () => {
  const dir = path.join(root, 'baselines');
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).filter(x => x.isDirectory())) {
    for (const name of ['LICENSE', 'NOTICE', 'UPSTREAM.md']) assert.ok(fs.existsSync(path.join(dir, entry.name, name)), `${entry.name}/${name}`);
  }
});

test('baseline generation is repeatable and reports missing referenced files', t => {
  const { tmp } = fixture(t);
  const source = process.env.HERDR_PLUS_REAL_BASELINES;
  if (!source) return t.skip('HERDR_PLUS_REAL_BASELINES not set');
  const generator = path.join(root, 'tools/migration/make-baselines.mjs');
  const args = [generator, '--source', source, '--repo', path.join(tmp, 'repo')];
  const first = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stderr, /better-files\/settings\.js/);
  const metadata = path.join(tmp, 'repo/baselines/better-files-1.5.1/UPSTREAM.md');
  const before = fs.readFileSync(metadata, 'utf8');
  assert.match(before, /partial snapshot/);
  assert.match(before, /settings\.js/);
  const second = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(metadata, 'utf8'), before);
});

test('multiple conflicts in one file still produce diff3 output', t => {
  const { tmp, put, run } = fixture(t);
  const mid = Array.from({ length: 10 }, (_, n) => `line ${n}`).join('\n');
  put('old/a.js', `base1\n${mid}\nbase2\n`);
  put('new/a.js', `new1\n${mid}\nnew2\n`);
  put('repo/herdr-plus-pane/mods/herdr-plus-pane/a.js', `ours1\n${mid}\nours2\n`);
  const out = path.join(tmp, 'output');
  const result = run('--write', '--out', out);
  assert.equal(result.status, 1, result.stderr);
  assert.equal((fs.readFileSync(path.join(out, 'a.js'), 'utf8').match(/<<<<<<< ours/g) ?? []).length, 2);
});

test('rejects output symlinks which escape the output directory', t => {
  const { tmp, put, run } = fixture(t);
  put('old/sub/a.js', 'base\n'); put('new/sub/a.js', 'new\n');
  put('repo/herdr-plus-pane/mods/herdr-plus-pane/sub/a.js', 'base\n');
  const out = path.join(tmp, 'output');
  fs.mkdirSync(guardedPath(tmp, 'output'));
  fs.symlinkSync(path.join(tmp, 'old/sub'), guardedPath(tmp, 'output/sub'));
  const result = run('--write', '--out', out);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unsafe output path/);
  assert.equal(fs.readFileSync(path.join(tmp, 'old/sub/a.js'), 'utf8'), 'base\n');
});

test('conflicting binary files are reported without overwriting local bytes', t => {
  const { tmp, put, run } = fixture(t);
  put('old/image.dat', Buffer.from([255, 1]));
  put('new/image.dat', Buffer.from([255, 2]));
  put('repo/herdr-plus-pane/mods/herdr-plus-pane/image.dat', Buffer.from([255, 3]));
  const out = path.join(tmp, 'output');
  const result = run('--write', '--out', out);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /CONFLICT \(binary; kept ours\)/);
  assert.deepEqual(fs.readFileSync(path.join(out, 'image.dat')), Buffer.from([255, 3]));
});
