# Quick Open File

![Quick Open](preview.png)

The person opens a search popup, types a filename or path, then opens a file in a Better Files tab or enters a folder.

## What you see

- A centered Open file popup with a focused query field and the current space folder/machine.
- Results have folder/file icons, match highlighting, and a parent path; folders are listed before files.
- A warning appears when the search reaches 200 results, 8 seconds, or unreadable folders.

## How it behaves

Standalone: palette **Quick Open File**, `cmd-o`, `mod.open:herdr-plus-quick-open`, or `herdr-app do mod.open --name herdr-plus-quick-open`.

- `Cmd+O` opens the popup. Type a partial name/path; Up/Down moves selection; Tab or Enter enters a selected folder; Enter opens a file; Escape closes.
- Search is case-insensitive and supports exact absolute, `~/`, and space-relative paths, plus partial path components.
- Recursive scans skip `.git` and do not follow directory symlinks. Search phrase recall is per space, in memory, and expires after 15 minutes.

## Built from

- `mods/herdr-plus-quick-open/main.js`, `search.js`, icons, and `mod.json`; requires `herdr-plus-files`.
- Uses `python3` through `exec` on the active machine to enumerate names, then `tab.new` with the Better Files viewer for a selected file.
- Install by copying `mods/herdr-plus-quick-open/` into `~/.config/herdr-app/mods/`. Merge `Cmd+O` into keys without replacing an existing binding; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-quick-open`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- Python 3 must be available on the space's machine. Typed absolute paths may search outside the space folder.
- The picker returns paths only; the dependent viewer is what reads file contents.
- Its phrase memory resets when the app restarts or the mod source reloads.

## Done when

- `herdr-app check` for this mod passes and its tests pass.
- A filename search returns matching paths; a folder can be entered with Tab and a file opens in a new viewer tab.
- Escape closes the popup and reopening it in the same space restores a recent phrase.
