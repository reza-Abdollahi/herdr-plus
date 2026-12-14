# herdr++ Edits

![Edits](preview.png)

Everything the agent changed in this session, file by file, as one cumulative diff. Sub-agent work is included and Git is not needed, because the diffs are rebuilt from the session's recorded tool operations.

## What you see

The Agent toolbar opens Edits. The panel groups or lists touched files and marks their state. The diff view shows the changes; Markdown files can switch to Preview. A file can be opened in the required Files mod.

## How it behaves

Standalone: palette **Edits**, `mod.open:herdr-plus-edits`, or `herdr-app do mod.open --name herdr-plus-edits`.

It reads OpenCode, Copilot, or Claude Code tool records for the focused session and sub-agents, then reconstructs changes in order. Search, tree/list, preview, refresh, and navigation are available from the panel; `?` shows the key map. It works for recorded file operations even when the folder is not a Git repository.

## Built from

`mods/herdr-plus-edits/extract_session_changes.py` resolves sessions and reconstructs diffs. `main.js`, `model.js`, `scroller.js`, and `chrome.js` provide the list, diff, and navigation. Install by copying `mods/herdr-plus-edits/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. The manifest requires `herdr-plus-files`.

## Watch out

Only operations captured in session records can be reconstructed. Missing starting content or line data is marked partial; later disk changes are reported separately and never substituted for the recorded session state. The Projects grouping reads nearby project marker files but does not execute build tools. A fresh build must not turn this into a Git diff or filesystem scan.

## Done when

`node tools/run-tests.mjs herdr-plus-edits` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-edits` passes; a demo shows a fictional session's file list, cumulative diff, and Markdown preview, including a partial or disk-changed marker when supplied by the fixture.
