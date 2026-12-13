# Pane Header

![Pane header](assets/banner.png)

A pane header that identifies its terminal and provides pane, tab, pin, and side-chat controls.

Part of [Herdr Plus](../README.md).

## What it does

- Shows a program icon, terminal address, pane or agent title, folder, branch, and agent status.
- Shows split, zoom, close, move-to-tab, and pin controls when the pointer is over the header.
- Starts a side chat for supported agents and puts a parent reference in the new chat's draft.
- Can keep one terminal in a right-side layout dock while its original pane is replaced by a placeholder.
- Recovers full OpenCode titles when a displayed title ends in an ellipsis.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-pane
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-pane`.

Dependencies listed in `plus.requires`: none. The pin action also expects the `pin-pane-placeholder` companion mod, which is not listed as a required dependency in this manifest.

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

This is a pane-header mod, not a standalone panel. Use a layout that places it in each framed pane header. Hover the header to reveal its controls. The move menu uses Up/Down and Enter; Escape closes it. The side-chat button is available for supported agents. The build log documents `Cmd+Option+S` as a layout binding for the side-chat action; this mod's manifest does not declare that key.

## Without the Herdr Plus layout

Replace the matching Herdr mod in a layout block with `"content": {"mod": "herdr-plus-pane"}`.

## Settings

No mod-specific settings. Header styling reads the layout's `joined_panes` option when available.

## What it runs and reads

- No direct network requests. Starting a side chat launches the selected agent through `herdr-app`; the agent has its own network and workspace access.
- Runs `herdr-app`, `hc`, `python3`, and a login shell for pane splitting, readiness checks, draft prefill, terminal actions, and title/session lookup.
- Reads the OpenCode SQLite database in the usual user data location, read-only, to recover truncated titles. It reads the prompts helper from the installed Herdr Plus prompts mod and this mod's `side-readiness.py`.
- Reads terminal, pane, space, and layout state. Pinning changes the layout; moving a terminal uses Herdr's park/keep commands. It does not read agent credentials itself.

> Note: Side chat inserts terminal, pane, and—when found—session identifiers into the new agent's draft. It does not submit that draft. Review it before sending. Pinning depends on the companion placeholder mod and on expected layout node IDs.

## Extend

Code: `mods/herdr-plus-pane/`. Tests: `node tools/run-tests.mjs herdr-plus-pane`. See [the contracts](../docs/contracts.md).

## Credits and licence

Cloned from Herdr's pane mod, Apache-2.0; see [UPSTREAM.md](UPSTREAM.md) and LICENSE.
