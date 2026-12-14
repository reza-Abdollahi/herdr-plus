# herdr++ Spaces

![Spaces](preview.png)

A spaces list grouped by machine, with the branch and worktree of each space and a number for quick switching. Worktree spaces sit under their main repository.

## What you see

- A scrollable Spaces heading and a New space button; machine headings appear when machines are present.
- Each row shows a color mark, name, optional repository/branch and ahead/behind counts, plus its `Ctrl+1`–`Ctrl+9` index where assigned.
- A compact rail uses smaller marks and number/status hints.

## How it behaves

Standalone: replace Herdr's matching layout block with `"content": {"mod": "herdr-plus-spaces"}`.

- Click a space to select it; right-click opens its space menu. Drag and release on a different row to reorder within the same machine.
- Click a machine heading to fold its rows. The compact rail can open machine settings for login guidance.
- Git metadata refreshes when a workspace moves, a command/agent becomes idle, a machine reconnects, or a displayed repository reaches its refresh interval. Local repository changes also trigger a folder watch.
- A rebuilt-machine Connect action re-adds the configured target; New space uses Herdr's space command.

## Built from

- `mods/herdr-plus-spaces/main.js`, icon assets, and `mod.json`; inserted as the Spaces sidebar in a layout.
- Uses `spaces()`, `machines()`, `panes()`, `hc`, `exec("git", ...)`, `watchFolder`, localStorage, and Herdr space commands. The Git reads are ref/status metadata, not file-content indexing.
- Install by copying `mods/herdr-plus-spaces/` into `~/.config/herdr-app/mods/`. Merge any key bindings without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-spaces`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- The mod expects Herdr machine and space data. Git branch/ahead/behind details are unavailable when Git cannot answer or a remote machine is offline.
- Drag reordering stays within one machine. Worktree nesting is inferred from Git's common directory and can change the displayed order by calling `space.move`.
- The compact-rail expand control calls the layout's `herdr-plus-tabs.toggle-sidebar` action; the layout must provide it.

## Done when

- `herdr-app check` for this mod passes.
- Local and remote machine headings fold, space rows select, and same-machine drag reorders the list.
- A linked Git worktree appears beneath its main repository with the current branch details when Git can read them.
