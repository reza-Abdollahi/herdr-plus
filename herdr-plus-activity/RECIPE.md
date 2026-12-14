# herdr++ File Activity

![File Activity](preview.png)

A treemap of the files the focused agent read or edited, grouped by folder or project, so you can see where it spent its effort. Click any file to open it.

## What you see

Open File Activity from the Agent toolbar or command palette. The list identifies each file and its recorded read/edit counts. The treemap distinguishes read-only, changed-only, and combined activity. A dialog can show the chart at a larger size.

## How it behaves

Standalone: palette **File Activity**, `mod.open:herdr-plus-activity`, or `herdr-app do mod.open --name herdr-plus-activity`.

The panel follows the focused session, refreshes while visible, and uses recorded tool events only. Folders is the default grouping; Projects uses marker files beneath the session workspace. Click a file to open it. Zoom and pan inspect small tiles; Copy Mermaid copies the current chart source.

## Built from

`mods/herdr-plus-activity/main.js`, `model.js`, `chart-view.js`, and `render_mermaid.py` create the list, treemap, and local render. It uses `herdr-plus-edits` for transcript extraction and project metadata, and `herdr-plus-files` to open a file. Install by copying `mods/herdr-plus-activity/` into `~/.config/herdr-app/mods/`, merging any keys, and never overwriting existing files.

## Watch out

The current loader still requests `mods/herdr-plus-edits/`, the legacy dependency path; a fresh install declares `herdr-plus-edits`, so the loader may not find the extractor until this is corrected. Project grouping reads metadata, not build output. Rendering needs a local Chrome, Chromium, or Edge binary; no npm helper install is used by this mod. A fresh build must keep shell commands and file watchers out of the activity counts.

## Done when

`node tools/run-tests.mjs herdr-plus-activity` passes; `herdr-app check ~/.config/herdr-app/mods/herdr-plus-activity` passes; a demo shows read-only, changed-only, and combined files, renders a local treemap, switches grouping, and opens the file and enlarged chart.
