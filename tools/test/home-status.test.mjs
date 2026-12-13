import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const id = 'herdr-plus-example';
const rel = `${id}/mods/${id}`;

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...options });
}
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'home-status-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const repo = path.join(tmp, 'repo copy'), home = path.join(tmp, 'home space');
  const folder = path.join(repo, rel), installed = path.join(home, 'mods', id);
  fs.mkdirSync(folder, { recursive: true });
  fs.mkdirSync(home);
  const put = (base, name, data) => { const file = path.join(base, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
  put(folder, 'mod.json', JSON.stringify({ version: '1.0', plus: { userData: ['data'] } }));
  for (const name of ['stable.js', 'repo.js', 'home.js', 'both.js', 'delete.js', '_kit/shared.js']) put(folder, name, `original ${name}\n`);
  let r = run(process.execPath, [path.join(root, 'tools/install.mjs'), '--home', home, '--repo', repo, '--only', id], { env: { ...process.env, HOME: tmp } });
  assert.equal(r.status, 0, r.stderr);
  const git = (...args) => { const result = run('git', ['-C', repo, ...args], { env: { ...process.env, HOME: tmp, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' } }); assert.equal(result.status, 0, result.stderr); return result.stdout.trim(); };
  git('init', '-q');
  git('add', '.');
  const tree = git('write-tree');
  const commit = git('commit-tree', tree, '-m', 'fixture');
  git('update-ref', 'HEAD', commit);
  const cli = (...args) => run(process.execPath, [path.join(root, 'tools/home-status.mjs'), '--home', home, '--repo', repo, ...args], { env: { ...process.env, HOME: tmp } });
  return { tmp, repo, home, folder, installed, put, cli };
}

test('status compares recorded, home and repo files and ignores installer exclusions', t => {
  const f = fixture(t);
  let r = f.cli('--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).mods[0].repoVersion, '1.0');
  f.put(f.folder, 'repo.js', 'repo edit');
  f.put(f.installed, 'home.js', 'home edit');
  f.put(f.folder, 'both.js', 'repo edit');
  f.put(f.installed, 'both.js', 'home edit');
  f.put(f.folder, 'new.js', 'new repo');
  f.put(f.installed, 'hot.js', 'new home');
  f.put(f.installed, 'data/private.txt', 'user data');
  f.put(f.installed, 'node_modules/ignored.js', 'ignored');
  f.put(f.installed, 'mod.json', JSON.stringify({ version: '2.0', plus: { userData: ['data'] } }));
  r = f.cli('--only', id, '--json');
  assert.equal(r.status, 1, r.stderr);
  const parsed = JSON.parse(r.stdout), mod = parsed.mods[0];
  assert.equal(parsed.inSync, false);
  assert.equal(mod.homeVersion, '2.0');
  const states = Object.fromEntries(mod.files.map(file => [file.path, file.state]));
  assert.deepEqual(Object.fromEntries(['stable.js', 'repo.js', 'home.js', 'both.js', 'new.js', 'hot.js'].map(x => [x, states[x]])), {
    'stable.js': 'in-sync', 'repo.js': 'repo-changed', 'home.js': 'home-changed', 'both.js': 'both-changed', 'new.js': 'repo-only', 'hot.js': 'home-only',
  });
  assert.equal(states['data/private.txt'], undefined);
  assert.equal(states['node_modules/ignored.js'], undefined);
  const text = f.cli().stdout;
  assert.match(text, /node tools\/install\.mjs/);
  assert.match(text, /--pull herdr-plus-example --apply/);
  assert.match(text, /resolve by hand/);
});

test('dry run and apply copy only home changes without updating the installation record', t => {
  const f = fixture(t);
  f.put(f.installed, 'home.js', 'hotfix');
  f.put(f.installed, 'nested/new.js', 'new hotfix');
  f.put(f.installed, 'data/private', 'leave alone');
  const manifest = fs.readFileSync(path.join(f.home, '.herdr-plus/installed.json'));
  let r = f.cli('--pull', id);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Dry run/);
  assert.match(r.stdout, /git -C .*status --short/);
  assert.match(r.stdout, /node tools\/run-tests.mjs/);
  assert.notEqual(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
  assert.equal(fs.existsSync(path.join(f.folder, 'nested/new.js')), false);
  r = f.cli('--pull', id, '--apply');
  assert.equal(r.status, 1, r.stderr);
  assert.equal(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
  assert.equal(fs.readFileSync(path.join(f.folder, 'nested/new.js'), 'utf8'), 'new hotfix');
  assert.equal(fs.existsSync(path.join(f.folder, 'data')), false);
  assert.deepEqual(fs.readFileSync(path.join(f.home, '.herdr-plus/installed.json')), manifest);
});

test('dirty tree requires force, but conflicts are always refused before any writes', t => {
  const f = fixture(t);
  f.put(path.join(f.repo, id), 'README.md', 'dirty documentation');
  f.put(f.installed, 'home.js', 'hotfix');
  let r = f.cli('--pull', id, '--apply');
  assert.match(r.stderr, /Uncommitted changes/);
  fs.unlinkSync(path.join(f.repo, id, 'README.md'));
  f.put(f.folder, 'repo.js', 'dirty');
  r = f.cli('--pull', id, '--apply');
  assert.match(r.stderr, /Uncommitted changes/);
  assert.notEqual(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
  f.put(f.installed, 'repo.js', 'conflicting edit');
  r = f.cli('--pull', id, '--apply', '--force');
  assert.match(r.stderr, /both-changed/);
  assert.notEqual(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
  f.put(f.installed, 'repo.js', 'original repo.js\n');
  r = f.cli('--pull', id, '--apply', '--force');
  assert.match(r.stdout, /pull .*home.js/);
  assert.equal(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
});

test('generated kit and deleted home files are refused without partial writes', t => {
  const f = fixture(t);
  f.put(f.installed, 'home.js', 'hotfix');
  f.put(f.installed, '_kit/shared.js', 'kit edit');
  let r = f.cli('--pull', id, '--apply');
  assert.match(r.stderr, /regenerate with node tools\/sync-kit.mjs/);
  assert.notEqual(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
  f.put(f.installed, '_kit/shared.js', 'original _kit/shared.js\n');
  f.put(f.installed, '_kit/new.js', 'new generated file');
  r = f.cli('--pull', id, '--apply');
  assert.match(r.stderr, /regenerate with node tools\/sync-kit.mjs/);
  fs.unlinkSync(path.join(f.installed, '_kit/new.js'));
  fs.unlinkSync(path.join(f.installed, 'delete.js'));
  r = f.cli('--pull', id, '--apply');
  assert.match(r.stderr, /deleted in home; resolve by hand/);
  assert.ok(fs.existsSync(path.join(f.folder, 'delete.js')));
  assert.notEqual(fs.readFileSync(path.join(f.folder, 'home.js'), 'utf8'), 'hotfix');
});

test('rejects invalid selection and unsafe repo/home overlap', t => {
  const f = fixture(t);
  assert.match(f.cli('--only', '../outside').stderr, /Invalid mod id/);
  assert.match(f.cli('--only', 'herdr-plus-missing').stderr, /Not recorded/);
  assert.match(f.cli('--apply').stderr, /require --pull/);
  const r = run(process.execPath, [path.join(root, 'tools/home-status.mjs'), '--home', f.home, '--repo', f.tmp, '--pull', id, '--apply'], { env: { ...process.env, HOME: f.tmp } });
  assert.match(r.stderr, /must be separate/);
});

test('default selection includes all installed mods, while --only limits the comparison', t => {
  const f = fixture(t), second = 'herdr-plus-another';
  const folder = path.join(f.repo, second, 'mods', second);
  f.put(folder, 'mod.json', JSON.stringify({ version: '2', plus: {} }));
  f.put(folder, 'main.js', 'initial');
  const r = run(process.execPath, [path.join(root, 'tools/install.mjs'), '--home', f.home, '--repo', f.repo, '--only', second], { env: { ...process.env, HOME: f.tmp } });
  assert.equal(r.status, 0, r.stderr);
  f.put(path.join(f.home, 'mods', second), 'main.js', 'changed');
  const all = f.cli('--json');
  assert.equal(all.status, 1);
  assert.deepEqual(JSON.parse(all.stdout).mods.map(mod => mod.id), [second, id]);
  const selected = f.cli('--only', id, '--json');
  assert.equal(selected.status, 0);
  assert.deepEqual(JSON.parse(selected.stdout).mods.map(mod => mod.id), [id]);
});

test('rejects unsafe recorded paths and preserves previously declared user data', t => {
  const f = fixture(t);
  const manifestPath = path.join(f.home, '.herdr-plus/installed.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest[id].userData.push('saved');
  f.put(f.installed, 'saved/private', 'private');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.equal(f.cli('--json').status, 0);
  manifest[id].files[`mods/${id}/../../escape`] = 'bad';
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const result = f.cli('--json');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid recorded path/);
});
