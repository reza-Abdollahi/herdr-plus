// Design tokens for every Herdr Plus mod: one border, one focus colour, four radii.
// Use RADIUS.* instead of a number and stroke() instead of border(n).border_color(c), so all mods look alike.

// xs: marks and bars up to 4 px thick. sm: chips, buttons, rows, inputs (up to 28 px high).
// md: cards, panels, menus, popovers. lg: dialogs and overlays.
export const RADIUS = Object.freeze({ xs: 3, sm: 4, md: 6, lg: 8 });

export const BORDER_WIDTH = 1;

// rest: the normal border. active: selected, focused or toggled on (accent). error: blocked or failed.
// muted: a quiet divider. field: a text input at rest (the theme input colour when it has one).
export function strokeColor(t, state = "rest") {
  if (state === "active") return t.accent;
  if (state === "error") return t.blocked;
  if (state === "muted") return t.dim ?? t.border;
  if (state === "field") return t.input ?? t.border;
  return t.border;
}

// el.border(1).border_color(...) in one call. state is a name from strokeColor, or true/false for active/rest.
export function stroke(el, t, state = "rest") {
  const name = state === true ? "active" : state === false ? "rest" : state;
  return el.border(BORDER_WIDTH).border_color(strokeColor(t, name));
}
