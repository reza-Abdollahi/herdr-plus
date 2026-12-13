# Herdr Plus Tabs

![Tabs](preview.png)

A tab bar for the Herdr desktop app whose right-hand toolbar builds itself from the mods in the layout. The person sees their tabs, a `+` button, a row of small labelled buttons that toggle side panels, and two small controls at the far end.

## What you see

- Bar height 42 px (the layout's `tabs` block), background `chrome`; tabs 35 px high when the layout uses joined panes.
- After `+`: Back, Forward, Kanban, Sessions, Files, Changes, an Agent group button (with a chevron), then Scheduler at the far end. Buttons are 26 px high, 12 px text, 14 px icons; icon-only below a 2250 px bar width in `auto` density.
- At the far end: density button and gear button (26 px squares); on layouts without a native title bar also minimise, maximise and close.
- The active panel's button is drawn selected. The mnemonic letter of each label is underlined.
- Popups: the Agent popup lists Prompts, Diagrams, Edits, File Activity, Commands, Tasks, File Diagrams and Change Diagrams (32 px rows); the gear popup lists every button with an eye icon; a hidden-tabs popup appears from the overflow counts.

## How it behaves

Standalone: replace Herdr's matching layout block with `"content": {"mod": "herdr-plus-tabs"}`; joined tabs use shipped `mods/sheet-tabs/foot-*.svg`.

- Clicking a panel button runs `layout.select` on the `panel-body` stack and `layout.show` on `panel`; clicking the open one hides `panel`.
- Back and Forward replay the visit history of space, tab and pane; they are dimmed when there is nowhere to go.
- The gear toggles a button's visibility (shared key `herdr-plus.toolbar.buttons`); the density button cycles auto, compact, normal.
- Commands: `herdr-plus-tabs.reopen`, `.back`, `.forward`, `.new-menu`, `.toggle-sidebar`, `.group:group-<id>`, `.panel:<block id>`.
- Buttons come from: panel blocks in `panel-body` (block id is the panel id), each block mod's `plus.toolbar` in `mod.json` (or `plus.json`), the block's `content.props.plus.toolbar` as an override, command buttons from mods listed in the tab block's `content.props.plus.include`, groups from `content.props.plus.groups`. Order by `order`, then id.

## Built from

- Herdr's shipped `tabs` mod (0.1.21) as the base; `mods/herdr-plus-tabs/{main.js,registry.js,button-settings.js,navigation.js,reopen.js,sidebar.js}`.
- `registry.js` (pure): `parseManifest`, `collectBlocks`, `buildRegistry`, `enabledPanelIds`, `registrySignature`. `main.js` publishes the result as `shared("herdr-plus.toolbar.registry")` and refreshes it when the signature of the layout's panel blocks changes.
- Herdr functions: `layout`, `shared`, `setShared`, `readTextFile`, `appHome`, `keys`, `run`, `openOverlay`, `spaces`, `panes`, `window`, `nextCommand`.

## Watch out

- The registry is asynchronous: the first frame shows only Back and Forward until manifests are read.
- A block id must equal the panel id the manifest declares; the block id wins.
- Shortcut letters must be unique per level; the later button loses its letter and a problem is recorded.
- Popup copies are separate mod instances; they must read the registry from shared state, not rebuild it.
- Do not hardcode other mods' ids in this mod.

## Done when

- `node tools/run-tests.mjs herdr-plus-tabs` passes, including the parity test against `tests/legacy-buttons.fixture.json`.
- `HERDR_APP_HOME=<scratch> herdr-app check <home>/mods/herdr-plus-tabs` passes.
- Adding a mod with a `plus.toolbar` manifest and a block in `panel-body` shows a new button, a new gear row and, with `group`, a new popup item, without editing this mod.
