# Extend: add your own mod and toolbar button

A mod becomes a toolbar button without touching the tab bar. This page walks through it end to end. The commands below are tested (`tools/test/new-mod.test.mjs`).

## 1. Scaffold

```sh
node tools/new-mod.mjs notes --title "Notes" --shortcut n --group agent --order 90 --add-to-layout
```

This creates `herdr-plus-notes/` (code, manifest, icon, test, README, RECIPE, LICENSE, NOTICE), registers it in `provenance.json` as original work and, with `--add-to-layout`, adds a block `notes` to the layout's `panel-body` stack and regenerates `herdr-plus/overlay.json`.

## 2. Look at the manifest

`herdr-plus-notes/mods/herdr-plus-notes/mod.json`:

```json
{
  "place": "none", "title": "Notes", "version": "0.1.0",
  "plus": { "toolbar": { "id": "notes", "label": "Notes", "icon": "icons/notes.svg", "shortcut": "n", "group": "agent", "order": 90, "panel": "notes" } }
}
```

Fields (schema: [`shared/toolbar-manifest.schema.json`](../shared/toolbar-manifest.schema.json)):

| Field | Meaning |
|---|---|
| `id` | stable button id, also the saved visibility key |
| `label` | text, up to 24 chars; the `shortcut` letter is underlined in it |
| `icon` | svg path relative to the mod folder (tinted with the text colour) |
| `panel` | layout block id this button toggles; or `command` (e.g. `mod.open:<id>`) for a dialog |
| `group` | puts the button in that group's popup (`agent` is defined by the tab block) |
| `order` | lower first; ties break by id |
| `align` | `start` (next to `+`) or `end` (far end) |
| `activeKey` | for command buttons: shared key that marks the button active while truthy |
| `aliases` | other commands whose key binding also shows as this button's shortcut |
| `enabledByDefault` | panel shown before the user saved a choice in the gear menu |

## 3. Run the checks

```sh
node tools/run-tests.mjs herdr-plus-notes herdr-plus-tabs
node tools/verify.mjs
```

The tab bar's tests contain a parity check (the real manifests plus the golden layout must give the documented button set) and failure-path tests: a malformed manifest or a duplicate id or shortcut is reported in the registry's `problems` and skipped, it never breaks the bar.

## 4. Try it in a scratch Herdr home

```sh
H=$(mktemp -d)
cp -R ~/.config/herdr-app/. "$H"        # or start from an empty home
node tools/install.mjs --home "$H" --only herdr-plus-notes
HERDR_APP_HOME="$H" herdr-app check "$H/mods/herdr-plus-notes"
```

## Other shapes

- **A dialog, not a panel:** use `"command": "mod.open:herdr-plus-<name>"` and add the mod id to the tab block's `props.plus.include` in the layout so the bar knows to read its manifest. `herdr-plus-kanban` is the example (`activeKey` highlights it while open).
- **A shipped mod without a manifest** (like Herdr's `changes`): put the toolbar object in the block's `content.props.plus.toolbar` in the layout.
- **A new group:** add it under the tab block's `props.plus.groups` (`label`, `icon`, `shortcut`, `order`) and reference it from member manifests with `group`.
- **Keys:** list suggested bindings in `plus.keys`; the installer merges them without replacing yours.
- **Dependencies:** `plus.requires: ["herdr-plus-files"]` makes the installer install them too.
- **A mod from a private repo:** it can contribute a button the same way; nothing in this repository has to change. See `docs/upgrade.md` for private overlays.

## Conventions

Naming `herdr-plus-<feature>`; commands `<id>.<command>`; shared keys `herdr-plus.<area>.<key>`; tests with `node --test`, no packages; a README for people and a RECIPE for agents; per-folder LICENSE and NOTICE. Details: [contracts.md](contracts.md).
