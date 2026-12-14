# herdr++ Commands

![Commands](preview.png)

Every shell command an agent ran, in time order, with exit status, duration and an output preview, sub-agents included. Show only the failures, read the full output, and ask for a one-sentence explanation of any command. Reads OpenCode, Copilot CLI, Claude Code and Antigravity sessions.

## What you see

Open Commands from the Agent toolbar. Each row shows the command, status, duration, and a short output preview. Selecting a row opens its full command, output, and recorded metadata. An Explain action is available in the detail view.

## How it behaves

Standalone: palette **Commands**, `mod.open:herdr-plus-commands`, or `herdr-app do mod.open --name herdr-plus-commands`.

The panel reads tool records from the active session and its sub-agents across four supported providers. Search covers command and output; failed-only and order controls narrow or reorder rows. Explain asks for one concise sentence and does not execute the command.

## Built from

`mods/herdr-plus-commands/extract_session_commands.py` reads and normalizes provider records. `main.js` and the UI modules render history and detail. `explain.mjs` runs a tool-disabled OpenCode explanation session. Install by copying `mods/herdr-plus-commands/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. The manifest requires `herdr-plus-files`.

## Watch out

Command outputs come from stored session records and may be truncated by the provider or extractor. Explain sends the selected command text to a model provider and archives the run; it is not a local-only action. A fresh build must not execute the command being explained or include its output in that explanation request.

## Done when

`node tools/run-tests.mjs herdr-plus-commands` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-commands` passes; a demo lists fictional commands, filters failures, opens full output, copies text, and produces an archived one-sentence explanation without executing the command.
