# Use

## The window

- **Left:** brand and controls, the spaces list and the agents list, a footer with usage.
- **Top:** the tab bar. After the `+` come the toolbar buttons; at the far end sit the density and gear buttons.
- **Right:** a stack of panels toggled from the toolbar. Press a button again to hide the panel.

## Toolbar

| Button | Shortcut letter | Opens |
|---|---|---|
| Back / Forward | b / f | previous / next place you visited (tab, pane, space) |
| Kanban | k | the agent board dialog |
| Sessions | s | agent sessions of the current space |
| Files | e | file browser |
| Changes | g | Herdr's changes panel |
| Agent | a | popup: Prompts p, Diagrams d, Edits e, File Activity f, Commands c, Tasks t, File Diagrams g, Change Diagrams n |
| Scheduler | u | scheduled prompts |

The underlined letter in a label is its mnemonic. With a popup open, press the letter; arrows and Enter also work. The gear button lists every button, lets you hide or show each, and the density button switches between icon-only and labelled buttons (auto picks by window width). Your choices are stored in the shared keys `herdr-plus.toolbar.buttons` and `herdr-plus.toolbar.density`.

## Keys

The layout's own bindings are in [`herdr-plus/keys.json`](../herdr-plus/keys.json), merged into your `keys.json` under `layout:herdr-plus`. Highlights: `cmd-shift-t` reopen closed tab, `cmd-shift-o` new-agent menu, `cmd-shift-a` Agent popup, `cmd-shift-s/e/u` Sessions/Files/Scheduler, `cmd-alt-s` side chat, `cmd-[` and `cmd-]` previous and next agent, `cmd-o` quick open, `cmd-shift-k` Kanban. Rebind anything in your own `keys.json`; the installer never overwrites a key you set.

## Look options

`Settings > Look` shows the layout's options: pane gaps, sidebar button, space marks, helpers folded, joined panes and tabs. Defaults are in [`herdr-plus/settings.json`](../herdr-plus/settings.json).

## Reaching a mod without the layout

If you installed a single mod into your own layout there is no Herdr Plus tab bar. Each mod's README lists how to reach it: a key from its `plus.keys`, the command palette, or `herdr-app do mod.open --name <id>`.
