# Herdr Plus Tabs

![Tabs](assets/banner.png)

A tab bar whose toolbar builds itself from the mods you install: add a mod, get a button. Back and Forward walk the tabs, panes and spaces you visited, and one key reopens the last closed tab together with its agent session.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Tabs](screenshots/in-app.png)

## What it does

- Draws the tabs with hover scrolling of long names, overflow counts at both ends, and a popup that lists hidden tabs.
- Draws the toolbar after the `+` button. Buttons are not a fixed list: they come from the layout's panel blocks and each mod's `plus.toolbar` manifest (see [docs/extend.md](../docs/extend.md)).
- Group popups (the layout defines one, "Agent") with mnemonic letters, arrow-key navigation and Enter.
- Gear menu: show or hide each button; density button: icon-only, labelled or auto by width.
- Back and Forward buttons walk the tabs, panes and spaces you visited.
- `herdr-plus-tabs.reopen` reopens the last closed tab, including its agent session when `herdr-plus-sessions` is installed.
- Window buttons on layouts without a native title bar; the sidebar restore button.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-tabs
```

Or `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-tabs`. It has no hard dependencies. It is built for the `herdr-plus` layout (the tab block's `props.plus` configures it); in another layout it draws tabs plus Back and Forward and whatever panel blocks you give it.

## Use

Click a button, press its key, or press the mnemonic letter shown underlined. Keys in `herdr-plus/keys.json`: `cmd-shift-t` reopen, `cmd-alt-shift-[` and `]` back and forward, `cmd-shift-a` Agent popup, `cmd-shift-o` new-agent menu.

## Without the Herdr Plus layout

Replace the matching Herdr mod in a layout block with `"content": {"mod": "herdr-plus-tabs"}`. Joined tabs require Herdr's shipped `mods/sheet-tabs/foot-*.svg` assets.

## Settings

Shared keys: `herdr-plus.toolbar.buttons` (hidden buttons and order) and `herdr-plus.toolbar.density` (`auto`, `compact`, `normal`), both set from the gear and density buttons. Toolbar definition (not user settings): the tab block's `props.plus` in the layout:

```json
{ "include": ["herdr-plus-kanban"], "groups": { "agent": { "label": "Agent", "icon": "mods/herdr-plus-tabs/icons/layers.svg", "shortcut": "a", "order": 70 } } }
```

## What it runs and reads

- Reads `mod.json` (or `plus.json`) of each mod that owns a panel block or is listed in `include`, with Herdr's `readTextFile`.
- `reopen` may run `python3` on `herdr-plus-sessions/fetch_sessions.py` to find the session of a closed tab. Nothing else; no network.

## Extend

Code: `mods/herdr-plus-tabs/`. `registry.js` is pure and tested; `main.js` draws. Tests: `node tools/run-tests.mjs herdr-plus-tabs`. Problems found while building the registry (bad manifest, duplicate id or shortcut) are in `shared("herdr-plus.toolbar.registry").problems`.

## Credits and licence

Cloned from Herdr's shipped `tabs` mod (Apache-2.0) and extended; see [UPSTREAM.md](UPSTREAM.md) and [NOTICE](NOTICE).
