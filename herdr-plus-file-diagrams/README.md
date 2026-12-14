# File Diagrams

![File Diagrams](assets/banner.png)

Pick a file, press Generate, and get a zoomable Mermaid diagram plus a short plain-language summary. A quick way to understand code an agent just wrote or touched. Text files up to 100,000 bytes.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of File Diagrams](screenshots/in-app.png)

## What it does

- Lets a person choose a local file or use a focused local Files viewer.
- Rejects non-UTF-8, binary, empty, remote, and over-100,000-byte files.
- Generates a diagram and explanation, caches results by file content/model/theme, and supports zoom, pan, and Mermaid copy.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-file-diagrams
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-file-diagrams`.

Requires: `herdr-plus-diagrams`, `herdr-plus-files`. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **File Diagrams** in the Agent toolbar (shortcut `g`) or from the command palette. Click **Choose file…**, select a local text file, then click **Generate**. When the panel follows a local Files viewer, Generate uses that focused file. **Clear** removes the selection. Use zoom controls, pinch or Ctrl/Command-scroll, drag or scroll to pan, **Open** for a larger view, and **Copy Mermaid** to copy the source.

## Without the Herdr Plus layout

Open **File Diagrams** in the command palette or run `mod.open:herdr-plus-file-diagrams` (`herdr-app do mod.open --name herdr-plus-file-diagrams`).

## Settings

There is no `settings.js` or user-facing mod setting. The helper reads the configured model through the shared Diagrams helper; `AGENT_DIAGRAMS_MODEL` can override its default. Model resolution runs again when the panel loads.

## What it runs and reads

- Runs local Node and the shared OpenCode CLI helper. It reads only the selected local absolute file path, as UTF-8, with a 100,000-byte limit; remote paths and URIs are rejected. The selected file's contents are sent to the configured model provider through OpenCode. OpenCode uses existing CLI authentication and retains the prompt in an archive available from Diagrams; this mod does not read credential files.
- Renders with the shared Diagrams helper and local headless Chrome, Chromium, or Edge; external network access is blocked for rendering. Install the shared Node dependency with `cd ~/.config/herdr-app/mods/herdr-plus-diagrams/helper && PUPPETEER_SKIP_DOWNLOAD=1 npm ci` (installing Diagrams with `tools/install.mjs` does this for you unless you pass `--no-deps`), and install a browser separately.
- Caches manifests and PNGs under `<app-home>/data/herdr-plus-file-diagrams`. The request key includes model, theme, basename, and file content hash; cached results avoid a new model call when the inputs are unchanged. No file content is stored in this cache manifest, but it is present in the archived OpenCode prompt.

> Note: Generating sends the selected file contents to the model provider. Choose a file only if its contents may leave the machine. The browser renderer itself is local and network-blocked.

## Extend

Code: `mods/herdr-plus-file-diagrams/`; rendering and model calls come from the required Diagrams helper. Run `node tools/run-tests.mjs herdr-plus-file-diagrams` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
