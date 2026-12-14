import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { diffLayout } from '../layout-diff.mjs';

const install = path.resolve('tools/install.mjs');
const uninstall = path.resolve('tools/uninstall.mjs');
function run(script, ...args) { return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' }); }
function json(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n'); }
function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-plus-test-'));
  const repo = path.join(tmp, 'repo'), home = path.join(tmp, 'home');
  fs.mkdirSync(home);
  for (const [id, plus] of [['herdr-plus-dep', {}], ['herdr-plus-one', { requires: ['herdr-plus-dep'], keys: { 'cmd-a': 'action' } }]]) {
    const dir = path.join(repo, id, 'mods', id);
    json(path.join(dir, 'mod.json'), { version: '1', plus });
    fs.writeFileSync(path.join(dir, 'main.js'), id);
  }
  json(path.join(repo, 'herdr-plus/layouts/herdr-plus.json'), { id: 'root', type: 'row', children: [] });
  json(path.join(repo, 'herdr-plus/keys.json'), { 'layout:herdr-plus': { 'cmd-z': 'layout' } });
  json(path.join(repo, 'herdr-plus/settings.json'), { layouts: { 'herdr-plus': { theme: 'dark' } } });
  return { repo, home };
}

test('only install includes dependencies, preserves keys, and uninstalls safely', () => {
  const { repo, home } = fixture();
  json(path.join(home, 'keys.json'), { global: { 'cmd-a': 'user', 'cmd-b': 'keep' } });
  let r = run(install, '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout + r.stderr, /conflict/i);
  assert.ok(fs.existsSync(path.join(home, 'mods/herdr-plus-dep/main.js')));
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'keys.json'))).global['cmd-a'], 'user');
  r = run(install, '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /unchanged/i);
  r = run(uninstall, '--home', home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(home, 'mods/herdr-plus-one/main.js')), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'keys.json'))), { global: { 'cmd-a': 'user', 'cmd-b': 'keep' } });
});

test('layout install, force backup, dry-run, and live refusal', () => {
  const { repo, home } = fixture();
  let r = run(install, '--home', home, '--repo', repo, '--layout', '--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readdirSync(home), []);
  r = run(install, '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(home, 'layouts/herdr-plus.json')));
  fs.writeFileSync(path.join(home, 'mods/herdr-plus-one/main.js'), 'user edit');
  r = run(install, '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /herdr-plus-one/);
  r = run(install, '--home', home, '--repo', repo, '--layout', '--force');
  assert.equal(r.status, 0, r.stderr);
  const backups = fs.readdirSync(path.join(home, '.herdr-plus/backup'));
  assert.equal(fs.readFileSync(path.join(home, '.herdr-plus/backup', backups[0], 'mods/herdr-plus-one/main.js'), 'utf8'), 'user edit');
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-fake-home-'));
  const fakeLive = path.join(fakeHome, '.config', 'herdr-app');
  fs.mkdirSync(fakeLive, { recursive: true });
  r = spawnSync(process.execPath, [install, '--home', fakeLive, '--repo', repo, '--only', 'herdr-plus-one'], { encoding: 'utf8', env: { ...process.env, HOME: fakeHome } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /live/i);
  assert.deepEqual(fs.readdirSync(fakeLive), []);
});

test('dependency cycles and symlinked destination paths fail without writes', () => {
  const { repo, home } = fixture();
  json(path.join(repo, 'herdr-plus-dep/mods/herdr-plus-dep/mod.json'), { plus: { requires: ['herdr-plus-one'] } });
  let r = run(install, '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /cycle/i);
  assert.deepEqual(fs.readdirSync(home), []);
  json(path.join(repo, 'herdr-plus-dep/mods/herdr-plus-dep/mod.json'), {});
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-outside-'));
  fs.symlinkSync(elsewhere, path.join(home, 'mods'));
  r = run(install, '--home', home, '--repo', repo, '--only', 'herdr-plus-one');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /symlink/i);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('reinstall of unchanged content does not rewrite the manifest', () => {
  const { repo, home } = fixture();
  let r = run(install, '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  const manifest = path.join(home, '.herdr-plus/installed.json');
  const before = fs.statSync(manifest).mtimeMs;
  r = run(install, '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.statSync(manifest).mtimeMs, before);
});

test('pre-existing identical files remain user-owned after repeated installs', () => {
  const { repo, home } = fixture();
  const id = 'herdr-plus-dep';
  fs.cpSync(path.join(repo, id, 'mods', id), path.join(home, 'mods', id), { recursive: true });
  for (let n = 0; n < 2; n++) {
    const r = run(install, '--home', home, '--repo', repo, '--only', id);
    assert.equal(r.status, 0, r.stderr);
  }
  const r = run(uninstall, '--home', home);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(home, 'mods', id, 'main.js')));
});

test('layout mismatch fails unless snapshot fallback is explicitly allowed', () => {
  const { repo, home } = fixture();
  const base = { id: 'root', type: 'row', children: [{ id: 'pane', type: 'block' }] };
  const desired = { id: 'root', type: 'row', children: [{ id: 'pane', type: 'block', content: { mod: 'custom' } }] };
  json(path.join(repo, 'herdr-plus/overlay.json'), diffLayout(base, desired));
  json(path.join(home, 'layouts/main.json'), base);
  let r = run(install, '--home', home, '--repo', repo, '--layout');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'layouts/herdr-plus.json'))), desired);
  json(path.join(home, 'layouts/main.json'), { id: 'root', type: 'row', children: [] });
  r = run(install, '--home', home, '--repo', repo, '--layout', '--force');
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /pane/);
  r = run(install, '--home', home, '--repo', repo, '--layout', '--force', '--allow-snapshot');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /snapshot/i);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'layouts/herdr-plus.json'))), { id: 'root', type: 'row', children: [] });
});

test('user data is not hashed, overwritten or removed, and survives force reinstall in backup and destination', () => {
  const { repo, home } = fixture();
  const id = 'herdr-plus-dep', dir = path.join(repo, id, 'mods', id);
  json(path.join(dir, 'mod.json'), { version: '1', plus: { userData: ['jobs'] } });
  let r = run(install, '--home', home, '--repo', repo, '--only', id);
  assert.equal(r.status, 0, r.stderr);
  json(path.join(home, 'mods', id, 'jobs', 'work.json'), { user: true });
  r = run(install, '--home', home, '--repo', repo, '--only', id);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /unchanged/);
  fs.writeFileSync(path.join(home, 'mods', id, 'main.js'), 'edited');
  r = run(install, '--home', home, '--repo', repo, '--only', id, '--force');
  assert.equal(r.status, 0, r.stderr);
  const backup = fs.readdirSync(path.join(home, '.herdr-plus/backup'))[0];
  for (const prefix of ['', `.herdr-plus/backup/${backup}/`]) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, prefix, 'mods', id, 'jobs/work.json'))), { user: true });
  r = run(uninstall, '--home', home, '--only', id, '--force');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(home, 'mods', id, 'jobs/work.json')));
});

test('rejects invalid user data declarations without writes', () => {
  const { repo, home } = fixture();
  json(path.join(repo, 'herdr-plus-dep/mods/herdr-plus-dep/mod.json'), { plus: { userData: 'jobs' } });
  const r = run(install, '--home', home, '--repo', repo, '--only', 'herdr-plus-dep');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /userData/);
  assert.deepEqual(fs.readdirSync(home), []);
});

test('incompatible detected app version warns but does not fail installation', () => {
  const { repo, home } = fixture();
  fs.writeFileSync(path.join(repo, 'COMPAT.md'), 'Tested Herdr app 1.2.3\n');
  json(path.join(home, 'package.json'), { version: '2.0.0' });
  const r = run(install, '--home', home, '--repo', repo, '--only', 'herdr-plus-dep');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /warning.*2\.0\.0.*1\.2\.3/i);
});

// Mods with a package-lock.json get their npm packages. A stub npm stands in for the real one.
function npmFixture({ fail = false } = {}) {
  const { repo, home } = fixture();
  const id = 'herdr-plus-dep', dir = path.join(repo, id, 'mods', id);
  json(path.join(dir, 'helper/package.json'), { name: 'helper', private: true });
  json(path.join(dir, 'helper/package-lock.json'), { lockfileVersion: 3, packages: {} });
  const bin = path.join(path.dirname(repo), 'npm-stub'), log = path.join(path.dirname(repo), 'npm.log');
  const work = fail ? 'console.error("network down"); process.exit(1);' : "fs.mkdirSync('node_modules'); fs.writeFileSync('node_modules/stub', 'x');";
  fs.writeFileSync(bin, `#!/usr/bin/env node\nimport fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), skip: process.env.PUPPETEER_SKIP_DOWNLOAD }) + '\\n');\n${work}\n`, { mode: 0o755 });
  const env = { ...process.env, HERDR_PLUS_NPM: bin };
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const go = (...args) => spawnSync(process.execPath, [install, '--home', home, '--repo', repo, '--only', id, ...args], { encoding: 'utf8', env });
  return { repo, home, id, dir, modules: path.join(home, 'mods', id, 'helper/node_modules'), calls, go };
}

test('installs the npm packages of a helper with a lockfile, once, and repairs a missing node_modules', () => {
  const f = npmFixture();
  let r = f.go('--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /plan: npm packages for mods\/herdr-plus-dep \(helper\)/);
  assert.equal(f.calls().length, 0);
  r = f.go();
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(f.calls().map(({ args, skip }) => ({ args, skip })), [{ args: ['ci', '--no-audit', '--no-fund'], skip: '1' }]);
  assert.equal(f.calls()[0].cwd, fs.realpathSync(path.dirname(f.modules)));
  assert.ok(fs.existsSync(f.modules));
  r = f.go();
  assert.match(r.stdout, /unchanged/);
  assert.equal(f.calls().length, 1);
  fs.rmSync(f.modules, { recursive: true });
  r = f.go();
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.calls().length, 2);
  assert.ok(fs.existsSync(f.modules));
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(f.home, '.herdr-plus/installed.json')))[f.id].files).some(file => file.includes('node_modules')), false);
});

test('--no-deps skips npm', () => {
  const f = npmFixture();
  const r = f.go('--no-deps');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.calls().length, 0);
  assert.equal(fs.existsSync(f.modules), false);
});

test('a force reinstall brings node_modules back from the backup unless the lockfile changed', () => {
  const f = npmFixture();
  assert.equal(f.go().status, 0);
  fs.writeFileSync(path.join(f.home, 'mods', f.id, 'main.js'), 'edited');
  let r = f.go('--force');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /restored node_modules/);
  assert.equal(f.calls().length, 1);
  assert.ok(fs.existsSync(path.join(f.modules, 'stub')));
  json(path.join(f.dir, 'helper/package-lock.json'), { lockfileVersion: 3, packages: { changed: {} } });
  r = f.go('--force');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(f.calls().length, 2);
});

test('a failing npm warns with the manual command but does not fail the installation', () => {
  const f = npmFixture({ fail: true });
  const r = f.go();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /npm ci failed in mods\/herdr-plus-dep\/helper: network down/);
  assert.match(r.stderr, /npm ci/);
  assert.ok(fs.existsSync(path.join(f.home, 'mods', f.id, 'main.js')));
});
