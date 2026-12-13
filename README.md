# Herdr Plus

A set of mods and a layout for the [Herdr](https://herdr.dev) desktop app that turn the default window into a workbench for directing coding agents: a tab bar with an extensible toolbar, session browsing across agent CLIs, file and diff tooling, diagrams of what an agent just did, a Kanban board and a scheduler.

Install the whole **`herdr-plus`** layout, or just the one mod you want. Every mod is a separate folder with its own README, recipe, tests and licence.

> Status: first public release, tested on Herdr app 0.1.21 / core 0.1.23 (see [COMPAT.md](COMPAT.md)). Previews and banners: [docs/previews.md](docs/previews.md).

## Install

Give your Herdr agent one line.

The whole layout (installs every mod below and switches nothing until you choose it):

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus
```

One mod (replace the folder name):

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-sessions
```

Or from a clone, without an agent (see [docs/install.md](docs/install.md)):

```sh
git clone https://github.com/reza-abdollahi/herdr-plus && cd herdr-plus
node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --layout          # everything
node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-sessions   # one mod and its dependencies
node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --layout --dry-run            # show the plan first
```

The installer never overwrites a mod or layout that already exists (use `--force`; the old one is moved to `.herdr-plus/backup/`), never replaces a key you bound, and `node tools/uninstall.mjs` removes only what it installed.

## What is inside

| Folder | What it is | Origin |
|---|---|---|
| [`herdr-plus`](herdr-plus) | The layout: sidebar, tab bar with toolbar, work area and a right panel stack | derived from Herdr's `main` layout |
| [`herdr-plus-tabs`](herdr-plus-tabs) | Tab bar: toolbar (extensible), reopen closed tab, back and forward, tab overflow | clone of Herdr `tabs`, extended |
| [`herdr-plus-pane`](herdr-plus-pane) | Pane header with terminal id, branch, zoom, side chat | clone of Herdr `pane` |
| [`herdr-plus-spaces`](herdr-plus-spaces) | Spaces list with shortcut badges and tooltips | clone of Herdr `spaces` |
| [`herdr-plus-agents`](herdr-plus-agents) | Agents list with keyboard navigation, unread marks | clone of Herdr `agents` |
| [`herdr-plus-chrome`](herdr-plus-chrome) | Sidebar brand and footer controls | clone of Herdr `workspace-chrome` |
| [`herdr-plus-sessions`](herdr-plus-sessions) | Browse, search and resume agent sessions | original |
| [`herdr-plus-edits`](herdr-plus-edits) | Cumulative file edits of an agent session, also without git | original |
| [`herdr-plus-commands`](herdr-plus-commands) | Shell commands an agent ran, with explanations | original |
| [`herdr-plus-activity`](herdr-plus-activity) | Treemap of the files an agent touched | original |
| [`herdr-plus-prompts`](herdr-plus-prompts) | Your prompts in a session, jump to any | original |
| [`herdr-plus-tasks`](herdr-plus-tasks) | An agent's task list | original |
| [`herdr-plus-diagrams`](herdr-plus-diagrams) | Mermaid diagram of an agent's answer | original |
| [`herdr-plus-file-diagrams`](herdr-plus-file-diagrams) | Mermaid diagram and explanation of a file | original |
| [`herdr-plus-change-diagrams`](herdr-plus-change-diagrams) | Diagram of a set of changes | original |
| [`herdr-plus-quick-open`](herdr-plus-quick-open) | Cmd+O file finder | original |
| [`herdr-plus-kanban`](herdr-plus-kanban) | Agent task board | original |
| [`herdr-plus-md-links`](herdr-plus-md-links) | Open Markdown terminal links in the file viewer | original |
| [`herdr-plus-files`](herdr-plus-files) | File browser and editor | derived from `better-files` (munza/herdr-mods, Apache-2.0) |
| [`herdr-plus-scheduler`](herdr-plus-scheduler) | Scheduled agent prompts | derived from `herdr-scheduler` (kimsuhan, MIT) |
| [`herdr-plus-usage`](herdr-plus-usage) | Agent usage limits in the status bar | derived from `herdr-usage-status` (werlang, MIT) |

Exact origin, upstream commit, licence and the list of changes for every derived folder: [PROVENANCE.md](PROVENANCE.md) and each folder's `UPSTREAM.md`.

## How it is built

- **One framework.** Every mod follows the same folder shape, naming (`herdr-plus-<feature>`), manifest (`mod.json` with a `plus` section), tests (`node --test`, no packages) and docs. See [ARCHITECTURE.md](ARCHITECTURE.md) and [docs/contracts.md](docs/contracts.md).
- **Extensible toolbar.** The tab-bar buttons come from each mod's manifest and the layout, not from a list in the tab bar. Add a mod, add a block, get a button: [docs/extend.md](docs/extend.md).
- **One look.** Every mod uses the same radii and 1 px theme borders from a shared token file, and `verify` enforces it: [docs/design.md](docs/design.md).
- **Stays in sync.** The repo is the source of truth. `tools/home-status.mjs` shows whether an installed home matches it, and `tools/migrate-home.mjs` moves a home that uses old mod names: [docs/sync.md](docs/sync.md), [docs/migrate-home.md](docs/migrate-home.md).
- **Upgrade friendly.** The layout is stored as a small overlay on Herdr's own `main` layout, so a new Herdr release keeps its new built-in features and your additions are re-applied: [docs/upgrade.md](docs/upgrade.md).
- **Honest about origins.** Derived code keeps its upstream licence, notices and a pinned source; nothing unlicensed is redistributed.

## Develop

```sh
node tools/run-tests.mjs            # all tests (HOME is a temp dir; the real Herdr home is never touched)
node tools/verify.mjs               # structure, naming, licences, manifests, drift
node tools/scrub.mjs --root .       # secret and personal-path scan
```

Contributing: [CONTRIBUTING.md](CONTRIBUTING.md). Security: [SECURITY.md](SECURITY.md).

## Licence

Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). Folders derived from MIT projects are MIT and say so in their own `LICENSE`. Herdr Plus is independent and not affiliated with or endorsed by the Herdr project.
