const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function mergeKeys(current = {}, defaults = {}) {
  const merged = structuredClone(current);
  const added = [];
  const conflicts = [];
  for (const [section, bindings] of Object.entries(defaults)) {
    if (!object(bindings)) throw new Error(`Invalid key section: ${section}`);
    if (!(section in merged)) merged[section] = {};
    if (!object(merged[section])) throw new Error(`Invalid existing key section: ${section}`);
    for (const [key, wanted] of Object.entries(bindings)) {
      if (!Object.hasOwn(merged[section], key)) {
        merged[section][key] = structuredClone(wanted);
        added.push({ section, key, value: structuredClone(wanted) });
      } else if (!same(merged[section][key], wanted)) {
        conflicts.push({ section, key, existing: merged[section][key], wanted });
      }
    }
  }
  return { merged, added, conflicts };
}

export function mergeSettings(current = {}, defaults = {}) {
  const merged = structuredClone(current);
  const added = [];
  const created = [];
  const source = defaults.layouts?.['herdr-plus'];
  if (!object(source)) return { merged, added, created };
  if (!Object.hasOwn(merged, 'layouts')) merged.layouts = {};
  if (!object(merged.layouts)) throw new Error('Invalid settings layouts');
  if (!Object.hasOwn(merged.layouts, 'herdr-plus')) merged.layouts['herdr-plus'] = {};
  if (!object(merged.layouts['herdr-plus'])) throw new Error('Invalid herdr-plus settings');
  function add(target, src, path) {
    for (const [key, value] of Object.entries(src)) {
      const next = [...path, key];
      if (!Object.hasOwn(target, key)) {
        if (object(value)) {
          target[key] = {};
          created.push(next);
          add(target[key], value, next);
        } else {
          target[key] = structuredClone(value);
          added.push({ path: next, value: structuredClone(value) });
        }
      } else if (object(target[key]) && object(value)) add(target[key], value, next);
    }
  }
  add(merged.layouts['herdr-plus'], source, ['layouts', 'herdr-plus']);
  return { merged, added, created };
}
