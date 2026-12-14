# herdr++ Agent Board

![Agent board](preview.png)

A board for agent work: Backlog, Ready, In progress, Blocked and Done. Launch an agent from a card in a tab or an isolated worktree, and each card follows its agent session.

## What you see

- A dialog occupying 92% of the window width and 88% of its height, with a search/space filter and five status columns.
- Cards show title, details, agent/model, location, worktree marker, current activity, and actions.
- Task details and blocked-reason forms open as dialogs; archived cards can be shown and searched.

## How it behaves

Standalone: palette **Kanban**, `cmd-shift-k`, `mod.open:herdr-plus-kanban`, or `herdr-app do mod.open --name herdr-plus-kanban`.

- Create cards in Backlog or Ready; click a title for details. Drag a card or use its status menu to move it. Blocked requires a reason.
- Choose an installed agent, model, launch mode, and session profile. Start creates a new tab or isolated Git worktree and sends a kickoff prompt.
- The board observes terminal status. Open agent focuses the current session; Reopen agent verifies and resumes the same session without resending the kickoff.
- `Cmd+Shift+K` and the Kanban toolbar entry toggle the board.

## Built from

- `mods/herdr-plus-kanban/main.js`, `board.js`, `launch.js`, `mentions.js`, `file-search.js`, icons, and `mod.json`.
- Uses Herdr overlays/shared state, `hc`, `git`, `opencode` local APIs, `python3`/shell for lookup, installed agent CLIs, and the user's configured worktree directory. Persists board files below the Herdr app home.
- Install by copying `mods/herdr-plus-kanban/` into `~/.config/herdr-app/mods/`. Merge `Cmd+Shift+K` without replacing an existing binding; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-kanban`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- Starting a task runs an installed agent and sends the task description as a prompt. Git worktree mode creates a checkout and branch.
- Autopilot - Allow All adds permission/approval flags for supported agents; this changes how those agents gate actions.
- File/skill mentions scan the selected workspace and user skill directories. Results are names/metadata; provider-specific skill APIs may use the local agent CLI/API.
- Reopening requires a verified session ID and folder. If the original cannot be verified, no replacement session is started.

## Done when

- `herdr-app check` for this mod passes and its tests pass.
- Cards can be created, moved, blocked with a reason, archived, searched, and restored from the archive view.
- Starting a task binds the live terminal to its card; reopening resumes the same verified session without a new kickoff.
