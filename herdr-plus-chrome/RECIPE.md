# herdr++ Chrome

![Workspace Chrome](preview.png)

A compact top row with the brand and one control for search and commands, a sidebar that folds to a rail, and a footer for settings and Add machine.

## What you see

- Standard mode: Herdr branding, Quick switch, and a sidebar toggle. On macOS, the brand row leaves room for window controls.
- Joined-pane mode: Search or run and the sidebar toggle, except where the titlebar owns the first row.
- Footer mode: Settings and Add machine rows; Settings gets a dot when an app update is ready or available.

## How it behaves

Standalone: replace Herdr's matching layout block with `"content": {"mod": "herdr-plus-chrome"}`.

- Click Search or run to open the command palette; click Quick switch to open the picker.
- Click the sidebar button to use the layout's fold/hide behavior. Its tooltip follows the width and `sidebar_button` option.
- Click Settings or Add machine in footer mode to open those app surfaces.

## Built from

- `mods/herdr-plus-chrome/main.js`, four SVG icons, and `mod.json`; placed by the layout with an optional `footer` prop.
- Uses `theme()`, `window()`, `updates()`, `layout()`, `layoutOptions()`, `keys()`, and Herdr app/mod commands.
- Install by copying `mods/herdr-plus-chrome/` into `~/.config/herdr-app/mods/`. Merge any key bindings without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-chrome`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- The layout must place this mod and provide the intended `footer` prop; opening it alone does not reproduce the chrome layout.
- Joined-pane mode expects the layout's `herdr-plus-tabs.toggle-sidebar` action. A quick-switch picker must also be installed for that control to open.
- Update state is read from Herdr; this mod does not check for updates itself.

## Done when

- `herdr-app check` for this mod passes.
- Standard and joined-pane layouts show their intended controls without overlapping macOS titlebar buttons.
- Footer Settings and Add machine controls call the corresponding Herdr surfaces.
