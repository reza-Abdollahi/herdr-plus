# Spaces

![Spaces](assets/banner.png)

A spaces list grouped by machine, with the branch and worktree of each space and a number for quick switching. Worktree spaces sit under their main repository.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Spaces](screenshots/in-app.png)

## What it does

- Lists spaces by machine, with expandable machine groups and compact rail mode.
- Shows space initials or leading emoji, color marks, number badges, and unusual repository or branch details.
- Nests linked worktree spaces under their main repository and keeps the active space in view.
- Click a row to select it, right-click for the space menu, or drag a row to reorder spaces on the same machine.
- Shows machine connection, login, and rebuild guidance, and offers new-space and reconnect actions.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-spaces
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-spaces`.

Dependencies listed in `plus.requires`: none.

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Use it in the layout's Spaces sidebar. Click a space to switch; right-click for its menu; drag between rows to reorder within the same machine. The `[1]`–`[9]` badges indicate Herdr's `Ctrl+1`–`Ctrl+9` space selection. Click machine headings to fold or unfold groups. In a narrow rail, click a machine icon or space mark.

## Without the Herdr Plus layout

Replace the matching Herdr mod in a layout block with `"content": {"mod": "herdr-plus-spaces"}`.

## Settings

No mod-specific settings. It reads the layout option `space_marks` to choose color-only marks or marks with a letter/emoji.

## What it runs and reads

- No direct network requests. Git commands run on each space's machine to read repository root, branch, worktree relationship, and ahead/behind counts.
- Runs `hc machine ls`; the explicit reconnect action runs `hc machine rm` followed by `hc machine add`. New-space and reorder controls use Herdr commands.
- Reads terminal working directories, Herdr machine/space data, Git metadata, and localStorage keys for folded machine groups and reconnect progress. Local repositories use `watchFolder`; remote Git data is refreshed on demand and by timers.
- It does not read file contents or credentials directly. `hc` uses the machines already configured in Herdr.

> Note: Reconnect is an explicit action that removes the saved machine association before adding the same target again. Check the target and machine details before selecting it.

## Extend

Code: `mods/herdr-plus-spaces/`. Tests: `node tools/run-tests.mjs herdr-plus-spaces`. See [the contracts](../docs/contracts.md).

## Credits and licence

Cloned from Herdr's Spaces mod, Apache-2.0; see [UPSTREAM.md](UPSTREAM.md) and LICENSE.
