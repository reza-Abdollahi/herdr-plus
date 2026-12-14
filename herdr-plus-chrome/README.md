# Workspace Chrome

![Workspace Chrome](assets/banner.png)

A compact top row with the brand and one control for search and commands, a sidebar that folds to a rail, and a footer for settings and Add machine.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Workspace Chrome](screenshots/in-app.png)

## What it does

- Draws a branded top row, with a quick-switch control and sidebar toggle in the standard layout mode.
- In joined-pane mode, shows Search or run and the sidebar toggle, adapting around the macOS titlebar buttons.
- With the `footer` prop, shows Settings and Add machine and indicates when an app update is ready.
- Labels the sidebar toggle as Fold, Hide, or Expand based on the layout setting and current width.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-chrome
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-chrome`.

Dependencies listed in `plus.requires`: none.

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

This mod is used in the layout's top chrome and optional footer, not as a standalone panel. Click Search or run to open the command palette; Quick switch opens the picker. The sidebar control folds, hides, or expands the sidebar. Footer Settings opens app settings; Add machine opens the machine dialog.

## Without the Herdr Plus layout

Replace the matching Herdr mod in a layout block with `"content": {"mod": "herdr-plus-chrome"}`.

The sidebar toggle calls `herdr-plus-tabs.toggle-sidebar`, so that mod must also be installed and active for the toggle to work.

## Settings

No mod-specific settings. It reads layout options `joined_panes` and `sidebar_button`, the current layout width, app update state, and the global `app.palette` key binding for the displayed hint.

## What it runs and reads

- No network requests and no external programs. It invokes Herdr commands for the app palette, picker, settings, machine dialog, and sidebar action.
- Reads layout, window platform/titlebar, key bindings, theme, layout options, and update status. It uses the app's bundled brand image and its own SVG icons.
- It does not read files outside the app's bundled assets or touch credentials.

## Extend

Code: `mods/herdr-plus-chrome/`. Tests: `node tools/run-tests.mjs herdr-plus-chrome`. See [the contracts](../docs/contracts.md).

## Credits and licence

Cloned from Herdr's workspace-chrome mod, Apache-2.0; see [UPSTREAM.md](UPSTREAM.md) and LICENSE.
