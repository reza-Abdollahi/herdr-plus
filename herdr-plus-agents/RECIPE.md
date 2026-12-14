# herdr++ Agents

![Agents](preview.png)

An agents list sorted by who needs you: Needs you, Done, Working, Idle. Helpers and sub-agents nest under their parent, agents that share a tab are bracketed, pinned agents stay on top, and you can mark one unread.

## What you see

- An Agents heading, sort control, scrollable groups, agent rows, and nested helper rows.
- Priority groups are Needs you, Done, Working, and Idle. A row shows its space/tab context, program icon, status, and elapsed idle time.
- Agents sharing a tab are enclosed by a bracket. Pinned agents appear before unpinned agents.

## How it behaves

Standalone: replace Herdr's matching layout block with `"content": {"mod": "herdr-plus-agents"}`.

- Click an agent to focus it; a helper without a pane opens in a terminal peek. Click the status control to mark an agent unread.
- Click the sort control to switch between Priority and Grouped by space. Click a group heading to fold it.
- The helper control shows or hides nested helpers. A helper needing input stays visible even when its parent is folded.
- In a compact sidebar, numbered rows focus agents. The author's layout also binds `Cmd+[` and `Cmd+]` to the visible navigation order.

## Built from

- `mods/herdr-plus-agents/main.js`, status icons, and `mod.json`; placed in a layout's Agents sidebar.
- Uses Herdr agent/terminal/pane data, `setAgentOrder`, `terminal.peek`, `pane.focus`, `terminal.pin`, `hc label`, localStorage, and a read-only Python lookup in the OpenCode database.
- Install by copying `mods/herdr-plus-agents/` into `~/.config/herdr-app/mods/`. Merge any key bindings without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-agents`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- Only agents that report Herdr status appear; older agents and agents inside tmux may not report it.
- `Cmd+[` and `Cmd+]` are documented in the build log, not `plus.keys`; another layout needs to bind them itself.
- The compact-rail expand control calls the layout's `herdr-plus-tabs.toggle-sidebar` action.
- A status click changes `herdr.seen` on the terminal; it does not alter the agent's prompt or status.

## Done when

- `herdr-app check` for this mod passes.
- Priority and space sorting show the matching groups; helper folding and same-tab brackets render.
- Clicking an agent focuses it, clicking an unpanned helper opens a peek, and the unread action updates the terminal label.
