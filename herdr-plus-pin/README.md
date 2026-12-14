# Pinned Pane

![Pinned pane](assets/banner.png)

Keep one terminal in view while you work. The pane header's pin button docks it on the right, leaves a striped placeholder with an Unpin button in its old spot, and Unpin puts it back. One pinned terminal at a time.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Pinned Pane](screenshots/in-app.png)

## What it does

- Takes the place of a pinned terminal's pane, so the tab keeps its shape. It shows a striped background and a large Unpin button.
- Finishes the pin: it waits for the layout split, then parks the terminal so only the dock shows it.
- Unpins: it brings the terminal back next to the placeholder, swaps it into the old slot, then removes the dock and the placeholder.
- Can unpin from another tab or space: [herdr-plus-pane](../herdr-plus-pane) selects the pinned tab first.
- Gives up after 12 seconds if the terminal cannot be parked or restored. It keeps the original pane (pin) or the pin (unpin) and shows a warning.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-pin
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-pin`.

Dependencies listed in `plus.requires`: none. This mod does nothing alone: [herdr-plus-pane](../herdr-plus-pane) starts every pin and declares this mod as a dependency, so installing the pane header installs this mod too.

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

You do not open this mod. Hover a pane header and click the pin button. The terminal moves to the dock on the right and its old pane shows this placeholder. Click Unpin in the placeholder or the pin button in the dock header to bring the terminal back. One terminal can be pinned at a time.

## Without the Herdr Plus layout

The layout needs a `work-body` node. The pane header adds the `pinned-dock` node inside it when you pin, and removes it when you unpin.

## Settings

None.

## What it runs and reads

- No network requests and no programs.
- Uses Herdr pane, terminal and layout commands (`pane.swap`, `terminal.park`, `terminal.keep`, `pane.close`, `tab.select`, `layout.set`).
- Reads and writes the shared key `herdr.pinnedPane`, which also holds the pin state for the pane header.

## Extend

Code: `mods/herdr-plus-pin/`. Tests: `node tools/run-tests.mjs herdr-plus-pin`. See [the contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see LICENSE.
