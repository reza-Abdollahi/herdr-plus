import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'herdr-plus-test-'));
export function put(root, rel, data = '') {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
}
export function run(tool, ...args) {
  return spawnSync(process.execPath, [path.join(project, 'tools', tool), ...args], { encoding: 'utf8' });
}
export function repo() {
  const root = temp();
  const id = 'herdr-plus-example';
  const folder = `${id}/mods/${id}`;
  put(root, `${folder}/mod.json`, { place: 'none', title: 'Example', version: '1.2.3', plus: { role: 'handler' } });
  put(root, `${folder}/main.js`, '// Derived from example/upstream, MIT. Modified by Someone, 2026. See UPSTREAM.md.\nexport const value = 1;\n');
  put(root, `${id}/tests/test.mjs`, '');
  for (const f of ['README.md', 'LICENSE', 'NOTICE', 'UPSTREAM.md', 'preview.todo']) put(root, `${id}/${f}`, 'content');
  put(root, `${id}/RECIPE.md`, ['What you see', 'How it behaves', 'Built from', 'Watch out', 'Done when'].map(x => `## ${x}`).join('\n'));
  put(root, 'provenance.json', { [id]: { class: 'B', upstream: { licence: 'MIT', copyright: 'Copyright example' } } });
  put(root, 'tools/rename-map.json', JSON.parse(fs.readFileSync(path.join(project, 'tools/rename-map.json'))));
  for (const f of ['overlay.json', 'keys.json', 'settings.json', 'layouts/herdr-plus.json', 'baseline/main-1.json', 'fixtures/layout-1.golden.json', 'README.md', 'LICENSE', 'NOTICE']) put(root, `herdr-plus/${f}`, 'content');
  put(root, 'herdr-plus/RECIPE.md', ['What you see', 'How it behaves', 'Built from', 'Watch out', 'Done when'].map(x => `## ${x}`).join('\n'));
  const pngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  for (const d of [id, 'herdr-plus']) { put(root, `${d}/assets/banner.json`, { title: 'x' }); fs.writeFileSync(path.join(root, `${d}/assets/banner.png`), pngBytes); }
  put(root, 'shared/kit/ui.js', 'export const ui = true;\n');
  const sync = run('sync-kit.mjs', '--root', root);
  if (sync.status !== 0) throw new Error(sync.stderr);
  return root;
}
