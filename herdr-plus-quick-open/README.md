# Quick Open File

![Quick Open](assets/banner.png)

Press Cmd+O, type part of a file name or path, and open it in the viewer. Tab enters a folder.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Quick Open](screenshots/in-app.png)

## What it does

- Searches names case-insensitively under the active space folder and supports absolute, home-relative, and space-relative paths.
- Matches partial filename/path components, ranks exact matches first, and highlights matched filename characters.
- Lists folders before files; selecting a folder navigates into it, while selecting a file opens a Better Files viewer tab.
- Stops after 200 results or 8 seconds and reports folders it could not read.
- Remembers the last phrase per space in memory for up to 15 minutes; it is not saved to disk.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-quick-open
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-quick-open`.

Dependencies listed in `plus.requires`: `herdr-plus-files` (installed transitively). Key binding: `Cmd+O` opens the picker. For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Press `Cmd+O` or open Quick Open File from the command palette. Type a name or path. Up/Down selects; Tab or Enter on a folder enters it; Enter on a file opens it; Escape closes the picker. The current space's folder and machine are shown above the results.

## Without the Herdr Plus layout

Open **Quick Open File** in the command palette, use `cmd-o`, or run `mod.open:herdr-plus-quick-open` (`herdr-app do mod.open --name herdr-plus-quick-open`).

## Settings

None. The 15-minute phrase memory exists only in module memory and resets on app restart or source reload.

## What it runs and reads

- Runs `python3` on the active space's machine to list paths. It reads file and folder names, not file contents; recursive search skips `.git` and does not follow directory symlinks.
- Supports absolute paths outside the space as well as searches rooted in its folder. A query may therefore reveal names outside the active workspace.
- No direct network requests or credentials. Remote search uses Herdr's configured machine connection.
- Opens selected files through `herdr-plus-files`; this mod itself does not read or write files.

> Note: Check the typed path before searching. Absolute-path searches can inspect names outside the active space.

## Extend

Code: `mods/herdr-plus-quick-open/`. Tests: `node tools/run-tests.mjs herdr-plus-quick-open`. See [the contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see LICENSE.
