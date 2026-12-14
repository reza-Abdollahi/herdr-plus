# herdr++ Tasks

![Tasks](preview.png)

The focused agent's checklist, always in view: each task's status and how much is done. Read-only, for OpenCode, Copilot CLI and Claude Code sessions.

## What you see

The Tasks panel shows a read-only list and progress total for the focused OpenCode, Copilot, or Claude Code session. Statuses are Pending, In progress, Blocked, or Done.

## How it behaves

Standalone: palette **Tasks**, `mod.open:herdr-plus-tasks`, or `herdr-app do mod.open --name herdr-plus-tasks`.

The panel follows the focused agent and refreshes about every three seconds while visible. It prefers native provider task data and falls back to plan files or recent chat checklists. It does not change tasks or settings.

## Built from

`mods/herdr-plus-tasks/main.js` locates the active agent and renders the list. `tasks.py` reads task data; it reuses `prompts.py` from the required `herdr-plus-prompts` mod. Install by copying `mods/herdr-plus-tasks/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. The toolbar label is Tasks with shortcut `t`.

## Watch out

Supported providers are OpenCode, Copilot, and Claude Code; Antigravity is not supported. OpenCode native task tracking depends on its existing configuration; the mod only checks the setting when it needs to explain an empty list. A fresh build must read from the focused provider session and keep the checklist read-only.

## Done when

`node tools/run-tests.mjs herdr-plus-tasks` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-tasks` passes; fixtures demonstrate native and fallback tasks from each supported provider, including status totals and an empty state.
