# Herdr Plus contracts

Single reference for the shapes every mod, tool and layout in this repo agree on.

## Repository folders

| Folder | Contains | Installable |
|---|---|---|
| `herdr-plus-<feature>/` | `mods/herdr-plus-<feature>/`, `tests/`, `README.md`, `RECIPE.md`, `screenshots/in-app.png` or `preview.todo`, `preview.png`, `assets/banner.png`, `LICENSE`, `NOTICE`, `UPSTREAM.md` (derived only) | yes, alone |
| `herdr-plus/` (layout) | `layouts/herdr-plus.json` (generated), `overlay.json`, `keys.json`, `settings.json`, `baseline/main-<herdr version>.json`, `fixtures/layout-<version>.golden.json`, `README.md`, `RECIPE.md`, `screenshots/in-app.png`, `preview.png`, `assets/banner.png`, `LICENSE`, `NOTICE` | yes: installs every mod |
| `baselines/<name>/` | pinned upstream snapshots used for patch and rebase, each with its own `LICENSE`, `NOTICE`, `UPSTREAM.md` | no |
| `shared/` | kit sources copied into every mod's `_kit/` by `tools/sync-kit.mjs` | no |

Every installable folder carries its own `LICENSE` and `NOTICE`, so a single-folder install keeps its notices.

## `mods/<id>/mod.json`

Herdr's fields plus (all tolerated by `herdr-app check`):

```json
{
  "place": "none",
  "title": "Human title",
  "version": "0.1.0",
  "plus": {
    "requires": ["herdr-plus-files"],
    "toolbar": { "id": "sessions", "label": "Sessions", "icon": "icons/clock.svg", "shortcut": "s", "group": "agent", "order": 10, "panel": "sessions" },
    "groups": { "agent": { "label": "Agent", "icon": "icons/layers.svg", "shortcut": "a", "order": 50 } },
    "keys": { "cmd-shift-s": "herdr-plus-tabs.panel:sessions" }
  }
}
```

- `plus.requires`: other Herdr Plus mod ids the installer must also install (transitive; cycles are an error).
- `plus.toolbar` and `plus.groups`: validated by `shared/toolbar-manifest.schema.json`; read at runtime by `herdr-plus-tabs`.
- `plus.keys`: suggested bindings. The installer merges them non-destructively into `keys.json` (section `layout:herdr-plus` when the layout is installed, else `global`); an existing key is never replaced, conflicts are reported.
- `plus.role`: `panel`, `chrome`, or `handler`; panels must also have a palette entry, `plus.keys`, or an overlay entry point. `plus.userData` lists user-owned directories inside the mod, excluded from hashing and preserved across installation and removal.
- If a Herdr version ever rejects the extra key, the same object moves to `mods/<id>/plus.json` (readers check both).

## Naming

- Mod ids and folders: `^herdr-plus-[a-z0-9]+(-[a-z0-9]+)*$`. Layout id: `herdr-plus`.
- Commands: `<mod id>.<command>`. Shared keys private to one mod: `<mod id>.<key>`; contracts used by several mods or by the layout: `herdr-plus.<area>.<key>` (`herdr-plus.files.viewers`, `herdr-plus.toolbar.*`).
- Layout node ids stay as they are (saved sizes and choices survive).

## Shared keys

A Herdr Plus mod owns its private shared keys under its own id (`<mod id>.<key>`, for example `herdr-plus-scheduler.history`). Keys that several mods or the layout rely on are cross-mod contracts named `herdr-plus.<area>.<key>`: `herdr-plus.files.viewers` (open file viewers, used by the edits, commands, activity and diagram mods), `herdr-plus.toolbar.registry|signature|buttons|density`, `herdr-plus.kanban.overlay.open`, `herdr-plus-usage.enabled`. Renames are recorded in `tools/rename-map.json` under `sharedKeys`. The following keys belong to Herdr or other mods; their names are external contracts and must not be renamed. Some are local storage rather than shared state, as noted.

`herdr-plus-usage.enabled` and `herdr-plus-scheduler.checkUpdates` are opt-in: only the boolean `true` enables usage polling or the scheduler release check respectively. An absent key is off.

| Key | Owner | Purpose |
|---|---|---|
| `sidebar.collapsed` | Herdr | Sidebar visibility. |
| `sidebar.width` and `["sidebar.width", layout]` | Herdr | Sidebar width and per-layout width. |
| `space.colors` | Herdr | Space colors. |
| `layout` | Herdr | Active layout. |
| `workspace.panels` | Herdr | Enabled workspace panels. |
| `mod-icons` | Herdr | Mod icon registry. |
| `pane-heads` | Herdr | Pane header metadata. |
| `agents.sort` | Herdr | Agent ordering. |
| `new-menu.agents` | Herdr | Available agents by machine. |
| `herdr.pinnedPane` | Herdr | Pinned pane. |
| `machines.reconnecting`, `machines.folded` | Herdr (local storage) | Machine reconnect and fold state. |
| `helpers.folded` | Herdr (local storage) | Helper fold state. |
| `better-changes.diff-tabs`, `better-changes.selection` | better-changes | Diff tabs and selected change. |

## Installer manifest

`<home>/.herdr-plus/installed.json`: `{ "<id>": { "version", "files": { "<rel path>": "<sha256>" } }, "layout": {...} }`. `uninstall` removes only unmodified recorded files unless `--force`.

## Layout overlay

`overlay.json` is a structured diff, keyed by layout node id, from the shipped `main.json` of a given Herdr version to `herdr-plus.json`. `tools/layout-diff.mjs` creates it; `tools/build-layout.mjs` applies it to the installed `main.json` and fails if a referenced node id is missing. Property: `apply(diff(a, b), a) == b`.

## Safety rules for tools

- Writes go through `tools/lib/guard.mjs`: the live home `~/.config/herdr-app` is refused unless `--i-mean-live`; paths outside the target are refused; each write is appended to `$HERDR_PLUS_AUDIT`.
- Tools never delete an existing target directory; `--force` moves it to `<home>/.herdr-plus/backup/<timestamp>/`.
