import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const run = (tool, ...args) => spawnSync(process.execPath, [`tools/${tool}.mjs`, ...args], { encoding: 'utf8' });
const json = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-uninstall-'));
  const repo = path.join(tmp, 'repo'), home = path.join(tmp, 'home'); fs.mkdirSync(home);
  json(path.join(repo, 'one/mods/herdr-plus-one/mod.json'), { version: '1', plus: { keys: { a: 'action' } } });
  fs.writeFileSync(path.join(repo, 'one/mods/herdr-plus-one/main.js'), 'source');
  json(path.join(repo, 'herdr-plus/layouts/herdr-plus.json'), { id: 'root', children: [] });
  json(path.join(repo, 'herdr-plus/keys.json'), { 'layout:herdr-plus': { b: 'layout' } });
  json(path.join(repo, 'herdr-plus/settings.json'), { layouts: { 'herdr-plus': { theme: 'dark', size: 3 } } });
  return { repo, home };
}
test('uninstall preserves modified files, keys and settings and force removes only recorded files', () => {
  const { repo, home } = fixture();
  let r = run('install', '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  const file = path.join(home, 'mods/herdr-plus-one/main.js');
  fs.writeFileSync(file, 'changed');
  fs.writeFileSync(path.join(home, 'mods/herdr-plus-one/user.txt'), 'user');
  json(path.join(home, 'keys.json'), { 'layout:herdr-plus': { a: 'changed', b: 'layout', c: 'user' } });
  json(path.join(home, 'settings.json'), { layouts: { 'herdr-plus': { theme: 'changed', size: 3 } } });
  r = run('uninstall', '--home', home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /kept modified/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'changed');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'keys.json'))), { 'layout:herdr-plus': { a: 'changed', c: 'user' } });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'))), { layouts: { 'herdr-plus': { theme: 'changed' } } });
  r = run('uninstall', '--home', home, '--force');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(path.join(home, 'mods/herdr-plus-one/user.txt'), 'utf8'), 'user');
});

test('uninstall restores absence of installer-created keys and settings', () => {
  const { repo, home } = fixture();
  let r = run('install', '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  r = run('uninstall', '--home', home);
  assert.equal(r.status, 0, r.stderr);
  for (const rel of ['keys.json', 'settings.json', 'layouts/herdr-plus.json']) assert.equal(fs.existsSync(path.join(home, rel)), false, rel);
});

test('uninstall removes unchanged nested defaults while preserving edited siblings', () => {
  const { repo, home } = fixture();
  json(path.join(repo, 'herdr-plus/settings.json'), { layouts: { 'herdr-plus': { appearance: { colour: 'blue', size: 2 } } } });
  let r = run('install', '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  json(path.join(home, 'settings.json'), { layouts: { 'herdr-plus': { appearance: { colour: 'green', size: 2 } } } });
  r = run('uninstall', '--home', home);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'))), { layouts: { 'herdr-plus': { appearance: { colour: 'green' } } } });
});

test('a shared installed binding remains until its last owner is uninstalled', () => {
  const { repo, home } = fixture();
  json(path.join(repo, 'two/mods/herdr-plus-two/mod.json'), { plus: { keys: { a: 'action' } } });
  let r = run('install', '--home', home, '--repo', repo, '--only', 'herdr-plus-one,herdr-plus-two');
  assert.equal(r.status, 0, r.stderr);
  r = run('uninstall', '--home', home, '--only', 'herdr-plus-one');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'keys.json'))).global.a, 'action');
  r = run('uninstall', '--home', home, '--only', 'herdr-plus-two');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(home, 'keys.json')), false);
});

test('layout uninstall retains separately installed mods and removes layout-owned mods', () => {
  const { repo, home } = fixture();
  json(path.join(repo, 'two/mods/herdr-plus-two/mod.json'), { version: '1' });
  fs.writeFileSync(path.join(repo, 'two/mods/herdr-plus-two/main.js'), 'two');
  let r = run('install', '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 0, r.stderr);
  r = run('install', '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  r = run('uninstall', '--home', home, '--layout');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(home, 'mods/herdr-plus-one/main.js')));
  assert.equal(fs.existsSync(path.join(home, 'mods/herdr-plus-two/main.js')), false);
});

test('restore-backup restores the newest backup of each removed item', () => {
  const { repo, home } = fixture();
  const file = path.join(home, 'mods/herdr-plus-one/main.js');
  let r = run('install', '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 0, r.stderr);
  fs.writeFileSync(file, 'original user version');
  r = run('install', '--home', home, '--repo', repo, '--only', 'herdr-plus-one', '--force');
  assert.equal(r.status, 0, r.stderr);
  r = run('uninstall', '--home', home, '--only', 'herdr-plus-one', '--restore-backup');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), 'original user version');
});

test('restore-backup sorts same-timestamp sequence numbers numerically', () => {
  const { repo, home } = fixture();
  let r = run('install', '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 0, r.stderr);
  for (const n of [9, 10]) {
    const file = path.join(home, `.herdr-plus/backup/2026-12-13T00-00-00.000Z-${n}/mods/herdr-plus-one/main.js`);
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `backup ${n}`);
  }
  r = run('uninstall', '--home', home, '--only', 'herdr-plus-one', '--restore-backup');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(home, 'mods/herdr-plus-one/main.js'), 'utf8'), 'backup 10');
});
