import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { loadRepoMods } from '../lib/manifest.mjs';
import { repo, put, run } from './fixtures/repo.mjs';

const id = 'herdr-plus-example', mod = `${id}/mods/${id}`;
function verify(root) { return run('verify.mjs', '--root', root, '--json'); }
test('valid fixture passes all named checks', () => {
  const result = verify(repo());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(JSON.parse(result.stdout).checks.length >= 10);
});
test('entry points require a valid role and a reachable panel', () => {
  const root = repo();
  const manifest = { place: 'none', title: 'Example', version: '1.2.3', plus: { role: 'panel' } };
  const check = () => JSON.parse(verify(root).stdout).checks.find(c => c.name === 'entry points');
  put(root, `${mod}/mod.json`, manifest);
  assert.equal(check().ok, false);
  manifest.plus.keys = { a: 'open' }; put(root, `${mod}/mod.json`, manifest);
  assert.equal(check().ok, true);
  delete manifest.plus.keys; manifest.palette = [{ name: 'open' }]; put(root, `${mod}/mod.json`, manifest);
  assert.equal(check().ok, true);
  delete manifest.palette; manifest.overlay = { title: 'open' }; put(root, `${mod}/mod.json`, manifest);
  assert.equal(check().ok, true);
  delete manifest.overlay;
  manifest.plus.role = 'unknown'; put(root, `${mod}/mod.json`, manifest);
  assert.equal(check().ok, false);
  manifest.plus.role = 'handler'; delete manifest.plus.keys; put(root, `${mod}/mod.json`, manifest);
  assert.equal(check().ok, true);
});

test('asset paths find missing constant prefixes and note shipped mods once', () => {
  const root = repo();
  put(root, `${mod}/main.js`, '// Modified by Someone\nconst base = "mods/missing"; const a = "mods/pane"; const b = "mods/pane/icon.svg";');
  const check = JSON.parse(verify(root).stdout).checks.find(c => c.name === 'asset paths');
  assert.equal(check.ok, false);
  assert.match(check.message, /depends on mods\/missing which is not part of this repo/);
  assert.equal((check.message.match(/shipped mods\/pane/g) || []).length, 1);
});
test('asset paths detect mod prefixes embedded in template paths', () => {
  const root = repo();
  put(root, `${mod}/main.js`, '// Modified by Someone\nconst base = `${home}/mods/missing/icons`;');
  const check = JSON.parse(verify(root).stdout).checks.find(c => c.name === 'asset paths');
  assert.equal(check.ok, false);
  assert.match(check.message, /depends on mods\/missing/);
});
for (const [name, change] of [
  ['structure', root => fs.rmSync(`${root}/${mod}/main.js`)],
  ['naming', root => put(root, `${mod}/mod.json`, { id: 'wrong', place: 'none', title: 'x', version: '1.0.0' })],
  ['provenance', root => fs.rmSync(`${root}/${id}/UPSTREAM.md`)],
  ['manifests', root => put(root, `${mod}/mod.json`, { place: 'none', title: 'x', version: 'invalid' })],
  ['change notices', root => put(root, `${mod}/main.js`, 'export const value = 2;\n')],
  ['asset paths', root => put(root, `${mod}/main.js`, '// Modified by Someone\nimage("mods/herdr-plus-example/missing.svg")')],
  ['old ids', root => put(root, `${mod}/main.js`, 'mod.open:better-files')],
  ['documentation', root => put(root, `${id}/RECIPE.md`, '# Incomplete')],
  ['kit drift', root => put(root, `${mod}/_kit/ui.js`, 'drift')],
  ['forbidden artifacts', root => put(root, `${id}/node_modules/dependency`, 'x')],
  ['licensing', root => fs.rmSync(`${root}/${id}/LICENSE`)],
]) test(`verify rejects ${name} violation`, () => {
  const root = repo(); change(root);
  const result = verify(root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(JSON.parse(result.stdout).checks.some(c => c.name === name && !c.ok), result.stdout);
});

test('rename allowlist is scoped by glob and token', () => {
  const root = repo();
  put(root, `${mod}/main.js`, '// Modified by Someone\nmod.open:better-files');
  put(root, 'tools/rename-allow.json', [{ file: '**/main.js', token: 'better-files' }]);
  assert.equal(verify(root).status, 0);
  put(root, 'tools/rename-allow.json', [{ file: '**/other.js', token: 'better-files' }]);
  assert.equal(verify(root).status, 1);
});

test('manifest schema, duplicate ids and shortcuts, dependencies and cycles', () => {
  const root = repo();
  const a = { place: 'none', title: 'a', version: '1.0.0', plus: { toolbar: { id: 'one', label: 'One', icon: 'icon', panel: 'x', shortcut: 'a' } } };
  const b = { place: 'none', title: 'b', version: '1.0.0', plus: { toolbar: { id: 'two', label: 'Two', icon: 'icon', command: 'go', shortcut: 'b' } } };
  put(root, `${mod}/mod.json`, a);
  put(root, 'herdr-plus-other/mods/herdr-plus-other/mod.json', b);
  assert.equal(loadRepoMods(root).length, 2);
  b.plus.toolbar.id = 'one'; b.plus.toolbar.shortcut = 'a';
  put(root, 'herdr-plus-other/mods/herdr-plus-other/mod.json', b);
  assert.throws(() => loadRepoMods(root), /Duplicate toolbar id/);
  assert.throws(() => loadRepoMods(root), /Duplicate shortcut/);
  b.plus.toolbar.id = 'two'; b.plus.toolbar.shortcut = 'b'; b.plus.toolbar.panel = 'also';
  put(root, 'herdr-plus-other/mods/herdr-plus-other/mod.json', b);
  assert.throws(() => loadRepoMods(root), /exactly one/);
  delete b.plus.toolbar.panel; b.plus.requires = ['herdr-plus-missing'];
  put(root, 'herdr-plus-other/mods/herdr-plus-other/mod.json', b);
  assert.throws(() => loadRepoMods(root), /missing dependency/);
  b.plus.requires = [id]; a.plus.requires = ['herdr-plus-other'];
  put(root, 'herdr-plus-other/mods/herdr-plus-other/mod.json', b);
  put(root, `${mod}/mod.json`, a);
  assert.throws(() => loadRepoMods(root), /cycle/);
  delete a.plus.requires; b.plus.requires = [];
  put(root, `${mod}/mod.json`, a);
  put(root, 'herdr-plus-other/mods/herdr-plus-other/mod.json', b);
  put(root, 'herdr-plus-other/mods/herdr-plus-other/plus.json', { groups: { agent: { label: 'Agent', icon: 'x', shortcut: 'a' } } });
  assert.throws(() => loadRepoMods(root), /Duplicate shortcut/);
});

test('git metadata check rejects configured private term', () => {
  const root = repo();
  const git = (...args) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q');
  const tree = git('mktree', '--missing');
  const result = spawnSync('git', ['-c', 'user.name=ACME-SECRET', '-c', 'user.email=safe@example.com', 'commit-tree', tree, '-m', 'fixture'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  git('update-ref', 'refs/heads/main', result.stdout.trim());
  put(root, 'private-terms', 'ACME-SECRET');
  const res = spawnSync(process.execPath, [`${process.cwd()}/tools/verify.mjs`, '--root', root, '--json'], { encoding: 'utf8', env: { ...process.env, HERDR_PLUS_SCRUB_TERMS: `${root}/private-terms` } });
  assert.equal(res.status, 1, res.stderr);
  assert.equal(JSON.parse(res.stdout).checks.find(c => c.name === 'git metadata').ok, false);
});
