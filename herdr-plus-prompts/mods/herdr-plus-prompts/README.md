# Agent → Prompts

Open **Agent → Prompts** in Herdr Plus to show the focused OpenCode, Claude Code or GitHub Copilot CLI session's user prompts in the existing right-hand panel. Choose the menu item again to hide it, or select another panel such as Edits or Diagrams. There is no left-sidebar section or independent dock.

Click a prompt to focus its terminal and navigate to it. For OpenCode, navigation starts at OpenCode's last user message and steps backward one prompt at a time. Each step waits 100 ms on GPUI's foreground executor so OpenCode can render and fetch older message pages. Long jumps take longer; a 60-prompt backward jump takes several seconds. The mod stops if focus changes to another agent during navigation. It does not submit prompts or send Enter. Claude Code and Copilot have no jump key, so a click scrolls their transcript until the prompt has context above it; see their sections below.

## OpenCode V2 configuration

The active settings file is `~/.config/opencode/cli.json`, **not** legacy `tui.json`:

```json
{
  "keybinds": {
    "session.message.user.next": "ctrl+alt+n",
    "session.message.user.previous": "ctrl+alt+p"
  }
}
```

Merge these keys with existing settings. OpenCode V2 reloads valid `cli.json` changes live; a restart is not required. These shortcuts are reserved for prompt navigation inside OpenCode. On remote machines, the same bindings must be configured in that machine's OpenCode CLI settings; this mod does not write remote configuration. Navigation assumes the terminal is showing the session transcript, not an OpenCode modal dialog.

## Claude Code

`prompts.py` finds the session from the terminal's foreground process ID: `~/.claude/sessions/<pid>.json` names the session's `sessionId` and `cwd`, and a pid file older than its process is ignored. Without that file it uses `--resume`/`-r`/`--session-id` from the command line, then the newest `*.jsonl` in the project folder for the focused cwd. `CLAUDE_CONFIG_DIR` replaces `~/.claude`. Prompts come from `~/.claude/projects/<encoded-cwd>/<session>.jsonl`. The mod lists only entries the person typed or sent: meta, sub-agent, tool-result, system, peer, task-notification and command-output entries are left out. A slash command shows as `/name`, and a `!` bash input as `! command`.

Claude Code has no jump-to-prompt key. A click presses Ctrl+End, which the transcript labels "Jump to bottom (ctrl+End)", then PageUp one page at a time and reads the screen with `hc read` after each page. It stops when the prompt's `❯ ` row (or `! ` row for bash input) shows the start of the prompt's first line and a non-empty row appears before it. This avoids treating a pinned prompt at the top as the prompt's transcript position. If PageUp stops changing the screen while the prompt is visible, the mod treats that as the start of the conversation; this supports the first prompt, which has no earlier row. Navigation is limited to 300 pages. This is best effort: two prompts that start with the same visible text can stop on the later one. A long jump takes one page per screen.

## GitHub Copilot CLI

The mod asks `hc get` for the terminal's foreground process ID, because `terminals()` has no process IDs. `prompts.py` then finds the one session folder under `$COPILOT_HOME/session-state` (default `~/.copilot/session-state`) with an `inuse.<pid>.lock` file for that process or one of its child processes. A lock file older than its process is ignored: it was left by an earlier process with the same ID. If several folders match, the mod reports that and does not guess. If no lock matches, it uses a `--resume <id>` argument. The prompts come from that session's `events.jsonl`. The mod lists only messages typed or sent into the session. It leaves out memory, autopilot, sub-agent and agent-injected messages. Remote sessions are read on their own machine, as for OpenCode.

Copilot has no key to jump to a prompt. A click presses End twice: the first press moves the input cursor to its line end, and the second scrolls the timeline to the bottom. Then it presses PageUp, one page every 100 ms, and reads the screen with `hc read` after each page. It stops when a `❯ ` row shows the start of the prompt's first line and a non-empty row appears before it. This avoids treating a pinned prompt at the top as the prompt's transcript position. If PageUp stops changing the screen while the prompt is visible, the mod treats that as the start of the conversation; this supports the first prompt, which has no earlier row. Navigation is limited to 300 pages. This is best effort. Two prompts that start with the same visible text can stop on the later one. Text typed into the input box is kept, but its cursor moves to the line end.

The OpenCode helper reads SQLite in read-only mode. It uses an explicit session ID when available; otherwise it matches the full terminal title exactly, or treats a title ending in an ellipsis as a truncated prefix of the session title. It prefers matches in the focused folder and refuses ambiguous matches instead of guessing. If several sessions still match, rename the session so its visible title is distinct. Empty-text messages are omitted, matching OpenCode's user-message navigation.

## Verification

```sh
python3 -m unittest test_prompts.py
node --experimental-vm-modules --test navigation.test.mjs
herdr-app check ~/.config/herdr-app/mods/herdr-plus-prompts
```

The native-TUI regression is opt-in. Start a **synthetic fixture only** in a private `hc` terminal, with three user messages named `PROMPT_1_REGRESSION`, `PROMPT_2_REGRESSION`, and `PROMPT_3_REGRESSION`, separated by assistant replies. Then run:

```sh
PROMPTS_TEST_TERMINAL=<fixture-terminal-address> node --experimental-vm-modules --test navigation.test.mjs
```

For Copilot, run a **synthetic** Copilot session in a private `hc` terminal. Its first prompt must contain `PROMPT_1_REGRESSION`, and later output must push that prompt above the screen. Then run:

```sh
PROMPTS_TEST_TERMINAL=<fixture-terminal-address> PROMPTS_TEST_PROVIDER=copilot node --experimental-vm-modules --test navigation.test.mjs
```

The test fails unless at least one PageUp was needed and the prompt row is visible afterwards.

The OpenCode test invokes the mod's real `jump()` method, dispatches through real `hc keys`, and checks that the top of the actual OpenCode screen contains the selected prompt, in order 1 → 2 → 3 → 1. Never point it at a person's working session. `PROMPTS_TEST_COUNT=60` with a matching 60-prompt fixture covers asynchronous message pagination. Delete only the test sessions and terminals created for the run afterward.

The original implementation failed this test by landing at prompt 3 because bindings were in legacy `tui.json`. A 60-prompt fixture also failed at prompt 5 because batched keys outran pagination. The active CLI config and paced, separate key dispatches fix those two reproduced failures.
