import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRegistry, collectBlocks, manifestPaths, parseManifest } from '../../herdr-plus-tabs/mods/herdr-plus-tabs/registry.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tool = path.join(root, 'tools/migrate-home.mjs');
const map = JSON.parse(fs.readFileSync(path.join(root, 'tools/rename-map.json')));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function put(file, content) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n'); }
function run(home, repo, ...args) { return spawnSync(process.execPath, [tool, '--home', home, '--repo', repo, ...args], { encoding: 'utf8' }); }
function snapshot(root) {
  const found = {};
  function walk(dir, rel = '') {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = path.join(rel, e.name);
      if (name === '.herdr-plus') continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), name);
      else found[name] = fs.readFileSync(path.join(dir, e.name)).toString('base64');
    }
  }
  walk(root); return found;
}
function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-migration-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, 'home'), repo = path.join(tmp, 'repo');
  fs.mkdirSync(home);
  for (const id of Object.values(map.mods)) {
    const dir = path.join(repo, id, 'mods', id);
    const manifest = id === 'herdr-plus-kanban' ? read(path.join(root, 'herdr-plus-kanban/mods/herdr-plus-kanban/mod.json')) : { version: '1', plus: id === 'herdr-plus-tabs' ? { keys: { 'cmd-s': 'herdr-plus-tabs.panel:sessions', 'cmd-n': 'new.action' } } : {} };
    put(path.join(dir, 'mod.json'), manifest);
    put(path.join(dir, 'main.js'), id === 'herdr-plus-kanban' ? 'shared("herdr-plus-kanban.used");\nconst UNUSED = "herdr-plus-kanban.notstate";\n' : '// mod\n');
  }
  put(path.join(repo, 'herdr-plus/layouts/herdr-plus.json'), read(path.join(root, 'herdr-plus/layouts/herdr-plus.json')));
  for (const old of ['herdr-tabs-plus', 'kanban', 'better-files']) {
    put(path.join(home, 'mods', old, 'mod.json'), { name: old });
    put(path.join(home, 'mods', old, 'main.js'), `// ${old}\n`);
  }
  put(path.join(home, 'mods/worktree-hook/mod.json'), { title: 'Personal tool' });
  put(path.join(home, 'data/kanban/board.json'), '{"cards":["one"]}\n');
  put(path.join(home, 'data/sessions-workspace.json'), '{"sessions":1}\n');
  put(path.join(home, 'data/session-commands-requests/request.json'), '{"pending":true}\n');
  put(path.join(home, 'data/agent-diagrams-live.json'), '{"diagrams":1}\n');
  put(path.join(home, 'data/sessions.cache'), 'cache');
  put(path.join(home, 'data/sessions-held.lock'), 'lock');
  put(path.join(home, 'data/sessions.tmp.123'), 'temporary');
  put(path.join(home, 'shared.json'), { 'better-files.viewers': { a: 1 }, 'kanban.used': 2, 'kanban.unused': 3, 'kanban.notstate': 4, 'kanban.board.personal': { cards: 2 }, 'sessions.since_ms': 123, 'other.value': 5, 'kanban.conflict': 'old', 'herdr-plus-kanban.conflict': 'new', 'kanban.density': 'compact', 'herdr-plus.toolbar.density': 'custom' });
  put(path.join(home, 'keys.json'), { global: { 'cmd-s': 'herdr-tabs-plus.panel:sessions', 'cmd-f': 'better-files.save', 'cmd-k': 'mod.open:kanban', 'cmd-x': 'other.action', 'cmd-e': 'herdr-tabs-plus.panel:extra' } });
  put(path.join(home, 'settings.json'), { mods: { kanban: { active: true } }, preferred: 'better-files', untouched: 'hello' });
  put(path.join(home, 'layouts/custom.json'), { id: 'sessions', children: [{ content: { mod: 'herdr-tabs-plus', props: { mod: 'kanban', include: ['better-files'] } } }, { id: 'extra', content: { mod: 'worktree-hook', props: { value: 42 } } }] });
  return { home, repo };
}

test('dry run is read-only and apply migrates data, shared state, bindings, settings and all layouts', t => {
  const { home, repo } = fixture(t), initial = snapshot(home);
  let r = run(home, repo);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /dry run/i);
  assert.match(r.stderr, /WARN worktree-hook has no plus\.toolbar: its tab-bar button will not appear; add a plus\.toolbar to its mod\.json \(see docs\/extend\.md\)/);
  assert.deepEqual(snapshot(home), initial); assert.equal(fs.existsSync(path.join(home, '.herdr-plus')), false);
  r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /WARN worktree-hook has no plus\.toolbar/);
  assert.match(r.stderr, /conflict/i);
  assert.ok(fs.existsSync(path.join(home, 'mods/herdr-plus-tabs/main.js')));
  assert.equal(fs.readFileSync(path.join(home, 'data/herdr-plus-kanban/board.json'), 'utf8'), '{"cards":["one"]}\n');
  assert.equal(fs.readFileSync(path.join(home, 'data/herdr-plus-sessions-workspace.json'), 'utf8'), '{"sessions":1}\n');
  assert.equal(fs.readFileSync(path.join(home, 'data/herdr-plus-commands-requests/request.json'), 'utf8'), '{"pending":true}\n');
  assert.equal(fs.readFileSync(path.join(home, 'data/herdr-plus-diagrams-live.json'), 'utf8'), '{"diagrams":1}\n');
  assert.equal(fs.readFileSync(path.join(home, 'data/herdr-plus-sessions.cache'), 'utf8'), 'cache');
  assert.equal(fs.existsSync(path.join(home, 'data/herdr-plus-sessions-held.lock')), false);
  assert.equal(fs.existsSync(path.join(home, 'data/herdr-plus-sessions.tmp.123')), false);
  const shared = read(path.join(home, 'shared.json'));
  assert.deepEqual(shared['herdr-plus.files.viewers'], { a: 1 });
  assert.equal(shared['herdr-plus-kanban.used'], 2); assert.equal(shared['kanban.unused'], 3); assert.equal(shared['herdr-plus-kanban.unused'], 3);
  assert.equal(shared['kanban.notstate'], 4); assert.equal(shared['herdr-plus-kanban.notstate'], 4);
  assert.deepEqual(shared['herdr-plus-kanban.board.personal'], { cards: 2 }); assert.equal(shared['kanban.board.personal'].cards, 2);
  assert.equal(shared['herdr-plus-sessions.since_ms'], 123); assert.equal(shared['other.value'], 5);
  assert.equal(shared['kanban.conflict'], 'old'); assert.equal(shared['herdr-plus-kanban.conflict'], 'new');
  assert.equal(shared['kanban.density'], 'compact'); assert.equal(shared['herdr-plus.toolbar.density'], 'custom');
  const keys = read(path.join(home, 'keys.json')).global;
  assert.equal(keys['cmd-s'], 'herdr-plus-tabs.panel:sessions'); assert.equal(keys['cmd-f'], 'herdr-plus-files.save');
  assert.equal(keys['cmd-k'], 'mod.open:herdr-plus-kanban'); assert.equal(keys['cmd-x'], 'other.action'); assert.equal(keys['cmd-n'], 'new.action');
  const layout = read(path.join(home, 'layouts/custom.json'));
  assert.equal(layout.id, 'sessions'); assert.equal(layout.children[0].content.mod, 'herdr-plus-tabs');
  assert.equal(layout.children[0].content.props.mod, 'herdr-plus-kanban'); assert.deepEqual(layout.children[0].content.props.include, ['herdr-plus-files']);
  assert.deepEqual(layout.children[1], { id: 'extra', content: { mod: 'worktree-hook', props: { value: 42 } } });
  assert.deepEqual(read(path.join(home, 'settings.json')), { mods: { 'herdr-plus-kanban': { active: true } }, preferred: 'herdr-plus-files', untouched: 'hello' });
  assert.ok(fs.existsSync(path.join(home, 'mods/kanban/main.js')));
  const after = snapshot(home), backups = fs.readdirSync(path.join(home, '.herdr-plus/backup'));
  r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /no changes needed/);
  assert.deepEqual(snapshot(home), after); assert.deepEqual(fs.readdirSync(path.join(home, '.herdr-plus/backup')), backups);
});

function node(layout, id) {
  if (!layout || typeof layout !== 'object') return null;
  if (layout.id === id && layout.type) return layout;
  for (const child of Object.values(layout)) {
    const found = node(child, id);
    if (found) return found;
  }
  return null;
}

test('toolbar wiring produces Kanban and Changes through the real registry and is undoable', t => {
  const { home, repo } = fixture(t);
  put(path.join(home, 'mods/gitview/mod.json'), { title: 'Changes' });
  const file = path.join(home, 'layouts/personal.json');
  put(file, { id: 'root', type: 'column', children: [
    { id: 'tabs', type: 'block', content: { mod: 'herdr-tabs-plus', props: { custom: true } } },
    { id: 'panel-body', type: 'stack', children: [
      { id: 'changes', type: 'block', content: { mod: 'gitview', props: { replaces: 'changes', custom: 3 } } },
      { id: 'personal-extra', type: 'block', content: { mod: 'worktree-hook' } },
    ] },
  ] });
  const keysFile = path.join(home, 'keys.json'), keys = read(keysFile);
  keys.global['cmd-g'] = 'herdr-tabs-plus.panel:changes'; put(keysFile, keys);
  const original = fs.readFileSync(file), before = snapshot(home);
  let r = run(home, repo); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Wire the toolbar/); assert.match(r.stdout, /layouts\/personal\.json: add plus wiring to tabs/);
  assert.deepEqual(snapshot(home), before);
  r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /WARN gitview has no plus\.toolbar/);
  const layout = read(file), tabs = node(layout, 'tabs'), body = node(layout, 'panel-body');
  assert.equal(tabs.content.props.custom, true);
  assert.ok(tabs.content.props.plus.groups.agent);
  assert.deepEqual(tabs.content.props.plus.include, ['herdr-plus-kanban']);
  assert.deepEqual(node(layout, 'changes').content.props.replaces, 'changes');
  assert.equal(node(layout, 'changes').content.props.custom, 3);
  assert.equal(node(layout, 'changes').content.mod, 'gitview');
  assert.equal(node(layout, 'personal-extra').content.mod, 'worktree-hook');
  const blocks = collectBlocks(body), plus = tabs.content.props.plus, manifests = {};
  for (const id of manifestPaths(blocks, plus.include)) {
    const manifest = path.join(home, 'mods', id, 'mod.json');
    if (fs.existsSync(manifest)) manifests[id] = parseManifest(fs.readFileSync(manifest, 'utf8'));
  }
  const registry = buildRegistry(blocks, manifests, { include: plus.include, groups: plus.groups });
  assert.ok(registry.buttons.some(button => button.id === 'kanban'));
  assert.ok(registry.buttons.some(button => button.id === 'changes' && button.panelId === 'changes'));
  const backups = fs.readdirSync(path.join(home, '.herdr-plus/backup'));
  r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /no changes needed/);
  assert.deepEqual(fs.readdirSync(path.join(home, '.herdr-plus/backup')), backups);
  r = run(home, repo, '--undo', path.join(home, '.herdr-plus/backup', backups[0])); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fs.readFileSync(file), original);
});

test('toolbar wiring respects existing plus values, installed includes, and layouts without the tabs mod', t => {
  const { home, repo } = fixture(t);
  const reference = path.join(repo, 'herdr-plus/layouts/herdr-plus.json'), ref = read(reference);
  node(ref, 'tabs').content.props.plus.include.push('personal-widget', 'herdr-plus-not-installed');
  put(reference, ref); put(path.join(home, 'mods/personal-widget/mod.json'), {});
  const tabs = { id: 'tabs', type: 'block', content: { mod: 'herdr-tabs-plus', props: { plus: { include: ['my-existing'], groups: { agent: { label: 'Mine' } }, custom: 9 } } } };
  const changes = { id: 'changes', type: 'block', content: { mod: 'gitview', props: { replaces: 'old', plus: { toolbar: { id: 'personal' }, custom: true } } } };
  put(path.join(home, 'layouts/existing.json'), { id: 'root', type: 'column', children: [tabs, changes] });
  put(path.join(home, 'layouts/no-tabs.json'), { id: 'root', type: 'column', children: [changes] });
  put(path.join(home, 'layouts/other-tabs.json'), { id: 'root', type: 'column', children: [{ id: 'tabs', type: 'block', content: { mod: 'other-tabs' } }, changes] });
  put(path.join(home, 'layouts/null-plus.json'), { id: 'root', type: 'column', children: [{ id: 'tabs', type: 'block', content: { mod: 'herdr-tabs-plus', props: { plus: null } } }] });
  put(path.join(home, 'layouts/new-plus.json'), { id: 'root', type: 'column', children: [{ id: 'tabs', type: 'block', content: { mod: 'herdr-tabs-plus' } }] });
  const r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr);
  const existing = read(path.join(home, 'layouts/existing.json'));
  assert.deepEqual(node(existing, 'tabs').content.props.plus, { include: ['my-existing', 'herdr-plus-kanban', 'personal-widget'], groups: { agent: { label: 'Mine' } }, custom: 9 });
  assert.deepEqual(node(existing, 'changes').content.props, changes.content.props);
  assert.deepEqual(read(path.join(home, 'layouts/no-tabs.json')).children[0], changes);
  assert.deepEqual(read(path.join(home, 'layouts/other-tabs.json')).children[1], changes);
  assert.equal(node(read(path.join(home, 'layouts/null-plus.json')), 'tabs').content.props.plus, null);
  assert.deepEqual(node(read(path.join(home, 'layouts/new-plus.json')), 'tabs').content.props.plus.include, ['herdr-plus-kanban', 'personal-widget']);
});

test('key sections merge safely and workspace snapshots are rewritten, backed up and undone', t => {
  const { home, repo } = fixture(t);
  const keyFile = path.join(home, 'keys.json'), keys = read(keyFile);
  keys['mod:better-files'] = { 'cmd-a': 'better-files.save', 'cmd-b': 'better-files.open', 'cmd-c': 'better-files.same' };
  keys['mod:herdr-plus-files'] = { 'cmd-b': 'personal.action', 'cmd-c': 'herdr-plus-files.same', 'cmd-z': 'keep' };
  keys['mod:kanban'] = { 'cmd-k': 'mod.open:kanban' };
  put(keyFile, keys);
  const snapshotData = { tabs: [{ content: { mod: 'better-files', label: 'better-files' } }, { nested: [{ mod: 'session-commands' }, { mod: 'unknown' }] }], mod: 'herdr-tabs-plus' };
  put(path.join(home, 'data/sessions-workspace.json'), snapshotData);
  put(path.join(home, 'data/other-workspace.json'), snapshotData);
  put(path.join(home, 'data/other.json'), snapshotData);
  const initial = snapshot(home);
  let r = run(home, repo); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Key section conflict mod:better-files -> mod:herdr-plus-files cmd-b/);
  assert.deepEqual(snapshot(home), initial);
  r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NOTE: If an open tab still uses better-files/);
  const backup = path.join(home, '.herdr-plus/backup', fs.readdirSync(path.join(home, '.herdr-plus/backup'))[0]);
  assert.ok(r.stdout.includes(`cp -R '${backup}/mods/better-files' '${home}/mods/better-files'`));
  const result = read(keyFile);
  assert.deepEqual(result['mod:herdr-plus-files'], { 'cmd-b': 'personal.action', 'cmd-c': 'herdr-plus-files.same', 'cmd-z': 'keep', 'cmd-a': 'herdr-plus-files.save' });
  assert.deepEqual(result['mod:better-files'], { 'cmd-b': 'herdr-plus-files.open' });
  assert.deepEqual(result['mod:herdr-plus-kanban'], { 'cmd-k': 'mod.open:herdr-plus-kanban' });
  assert.equal(Object.hasOwn(result, 'mod:kanban'), false);
  const expected = { tabs: [{ content: { mod: 'herdr-plus-files', label: 'better-files' } }, { nested: [{ mod: 'herdr-plus-commands' }, { mod: 'unknown' }] }], mod: 'herdr-plus-tabs' };
  assert.deepEqual(read(path.join(home, 'data/herdr-plus-sessions-workspace.json')), expected);
  assert.deepEqual(read(path.join(home, 'data/other-workspace.json')), expected);
  assert.deepEqual(read(path.join(home, 'data/other.json')), snapshotData);
  assert.equal(fs.existsSync(path.join(home, 'data/sessions-workspace.json')), false);
  const after = snapshot(home), backups = fs.readdirSync(path.join(home, '.herdr-plus/backup'));
  r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no changes needed/); assert.deepEqual(snapshot(home), after);
  assert.deepEqual(fs.readdirSync(path.join(home, '.herdr-plus/backup')), backups);
  r = run(home, repo, '--undo', backup); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snapshot(home), initial);
});

test('invalid workspace JSON aborts before any write', t => {
  const { home, repo } = fixture(t);
  put(path.join(home, 'data/broken-workspace.json'), '{broken');
  const initial = snapshot(home), r = run(home, repo, '--apply');
  assert.equal(r.status, 1); assert.match(r.stderr, /Invalid workspace snapshot/);
  assert.deepEqual(snapshot(home), initial);
  assert.equal(fs.existsSync(path.join(home, '.herdr-plus')), false);
});

test('remove-old and undo restore byte-identical pre-migration files', t => {
  const { home, repo } = fixture(t), initial = snapshot(home);
  let r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(home, 'mods/kanban')), false);
  assert.equal(fs.existsSync(path.join(home, 'data/kanban')), false);
  assert.equal(fs.existsSync(path.join(home, 'data/sessions-workspace.json')), false);
  assert.ok(fs.existsSync(path.join(home, 'data/herdr-plus-sessions-workspace.json')));
  assert.equal(fs.existsSync(path.join(home, 'data/session-commands-requests')), false);
  assert.ok(fs.existsSync(path.join(home, 'data/sessions-held.lock')));
  assert.ok(fs.existsSync(path.join(home, 'data/sessions.tmp.123')));
  const shared = read(path.join(home, 'shared.json'));
  assert.equal(Object.hasOwn(shared, 'kanban.used'), false); assert.equal(Object.hasOwn(shared, 'kanban.unused'), false);
  assert.equal(Object.hasOwn(shared, 'kanban.board.personal'), false); assert.deepEqual(shared['herdr-plus-kanban.board.personal'], { cards: 2 });
  assert.equal(Object.hasOwn(shared, 'sessions.since_ms'), false); assert.equal(shared['herdr-plus-sessions.since_ms'], 123);
  assert.equal(shared['kanban.conflict'], 'old'); assert.equal(shared['herdr-plus-kanban.conflict'], 'new'); assert.equal(shared['other.value'], 5);
  assert.equal(shared['kanban.density'], 'compact');
  const backup = path.join(home, '.herdr-plus/backup', fs.readdirSync(path.join(home, '.herdr-plus/backup'))[0]);
  assert.ok(fs.existsSync(path.join(backup, 'migration.json')));
  r = run(home, repo, '--undo', backup); assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snapshot(home), initial);
  assert.equal(fs.existsSync(path.join(home, '.herdr-plus/installed.json')), false);
});

test('toolbar warnings require an existing personal mod, a panel binding and no toolbar', t => {
  const { home, repo } = fixture(t);
  put(path.join(home, 'mods/has-toolbar/mod.json'), { plus: { toolbar: { id: 'toolbar' } } });
  put(path.join(home, 'mods/no-binding/mod.json'), {});
  put(path.join(home, 'mods/layout-only/mod.json'), {});
  put(path.join(home, 'mods/suggested-only/mod.json'), {});
  for (const id of ['files', 'changes', 'pane']) put(path.join(home, 'mods', id, 'mod.json'), {});
  const tabsManifest = path.join(repo, 'herdr-plus-tabs/mods/herdr-plus-tabs/mod.json'), tabs = read(tabsManifest);
  tabs.plus.keys['cmd-auto'] = 'herdr-plus-tabs.panel:suggested-only';
  put(tabsManifest, tabs);
  const file = path.join(home, 'layouts/custom.json'), layout = read(file);
  layout.children.push(
    { id: 'toolbar', content: { mod: 'has-toolbar' } },
    { id: 'no-binding', content: { mod: 'no-binding' } },
    { id: 'missing', content: { mod: 'missing-mod' } },
    { id: 'layout-only', content: { mod: 'layout-only' } },
    { id: 'suggested-only', content: { mod: 'suggested-only' } },
    { id: 'herdr-tabs-plus.panel:layout-only' },
    { id: 'sessions', content: { mod: 'sessions' } },
    ...['files', 'changes', 'pane'].map(id => ({ id, content: { mod: id } })),
  );
  put(file, layout);
  const keysFile = path.join(home, 'keys.json'), keys = read(keysFile);
  keys.global['cmd-t'] = 'herdr-tabs-plus.panel:toolbar';
  keys.global['cmd-m'] = 'herdr-tabs-plus.panel:missing';
  for (const id of ['files', 'changes', 'pane']) keys.global[`cmd-${id}`] = `herdr-tabs-plus.panel:${id}`;
  put(keysFile, keys);
  const before = snapshot(home);
  const r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /WARN worktree-hook has no plus\.toolbar/);
  assert.match(r.stderr, /WARN layout-only has no plus\.toolbar/);
  assert.doesNotMatch(r.stderr, /WARN (has-toolbar|no-binding|missing-mod|suggested-only|herdr-plus-sessions|files|changes|pane) has no plus\.toolbar/);
  assert.ok(read(file).children.some(node => node.id === 'herdr-tabs-plus.panel:layout-only'));
  assert.equal(fs.readFileSync(path.join(home, 'mods/worktree-hook/mod.json')).toString('base64'), before['mods/worktree-hook/mod.json']);
});

test('a later remove-old removes identical copied data but preserves conflicting data', t => {
  const { home, repo } = fixture(t);
  let r = run(home, repo, '--apply'); assert.equal(r.status, 0, r.stderr);
  r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(home, 'data/kanban')), false);
  const other = fixture(t); put(path.join(other.home, 'data/herdr-plus-kanban/board.json'), 'different');
  put(path.join(other.home, 'data/herdr-plus-sessions-workspace.json'), '"different"');
  r = run(other.home, other.repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(other.home, 'data/kanban/board.json'), 'utf8'), '{"cards":["one"]}\n');
  assert.equal(fs.readFileSync(path.join(other.home, 'data/sessions-workspace.json'), 'utf8'), '{"sessions":1}\n');
  assert.equal(fs.readFileSync(path.join(other.home, 'data/herdr-plus-sessions-workspace.json'), 'utf8'), '"different"');
});

test('data entry matching uses the longest old id', t => {
  const { home, repo } = fixture(t), privateRepo = path.join(path.dirname(home), 'private');
  put(path.join(privateRepo, 'tools/rename-map.private.json'), { mods: { 'sessions-workspace': 'herdr-plus-custom' } });
  put(path.join(privateRepo, 'herdr-plus-custom/mods/herdr-plus-custom/mod.json'), {});
  put(path.join(privateRepo, 'herdr-plus-custom/mods/herdr-plus-custom/main.js'), '// custom\n');
  const r = run(home, repo, '--private-repo', privateRepo, '--apply'); assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(home, 'data/herdr-plus-custom.json')));
  assert.equal(fs.existsSync(path.join(home, 'data/herdr-plus-sessions-workspace.json')), false);
});

test('remove-old discards only specified ignorable mod leftovers', t => {
  const { home, repo } = fixture(t);
  put(path.join(home, 'mods/kanban/__pycache__/compiled.pyc'), 'cache');
  put(path.join(home, 'mods/kanban/nested/__pycache__/compiled.pyc'), 'nested cache');
  put(path.join(home, 'mods/kanban/.DS_Store'), 'metadata');
  put(path.join(home, 'mods/kanban/gpui-kit.d.ts'), 'generated');
  put(path.join(home, 'mods/kanban/jsconfig.json'), '{}');
  put(path.join(home, 'mods/kanban/.pytest_cache/values'), 'cache');
  put(path.join(home, 'mods/better-files/node_modules/keep'), 'keep');
  put(path.join(home, 'mods/better-files/.DS_Store'), 'keep while other entries remain');
  let r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.existsSync(path.join(home, 'mods/kanban')), false);
  assert.equal(fs.readFileSync(path.join(home, 'mods/better-files/.DS_Store'), 'utf8'), 'keep while other entries remain');
  assert.match(r.stdout, /Keeping mods\/better-files/);
  const backup = path.join(home, '.herdr-plus/backup', fs.readdirSync(path.join(home, '.herdr-plus/backup'))[0]);
  r = run(home, repo, '--undo', backup); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(home, 'mods/kanban/gpui-kit.d.ts'), 'utf8'), 'generated');
  assert.equal(fs.readFileSync(path.join(home, 'mods/kanban/.pytest_cache/values'), 'utf8'), 'cache');
  assert.equal(fs.existsSync(path.join(home, 'mods/kanban/__pycache__')), false);
  assert.equal(fs.existsSync(path.join(home, 'mods/kanban/.DS_Store')), false);
});

test('excluded files survive removal and do not cause repeated backups', t => {
  const { home, repo } = fixture(t);
  put(path.join(home, 'mods/kanban/node_modules/local/value'), 'do not delete');
  put(path.join(home, 'data/kanban/.DS_Store'), 'do not delete');
  let r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(home, 'mods/kanban/node_modules/local/value'), 'utf8'), 'do not delete');
  assert.equal(fs.readFileSync(path.join(home, 'data/kanban/.DS_Store'), 'utf8'), 'do not delete');
  const backups = fs.readdirSync(path.join(home, '.herdr-plus/backup'));
  r = run(home, repo, '--apply', '--remove-old'); assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no changes needed/);
  assert.deepEqual(fs.readdirSync(path.join(home, '.herdr-plus/backup')), backups);
});

test('guard refuses the real live home and a Herdr-looking scratch home without consent', t => {
  const { home, repo } = fixture(t);
  let r = run(path.join(os.userInfo().homedir, '.config/herdr-app'), repo, '--apply');
  assert.equal(r.status, 1); assert.match(r.stderr, /refusing.*live/i);
  put(path.join(home, 'herdr.d.ts'), ''); put(path.join(home, 'layouts/main.json'), {});
  r = run(home, repo); assert.equal(r.status, 1); assert.match(r.stderr, /refusing.*live/i);
});

test('undo rejects a backup outside the selected home', t => {
  const { home, repo } = fixture(t);
  const r = run(home, repo, '--undo', repo); assert.equal(r.status, 1); assert.match(r.stderr, /backup must/i);
});
