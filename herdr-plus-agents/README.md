# Agents

![Agents](assets/banner.png)

An agents list sorted by who needs you: Needs you, Done, Working, Idle. Helpers and sub-agents nest under their parent, agents that share a tab are bracketed, pinned agents stay on top, and you can mark one unread.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Agents](screenshots/in-app.png)

## What it does

- Shows agent states as Needs you, Done, Working, or Idle, with elapsed time for idle agents.
- Sorts by priority or space; groups can fold, and helper/sub-agent trees can expand.
- Brackets agents that share a tab and keeps pinned agents near the top.
- Lets a person mark an agent unread through its status control and navigate the visible order.
- Recovers full OpenCode titles when a displayed title is truncated.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-agents
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-agents`.

Dependencies listed in `plus.requires`: none.

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Use it in the layout's Agents sidebar. Click a row to focus its agent; click the status control to mark it unread. Click the helper control to fold or show helpers, and the sort icon to choose Priority or Grouped by space. In the compact rail, click the numbered row to focus an agent. The build log documents `Cmd+[` and `Cmd+]` bindings to cycle through the visible order; the mod manifest does not declare those keys.

## Without the Herdr Plus layout

Replace the matching Herdr mod in a layout block with `"content": {"mod": "herdr-plus-agents"}`.

## Settings

No mod-specific settings. The layout's `helpers` option supplies the initial helper-fold state. The person's helper choices and the Idle-group visibility are saved in mod localStorage; sort mode is shared state.

## What it runs and reads

- No direct network requests. Runs `python3` for a read-only OpenCode SQLite title lookup and `hc` for terminal labels, pinning, and peeking at helpers.
- Reads Herdr agent, terminal, pane, and space state. Reads the OpenCode database in the usual user data location when a title is truncated.
- Stores helper-fold choices, seen-time summaries, pending pins, and Idle visibility in mod localStorage. Mark unread changes the terminal's `herdr.seen` label; it does not send text to the agent.
- It does not read credentials or workspace file contents.

> Note: Mark unread updates Herdr terminal metadata. Pin and helper actions can change which pane is focused or shown.

## Extend

Code: `mods/herdr-plus-agents/`. Tests: `node tools/run-tests.mjs herdr-plus-agents`. See [the contracts](../docs/contracts.md).

## Credits and licence

Cloned from Herdr's Agents mod, Apache-2.0; see [UPSTREAM.md](UPSTREAM.md) and LICENSE.
