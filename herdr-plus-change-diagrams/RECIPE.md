# herdr++ Change Diagrams

![Change Diagrams](preview.png)

See what changed as one before-and-after diagram instead of reading a long diff. Compare an agent session's recorded edits, your Git working tree, or a commit, and limit it to a file or folder.

## What you see

The panel offers Session edits, Git working tree, and Git history. It shows the before/after endpoints, optional path filter, diff excerpts, and any partial or omitted evidence. A generated diagram can be enlarged or copied.

## How it behaves

Standalone: palette **Change Diagrams**, `mod.open:herdr-plus-change-diagrams`, or `herdr-app do mod.open --name herdr-plus-change-diagrams`.

Load changes reads the selected source. For Git history, enter a commit, branch, or tag; the comparison is against its first parent. Generate diagram sends the shown excerpts through OpenCode. Rendering happens locally in the shared helper.

## Built from

`mods/herdr-plus-change-diagrams/source.js` gathers Git or session evidence; `main.js` provides source selection and review. `helper.mjs` sends a validated comparison to the shared Diagrams helper. Install by copying `mods/herdr-plus-change-diagrams/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files. The manifest requires Diagrams, File Diagrams, and Edits. Install dependencies with `cd ~/.config/herdr-app/mods/herdr-plus-diagrams/helper && PUPPETEER_SKIP_DOWNLOAD=1 npm ci`; provide Chrome, Chromium, or Edge separately.

## Watch out

Only tracked files are included for Git working-tree comparison. Session edits can include files outside Git but only recorded operations. Diff evidence is sent to the configured model provider after Generate diagram; model generation uses the local OpenCode CLI, while session extraction and remote Git commands run on the selected machine. A fresh build must show partial/omitted evidence and must not silently invent missing context.

## Done when

`node tools/run-tests.mjs herdr-plus-change-diagrams` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-change-diagrams` passes; fixtures load session, working-tree, and commit evidence, honor the path filter, and generate a local diagram with visible Before and After labels.
