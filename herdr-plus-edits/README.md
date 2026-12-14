# Edits

![Edits](assets/banner.png)

Everything the agent changed in this session, file by file, as one cumulative diff. Sub-agent work is included and Git is not needed, because the diffs are rebuilt from the session's recorded tool operations.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Edits](screenshots/in-app.png)

## What it does

- Lists files read or changed by recorded OpenCode, Copilot, and Claude Code tool activity, with change counts and file status.
- Reconstructs one cumulative diff per file from recorded tool operations; it does not call Git to produce these session diffs.
- Shows added, removed, modified, partial, transient, and on-disk-changed states when the transcript supports them.
- Opens a read-only diff or Markdown preview and can open a file through the required Files mod.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-edits
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-edits`.

Requires: `herdr-plus-files`. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Edits** in the Agent toolbar (shortcut `e`). Select a file to inspect its cumulative diff. Use `/` to filter, `t` to switch list/tree, `m` to switch Diff/Preview for Markdown, `r` to refresh, and `?` to see the full key map. The diff view supports keyboard navigation; `Enter` opens the selected file. The toolbar's Change Diagrams action is available when its required mod is installed.

## Without the Herdr Plus layout

Open **Edits** in the command palette or run `mod.open:herdr-plus-edits` (`herdr-app do mod.open --name herdr-plus-edits`).

## Settings

There is no `settings.js` or user-facing mod setting. Shared UI state uses `herdr-plus-edits.views`, `.tree`, `.previewOff`, `.paneWidth`, `.ask`, `.answer`, and `.keys`.

## What it runs and reads

- Runs `python3 -B` locally or on the active session's machine. The extractor reads OpenCode SQLite (`$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db`), Copilot `~/.copilot/session-state/*/workspace.yaml` and `events.jsonl`, and Claude `~/.claude/projects/**/*.jsonl` plus `~/.claude/history.jsonl`. It expands supported sub-agent records.
- Replays recorded file operations and reads the current contents of file paths mentioned in those records only to flag disk drift. It does not scan folders or use a filesystem watcher. When File Activity asks the shared extractor for project grouping, it also reads bounded `angular`, `workspace`, `nx`, `project`, and `package` JSON/JSON5/JSONC files and `.csproj`, `.fsproj`, or `.vbproj` markers under the session workspace; it does not run project build tools.
- Makes no model-provider request and does not read provider credentials. Remote extraction uses Herdr's machine connection. Diff, selection, and view state are held in memory/shared state; there is no transcript cache file.

> Note: A session transcript can contain source text and file paths. The extractor reads those records locally or on the selected remote machine and checks recorded file paths on disk to report whether they changed later.

## Extend

Code: `mods/herdr-plus-edits/`. Run `node tools/run-tests.mjs herdr-plus-edits` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
