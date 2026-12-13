import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeKeys, mergeSettings } from '../lib/jsonmerge.mjs';

test('key merges preserve existing bindings and report conflicts', () => {
  const result = mergeKeys({ global: { a: 'user' } }, { global: { a: 'wanted', b: 'added' } });
  assert.deepEqual(result.merged, { global: { a: 'user', b: 'added' } });
  assert.deepEqual(result.added, [{ section: 'global', key: 'b', value: 'added' }]);
  assert.deepEqual(result.conflicts, [{ section: 'global', key: 'a', existing: 'user', wanted: 'wanted' }]);
});

test('settings merge only missing layout defaults', () => {
  const result = mergeSettings({ layouts: { 'herdr-plus': { x: 1 } } }, { layouts: { 'herdr-plus': { x: 2, y: 3 }, other: { z: 4 } } });
  assert.deepEqual(result.merged, { layouts: { 'herdr-plus': { x: 1, y: 3 } } });
});
