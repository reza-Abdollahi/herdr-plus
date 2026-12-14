# Provenance

Where every folder in this repository comes from. Generated from [provenance.json](provenance.json) by `tools/make-provenance-md.mjs`; do not edit by hand.

Herdr itself is Apache-2.0 ([herdrdev/herdr-app](https://github.com/herdrdev/herdr-app)). Tested against Herdr app 0.1.21 / core 0.1.23.

## Classes

- **Clone of a shipped Herdr mod** — started as a copy of a mod that ships with Herdr; kept under Apache-2.0 with the changes listed in the folder's `UPSTREAM.md` and a change notice in each file.
- **Patched third-party mod** — started as another author's mod, used under its licence (named below); pinned and changed as listed in `UPSTREAM.md`. A folder derived from an MIT project is MIT.
- **Original work** — written for this project, Copyright 2026 Reza Abdollahi, Apache-2.0.

## Folders

| Folder | Class | Upstream | Pinned to | Licence | Record |
|---|---|---|---|---|---|
| [`herdr-plus-pane`](herdr-plus-pane) | clone of a shipped Herdr mod | [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) `defaults/mods/pane` | v0.1.21 | Apache-2.0 | [UPSTREAM.md](herdr-plus-pane/UPSTREAM.md) |
| [`herdr-plus-spaces`](herdr-plus-spaces) | clone of a shipped Herdr mod | [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) `defaults/mods/spaces` | v0.1.21 | Apache-2.0 | [UPSTREAM.md](herdr-plus-spaces/UPSTREAM.md) |
| [`herdr-plus-agents`](herdr-plus-agents) | clone of a shipped Herdr mod | [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) `defaults/mods/agents` | v0.1.21 | Apache-2.0 | [UPSTREAM.md](herdr-plus-agents/UPSTREAM.md) |
| [`herdr-plus-tabs`](herdr-plus-tabs) | clone of a shipped Herdr mod | [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) `defaults/mods/tabs` | v0.1.21 | Apache-2.0 | [UPSTREAM.md](herdr-plus-tabs/UPSTREAM.md) |
| [`herdr-plus-chrome`](herdr-plus-chrome) | clone of a shipped Herdr mod | [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) `defaults/mods/workspace-chrome` | v0.1.21 | Apache-2.0 | [UPSTREAM.md](herdr-plus-chrome/UPSTREAM.md) |
| [`herdr-plus-files`](herdr-plus-files) | patched third-party mod | [munza/herdr-mods](https://github.com/munza/herdr-mods) `better-files` | commit 860626068cb7e32a1db96b2f66baadc271d5667a (better-files 1.5.1) | Apache-2.0 | [UPSTREAM.md](herdr-plus-files/UPSTREAM.md) |
| [`herdr-plus-scheduler`](herdr-plus-scheduler) | patched third-party mod | [kimsuhan/herdr-scheduler](https://github.com/kimsuhan/herdr-scheduler) | tag v0.3.2 (commit 88104b29cdcdafad7dcf26024bf7adcb3f2c7c1c) | MIT | [UPSTREAM.md](herdr-plus-scheduler/UPSTREAM.md) |
| [`herdr-plus-usage`](herdr-plus-usage) | patched third-party mod | [werlang/herdr-usage-status](https://github.com/werlang/herdr-usage-status) | 7e5902093d31fb1031314233f797a9cca85f12e0 | MIT | [UPSTREAM.md](herdr-plus-usage/UPSTREAM.md) |
| [`herdr-plus-sessions`](herdr-plus-sessions) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-edits`](herdr-plus-edits) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-commands`](herdr-plus-commands) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-activity`](herdr-plus-activity) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-prompts`](herdr-plus-prompts) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-tasks`](herdr-plus-tasks) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-diagrams`](herdr-plus-diagrams) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-file-diagrams`](herdr-plus-file-diagrams) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-change-diagrams`](herdr-plus-change-diagrams) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-quick-open`](herdr-plus-quick-open) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-kanban`](herdr-plus-kanban) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-md-links`](herdr-plus-md-links) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus-pin`](herdr-plus-pin) | original work | — | — | Apache-2.0 | — |
| [`herdr-plus`](herdr-plus) (layout) | clone of a shipped Herdr layout | [herdrdev/herdr-app](https://github.com/herdrdev/herdr-app) `defaults/layouts/main.json` | v0.1.21 | Apache-2.0 | [NOTICE](herdr-plus/NOTICE) |

"Pinned to" is what the author's install log records. Entries whose upstream commit is not recorded say so; their `UPSTREAM.md` states that the snapshot was not verified against the upstream tree.

## Not included

| Item | Reason |
|---|---|
| `redline` | no licence asserted upstream (iampedii/herdr-redline); optional dependency only |
| `cockpit` | third-party, unmodified provenance unverified |
| `flockbook` | third-party |
| `win98` | shipped, font licences CC BY-SA |
| `git-client` | third-party (dougcunha, MIT) |
| `tabs-dock` | third-party (dougcunha, MIT) |
| `agent-cards` | third-party (dougcunha, MIT) |
| `spec-board` | third-party (dougcunha, MIT) |
| `files-md` | third-party/shipped clone |
| `files-md-menu` | third-party (dougcunha, MIT) |
| `gitview` | deferred: patched ChmaraX/herdr-gitview (MIT), commit unrecorded, ships a binary |
| `gitview-diff` | deferred: patched ChmaraX/herdr-gitview (MIT) |
| `worktree-hook` | deferred: origin kimsuhan/herdr-worktree-hook unverified |
| `(employer-specific code)` | kept in a separate private repository |

## Bundled third-party files

- `herdr-plus-edits`: json5 0.13.0 wheel (base64) — Apache-2.0 / MIT (see wheel metadata)
- `herdr-plus-activity`: mermaid 11.17.2 — MIT (`MERMAID-LICENSE.txt`)
- `herdr-plus-diagrams`: @mermaid-js/mermaid-cli 12.2.0 (npm, installed by user from package-lock.json, not redistributed) — MIT
