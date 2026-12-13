import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWriteHome } from './lib/guard.mjs';
import { safePath } from './lib/hash.mjs';

export function indexLayout(root) {
  const nodes = new Map();
  function visit(node, parent = null) {
    if (!node || typeof node.id !== 'string' || !node.id) throw new Error('Layout node is missing an id');
    if (nodes.has(node.id)) throw new Error(`Duplicate layout node id: ${node.id}`);
    nodes.set(node.id, { node, parent });
    if (node.children !== undefined && !Array.isArray(node.children)) throw new Error(`Invalid children on ${node.id}`);
    for (const child of node.children ?? []) visit(child, node.id);
  }
  visit(root);
  return nodes;
}

export function diffLayout(base, target) {
  const before = indexLayout(base), after = indexLayout(target);
  if (base.id !== target.id) throw new Error('Layout root id must match');
  const overlay = { version: 1, root: base.id, requires: [...before.keys()], nodes: {}, insert: [], remove: [], children: {} };
  for (const [id, { node, parent }] of after) {
    const old = before.get(id)?.node;
    if (!old) {
      const { children, ...fields } = node;
      const siblings = after.get(parent).node.children;
      const position = siblings.findIndex(item => item.id === id);
      overlay.insert.push({ id, parent, after: position ? siblings[position - 1].id : null, node: fields });
    } else {
      const set = {}, remove = [];
      for (const key of Object.keys(old)) if (key !== 'children' && !Object.hasOwn(node, key)) remove.push(key);
      for (const [key, value] of Object.entries(node)) {
        if (key !== 'children' && JSON.stringify(old[key]) !== JSON.stringify(value)) set[key] = value;
      }
      if (remove.length || Object.keys(set).length) overlay.nodes[id] = { set, remove };
    }
    const oldChildren = old?.children?.map(child => child.id);
    const newChildren = node.children?.map(child => child.id);
    if (JSON.stringify(oldChildren) !== JSON.stringify(newChildren)) overlay.children[id] = newChildren ?? null;
  }
  for (const id of before.keys()) if (!after.has(id)) overlay.remove.push(id);
  return overlay;
}

function main() {
  const args = process.argv.slice(2), values = {};
  while (args.length) { const key = args.shift(); if (!['--from', '--to', '--out'].includes(key) || !args.length) throw new Error('Usage: --from <file> --to <file> --out <file>'); values[key] = args.shift(); }
  if (!values['--from'] || !values['--to'] || !values['--out']) throw new Error('Usage: --from <file> --to <file> --out <file>');
  const output = path.resolve(values['--out']);
  const home = resolveWriteHome({ home: path.dirname(output) });
  const overlay = diffLayout(JSON.parse(fs.readFileSync(values['--from'])), JSON.parse(fs.readFileSync(values['--to'])));
  fs.writeFileSync(safePath(home, path.basename(output)), JSON.stringify(overlay, null, 2) + '\n');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
