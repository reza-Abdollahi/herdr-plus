# Architecture

Herdr Plus is a monorepo of independently installable folders that share one framework.

## Layers

```
Herdr app (shipped mods, layouts, mod API)
   └─ herdr-plus layout = shipped `main` layout + overlay.json
        ├─ chrome mods      herdr-plus-chrome, -spaces, -agents, -pane, -tabs
        ├─ panel mods       -sessions, -files, -edits, -commands, -activity, -prompts, -tasks, -diagrams, -file-diagrams, -change-diagrams, -scheduler
        ├─ overlay mods     -kanban, -quick-open
        └─ handler mods     -md-links
```

- **Chrome mods** replace Herdr's sidebar, header and tab-bar mods (they are clones, patched against a pinned Herdr baseline).
- **Panel mods** are blocks in the layout's right-hand `panel-body` stack. The tab-bar toolbar toggles them.
- **Overlay mods** open as dialogs (`mod.open:<id>`).
- Mods talk to each other through three small, documented contracts only (see [docs/contracts.md](docs/contracts.md)): Herdr commands (`<mod>.<command>`), shared keys (`herdr-plus.<area>.<key>`, e.g. `herdr-plus.files.viewers`), and `plus.requires` dependencies. Nothing imports another mod's private files except through paths under `mods/<id>/` that the manifest declares.

## The manifest

`mods/<id>/mod.json` carries Herdr's fields plus a `plus` section:

```json
{ "plus": { "requires": ["herdr-plus-files"],
            "toolbar": { "id": "sessions", "label": "Sessions", "icon": "icons/clock.svg", "shortcut": "s", "panel": "sessions", "order": 40 },
            "keys": { "cmd-shift-s": "herdr-plus-tabs.panel:sessions" } } }
```

- Validated by `tools/verify.mjs` against `shared/toolbar-manifest.schema.json`.
- Read at runtime by the tab bar (`readTextFile`) and at install time by `tools/install.mjs`.

## Toolbar

`herdr-plus-tabs/mods/herdr-plus-tabs/registry.js` builds the buttons:

1. panel blocks of the layout's `panel-body` stack (block id = panel id, block mod = owner);
2. the owner's `plus.toolbar` manifest, optionally overridden by `props.plus.toolbar` on the block (this is how shipped mods without a manifest, such as `changes`, get a button);
3. command-only buttons from mods named in the tab block's `props.plus.include` (the Kanban board is one);
4. group definitions from the tab block's `props.plus.groups` (members reference `group: "agent"`).

The result is published as `shared("herdr-plus.toolbar.registry")`, so the bar, the gear menu and the group popups read one source. Duplicate ids or shortcuts and malformed manifests are reported in `registry.problems` and skipped; they never break the bar. Details and a worked example: [docs/extend.md](docs/extend.md).

## Layout and upgrades

`herdr-plus/overlay.json` is a structured diff, keyed by layout node id, from Herdr's shipped `main.json` (0.1.21, kept in `herdr-plus/baseline/`) to our layout. `tools/build-layout.mjs` applies it to the `main.json` of the Herdr you have installed and fails loudly if a node id it touches no longer exists; then you rebase the overlay (see [docs/upgrade.md](docs/upgrade.md)). The generated file is committed (`herdr-plus/layouts/herdr-plus.json`) and tested against a golden fixture.

Cloned Herdr mods are stored as the modified files plus the pinned baseline of the shipped mod they came from; `UPSTREAM.md` lists what changed.

## Safety

- Every write by a tool goes through `tools/lib/guard.mjs`: the live Herdr home is refused unless `--i-mean-live`, paths cannot escape the target, each write is appended to `$HERDR_PLUS_AUDIT`.
- Tests run with a throwaway `HOME`.
- Installs are create-only; `--force` moves the old folder to `.herdr-plus/backup/`.
- `tools/scrub.mjs` (secrets, personal paths, optional private term list) and `tools/verify.mjs` run in CI.

## Layout of the repository

See [README.md](README.md#what-is-inside) and the table of folders in [docs/contracts.md](docs/contracts.md).
