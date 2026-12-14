# Commands

![Commands](assets/banner.png)

Every shell command an agent ran, in time order, with exit status, duration and an output preview, sub-agents included. Show only the failures, read the full output, and ask for a one-sentence explanation of any command. Reads OpenCode, Copilot CLI, Claude Code and Antigravity sessions.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Commands](screenshots/in-app.png)

## What it does

- Lists recorded shell commands in time order with exit status, duration, and an output preview.
- Filters commands and output, limits the list to failed commands, and opens a detail pane with full recorded output and metadata.
- Copies command or output text and can ask OpenCode for a one-sentence explanation of a selected command.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-commands
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-commands`.

Requires: `herdr-plus-files`. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Commands** in the Agent toolbar (shortcut `c`). Click a command to show its detail pane. The panel's `/` filter searches command and output text; `f` toggles failed-only, `o` reverses order, `c` copies the command, and `?` opens the key map. Use the detail pane's **Explain** action to request a short explanation; `w` toggles output wrapping and `y` copies output. `r` refreshes and `j`/`k` navigate rows.

## Without the Herdr Plus layout

Open **Commands** in the command palette or run `mod.open:herdr-plus-commands` (`herdr-app do mod.open --name herdr-plus-commands`).

## Settings

There is no `settings.js` or user-facing mod setting. Shared state includes `herdr-plus-commands.views`, `.reverse`, `.wrapOff`, `.explanations`, and `.explanation-jobs`, along with internal focus and detail coordination keys.

## What it runs and reads

- Runs `python3 -B` to read command records locally or on a selected machine. It reads OpenCode SQLite (`$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db`); Copilot `~/.copilot/session-state/*/workspace.yaml` and `events.jsonl`; Claude `~/.claude/projects/**/*.jsonl` and `~/.claude/history.jsonl`; and Antigravity `~/.gemini/antigravity-cli/conversation_summaries.db` and `conversations/*.db`. It also uses `ps` and, on macOS, `lsof` to associate an Antigravity process with an open conversation database. Remote extraction uses `hc` machine execution.
- **Explain** writes a temporary request under `<app-home>/data/herdr-plus-commands-requests`, runs Node and the local OpenCode CLI, then removes the request and a temporary working directory. It submits only the selected command text, not its output, to `github-copilot/claude-haiku-5.5` through OpenCode. The helper disables tools and denies permissions, then archives the explanation session in OpenCode. The explanation is kept in Herdr shared state (up to 100 per tab); archived sessions remain in the OpenCode store.
- Command extraction itself makes no model request and does not read provider credential files. OpenCode explanations use the CLI's existing authentication; remote reads use the configured `hc` connection.

> Note: Selecting **Explain** sends the selected shell command to the configured model provider through OpenCode. Do not explain a command whose text must remain local.

## Extend

Code: `mods/herdr-plus-commands/`. Run `node tools/run-tests.mjs herdr-plus-commands` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
