# herdr++ Files

![Better Files](preview.png)

A file tree and viewer for the active space with Git change marks, Markdown preview, search and optional editing. It is the viewer the other herdr++ panels open files in.

## What you see

- A Files panel with the current folder, refresh control, expandable folders, file icons, and Git status marks.
- A viewer tab with paths, source/preview controls for Markdown, changed-line marks, and file actions.
- A prompt box can appear below the tree when the person chooses an agent action.

## How it behaves

Standalone: palette **Files**, `mod.open:herdr-plus-files`, or `herdr-app do mod.open --name herdr-plus-files`.

- Click a folder to expand it. Click a file for the shared preview; double-click keeps the tab. Right-click opens the row menu.
- Wrap breaks long lines into several screen rows (one list row per screen row, so every row has the same height); Format re-indents JSON with two spaces for display only. Each tab remembers both; `settings.wrap` / `settings.format` set the starting state. While Format is on, git change marks are hidden.
- A file rewritten on disk redraws without moving the find match you are on, and the formatting and line splitting happen when the file is read, not during the redraw.
- The viewer follows file changes, searches literal case-insensitive text with Enter/Shift+Enter, and lets eligible local text files be edited and saved. Markdown images are shown only when local.
- Open in Editor and Finder are offered when available. Agent actions pass a path and prompt, not the file contents.
- The tree reads local directory changes through a watch and polls for refresh; remote folders rely on the timer.

## Built from

- `mods/herdr-plus-files/main.js`, `files/`, `actions/`, `views/`, `settings.js`, `syntax.js`, icons, and `mod.json`.
- Uses `sh`, `git`, macOS `mdfind`/`open`, Herdr file APIs and `hc`; optional Better Icons and Better Changes integrations are checked by reading their installed app-home files.
- Install by copying `mods/herdr-plus-files/` into `~/.config/herdr-app/mods/`. Merge keys without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-files`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- Directory listing uses `sh`; Windows machines report an error rather than use a PowerShell fallback.
- Remote image preview and remote editing are not supported. The viewer caps text at 1,000,000 characters and prevents editing truncated files.
- Editing changes the local file on save. External edits are detected; reload before saving when the file changed on disk.
- Sending a file to an agent includes its path and prompt. The selected agent determines what it can access or do.

## Done when

- `herdr-app check` for this mod passes.
- The active folder expands and displays Git marks; opening a text file shows its path and current contents.
- A long line wraps with Wrap on and scrolls sideways with it off; stepping to a find match far along a long line brings it into view.
- Format shows a minified `.json` file indented, and says "Can't format" for invalid JSON; the file on disk is unchanged.
- Markdown Preview/Code, Find, and local Edit/Save work; a remote or truncated file does not offer editing.
