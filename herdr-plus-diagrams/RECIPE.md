# herdr++ Diagrams

![Diagrams](preview.png)

Read an agent's answer as a Mermaid diagram instead of a wall of text. Explain draws the focused answer, Process draws how the work went, and the Live views follow along while the agent works once you press Start. Works with OpenCode, Copilot CLI and Claude Code sessions.

## What you see

The Agent toolbar's **Session Diagrams** item opens this panel, distinguishing it from File Diagrams and Change Diagrams. Explain and Process modes use the selected answer or session; live modes follow a session after Start. A result includes a diagram, a short explanation, zoom, copy, and a larger viewer. The archive panel lists generated OpenCode sessions.

## How it behaves

Standalone: palette **Diagrams**, `mod.open:herdr-plus-diagrams`, or `herdr-app do mod.open --name herdr-plus-diagrams`.

Select Generate to create a static diagram; select Start to begin a live mode. If an answer cannot be read, choose a session or paste text. Mermaid rendering happens locally in headless Chromium. Archive cleanup asks for confirmation and only targets archived generator sessions.

## Built from

`mods/herdr-plus-diagrams/extract_answer.py` reads supported provider transcripts on the agent machine. `main.js` selects and sends source text; `helper/diagram.mjs` runs OpenCode generation, caches results, and calls the local Mermaid renderer. Install by copying `mods/herdr-plus-diagrams/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. Install helper dependencies with `cd ~/.config/herdr-app/mods/herdr-plus-diagrams/helper && PUPPETEER_SKIP_DOWNLOAD=1 npm ci`; provide Chrome, Chromium, or Edge separately.

## Watch out

Generation sends the selected answer or session summary to the configured model provider through OpenCode. Live following can make repeated model calls; the mod starts paused. OpenCode archives generation prompts and results. Rendering requires a local browser executable and does not use a remote browser. A fresh build must keep tools disabled for generation and must not auto-start live following.

## Done when

`node tools/run-tests.mjs herdr-plus-diagrams` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-diagrams` passes; with a fictional fixture, Explain and Process produce local Mermaid images, live mode remains paused until Start, zoom/copy work, and confirmed archive management targets only generator archives.
