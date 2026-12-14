# Sessions

![Sessions](assets/banner.png)

One searchable list of your recent OpenCode, Copilot CLI, Claude Code and Antigravity sessions, on this computer and on connected machines. Search titles or the full conversation text, star the ones you keep, and click a row to jump to its open pane or resume it in a new tab. Restore a saved workspace in one click.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Sessions](screenshots/in-app.png)

## What it does

- Lists sessions from the last 30 days and refreshes while the panel is visible.
- Filters by provider, starred, open, remote, and active-space sessions; Extended search scans conversation contents and shows a matching snippet.
- Star sessions and click a row to return to its open pane or resume it in a new tab.
- Saves workspace snapshots and offers Restore. Restore merges missing spaces and resumes saved sessions without replacing current work.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-sessions
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-sessions`.

Requires: none. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Sessions** from the toolbar (shortcut letter `s`, `cmd-shift-s`). Search session titles and folders; turn on **Extended** to search transcript content. Click a provider filter or **Starred**, **Only this space**, **Remote**, or **Open** to narrow results. Click the star on a row to pin it. Click a row to focus its open pane, or start the matching provider CLI with that session ID. **Refresh** reloads the list. **Restore** merges a saved workspace and resumes its agent sessions.

## Without the Herdr Plus layout

Open **Sessions** in the command palette or run `mod.open:herdr-plus-sessions` (`herdr-app do mod.open --name herdr-plus-sessions`). Existing `data/sessions-workspace.json` snapshots are not automatically migrated; copy one to `data/herdr-plus-sessions-workspace.json` to retain it.

Automatic workspace capture requires the layout's separate headless Sessions block; without it, the standalone dialog does not maintain snapshots in the background.

## Settings

There is no `settings.js` or user-facing mod setting. Shared state keys are `herdr-plus-sessions.provider`, `.starred`, and `.workspace`; the workspace snapshot is also stored in the app data folder described below.

## What it runs and reads

- Runs `python3` locally and, for connected machines, through `hc` remote execution. Workspace capture and restore use `hc connect`, `hc exec`, `hc events`, `ps`, and Herdr Core document/terminal commands. Restore can launch `opencode -s`, `copilot --resume`, `claude --resume`, or `agy --resume` in a Herdr terminal.
- Reads OpenCode SQLite databases at `$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db`; Copilot `~/.copilot/session-state/*/workspace.yaml` and `events.jsonl`; Claude `~/.claude/history.jsonl`, `~/.claude/projects/**/*.jsonl`, and per-session `subagents/*.jsonl`; Antigravity `~/.gemini/antigravity-cli/conversation_summaries.db` and `conversations/*.db`. It also reads the matching stores on selected remote machines and terminal process metadata.
- Writes the workspace snapshot to `<app-home>/data/herdr-plus-sessions-workspace.json`; atomic-write temporary files and a lock file are beside it. Starred sessions, provider choice, and the displayed workspace summary use Herdr shared state.
- Makes no model-generation request. Restore starts the provider's existing CLI session; that CLI's normal authentication and network behavior applies. Remote reads and restore use the configured `hc` machine connections.

> Note: Workspace snapshots include folder paths, terminal/session identifiers, selected tabs, and layout state. Restore changes the Herdr workspace and starts the saved CLI sessions after you click it.

## Extend

Code: `mods/herdr-plus-sessions/` (`main.js`, `fetch_sessions.py`, `workspace.js`, `workspace_snapshot.py`). Run `node tools/run-tests.mjs herdr-plus-sessions` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
