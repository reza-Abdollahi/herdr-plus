# File Activity

![Agent File Activity](assets/banner.png)

A treemap of the files the focused agent read or edited, grouped by folder or project, so you can see where it spent its effort. Click any file to open it.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of File Activity](screenshots/in-app.png)

## What it does

- Builds a file list and treemap from recorded read, write, and edit tool calls; it does not infer activity from shell commands or filesystem watching.
- Distinguishes read-only, changed-only, and both; tile size reflects recorded reads plus edits.
- Groups by folders or project metadata, offers zoom and pan, copies Mermaid source, and opens a file or a larger chart view.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-activity
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-activity`.

Requires: `herdr-plus-edits`, `herdr-plus-files`. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **File Activity** in the Agent toolbar (shortcut `f`), or use the command palette. Choose **Folders** or **Projects**; click a file to open it. **Refresh** reloads the recorded activity, **Copy Mermaid** copies the chart source, and **Open full size** opens a dialog. Zoom buttons and Ctrl/Command-scroll or pinch zoom; drag or scroll to pan. Project grouping remembers its choice per space.

## Without the Herdr Plus layout

Open **File Activity** in the command palette or run `mod.open:herdr-plus-activity` (`herdr-app do mod.open --name herdr-plus-activity`).

## Settings

There is no `settings.js` or user-facing mod setting. `herdr-plus-activity.projectGrouping` stores the per-space grouping choice in Herdr shared state.

## What it runs and reads

- Runs `python3` for transcript extraction and local chart rendering. It reads the same session stores as Edits: OpenCode SQLite (`$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db`); Copilot `~/.copilot/session-state/*/workspace.yaml` and `events.jsonl`; Claude `~/.claude/projects/**/*.jsonl` and `~/.claude/history.jsonl`. Remote transcript extraction runs on the selected machine.
- Projects grouping reads bounded `angular`, `workspace`, `nx`, `project`, and `package` JSON/JSON5/JSONC files and `.csproj`, `.fsproj`, or `.vbproj` markers along recorded paths inside the session workspace. The renderer reads the bundled Mermaid script and writes SVG cache files under `<app-home>/data/herdr-plus-activity`; it prunes the cache to 32 charts.
- Launches local Chrome, Chromium, Edge, or an available browser binary in headless mode to render the chart. The renderer blocks external network access. No model provider is called.
- **Current path caveat:** `main.js` reads the extractor from `<app-home>/mods/herdr-plus-edits/`, but the declared dependency installs it under `mods/herdr-plus-edits/`. This legacy-name mismatch may prevent extraction in a fresh install; it is reported to the maintainer and is not changed here.

> Note: Transcript data and project metadata are read locally or on the selected remote machine. The chart cache contains rendered diagrams, not a separate transcript archive.

## Extend

Code: `mods/herdr-plus-activity/`; transcript extraction and project metadata are in the Edits dependency. Run `node tools/run-tests.mjs herdr-plus-activity` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
