# Tasks

![Tasks](assets/banner.png)

The focused agent's checklist, always in view: each task's status and how much is done. Read-only, for OpenCode, Copilot CLI and Claude Code sessions.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Tasks](screenshots/in-app.png)

## What it does

- Reads native task data when available, then falls back to plans or recent chat checklists.
- Shows pending, in-progress, blocked, and completed tasks with completed, remaining, and percentage totals.
- Refreshes while the panel is visible and follows the focused agent in the current tab.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-tasks
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-tasks`.

Requires: `herdr-plus-prompts`. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Tasks** in the Agent toolbar (shortcut `t`). Focus an agent to see its checklist. OpenCode tasks use completed `todowrite` data or recent chat; Copilot uses session todos, `plan.md`, or recent chat; Claude uses task files, plans, or recent chat. The list is read-only. If no task data is found, the panel explains provider-specific setup hints.

## Without the Herdr Plus layout

Open **Tasks** in the command palette or run `mod.open:herdr-plus-tasks` (`herdr-app do mod.open --name herdr-plus-tasks`).

## Settings

There is no `settings.js` or user-facing mod setting. OpenCode's `experimental.todo` state is queried only to explain an empty list; the mod does not change it. A small in-memory cache keeps that state for 30 seconds, up to 32 machine/folder entries.

## What it runs and reads

- Runs `hc get` for active terminal metadata, `ps` for process-tree matching, and `python3 -B` locally or on the selected machine. Remote execution sends the Prompts and Tasks reader scripts to Python on that machine; their source is cached in memory.
- OpenCode reads SQLite at `$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db` (sessions, tool parts, and recent assistant text). When native task data is absent, it may run `opencode api config.get` on that machine to check the folder's `experimental.todo` value; it does not change the setting.
- Copilot reads `~/.copilot/session-state/<id>/session.db`, `plan.md`, and `events.jsonl`. Claude reads `~/.claude/tasks/<session-id>/*.json`, legacy `todos/*.json`, `plans/*.md`, and the matching `projects/*/*.jsonl` transcript; live matching can read `herdr-plus-sessions/<pid>.json`. `COPILOT_HOME` and `CLAUDE_CONFIG_DIR` can relocate those provider folders.
- Reads are local or use the configured `hc` remote connection. The mod does not generate model requests or read credential files. Task and session results are cached in memory only; the OpenCode setting cache expires after 30 seconds.

> Note: Task titles and statuses come from provider session stores and recent conversation text. The panel does not edit checklists or provider settings.

## Extend

Code: `mods/herdr-plus-tasks/`; the `prompts.py` session resolver is supplied by the required Prompts mod. Run `node tools/run-tests.mjs herdr-plus-tasks` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
