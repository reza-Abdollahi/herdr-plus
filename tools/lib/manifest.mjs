import fs from 'node:fs';
import path from 'node:path';
import { modFolders } from './fsx.mjs';

export const MOD_ID = /^herdr-plus-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function readJSON(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function validateShape(value, schema, where, errors) {
  if (schema.type === 'object') {
    if (!object(value)) { errors.push(`${where} must be an object`); return; }
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${where}.${key} is required`);
    for (const [key, val] of Object.entries(value)) {
      const def = schema.properties?.[key] ?? (object(schema.additionalProperties) ? schema.additionalProperties : undefined);
      if (def) validateShape(val, def, `${where}.${key}`, errors);
      else if (schema.additionalProperties === false) errors.push(`${where}.${key} is not allowed`);
    }
    if (schema.oneOf && schema.oneOf.filter(x => (x.required ?? []).every(k => Object.hasOwn(value, k))).length !== 1) errors.push(`${where} must have exactly one of panel or command`);
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) { errors.push(`${where} must be an array`); return; }
    for (const [i, item] of value.entries()) if (schema.items) validateShape(item, schema.items, `${where}[${i}]`, errors);
  } else {
    if (schema.enum && !schema.enum.includes(value)) { errors.push(`${where} must be one of ${schema.enum.join(', ')}`); return; }
    if ((schema.type === 'integer' ? !Number.isInteger(value) : typeof value !== schema.type)) { errors.push(`${where} must be ${schema.type}`); return; }
    if (schema.type === 'string') {
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${where} has invalid format`);
      if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(`${where} is too short`);
      if (schema.maxLength !== undefined && [...value].length > schema.maxLength) errors.push(`${where} is too long`);
    }
  }
}

export function loadRepoMods(root) {
  const errors = [], result = [];
  const schemaFile = path.join(root, 'shared/toolbar-manifest.schema.json');
  const fallback = new URL('../../shared/toolbar-manifest.schema.json', import.meta.url);
  const schema = readJSON(fs.existsSync(schemaFile) ? schemaFile : fallback);
  for (const id of modFolders(root)) {
    const dir = path.join(root, id, 'mods', id);
    let manifest, plus;
    try {
      manifest = readJSON(path.join(dir, 'mod.json'));
      const plusFile = path.join(dir, 'plus.json');
      const separate = fs.existsSync(plusFile) ? readJSON(plusFile) : {};
      if (!object(separate)) throw new Error('plus.json must be an object');
      plus = { ...(manifest.plus ?? {}), ...separate };
    } catch (e) { errors.push(`${id}: ${e.message}`); continue; }
    if (!MOD_ID.test(id) || (manifest.id !== undefined && manifest.id !== id)) errors.push(`${id}: invalid id or folder mismatch`);
    for (const k of ['place', 'title', 'version']) if (typeof manifest[k] !== 'string' || !manifest[k].trim()) errors.push(`${id}: ${k} is required`);
    if (typeof manifest.version === 'string' && !semver.test(manifest.version)) errors.push(`${id}: invalid semver`);
    if (manifest.plus !== undefined && !object(manifest.plus)) errors.push(`${id}: plus must be an object`);
    for (const key of ['toolbar', 'groups']) if (plus[key] !== undefined) validateShape(plus[key], schema.properties[key], `${id}.plus.${key}`, errors);
    if (plus.requires !== undefined && (!Array.isArray(plus.requires) || plus.requires.some(x => typeof x !== 'string'))) errors.push(`${id}: requires must be an array of ids`);
    result.push({ id, folder: id, dir, manifest, plus });
  }
  const ids = new Set(result.map(x => x.id)), buttonIds = new Set(), shortcuts = new Map(), groups = new Map();
  const shortcut = (scope, key, desc) => {
    if (!key || typeof key !== 'string') return;
    const ref = `${scope}:${key}`;
    if (shortcuts.has(ref)) errors.push(`Duplicate shortcut ${key} in ${scope}: ${desc} and ${shortcuts.get(ref)}`);
    else shortcuts.set(ref, desc);
  };
  for (const mod of result) {
    for (const dep of Array.isArray(mod.plus.requires) ? mod.plus.requires : []) if (!ids.has(dep)) errors.push(`${mod.id}: missing dependency ${dep}`);
    if (object(mod.plus.groups)) for (const [id, group] of Object.entries(mod.plus.groups)) if (!groups.has(id)) groups.set(id, group);
    const button = mod.plus.toolbar;
    if (object(button)) {
      if (buttonIds.has(button.id)) errors.push(`Duplicate toolbar id: ${button.id}`);
      buttonIds.add(button.id);
      shortcut(button.group || 'top level', button.shortcut, mod.id);
    }
  }
  for (const [id, group] of groups) if (object(group)) shortcut('top level', group.shortcut, `group ${id}`);
  const byId = new Map(result.map(x => [x.id, x])), seen = new Set(), active = new Set();
  function visit(id) {
    if (active.has(id)) { errors.push(`Dependency cycle involving ${id}`); return; }
    if (seen.has(id)) return;
    active.add(id);
    for (const dep of Array.isArray(byId.get(id)?.plus.requires) ? byId.get(id).plus.requires : []) if (byId.has(dep)) visit(dep);
    active.delete(id); seen.add(id);
  }
  for (const id of ids) visit(id);
  if (errors.length) throw new Error(errors.join('\n'));
  return result;
}
