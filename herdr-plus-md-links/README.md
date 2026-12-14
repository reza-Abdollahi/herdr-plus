# Markdown Link Preview

![Markdown link preview](assets/banner.png)

Cmd-click a local Markdown path in an agent's terminal output and read it rendered in a Herdr tab, instead of hunting for the file.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Markdown Link Preview](screenshots/in-app.png)

## What it does

- Handles local file links whose path ends in `.md` or `.markdown`.
- Resolves relative paths against the clicked terminal's working directory and preserves the source machine.
- Opens a focused Better Files viewer tab in the clicked space, using the file's parent folder as its root.
- Passes web URLs, non-Markdown files, and links without enough source context to the next handler.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-md-links
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-md-links`.

Dependencies listed in `plus.requires`: `herdr-plus-files` (installed transitively).

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

After installation, Cmd-click on macOS or Ctrl-click on other platforms a local Markdown file link in a terminal. The handler is selected through the layout's terminal link-handler list. This mod has no toolbar button or key binding.

## Without the Herdr Plus layout

Add `"link_handlers": ["herdr-plus-md-links"]` at the layout root.

## Settings

None.

## What it runs and reads

- No network requests, external programs, or credentials.
- Reads the clicked link's resolved path or raw file URI plus the source terminal's current working directory, machine, and space. It does not read file contents itself.
- Opens the requested path with `herdr-plus-files`; that viewer performs the file read on the source machine. The handler does not write files.

## Extend

Code: `mods/herdr-plus-md-links/`. Tests: `node tools/run-tests.mjs herdr-plus-md-links`. See [the contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see LICENSE.
