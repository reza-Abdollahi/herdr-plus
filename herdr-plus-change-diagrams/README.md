# Change Diagrams

![Change Diagrams](assets/banner.png)

See what changed as one before-and-after diagram instead of reading a long diff. Compare an agent session's recorded edits, your Git working tree, or a commit, and limit it to a file or folder.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Change Diagrams](screenshots/in-app.png)

## What it does

- Compares recorded session edits, the tracked Git working tree, or a commit against its first parent.
- Shows comparison endpoints and diff excerpts, with notices for partial or omitted evidence and an optional file/folder filter.
- Generates one diagram labeled Before and After; it can be enlarged or copied as Mermaid.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-change-diagrams
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-change-diagrams`.

Requires: `herdr-plus-diagrams`, `herdr-plus-file-diagrams`, `herdr-plus-edits`. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Change Diagrams** in the Agent toolbar (shortcut `n`), command palette, or the Edits/Changes action. Choose **Session edits**, **Git working tree**, or **Git history**; for history enter a commit, branch, or tag. Add an optional file/folder filter and click **Load changes**. Review the shown endpoints and excerpts, then select **Generate diagram**. **Enlarge** opens the image; **Copy Mermaid** copies its source.

## Without the Herdr Plus layout

Open **Change Diagrams** in the command palette or run `mod.open:herdr-plus-change-diagrams` (`herdr-app do mod.open --name herdr-plus-change-diagrams`).

## Settings

There is no `settings.js` or persistent user-facing mod setting. Source, ref, and filter are per-view state. The shared helper accepts `AGENT_DIAGRAMS_MODEL` to override the default model and `AGENT_DIAGRAMS_OPENCODE` to select the OpenCode executable.

## What it runs and reads

- Runs `git` for working-tree/commit comparisons and `node` for diagram generation. Session comparisons run `python3` with the Edits extractor on the active machine or selected remote machine. Session mode reads OpenCode SQLite (`$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db`), Copilot `~/.copilot/session-state/*/events.jsonl`, and Claude `~/.claude/projects/**/*.jsonl` plus `history.jsonl`. It reads recorded session operations and checks recorded file paths on disk; it does not scan the repository for session edits.
- Git mode reads the selected repository's Git working tree or local commit objects via read-only `git` commands. It does not fetch or update branches. Remote repository commands run on the selected machine.
- Only after **Generate diagram** does it send the selected diff excerpts (capped by the extractor and helper) through the local OpenCode CLI to the configured model provider. OpenCode generation disables tools and denies permissions; the CLI uses existing authentication. Generation sessions are archived in OpenCode.
- Temporary request JSON is placed under `<app-home>/data/herdr-plus-change-diagrams-requests` and removed after use. Diagram manifests and images are cached under `<app-home>/data/herdr-plus-change-diagrams`. It uses the shared `herdr-plus-diagrams/helper/` Node dependencies and local headless Chrome, Chromium, or Edge; external network access is blocked during rendering. Install dependencies with `cd ~/.config/herdr-app/mods/herdr-plus-diagrams/helper && PUPPETEER_SKIP_DOWNLOAD=1 npm ci` (installing Diagrams with `tools/install.mjs` does this for you unless you pass `--no-deps`), and install a browser separately.

> Note: Diff excerpts are sent to a model provider only after the person selects Generate diagram. The selected repository path and session records are read locally or on the chosen remote machine.

## Extend

Code: `mods/herdr-plus-change-diagrams/`; session extraction comes from `herdr-plus-edits`, rendering and model calls from `herdr-plus-diagrams`, and the enlarged viewer from `herdr-plus-file-diagrams`. Run `node tools/run-tests.mjs herdr-plus-change-diagrams` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
