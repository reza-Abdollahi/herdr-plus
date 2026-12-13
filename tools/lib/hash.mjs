import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { guardedPath } from './guard.mjs';

export const ignored = name => ['node_modules', '__pycache__', '.DS_Store', '.git', '.pytest_cache', 'gpui-kit.d.ts', 'jsconfig.json'].includes(name) || name.startsWith('.cache-') || name.endsWith('.orig') || name.endsWith('.error') || name.endsWith('.pyc');
export const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
export const hashFile = file => sha256(fs.readFileSync(file));

export function listFiles(root, { ignore = ignored } = {}) {
  const result = [];
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      const next = path.join(rel, entry.name), full = path.join(dir, entry.name);
      if (ignore(entry.name, next)) continue;
      if (entry.isSymbolicLink()) throw new Error(`Refusing symlink: ${full}`);
      if (entry.isDirectory()) walk(full, next);
      else if (entry.isFile()) result.push(next.split(path.sep).join('/'));
      else throw new Error(`Unsupported file: ${full}`);
    }
  }
  walk(root, '');
  return result;
}
export function hashTree(root, options) {
  return sha256(JSON.stringify(listFiles(root, options).map(rel => [rel, hashFile(path.join(root, rel))])));
}

// guard.mjs checks lexical paths; reject symlink components as well.
export function safePath(root, rel, audit = true) {
  const abs = path.resolve(root, rel), relative = path.relative(path.resolve(root), abs);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Refusing to write outside ${root}: ${rel}`);
  let current = path.resolve(root);
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try { if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`Refusing symlink: ${current}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return audit ? guardedPath(root, rel) : abs;
}
export function makeDir(root, rel) {
  let current = '';
  for (const part of rel.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const dir = safePath(root, current, false);
    if (!fs.existsSync(dir)) fs.mkdirSync(safePath(root, current));
    else if (!fs.statSync(dir).isDirectory()) throw new Error(`Not a directory: ${dir}`);
  }
}
export function writeFile(root, rel, data, options) {
  makeDir(root, path.dirname(rel) === '.' ? '' : path.dirname(rel));
  fs.writeFileSync(safePath(root, rel), data, options);
}
