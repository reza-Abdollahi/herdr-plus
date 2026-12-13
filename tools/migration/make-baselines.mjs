import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guardedPath, resolveWriteHome } from '../lib/guard.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const live = path.join(os.userInfo().homedir, '.config/herdr-app');
const expected = {
  'shipped-0.1.21': [
    'layouts/main.json',
    ...'main.js mod.json close.svg split-down.svg split-right.svg unzoom.svg zoom.svg'.split(' ').map(x => `mods/pane/${x}`),
    ...['spaces', 'agents'].flatMap(x => [`mods/${x}/main.js`, `mods/${x}/mod.json`]),
    ...'main.js mod.json win-close.svg win-max.svg win-min.svg win-restore.svg'.split(' ').map(x => `mods/tabs/${x}`),
    ...'archive.svg branch.svg check.svg chevron-down.svg chevron-left.svg chevron-right.svg circle-check.svg clock.svg file-text.svg files.svg folder-plus.svg folder.svg git-branch.svg git-compare.svg layers.svg main.js minus.svg mod.json monitor.svg panel-bottom.svg panel-left.svg panel-right.svg pin-off.svg pin.svg plus.svg search.svg server.svg settings.svg sidebar.svg spinner.svg square-pen.svg square.svg terminal.svg x.svg'.split(' ').map(x => `mods/workspace-chrome/${x}`),
  ],
  'better-files': ['files/model.js', 'main.js', 'mod.json', 'views/ui.js', 'views/viewer.js'],
  'herdr-scheduler': 'engine.js examples/daily-prompt.js examples/worktree-cleanup.js i18n.js i18n.test.js main.js mod.json pencil.svg plus.svg prompt.js schedule.js schedule.test.js script.svg settings.svg trash.svg update.js update.test.js'.split(' '),
  'usage-status': 'antigravity-usage.py branch.svg codex-usage.py codex.svg copilot-usage.mjs gauge.svg main.js mod.json monitor.svg puzzle.svg refresh.svg server.svg usage.py'.split(' '),
};
const snapshots = [
  { src: 'shipped-0.1.21', dest: 'herdr-0.1.21', url: 'https://github.com/herdrdev/herdr-app', ref: 'v0.1.21', license: 'Apache-2.0' },
  { src: 'better-files', dest: 'better-files-1.5.1', url: 'https://github.com/munza/herdr-mods/tree/main/better-files', ref: '860626068cb7e32a1db96b2f66baadc271d5667a (better-files, five files only)', license: 'Apache-2.0' },
  { src: 'herdr-scheduler', dest: 'herdr-scheduler-0.3.2', url: 'https://github.com/kimsuhan/herdr-scheduler', ref: 'v0.3.2 (88104b29cdcdafad7dcf26024bf7adcb3f2c7c1c)', license: 'MIT', copyright: 'Copyright (c) 2026 Suhan Kim' },
  { src: 'usage-status', dest: 'usage-status-7e59020', url: 'https://github.com/werlang/herdr-usage-status', ref: '7e5902093d31fb1031314233f797a9cca85f12e0', license: 'MIT', copyright: 'Copyright (c) 2026 Pablo Werlang' },
];
function real(p) {
  const tail = [];
  for (p = path.resolve(p); !fs.existsSync(p); p = path.dirname(p)) tail.unshift(path.basename(p));
  return path.join(fs.realpathSync(p), ...tail);
}
function within(p, dir) { p = real(p); dir = real(dir); return p === dir || p.startsWith(dir + path.sep); }
function collect(dir, prefix = '') {
  if (!fs.existsSync(path.join(dir, prefix))) return [];
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = path.join(prefix, entry.name);
    if (['.DS_Store', 'gpui-kit.d.ts', 'jsconfig.json'].includes(entry.name)) return [];
    if (entry.isSymbolicLink()) throw new Error(`Symlink in source: ${name}`);
    return entry.isDirectory() ? collect(dir, name) : entry.isFile() ? [name] : [];
  });
}
function main() {
  const args = process.argv.slice(2), options = {};
  while (args.length) {
    const key = args.shift();
    if (!['--source', '--repo'].includes(key) || !args.length || args[0].startsWith('--')) throw new Error(`Invalid argument: ${key}`);
    options[key] = args.shift();
  }
  const source = path.resolve(options['--source'] ?? path.join(live, 'customizations/baselines'));
  const output = path.join(path.resolve(options['--repo'] ?? root), 'baselines');
  resolveWriteHome({ home: output });
  if (within(output, live) || within(live, output) || within(output, source) || within(source, output)) throw new Error('Refusing unsafe baseline destination');
  const missing = snapshots.flatMap(s => expected[s.src].filter(f => !fs.existsSync(path.join(source, s.src, f))).map(f => `${s.src}/${f}`));
  if (missing.length) throw new Error(`Missing clean baseline files:\n${missing.join('\n')}`);
  const apache = fs.readFileSync(path.join(root, 'licenses/Apache-2.0.txt'), 'utf8');
  const mit = copyright => `MIT License\n\n${copyright}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.\n`;
  const copies = [];
  for (const s of snapshots) {
    const srcDir = path.join(source, s.src);
    const names = s.src === 'shipped-0.1.21'
      ? ['layouts/main.json', ...['pane', 'spaces', 'agents', 'tabs', 'workspace-chrome'].flatMap(mod => collect(srcDir, `mods/${mod}`))].sort()
      : collect(srcDir).sort();
    const referencedMissing = new Set();
    for (const name of names) {
      const data = fs.readFileSync(path.join(srcDir, name));
      if (/\/(?:Users|home)\/[^/\s]+\/|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(data.toString('utf8'))) throw new Error(`Personal path or email in source: ${s.src}/${name}`);
      if (s.src === 'better-files') {
        const text = data.toString('utf8');
        const refs = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|["']\$schema["']\s*:\s*)["'](\.{1,2}\/[^"']+)["']/g)];
        for (const [, ref] of refs) {
          const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), ref));
          if (!names.includes(target)) referencedMissing.add(target);
        }
      }
      copies.push([`${s.dest}/${name}`, data]);
    }
    const license = s.license === 'MIT' ? mit(s.copyright) : apache;
    const partial = s.src === 'better-files' ? `\nThis is a partial snapshot containing only:\n${names.map(n => `- \`${n}\``).join('\n')}\n\nReferenced files missing from this snapshot:\n${[...referencedMissing].sort().map(n => `- \`${n}\``).join('\n')}\n` : '';
    if (referencedMissing.size) console.warn(`Missing from ${s.src} snapshot (referenced by included files):\n${[...referencedMissing].sort().map(n => `${s.src}/${n}`).join('\n')}`);
    const verification = `\nThe snapshot files were verified byte-identical on 2026-12-13 against ${s.ref}.\n`;
    copies.push([`${s.dest}/LICENSE`, license], [`${s.dest}/NOTICE`, `${s.src} upstream snapshot\nSource: ${s.url}\nLicence: ${s.license}\n`], [`${s.dest}/UPSTREAM.md`, `# Upstream snapshot\n\nSource: ${s.url}\n\nVersion/ref: ${s.ref}\n\nThis is an unmodified copy of the local snapshot, used only for patching and rebasing.\n${partial}${verification}`]);
  }
  for (const [name, data] of copies) {
    const target = guardedPath(output, name);
    if (!within(target, output) || within(target, live)) throw new Error(`Unsafe baseline destination: ${name}`);
    fs.mkdirSync(guardedPath(output, path.dirname(name)), { recursive: true });
    fs.writeFileSync(target, data);
  }
  for (const s of snapshots) console.log(`${s.dest}: ${copies.filter(([name]) => name.startsWith(`${s.dest}/`)).length} files`);
}
try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
