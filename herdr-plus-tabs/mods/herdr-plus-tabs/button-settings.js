// Derived from herdrdev/herdr-app (defaults/mods/tabs), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
export const KEY_DENSITY = "herdr-plus.toolbar.density";
export const KEY_BUTTONS = "herdr-plus.toolbar.buttons";
export const LABELS_WIDE = 2250;
export const DENSITIES = ["auto", "compact", "normal"];

export function bindingFor(button, bindings, activeLayout) {
  const match = (b) => b.action === button.command || (button.aliases ?? []).includes(b.action);
  return (activeLayout ? bindings.find((b) => b.section === `layout:${activeLayout}` && match(b)) : undefined)
    ?? bindings.find((b) => b.section === "global" && match(b));
}

export function shortcutFor(button, bindings, activeLayout) {
  const key = bindingFor(button, bindings, activeLayout)?.keys?.split("-").pop();
  return key && /^[a-z]$/i.test(key) ? key : button.shortcut;
}

export function normalizeDensity(value) {
  return DENSITIES.includes(value) ? value : "auto";
}

export function nextDensity(value) {
  const current = normalizeDensity(value);
  return DENSITIES[(DENSITIES.indexOf(current) + 1) % DENSITIES.length];
}

export function densityLabel(value) {
  const mode = normalizeDensity(value);
  if (mode === "compact") return "Compact";
  if (mode === "normal") return "Normal";
  return "Auto";
}

export function isCompactDensity(density, barWidth, threshold = LABELS_WIDE) {
  const mode = normalizeDensity(density);
  if (mode === "compact") return true;
  if (mode === "normal") return false;
  return !(typeof barWidth === "number" && Number.isFinite(barWidth) && barWidth >= threshold);
}

export function parseBarButtons(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { order: [], hidden: [] };
  }
  const strList = (arr) => (Array.isArray(arr) ? arr.filter((item) => typeof item === "string") : []);
  return {
    order: strList(value.order),
    hidden: strList(value.hidden),
  };
}

export function isButtonHidden(value, id) {
  return parseBarButtons(value).hidden.includes(id);
}

export function toggleBarButton(value, id) {
  const prefs = parseBarButtons(value);
  if (typeof id !== "string" || !id) {
    return { order: [...prefs.order], hidden: [...prefs.hidden] };
  }
  const hidden = prefs.hidden.includes(id)
    ? prefs.hidden.filter((item) => item !== id)
    : [...prefs.hidden, id];
  return { order: [...prefs.order], hidden };
}
