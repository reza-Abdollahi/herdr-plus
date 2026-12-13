import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLayout } from '../layout-diff.mjs';
import { applyLayout } from '../build-layout.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('layout overlay reconstructs a real-shaped tree including child order', () => {
  const a = { id: 'root', type: 'row', options: { theme: 'old' }, children: [
    { id: 'sidebar', type: 'column', children: [{ id: 'files', type: 'block', content: { mod: 'files' } }, { id: 'old', type: 'block' }] },
    { id: 'main', type: 'stack', children: [{ id: 'pane', type: 'block' }] }
  ] };
  const b = { id: 'root', type: 'row', options: { theme: 'new' }, children: [
    { id: 'main', type: 'stack', children: [{ id: 'pane', type: 'block' }, { id: 'files', type: 'block', content: { mod: 'plus-files' } }] },
    { id: 'sidebar', type: 'column', children: [{ id: 'new', type: 'block', content: { mod: 'new' } }] }
  ] };
  const overlay = diffLayout(a, b);
  assert.deepEqual(applyLayout(a, overlay), b);
  assert.throws(() => applyLayout({ ...a, children: [] }, overlay), /missing/i);
});

test('overlay CLI round-trips and rejects missing base nodes without writing output', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-layout-'));
  const base = { id: 'root', type: 'row', children: [{ id: 'one', type: 'block' }] };
  const target = { id: 'root', type: 'row', children: [{ id: 'two', type: 'block' }, { id: 'one', type: 'block', content: { mod: 'x' } }] };
  const a = path.join(tmp, 'a.json'), b = path.join(tmp, 'b.json'), overlay = path.join(tmp, 'overlay.json'), out = path.join(tmp, 'out.json');
  fs.writeFileSync(a, JSON.stringify(base)); fs.writeFileSync(b, JSON.stringify(target));
  let r = spawnSync(process.execPath, ['tools/layout-diff.mjs', '--from', a, '--to', b, '--out', overlay], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  r = spawnSync(process.execPath, ['tools/build-layout.mjs', '--base', a, '--overlay', overlay, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out)), target);
  fs.writeFileSync(a, JSON.stringify({ id: 'root', type: 'row', children: [] }));
  fs.unlinkSync(out);
  r = spawnSync(process.execPath, ['tools/build-layout.mjs', '--base', a, '--overlay', overlay, '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing.*one/i);
  assert.equal(fs.existsSync(out), false);
});

test('diff handles empty, removed and inserted child lists', () => {
  const cases = [
    [{ id: 'root', type: 'row' }, { id: 'root', type: 'row', children: [] }],
    [{ id: 'root', children: [{ id: 'a', children: [{ id: 'b' }] }] }, { id: 'root' }],
    [{ id: 'root', children: [] }, { id: 'root', children: [{ id: 'a', children: [{ id: 'b' }] }] }],
  ];
  for (const [a, b] of cases) assert.deepEqual(applyLayout(a, diffLayout(a, b)), b);
});
import { transformMigrationLayout } from '../lib/layout-migration.mjs';

test('migration drops only explicitly selected node ids', () => {
  const source = { children: [{ id: 'keep' }, { id: 'remove' }] };
  assert.deepEqual(transformMigrationLayout(source, {}, []), source);
  assert.deepEqual(transformMigrationLayout(source, {}, ['remove']), { children: [{ id: 'keep' }] });
});
