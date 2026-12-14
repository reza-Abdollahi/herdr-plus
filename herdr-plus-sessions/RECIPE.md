# herdr++ Sessions

![Sessions](preview.png)

One searchable list of your recent OpenCode, Copilot CLI, Claude Code and Antigravity sessions, on this computer and on connected machines. Search titles or the full conversation text, star the ones you keep, and click a row to jump to its open pane or resume it in a new tab. Restore a saved workspace in one click.

## What you see

The Agent toolbar opens the panel. Rows show provider, title, time, folder, and whether that session is open. Search and filter controls narrow the rows; a star marks a session to keep easy to find. A Restore control appears when a workspace snapshot exists.

## How it behaves

Standalone: palette **Sessions**, `mod.open:herdr-plus-sessions`, or `herdr-app do mod.open --name herdr-plus-sessions`; background snapshots require the separate headless layout block.

The panel refreshes every 30 seconds while visible. Extended search looks inside session messages and displays a short match. Clicking an open session returns to its pane; clicking a closed one starts its provider CLI with the saved session ID. Restore adds missing saved spaces and resumes sessions in unused shells; it keeps current work and reports warnings.

## Built from

`mods/herdr-plus-sessions/main.js` lists and filters sessions; `fetch_sessions.py` reads local or remote conversation stores. `workspace.js` and `workspace_snapshot.py` capture and restore the Herdr layout through `hc` and `python3`. Install by copying `mods/herdr-plus-sessions/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. No key binding is declared in this mod.

## Watch out

Restore is not a workspace replacement: it merges missing nodes and resumes only identified sessions in safe shells. Session matching can fail when titles or IDs are ambiguous. It reads local conversation history and configured connected machines. The app-data snapshot contains folder paths and session identifiers. A fresh build must preserve the matching rules and must not send a new prompt when resuming.

## Done when

`node tools/run-tests.mjs herdr-plus-sessions` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-sessions` passes; a demo lists fictional sessions, filters and stars a row, navigates to an open session, and restores a snapshot without removing current work.
