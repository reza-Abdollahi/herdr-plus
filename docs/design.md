# Design language

All Herdr Plus mods share one look. It follows Herdr's own conventions: a 1 px theme border, the accent colour for focus, and a short radius scale. The tokens live in `shared/kit/ui-tokens.js` and reach each mod as `_kit/ui-tokens.js` (list `"ui-tokens.js"` in `plus.kit`). `node tools/verify.mjs` fails the `design` check when a mod uses a number for a radius, a border other than 1 px, or a literal border colour.

## Tokens

| Token | px | Use for |
|---|---|---|
| `RADIUS.xs` | 3 | marks, bars and dots up to 4 px thick |
| `RADIUS.sm` | 4 | chips, buttons, rows, inputs, anything up to 28 px high |
| `RADIUS.md` | 6 | cards, panels, menus, popovers, code blocks |
| `RADIUS.lg` | 8 | dialogs and overlays |

`stroke(el, t, state)` draws a 1 px border in a theme colour:

| State | Colour | Use for |
|---|---|---|
| `"rest"` (default) | `t.border` | every container at rest |
| `"field"` | `t.input`, else `t.border` | text inputs at rest |
| `"active"` or `true` | `t.accent` | selected, focused, toggled on, drop target |
| `"error"` | `t.blocked` | blocked or failed |
| `"muted"` | `t.dim` | quiet outlines |

```js
import { RADIUS, stroke } from "./_kit/ui-tokens.js";
stroke(div(), t, selected).rounded(RADIUS.md).bg(t.surface);
```

## Rules

1. Never write `.rounded(6)`, `.border(2)` or `.border_color("#abc")`. Use the tokens and theme colours (`t.border`, `t.accent`, `t.blocked`).
2. Dividers use `.border_b(1)` or `.border_t(1)` with `t.border` through `strokeColor(t)`.
3. Nested rounded boxes step down one size: a `md` card holds `sm` rows.
4. A hard exception is allowed on one line with a `// design-ok: <reason>` comment. Use it for art that is not chrome (a chart tile, a drawn mark).
5. Do not change sizes, spacing or colours when you adopt the tokens. The change is radii and borders only.
