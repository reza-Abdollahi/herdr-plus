# Agent Board

![Agent board](assets/banner.png)

A board for agent work: Backlog, Ready, In progress, Blocked and Done. Launch an agent from a card in a tab or an isolated worktree, and each card follows its agent session.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of the Agent Board](screenshots/in-app.png)

## What it does

- Shows Backlog, Ready, In progress, Blocked, and Done columns with search and space filters.
- Creates, edits, assigns, moves, blocks, archives, and searches task cards.
- Starts an installed agent in a tab or Git worktree, tracks terminal status, and can reopen the same saved session.
- Moves a card to Done when its agent reports the goal reached, and back to In progress when the agent starts a new turn. The agent reports with `hc label` before its final response and adds a one-sentence summary, which the card shows.
- Shows an **Unread** or **Read** badge on cards linked to a live chat, using the same `herdr.seen` label as the Agents mod. Unread cards get an accent border. Click the badge to mark read or unread; the Agents list follows at once, and the reverse. A restored chat with no completed turn can be marked unread too. Columns show unread counts; the toolbar has **Unread only** and **Mark all read**.
- Supports model selection, agent mentions for workspace files/skills, task history, and archived cards.
- Opens as a dialog from the Kanban toolbar entry or `Cmd+Shift+K`.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-kanban
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-kanban`.

Dependencies listed in `plus.requires`: none. The toolbar manifest registers Kanban (mnemonic `k`) and `Cmd+Shift+K`; see the [toolbar mod](../herdr-plus-tabs/README.md). For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open Kanban from the toolbar or press `Cmd+Shift+K`. Use `+` in Backlog or Ready to create a card. Click a title to edit details; drag a card to another column or use its status menu. Start launches the selected agent; Open agent focuses a live session; Reopen agent resumes the same verified session. Search filters card text; the archived toggle reveals archived cards.

## Without the Herdr Plus layout

Open **Kanban** in the command palette, use `cmd-shift-k`, or run `mod.open:herdr-plus-kanban` (`herdr-app do mod.open --name herdr-plus-kanban`).

## Settings

No mod-specific settings. Each board can use a `boardId` prop; the default board is `personal`. A card stores its chosen agent, model, launch mode, worktree branch, and session profile. The default profile is Interactive - Assisted approvals; Autopilot - Allow All is also available.

## What it runs and reads

- No direct HTTP requests in the board UI, but `opencode`, Copilot, Claude Code, and Codex may use their normal network access. The mod calls OpenCode's local API to enumerate models and create/verify OpenCode sessions.
- Runs `hc` for agent terminals and labels (including the chat's `herdr.seen` read marker), `git` for worktree creation, `sh` or PowerShell to resolve a remote home, `python3` for file/skill lookup, and installed agent commands. Worktree launch creates a Git worktree under the configured worktree directory.
- Reads/writes board JSON under `~/.config/herdr-app/data/herdr-plus-kanban/`, Herdr shared state, terminal/session metadata, the selected task folder's names, and skill metadata from the workspace and user skill directories.
- Task descriptions and kickoff prompts are sent to the selected agent. The mod reads verified session IDs and folders so it can reopen the original session; it does not send a new kickoff on reopen.

> Note: Autopilot - Allow All adds agent-specific permission-bypass/automatic-approval flags. Choose it only when you accept that agent's access and actions. File and skill suggestions disclose workspace/user file names to the picker code; the chosen agent can access its configured workspace.

## Extend

Code: `mods/herdr-plus-kanban/`. Tests: `node tools/run-tests.mjs herdr-plus-kanban`. See [the contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see LICENSE.
