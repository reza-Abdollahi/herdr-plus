import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWriteHome } from './lib/guard.mjs';
import { safePath } from './lib/hash.mjs';
import { indexLayout } from './layout-diff.mjs';

export function applyLayout(base, overlay) {
  const root = structuredClone(base);
  const indexed = indexLayout(root);
  const nodes = new Map([...indexed].map(([id, entry]) => [id, entry.node]));
  function get(id) { const node = nodes.get(id); if (!node) throw new Error(`Layout overlay references missing node id: ${id}`); return node; }
  if (overlay.version !== 1 || overlay.root !== root.id) throw new Error('Layout overlay root or version does not match');
  for (const id of overlay.requires ?? []) get(id);
  for (const [id, change] of Object.entries(overlay.nodes ?? {})) {
    const node = get(id);
    for (const key of change.remove ?? []) delete node[key];
    for (const [key, value] of Object.entries(change.set ?? {})) node[key] = structuredClone(value);
  }
  for (const item of overlay.insert ?? []) {
    const parent = get(item.parent);
    if (nodes.has(item.id) || item.node.id !== item.id) throw new Error(`Invalid inserted node id: ${item.id}`);
    const node = structuredClone(item.node);
    nodes.set(item.id, node);
    if (item.after !== null && item.after !== undefined) get(item.after);
    const siblings = parent.children ??= [];
    const at = item.after == null ? -1 : siblings.findIndex(child => child.id === item.after);
    if (item.after != null && at < 0 && !Object.hasOwn(overlay.children ?? {}, item.parent)) throw new Error(`Missing anchor sibling ${item.after} in ${item.parent}`);
    siblings.splice(at + 1, 0, node);
  }
  for (const [id, children] of Object.entries(overlay.children ?? {})) {
    const node = get(id);
    if (children === null) delete node.children;
    else node.children = children.map(get);
  }
  const removed = new Set(overlay.remove ?? []);
  for (const id of removed) { get(id); if (id === root.id) throw new Error('Cannot remove layout root'); }
  function prune(node) {
    if (!node.children) return;
    node.children = node.children.filter(child => !removed.has(child.id));
    for (const child of node.children) prune(child);
  }
  prune(root);
  indexLayout(root);
  return root;
}

function main() {
  const args = process.argv.slice(2), values = {};
  let live = false;
  while (args.length) { const key = args.shift(); if (key === '--i-mean-live') { live = true; continue; } if (!['--base', '--overlay', '--out'].includes(key) || !args.length) throw new Error('Usage: --base <file> --overlay <file> --out <file>'); values[key] = args.shift(); }
  if (!values['--base'] || !values['--overlay'] || !values['--out']) throw new Error('Usage: --base <file> --overlay <file> --out <file>');
  const output = path.resolve(values['--out']);
  const home = resolveWriteHome({ home: path.dirname(output), iMeanLive: live });
  const result = applyLayout(JSON.parse(fs.readFileSync(values['--base'])), JSON.parse(fs.readFileSync(values['--overlay'])));
  fs.writeFileSync(safePath(home, path.basename(output)), JSON.stringify(result, null, 2) + '\n');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
