# herdr++ Pane Header

![Pane header](preview.png)

A pane header made for agent work. It shows the terminal, folder, branch and agent status, and adds a side chat button (⌘⌥S) that starts a second agent beside the first, a menu that moves a running terminal to another tab, and a pin that docks one terminal on the right.

## What you see

- A program icon, terminal address, meaningful pane title, and shortened folder path; a Git branch follows the folder when present.
- A status indicator for working, blocked, or done agents.
- Controls appear on hover. A pinned terminal has a header in a right-side dock.

## How it behaves

Standalone: replace Herdr's matching layout block with `"content": {"mod": "herdr-plus-pane"}`.

- Click a header to focus its pane. Hover to reveal side chat, move, pin, split right/down, zoom, and close.
- The move menu lists other tabs in the same space and, when safe, a new tab. Up/Down selects; Enter moves; Escape closes.
- The side-chat action starts a supported agent in a right split and inserts the parent reference into its draft. Startup approval prompts stop automatic prefill until the person responds.
- A zoomed pane has a control to show all panes again. Pinning supports one terminal at a time.

## Built from

- `mods/herdr-plus-pane/main.js`, `side-readiness.py`, SVG assets, and `mod.json`; the class is intended for a layout pane header.
- Uses Herdr pane, terminal, layout, and overlay commands; calls `herdr-app`, `hc`, `python3`, and a login shell for split, readiness, and terminal operations. Reads the OpenCode database read-only when recovering truncated titles and may read the installed prompts helper.
- Install by copying `mods/herdr-plus-pane/` into `~/.config/herdr-app/mods/`. Merge any key bindings without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-pane`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- This is a header, not a complete panel; a layout must place it in framed panes.
- Pinning expects `work-body` and `panel` layout nodes and the `herdr-plus-pin` mod, which `plus.requires` declares. The pin and unpin steps run in that mod.
- Side chat starts the configured agent and enters a parent reference as draft text. Review and submit it yourself. Agent permissions and network access come from that agent's own setup.
- The manifest declares no shortcut; the build log describes a layout-specific `Cmd+Option+S` binding.

## Done when

- `herdr-app check` for this mod passes.
- A framed pane shows its address/title/location; hovering exposes the controls and clicking the header focuses the pane.
- The move menu selects a same-space tab, and a side-chat draft receives a parent reference without submission.
