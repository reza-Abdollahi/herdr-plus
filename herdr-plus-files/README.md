# Better Files

![Better Files](assets/banner.png)

A file tree and viewer for the active space with Git change marks, Markdown preview, search and optional editing. It is the viewer the other herdr++ panels open files in.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Better Files](screenshots/in-app.png)

## What it does

- Shows the active folder as an expandable tree; refreshes on local folder changes and on a timer.
- Shows Git status marks, staged state, and changed-line highlights where available.
- Opens files in a shared preview tab; double-click keeps the tab, and the context menu can open a dedicated tab.
- Previews Markdown and local images, supports literal case-insensitive find, and can edit/save eligible local text files.
- **Wrap** breaks long lines across several screen rows instead of scrolling sideways. **Format** pretty-prints JSON for display only (the file on disk is never changed). Both are remembered per tab.
- Offers Open in editor/Finder, copy paths, and an action to send a file path plus a prompt to an agent.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-files
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-files`.

Dependencies listed in `plus.requires`: none. The toolbar manifest registers the Files entry, mnemonic `e`; see the [toolbar mod](../herdr-plus-tabs/README.md). For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open the Files toolbar entry. Expand folders; click a file for the shared preview, double-click to keep its tab, or right-click for file actions. In a viewer, use Preview/Code for Markdown, Find or `Cmd+F` to search, Edit then Save or `Cmd+S` to save a local text file. `Escape` closes the find control. **Wrap** toggles long-line wrapping (also in the editor); **Format** shows a `.json`, `.geojson`, `.har` or `.webmanifest` file re-indented with two spaces, exactly as written otherwise. A file that is not valid JSON stays raw and the header says why. Git change marks are hidden while Format is on, since their line numbers belong to the file on disk. Stepping through find matches scrolls sideways to a match on a long line. The `Open in` menu offers detected editors and Finder where available.

## Without the Herdr Plus layout

Open **Files** in the command palette or run `mod.open:herdr-plus-files` (`herdr-app do mod.open --name herdr-plus-files`).

## Settings

Defaults are read from `settings` in this mod's `mod.json`: tree refresh `10s`, file refresh `2s`, extra editor app IDs `[]`, changed-line gutter `true`, Markdown opens as `preview`, `wrap` `false` and `format` `false` (the starting state of each viewer tab). Minimum refresh intervals are 1 second for the tree and 500 ms for files.

## What it runs and reads

- No direct network requests. Clicking an HTTP(S) Markdown link opens it with the app's URL opener.
- Runs `sh` for directory listing and local image-cache copies, `git` for status/diffs, and on macOS `mdfind` and `open` for app discovery and opening files. `hc` sends a prompt and file path to a chosen agent; it sends the path, not the file contents.
- Reads names from the active folder, Git metadata, and the selected file contents. It may read `mods/better-icons/icons.json`, `mods/better-changes/mod.json`, and this mod's settings. Local images are copied into this mod's cache; viewer tabs remove their own cache files when closed.
- Local edits use Herdr's guarded `writeTextFile`; remote files can be viewed but not edited. No credentials are read directly.

> Note: Editing writes to the selected local file. The viewer shows up to 1,000,000 characters; a larger file is truncated, cannot be formatted, and is not editable. A file truncated by the viewer, binary, unreadable, or remote is not editable. Sending a prompt gives the selected agent the file path and your prompt.

## Extend

Code: `mods/herdr-plus-files/`. Tests: `node tools/run-tests.mjs herdr-plus-files`. See [the contracts](../docs/contracts.md).

## Credits and licence

Derived from munza/herdr-mods Better Files v1.5.1 (Apache-2.0; upstream verification and commit are not recorded). See [UPSTREAM.md](UPSTREAM.md) and LICENSE.
