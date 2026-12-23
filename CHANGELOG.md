# Changelog

## herdr-plus-prompts, herdr-plus-tasks

- Claude Code sessions are read from `~/.claude/sessions/` again. The mod rename had changed that path to `~/.claude/herdr-plus-sessions/`, which does not exist, so Prompts could show another session from the same folder.
- Prompts also finds Claude Code when it runs below a shell or wrapper process.

## herdr-plus-kanban

- A card moves to Done when its agent reports the goal reached (`hc label "$HC_TERMINAL_ID" herdr-plus-kanban.goal=<new value>`, included in the kickoff prompt). It moves back to In progress when the agent starts working again. Finishing a turn or asking a question does not move it. The kickoff prompt tells the agent to report the goal before its final response, again in any later turn that leaves it reached, with a one-sentence summary (`herdr-plus-kanban.summary`). The card shows the summary, and search includes it.
- Cards linked to a live chat show Unread or Read, in sync with the Agents mod (shared `herdr.seen` label). The badge toggles the state. Adds an Unread-only filter, Mark all read, per-column unread counts, and unread marking for restored chats with no completed turn (also fixed in herdr-plus-agents).

## herdr-plus-commands 0.2.0

- Goals mode (on by default, `e` to toggle). Each row shows a short AI-written goal instead of the command text, generated incrementally in batches for new commands only. The Goals button tooltip shows the running AI cost for the current chat and across all chats.

## 0.1.0 (unreleased)

First public extraction of the author's Herdr setup:

- 21 mods and the `herdr-plus` layout, renamed to one convention (`herdr-plus-<feature>`).
- `herdr-plus-pin`: the companion of the pane header's pin button (placeholder, park and unpin). It was missing from the first public tree, so pinning did not work after an install. `herdr-plus-pane` now requires it.
- Manifest-driven, extensible tab-bar toolbar (`plus.toolbar`), replacing a hardcoded button list.
- The Agent menu names the answer/session diagram panel **Session Diagrams**, distinguishing it from File Diagrams and Change Diagrams.
- Layout stored as an overlay on Herdr's shipped `main` layout (0.1.21), with a golden fixture.
- Installer and uninstaller with a live-home guard and write audit; verify, scrub, sync-kit and rebase tooling.
- Per-folder licences, notices and upstream records.
- One design language: shared tokens (`shared/kit/ui-tokens.js`) for radii and borders, adopted by all mods and enforced by the `design` check. Every panel is the same framed card: a 1 px theme border, a `md` radius and the background colour.
- `tools/home-status.mjs` (installed home vs repo, pull hot-fixes) and `tools/migrate-home.mjs` (old-name homes, with backup and undo).
- Public text is branded herdr++: the layout's Settings title, the gallery card text (first RECIPE paragraph and `# herdr++ <name>` heading of every folder), the README intros and the banners. Repository, folder, mod and layout ids are unchanged.
- The Herdr Gallery uses a 16:10 fit of each branded banner; READMEs keep the raw in-app screenshot as an additional view.
- The installer runs `npm ci` for mods that ship a `package-lock.json` (the diagram helper), restores `node_modules` from the backup on a `--force` reinstall with an unchanged lockfile, and has `--no-deps`. This also covers `migrate-home`, which dropped `node_modules` and left Diagrams, File Diagrams and Change Diagrams unable to load.
- `herdr-plus-files` 1.6.0: **Wrap** and **Format** toggles in the viewer. Wrap breaks long lines across screen rows; Format pretty-prints JSON for display only (numbers and key order exactly as written). Both are per tab, with `wrap` / `format` settings for the starting state. The viewer now shows up to 1,000,000 characters (was 400,000). Fixed along the way: a file Herdr rewrites often no longer redoes all its work in one redraw (the "could not be re-rendered" flash), find no longer jumps back to the first match when the file reloads, and stepping to a match on a long line scrolls sideways to it.
- The diagram helper loads its renderer only when it draws. Model lookup and other commands work without `node_modules`; drawing without it fails before any model call, with the exact `npm ci` command to run.
