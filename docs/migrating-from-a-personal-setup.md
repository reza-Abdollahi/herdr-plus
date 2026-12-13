# Migrating from a personal setup that used the old names

Herdr Plus was extracted from a personal setup whose mods had other ids. If you ran that setup (or built your own from the same sources) and now switch to this repository:

| Old id | New id |
|---|---|
| herdr-pane, herdr-spaces, herdr-agents | herdr-plus-pane, herdr-plus-spaces, herdr-plus-agents |
| herdr-tabs-plus | herdr-plus-tabs |
| herdr-workspace-chrome | herdr-plus-chrome |
| better-files | herdr-plus-files |
| sessions, session-changes, session-commands, session-file-activity | herdr-plus-sessions, -edits, -commands, -activity |
| agent-prompts, agent-tasks, agent-diagrams, file-diagrams, change-diagrams | herdr-plus-prompts, -tasks, -diagrams, -file-diagrams, -change-diagrams |
| quick-open, kanban, md-link-preview, herdr-scheduler, usage-status | herdr-plus-quick-open, -kanban, -md-links, -scheduler, -usage |

The full map is `tools/rename-map.json`. Layout node ids (`sessions`, `files`, `changes`, ...) did not change, so saved panel sizes and choices survive.

## What you lose

Saved state is keyed by the old names and starts empty:

- toolbar preferences keyed by old button ids (the Changes button was `group-git`, now `changes`) start empty;
- shared keys: `better-files.viewers`, `kanban.overlay.open`, `kanban.barButtons`, `kanban.density` became `herdr-plus.files.viewers`, `herdr-plus.kanban.overlay.open`, `herdr-plus.toolbar.buttons`, `herdr-plus.toolbar.density`;
- data folders under `<home>/data/` (`session-file-activity`, `file-diagrams`, ...) are now named after the new ids; copy a folder to the new name to keep its cache;
- your `keys.json` entries that call old commands (`herdr-tabs-plus.panel:sessions`, `better-files.save`, `mod.open:kanban`) need the new ids; the installer adds the new defaults next to them and reports conflicts but does not delete yours.

Remove the old mod folders yourself after you switch; nothing here deletes them.
