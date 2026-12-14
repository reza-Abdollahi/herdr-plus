# herdr++ Prompts

![Prompts](preview.png)

The prompts you sent in the focused session, in a list. Click one and the terminal scrolls to it, so you never page back by hand through a long session. Works with OpenCode, Copilot CLI and Claude Code.

## What you see

The Prompts panel lists prompt previews and times for the focused OpenCode, Copilot, or Claude Code session. A click scrolls the terminal to the chosen prompt.

## How it behaves

Standalone: palette **Prompts**, `mod.open:herdr-plus-prompts`, or `herdr-app do mod.open --name herdr-plus-prompts`.

The list refreshes every three seconds while visible. The reader matches a live session from process/session metadata, then reads local or remote history. For navigation it sends provider-specific keys and checks the terminal screen; it stops if focus changes or the prompt is not found.

## Built from

`mods/herdr-plus-prompts/prompts.py` reads session records; `main.js` follows focus, refreshes the list, and navigates with `hc`. Install by copying `mods/herdr-plus-prompts/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. The toolbar label is Prompts with shortcut `p`.

## Watch out

Prompt content is read from local provider stores; remote sessions are read on their machine. Selecting a prompt sends navigation keystrokes to that terminal and changes its viewport. No prompt text is sent to a model provider. A fresh build must stop navigation when the focused agent changes.

## Done when

`node tools/run-tests.mjs herdr-plus-prompts` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-prompts` passes; a demo lists fictional prompts and a click scrolls to the matching transcript line without submitting input.
