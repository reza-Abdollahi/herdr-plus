// Derived from herdrdev/herdr-app (defaults/mods/tabs), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// Builds the tab-bar buttons from data instead of a hardcoded list:
//   - panel blocks in the layout's panel stack (block id = panel id, block mod = owner),
//   - each owner mod's `plus.toolbar` manifest (mod.json or plus.json),
//   - per-block overrides in the block's `props.plus.toolbar`,
//   - command-only buttons from mods listed in the tab block's `props.plus.include`.
// Pure functions only; the loader in main.js reads the files and the layout.

export const BUILTIN_BUTTONS = [
  { id: "back", label: "Back", icon: "mods/herdr-plus-tabs/icons/chevron-left.svg", shortcut: "b", command: "herdr-plus-tabs.back", history: "back", order: 0, align: "start" },
  { id: "forward", label: "Forward", icon: "mods/herdr-plus-tabs/icons/chevron-right.svg", shortcut: "f", command: "herdr-plus-tabs.forward", history: "forward", order: 1, align: "start" },
];

const ID = /^[a-z0-9][a-z0-9-]*$/;
const KEY = /^[a-z0-9]$/;

export function parseManifest(text, source = "mod.json") {
  const problems = [];
  let json;
  try { json = JSON.parse(text); } catch { return { toolbar: null, groups: {}, problems: [`${source}: invalid JSON`] }; }
  const plus = source.endsWith("plus.json") ? json : json?.plus;
  if (!plus || typeof plus !== "object") return { toolbar: null, groups: {}, problems };
  const toolbar = validToolbar(plus.toolbar, source, problems);
  const groups = {};
  for (const [id, def] of Object.entries(plus.groups ?? {})) {
    if (ID.test(id) && def && typeof def.label === "string") groups[id] = def;
    else problems.push(`${source}: invalid group ${id}`);
  }
  return { toolbar, groups, problems };
}

function validToolbar(t, source, problems) {
  if (t === undefined) return null;
  if (!t || typeof t !== "object" || Array.isArray(t)) { problems.push(`${source}: toolbar must be an object`); return null; }
  if (typeof t.id !== "string" || !ID.test(t.id)) { problems.push(`${source}: toolbar.id invalid`); return null; }
  if (typeof t.label !== "string" || !t.label) { problems.push(`${source}: toolbar.label missing`); return null; }
  if (typeof t.icon !== "string" || !t.icon) { problems.push(`${source}: toolbar.icon missing`); return null; }
  if (t.icon.startsWith("/") || t.icon.split("/").includes("..")) { problems.push(`${source}: toolbar.icon must stay inside the mods folder`); return null; }
  if ((t.panel === undefined) === (t.command === undefined)) { problems.push(`${source}: toolbar needs exactly one of panel or command`); return null; }
  if (t.shortcut !== undefined && !KEY.test(t.shortcut)) { problems.push(`${source}: toolbar.shortcut must be one a-z0-9 character`); return null; }
  return t;
}

const iconPath = (icon, modId) => (icon.startsWith("mods/") || !modId ? icon : `mods/${modId}/${icon}`);
const byOrder = (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id);

/** Panel blocks of the layout's panel stack: [{ id, mod, props }]. */
export function collectBlocks(panelBody) {
  return (panelBody?.children ?? [])
    .filter((node) => node?.type === "block" && typeof node.id === "string")
    .map((node) => ({ id: node.id, mod: node.content?.mod ?? null, props: node.content?.props ?? {} }));
}

/**
 * @param blocks   collectBlocks() result
 * @param manifests { [modId]: parseManifest() result } for every block mod and every included mod
 * @param options  { include: modId[], groups: { [groupId]: { label, icon, shortcut?, order? } } }
 */
export function buildRegistry(blocks, manifests, { include = [], groups: groupDefs = {} } = {}) {
  const problems = [];
  for (const m of Object.values(manifests ?? {})) problems.push(...(m?.problems ?? []));
  const entries = [];
  const seen = new Set(BUILTIN_BUTTONS.map((b) => b.id));
  const add = (toolbar, modId, extra) => {
    if (seen.has(toolbar.id)) { problems.push(`duplicate toolbar id ${toolbar.id}`); return; }
    seen.add(toolbar.id);
    entries.push({ ...toolbar, ...extra, icon: iconPath(toolbar.icon, modId), modId });
  };

  for (const block of blocks ?? []) {
    const base = manifests?.[block.mod]?.toolbar ?? null;
    const override = block.props?.plus?.toolbar ?? null;
    const merged = base || override ? { ...(base ?? {}), ...(override ?? {}) } : null;
    if (!merged) continue;
    const candidate = { ...merged, id: merged.id ?? block.id, panel: block.id };
    delete candidate.command;
    const valid = validToolbar(candidate, `block ${block.id}`, problems);
    if (!valid) continue;
    add(valid, block.mod, { panelId: block.id, command: `herdr-plus-tabs.panel:${block.id}`, enableFromLayout: true });
  }
  for (const modId of include) {
    const t = manifests?.[modId]?.toolbar;
    if (!t || t.panel !== undefined) continue;
    add(t, modId, {});
  }

  const buttons = [];
  const grouped = new Map();
  for (const e of entries) {
    if (e.group) (grouped.get(e.group) ?? grouped.set(e.group, []).get(e.group)).push(e);
    else buttons.push(e);
  }
  for (const [gid, items] of grouped) {
    const def = groupDefs[gid] ?? { label: gid.charAt(0).toUpperCase() + gid.slice(1), icon: items[0].icon };
    items.sort(byOrder);
    for (const item of items) item.menuShortcut = item.shortcut;
    buttons.push({ id: `group-${gid}`, label: def.label, icon: iconPath(def.icon, null), shortcut: def.shortcut, order: def.order ?? Math.min(...items.map((i) => i.order ?? 100)), align: def.align ?? "start", command: `herdr-plus-tabs.group:group-${gid}`, items });
  }
  buttons.push(...BUILTIN_BUTTONS.map((b) => ({ ...b })));
  buttons.sort(byOrder);

  const taken = new Set();
  for (const b of buttons) {
    if (!b.shortcut) continue;
    if (taken.has(b.shortcut)) { problems.push(`duplicate shortcut ${b.shortcut} on ${b.id}`); b.shortcut = undefined; } else taken.add(b.shortcut);
  }
  for (const g of buttons.filter((b) => b.items)) {
    const used = new Set();
    for (const item of g.items) {
      if (!item.menuShortcut) continue;
      if (used.has(item.menuShortcut)) { problems.push(`duplicate shortcut ${item.menuShortcut} in group ${g.id}`); item.menuShortcut = undefined; } else used.add(item.menuShortcut);
    }
  }

  const panels = entries.filter((e) => e.panelId);
  return {
    buttons,
    panelIds: panels.map((e) => e.panelId),
    defaultPanelIds: panels.filter((e) => e.enabledByDefault).map((e) => e.panelId),
    problems,
  };
}

export const flatActions = (registry) => registry.buttons.flatMap((b) => b.items ?? [b]);

/** Panels shown in the bar: the saved list (or the defaults) plus every non-default panel that exists in the layout. */
export function enabledPanelIds(registry, saved) {
  const enabled = Array.isArray(saved) ? saved : registry.defaultPanelIds;
  return [...enabled, ...registry.panelIds.filter((id) => !enabled.includes(id) && !registry.defaultPanelIds.includes(id))];
}

export function groupItems(group, enabled) {
  return group.items.filter((item) => !item.panelId || enabled.includes(item.panelId));
}

export function registrySignature(blocks, include, groups) {
  return JSON.stringify([blocks.map((b) => [b.id, b.mod, b.props?.plus ?? null]), include ?? [], groups ?? {}]);
}

export function manifestPaths(blocks, include) {
  return [...new Set([...(blocks ?? []).map((b) => b.mod), ...(include ?? [])].filter(Boolean))];
}
