import fs from 'node:fs';
import path from 'node:path';

export function listMods(root) {
  const mods = new Map();
  for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name, 'mods');
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
    for (const child of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (!child.isDirectory() || !fs.existsSync(path.join(dir, child.name, 'mod.json'))) continue;
      if (!/^herdr-plus-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(child.name)) throw new Error(`Invalid mod id: ${child.name}`);
      if (mods.has(child.name)) throw new Error(`Duplicate mod id: ${child.name}`);
      const folder = path.join(dir, child.name);
      const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'mod.json'), 'utf8'));
      mods.set(child.name, { id: child.name, folder, manifest });
    }
  }
  return mods;
}

export function resolveDeps(mods, ids) {
  const state = new Map(), order = [];
  function visit(id, chain) {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) throw new Error(`Dependency cycle: ${[...chain, id].join(' -> ')}`);
    const mod = mods.get(id);
    if (!mod) throw new Error(`Missing mod dependency: ${id}`);
    const requires = mod.manifest.plus?.requires ?? [];
    if (!Array.isArray(requires) || requires.some(item => typeof item !== 'string')) throw new Error(`Invalid dependencies for ${id}`);
    state.set(id, 1);
    for (const dep of requires) visit(dep, [...chain, id]);
    state.set(id, 2);
    order.push(mod);
  }
  for (const id of ids) visit(id, []);
  return order;
}
