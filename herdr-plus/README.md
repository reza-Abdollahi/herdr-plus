# herdr++ layout

![herdr++](assets/banner.png)

**The ultimate toolset for a serious engineer doing agentic development.** The `herdr-plus` layout is Herdr's own `main` window with a richer sidebar, a tab bar with an extensible toolbar, and a stack of agent panels on the right. Search sessions across OpenCode, Copilot CLI, Claude Code and Antigravity, open a side chat beside a running agent, pin or move agent panes, go back and forward through the tabs you visited, read answers as diagrams, see and explain every command an agent ran, and jump to any prompt. Installing this folder installs every herdr++ mod. Part of [herdr++](../README.md).

## Screenshots

![Screenshot of the herdr++ layout](screenshots/in-app.png)

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus
```

From a clone: `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --layout` (add `--dry-run` first). It installs the mods, writes `layouts/herdr-plus.json`, merges `keys.json` and layout option defaults without replacing anything of yours, and does not switch layouts. Switch with `ctrl-shift-l` or `herdr-app do layout.switch '{"name":"herdr-plus"}'`.

## What is in the folder

| File | Purpose |
|---|---|
| `layouts/herdr-plus.json` | the generated layout |
| `overlay.json` | structured diff from Herdr's `main` layout to this one (node-id keyed) |
| `baseline/main-0.1.21.json` | unmodified copy of Herdr 0.1.21's `main` layout the overlay applies to |
| `fixtures/layout-0.1.21.golden.json` | what the build must produce on 0.1.21 (tested) |
| `keys.json`, `settings.json` | bindings and Look option defaults, merged on install |

## Regions

Sidebar (brand, spaces, agents, footer) · tab bar with toolbar · terminals with pane headers · right panel stack with Sessions, Files, Changes, Edits, Commands, File Activity, Prompts, Tasks, Diagrams, File Diagrams, Change Diagrams and Scheduler · status bar with usage (opt-in). The Changes slot uses the companion herdr++ Gitview fork. Kanban opens as a dialog.

## Look options

`pane_gaps`, `sidebar_button`, `space_marks`, `helpers`, `joined_panes` (see `Settings > Look`). Defaults: pane gaps off, sidebar folds to a rail, letter marks, helpers folded, joined panes on.

## Upgrades

[docs/upgrade.md](../docs/upgrade.md). Rebuild against your installed Herdr: `node tools/build-layout.mjs --base <home>/layouts/main.json --overlay herdr-plus/overlay.json --out <file>`.

## Credits and licence

Derived from Herdr's shipped `main` layout (Apache-2.0); see [NOTICE](NOTICE).
