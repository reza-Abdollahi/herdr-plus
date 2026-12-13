import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { rewrite, findOldIds, findBareOldIds } from '../lib/rename.mjs';
import { project, temp, put } from './fixtures/repo.mjs';
const map = JSON.parse(fs.readFileSync(`${project}/tools/rename-map.json`));

test('rewrites recognized tokens longest first, not plain words', () => {
  const text = 'sessions and kanban and files pane spaces agents tabs workspace-chrome\n"mod": "better-files"\nmods/herdr-tabs-plus/x\n"herdr-tabs-plus.panel:sessions"\nmod.open:kanban\nfrom "../session-changes/main.js"\nbetter-files.viewers kanban.barButtons';
  const out = rewrite(text, map, { kind: 'js' });
  assert.match(out, /^sessions and kanban and files pane spaces agents tabs workspace-chrome/m);
  for (const value of ['"mod": "herdr-plus-files"', 'mods/herdr-plus-tabs/x', 'herdr-plus-tabs.panel:sessions', 'mod.open:herdr-plus-kanban', '../herdr-plus-edits/main.js', 'herdr-plus.files.viewers', 'herdr-plus.toolbar.buttons']) assert.ok(out.includes(value), value);
  assert.equal(rewrite(out, map, { kind: 'js' }), out);
  assert.equal(findOldIds(out, map).length, 0);
  assert.ok(findOldIds(text, map).length >= 6);
});

test('keeps layout node ids, variables and property access of generic words', () => {
  const layout = '{"id":"sessions","type":"block","content":{"mod":"sessions"}}';
  assert.equal(rewrite(layout, map, { kind: 'json' }), '{"id":"sessions","type":"block","content":{"mod":"herdr-plus-sessions"}}');
  const js = 'const n = sessions.length; this.kanban.open(); kanban.board; panelId: "agent-prompts"';
  assert.equal(rewrite(js, map, { kind: 'js' }), js);
  assert.equal(rewrite('{"cmd-shift-s":"herdr-tabs-plus.panel:sessions","mod:better-files":{}}', map, { kind: 'json' }), '{"cmd-shift-s":"herdr-plus-tabs.panel:sessions","mod:herdr-plus-files":{}}');
  assert.equal(rewrite('const MOD = "herdr-tabs-plus";', map, { kind: 'js' }), 'const MOD = "herdr-plus-tabs";');
});

test('findBareOldIds reports quoted leftovers for manual triage', () => {
  const found = findBareOldIds('panelId: "agent-prompts", other: \'kanban\'', map).map(x => x.token);
  assert.deepEqual(found, ['kanban', 'agent-prompts'].sort((a, b) => 'panelId: "agent-prompts", other: \'kanban\''.indexOf(a) - 'panelId: "agent-prompts", other: \'kanban\''.indexOf(b)));
});

test('does not rewrite embedded id prefixes or data values', () => {
  const text = 'my-kanban.open kanbanize.open mods/sessions-extra/x mod.open:kanban-extra prose sessions';
  assert.equal(rewrite(text, map, { kind: 'js' }), text);
});

test('rewrite honors the repository allowlist when given a file context', () => {
  const root = temp();
  put(root, 'tools/rename-allow.json', [{ file: '**/data.js', token: 'kanban' }]);
  assert.equal(rewrite('mod.open:kanban', map, { kind: 'js', root, file: 'mods/data.js' }), 'mod.open:kanban');
  assert.equal(rewrite('mod.open:kanban', map, { kind: 'js', root, file: 'mods/app.js' }), 'mod.open:herdr-plus-kanban');
});

test('new namespaced shared keys stay unchanged on subsequent passes', () => {
  const first = rewrite('kanban.overlay.open kanban.density', map, { kind: 'js' });
  assert.equal(first, 'herdr-plus.kanban.overlay.open herdr-plus.toolbar.density');
  assert.equal(rewrite(first, map, { kind: 'js' }), first);
  assert.deepEqual(findOldIds(first, map, { kind: 'js' }), []);
});

test('rewrites mod comparisons, settings loaders, data dirs, path joins and icon maps', () => {
  const cases = [
    ['p.mod === "session-commands"', 'p.mod === "herdr-plus-commands"'],
    ['panes().filter((p) => p.mod !== "better-files")', 'panes().filter((p) => p.mod !== "herdr-plus-files")'],
    ['await loadSettings("better-files", DEFAULTS)', 'await loadSettings("herdr-plus-files", DEFAULTS)'],
    ['APP / "data" / "session-file-activity"', 'APP / "data" / "herdr-plus-activity"'],
    ['path.join(HOME, "data", "file-diagrams")', 'path.join(HOME, "data", "herdr-plus-file-diagrams")'],
    ['{ "better-files": "mods/better-files/x.svg" }', '{ "herdr-plus-files": "mods/herdr-plus-files/x.svg" }'],
    ['{ "name": "change-diagrams" }', '{ "name": "herdr-plus-change-diagrams" }'],
    ['// the mod (`agent-diagrams`) draws', '// the mod (`herdr-plus-diagrams`) draws'],
  ];
  for (const [input, expected] of cases) assert.equal(rewrite(input, map, { kind: 'js' }), expected);
  const keep = ['.id("session-commands")', 'slotPath(layout(), "session-changes")', 'Panel({ id: "better-files" })', 'const sessions = []; sessions.length'];
  for (const k of keep) assert.equal(rewrite(k, map, { kind: 'js' }), k);
});

test('rewrites mods/ and data/ paths that end without a slash', () => {
  assert.equal(rewrite('`${appHome()}/mods/herdr-scheduler`', map, { kind: 'js' }), '`${appHome()}/mods/herdr-plus-scheduler`');
  assert.equal(rewrite('`${appHome()}/data/herdr-scheduler/history`', map, { kind: 'js' }), '`${appHome()}/data/herdr-plus-scheduler/history`');
  assert.equal(rewrite('const d = `${appHome()}/mods/session-changes`;', map, { kind: 'js' }), 'const d = `${appHome()}/mods/herdr-plus-edits`;');
  const keep = '`${home}/data/sessions.json` and mods/sessions-extra';
  assert.equal(rewrite(keep, map, { kind: 'js' }), keep);
});

test('rewriting works without a private mapping', () => {
  for (const privateMap of [undefined, {}]) {
    const config = { mods: { old: 'new' }, sharedKeys: {} };
    if (privateMap) config.private = privateMap;
    assert.equal(rewrite('mods/old/icon.svg', config), 'mods/new/icon.svg');
    assert.equal(findOldIds('mods/old/icon.svg', config).length, 1);
  }
});
