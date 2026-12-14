# herdr++ Markdown Links

![Markdown link preview](preview.png)

Cmd-click a local Markdown path in an agent's terminal output and read it rendered in a Herdr tab, instead of hunting for the file.

## What you see

- A new focused tab named after the Markdown file in the clicked terminal's space.
- The file is shown by the Better Files viewer with its parent folder as the root.

## How it behaves

Standalone: add `"link_handlers": ["herdr-plus-md-links"]` to the layout root.

- Handles file links ending in `.md` or `.markdown`; resolves relative links against the clicked terminal's working folder.
- Preserves the clicked machine for remote file paths. Web links, other file types, and links without enough context pass to the next handler.
- On macOS use Cmd-click; on other platforms use Ctrl-click.

## Built from

- `mods/herdr-plus-md-links/mod.json`, `link.js`, and `link-core.js`; requires `herdr-plus-files`.
- Uses the terminal-link handler contract and `tab.new`. It passes file, root, machine, and space to Better Files; this handler runs no program and reads no file contents.
- Install by copying `mods/herdr-plus-md-links/` into `~/.config/herdr-app/mods/`. Merge keys without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-md-links`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- The layout must include this mod in its terminal `link_handlers` list; a newly installed handler is added to a personal layout by Herdr when applicable.
- Only resolved local/remote file links with a source space are handled. Network URLs are passed through.
- The `herdr-plus-files` dependency must be installed for the viewer tab to render.

## Done when

- `herdr-app check` for this mod passes.
- A local Markdown link opens a viewer tab in the clicked space with the expected file and root.
- A web URL and a non-Markdown file link are passed to the next handler.
