# herdr++

![herdr++](preview.png)

The ultimate toolset for a serious engineer doing agentic development. Stop scrolling through long agent sessions: this full-window layout gives Herdr a panel stack for several coding agents at once. Search recent OpenCode, Copilot CLI, Claude Code and Antigravity sessions, open a side chat beside a running agent, and turn an answer, a file or a set of changes into a diagram. The companion herdr++ Gitview fork is the default Changes panel. See the focused agent's commands, get any of them explained, and jump to an earlier prompt in one click.

## What you see

- Left: a sidebar (brand, spaces list, agents list, footer) that folds to a rail (`sidebar_button: rail`).
- Top: a 42 px tab bar (`herdr-plus-tabs`) with the toolbar.
- Centre: terminals with pane headers (`herdr-plus-pane`), joined panes and tabs on by default.
- Right: a `panel` column holding a `panel-body` stack of blocks: `sessions`, `files`, `changes` (the companion Gitview fork), optional `git-panel`, `session-changes`, `session-commands`, `session-file-activity`, `agent-prompts`, `agent-tasks`, `diagrams`, `file-diagrams`, `change-diagrams`, `scheduler`.
- Bottom of the work column: a status block (`herdr-plus-usage`).

## How it behaves

- Toolbar buttons toggle the panel blocks; one block shows at a time. The Kanban board opens as a dialog.
- Two headless blocks run in the background (`sessions-snapshot-engine`, `scheduler-engine`).
- Markdown links in terminals open in the file viewer (`link_handlers: ["herdr-plus-md-links"]`).
- Options in Settings > Look: pane gaps, sidebar button, space marks, helpers, joined panes.

## Built from

- Herdr's shipped `main` layout 0.1.21 plus `overlay.json` (node-id keyed diff). Node ids are those of `main`; do not rename them (saved sizes and choices are keyed by them).
- Blocks name their mod in `content.mod`: `herdr-plus-chrome`, `herdr-plus-spaces`, `herdr-plus-agents`, `herdr-plus-tabs`, `herdr-plus-pane`, `herdr-plus-sessions`, `herdr-plus-files`, external `gitview`, optional `git-panel`, `herdr-plus-edits`, `herdr-plus-commands`, `herdr-plus-activity`, `herdr-plus-prompts`, `herdr-plus-tasks`, `herdr-plus-diagrams`, `herdr-plus-file-diagrams`, `herdr-plus-change-diagrams`, `herdr-plus-scheduler`, `herdr-plus-usage`.
- The tab block's `content.props.plus` carries the toolbar groups and the list of command-button mods; the `changes` block's `props.plus.toolbar` gives the external Gitview panel a Changes button, and the layout override gives the optional `git-panel` mod a `Git` button.
- `keys.json` section `layout:herdr-plus` and `mod:herdr-plus-files`.

## Watch out

- On a Herdr version other than 0.1.21 the overlay may not fit: `tools/build-layout.mjs` fails with the missing node id instead of writing a wrong file.
- Mods are installed into `mods/`; the layout does not install them by itself unless installed through `tools/install.mjs --layout` or an agent that follows this recipe. The companion Gitview fork must be installed separately because it builds and installs a Rust binary; the layout's `changes` slot then uses it by default. `git-panel` remains a separate external optional mod.
- The usage status block shows an 'off' control until you opt in.

## Done when

- `node tools/build-layout.mjs --base <0.1.21 main.json> --overlay herdr-plus/overlay.json` reproduces `fixtures/layout-0.1.21.golden.json` (tested).
- `herdr-app status` reports `"errors": []` after `layout.switch herdr-plus`.
- Every mod passes `herdr-app check`.
