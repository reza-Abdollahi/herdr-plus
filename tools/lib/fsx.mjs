import fs from 'node:fs';
import path from 'node:path';
import { guardedPath, resolveWriteHome } from './guard.mjs';

export function files(root, { skipDirs = [] } = {}) {
  if (!fs.existsSync(root)) return [];
  const found = [];
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = path.join(rel, entry.name);
      if (entry.isDirectory() && !skipDirs.includes(entry.name)) walk(path.join(dir, entry.name), name);
      else if (entry.isDirectory()) continue;
      else found.push(name);
    }
  }
  walk(root, '');
  return found;
}

export function modFolders(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory() && e.name.startsWith('herdr-plus-')).map(e => e.name).sort();
}

export function writeFile(root, rel, content) {
  root = resolveWriteHome({ home: root });
  const target = path.resolve(root, rel);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Invalid write path: ${rel}`);
  resolveWriteHome({ home: target });
  let current = root;
  const parts = relative.split(path.sep);
  for (let i = 0; i < parts.length; i++) {
    const component = parts[i];
    current = path.join(current, component);
    let stat;
    try { stat = fs.lstatSync(current); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (stat?.isSymbolicLink()) throw new Error(`Refusing symlink write: ${current}`);
    if (!stat && i < parts.length - 1) fs.mkdirSync(guardedPath(root, path.relative(root, current)));
  }
  fs.writeFileSync(guardedPath(root, relative), content);
}
