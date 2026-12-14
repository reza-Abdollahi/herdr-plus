# Prompts

![Prompts](assets/banner.png)

The prompts you sent in the focused session, in a list. Click one and the terminal scrolls to it, so you never page back by hand through a long session. Works with OpenCode, Copilot CLI and Claude Code.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Prompts](screenshots/in-app.png)

## What it does

- Lists non-empty user prompts from the active session, with previews and times.
- Refreshes while the panel is visible and follows the focused agent in the current tab.
- Clicking a prompt scrolls the provider terminal to that prompt; navigation stops if focus changes or the prompt cannot be found.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-prompts
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-prompts`.

Requires: none. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Prompts** in the Agent toolbar (shortcut `p`). Click a prompt row to navigate the focused terminal's transcript to it. The panel refreshes every three seconds while visible. For Copilot and Claude Code it pages through the terminal screen and checks for the selected prompt; OpenCode uses its prompt-navigation keys.

## Without the Herdr Plus layout

Open **Prompts** in the command palette or run `mod.open:herdr-plus-prompts` (`herdr-app do mod.open --name herdr-plus-prompts`).

## Settings

There is no `settings.js`, user-facing setting, or mod-specific shared key.

## What it runs and reads

- Runs `python3` locally or remotely to read prompt records. OpenCode reads its SQLite database at `$XDG_DATA_HOME/opencode/opencode.db`, `~/.local/share/opencode/opencode.db`, or `~/Library/Application Support/opencode/opencode.db`. Copilot reads `${COPILOT_HOME:-~/.copilot}/session-state/<id>/workspace.yaml` and `events.jsonl`. Claude reads `${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/*.jsonl` and `herdr-plus-sessions/<pid>.json` for live process matching.
- Uses `ps` to match a live Copilot process and Herdr Core `hc get`, `hc keys`, and `hc read` to inspect the active terminal and send scrolling/navigation keypresses. Remote scripts run on the selected machine through `hc` execution.
- Keeps fetched prompts and the copied remote script in memory only. It makes no model-provider request and does not read provider credential files. Remote access uses the configured `hc` connection.

> Note: Clicking a prompt sends navigation keys to the active terminal. It does not submit prompt text or start a model request, but it does change the terminal's scroll position.

## Extend

Code: `mods/herdr-plus-prompts/`. Run `node tools/run-tests.mjs herdr-plus-prompts` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
