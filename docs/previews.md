# Previews and banners

Every folder carries two images:

- `preview.png`: a real screenshot of the mod or layout, taken from an isolated demo Herdr (fictional data only).
- `assets/banner.png`: a 1600x640 banner built from `assets/banner.json` and the preview (big picture, few words). It appears at the top of the folder README. `assets/banner.html` is generated and ignored by Git.

## Rebuild

```sh
node tools/demo/run.mjs --focus --out <dir>      # retake screenshots (see below)
node tools/make-banners.mjs                      # rebuild every banner (needs Chrome or Chromium)
```

`node tools/verify.mjs` checks that each folder has a `banner.json`, a rendered `banner.png`, and PNG files of sensible size.

## How screenshots are taken

`tools/demo` builds a scratch Herdr (own HOME, own Herdr home under `/tmp/hpd`), installs Herdr Plus into it, fills it with fictional repositories (`acme-shop`, `notes-app`, `docs-site`) and fictional Claude Code, Copilot and OpenCode sessions, then drives the app with `herdr-app do` and captures with `herdr-app shot`. The real Herdr and its home are never touched; the tool refuses a base directory without its `.hp-demo` marker. Panels that read agent sessions draw only while their window is the active window, so `--focus` brings the demo window to the front for a few minutes.

Demo data alone: `node tools/demo/make-demo-data.mjs --home <scratch-dir>` (the directory must be empty).

## Rules

1. Fictional names, repositories and sessions only. No real sessions, paths or accounts.
2. Review every image by eye before committing. A text scan cannot see pixels. A binary `strings` scan for personal or employer terms is part of the release gate.
3. Do not edit a screenshot to hide an error state. If a panel cannot show real data yet, keep `preview.todo` and the icon banner instead.

## Checklist

| Folder | Captured | Reviewed by eye |
|---|---|---|
| herdr-plus (layout) | yes | yes |
| herdr-plus-sessions | yes | yes |
| herdr-plus-edits | yes | yes |
| herdr-plus-commands | yes | yes |
| herdr-plus-prompts | yes | yes |
| herdr-plus-file-diagrams | yes | yes |
| herdr-plus-change-diagrams | yes | yes |
| herdr-plus-scheduler | yes | yes |
| herdr-plus-files | yes | yes |
| herdr-plus-md-links | yes | yes |
| herdr-plus-kanban | yes | yes |
| herdr-plus-quick-open | yes | yes |
| herdr-plus-tabs | yes | yes |
| herdr-plus-pane | yes | yes |
| herdr-plus-pin | pending (`preview.todo`) | n/a |
| herdr-plus-spaces | yes | yes |
| herdr-plus-agents | yes | yes |
| herdr-plus-chrome | yes | yes |
| herdr-plus-usage | yes | yes |
| herdr-plus-activity | banner only | yes |
| herdr-plus-tasks | banner only | yes |
| herdr-plus-diagrams | banner only | yes |

Activity, Tasks and Diagrams read a live agent session (and, for Diagrams, an OpenCode server); the scratch home has none, so their panels showed an empty or error state. Their `preview.png` is a copy of the icon banner. Replace it with a real screenshot when the demo can run a live agent.
