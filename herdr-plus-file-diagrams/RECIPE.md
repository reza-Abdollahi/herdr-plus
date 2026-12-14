# herdr++ File Diagrams

![File Diagrams](preview.png)

Pick a file, press Generate, and get a zoomable Mermaid diagram plus a short plain-language summary. A quick way to understand code an agent just wrote or touched. Text files up to 100,000 bytes.

## What you see

Open File Diagrams from the Agent toolbar or command palette. Choose a file, check the displayed OpenCode model, and select Generate. The result has a diagram, explanation, zoom and pan controls, and Copy Mermaid.

## How it behaves

Standalone: palette **File Diagrams**, `mod.open:herdr-plus-file-diagrams`, or `herdr-app do mod.open --name herdr-plus-file-diagrams`.

Only local absolute UTF-8 files up to 100,000 bytes are accepted. Generate rereads the file and reuses a cached result when its content, name, model, and theme match. The diagram renders locally; model generation uses OpenCode.

## Built from

`mods/herdr-plus-file-diagrams/main.js`, `model.js`, `file-lib.mjs`, and `helper.mjs` select, validate, and snapshot the file. The helper imports `herdr-plus-diagrams/helper/diagram.mjs` and uses `herdr-plus-files` for viewer integration. Install by copying `mods/herdr-plus-file-diagrams/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. Install shared helper dependencies with `cd ~/.config/herdr-app/mods/herdr-plus-diagrams/helper && PUPPETEER_SKIP_DOWNLOAD=1 npm ci`; install Chrome, Chromium, or Edge separately.

## Watch out

File contents are sent to the configured model provider through OpenCode, and the prompt is retained in an OpenCode archive. Reject remote files, binary data, and files over 100,000 bytes. A fresh build must keep rendering local and must not send a file without an explicit Generate action.

## Done when

`node tools/run-tests.mjs herdr-plus-file-diagrams` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-file-diagrams` passes; a fictional UTF-8 fixture generates a diagram, a second unchanged request reuses the cache, invalid files are rejected, and the image can be zoomed and copied.
