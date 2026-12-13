export function transformMigrationLayout(node, map, drop = []) {
  const dropped = new Set(drop);
  function transform(value) {
    if (Array.isArray(value)) return value.filter(n => !dropped.has(n?.id)).map(transform);
    if (!value || typeof value !== 'object') return value;
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = transform(child);
    if (out.content?.mod && map[out.content.mod]) out.content = { ...out.content, mod: map[out.content.mod] };
    return out;
  }
  return transform(node);
}
