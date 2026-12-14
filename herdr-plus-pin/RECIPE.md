# herdr++ Pin

![Pinned Pane](preview.png)

Keep one terminal in view while you work. The pane header's pin button docks it on the right, leaves a striped placeholder with an Unpin button in its old spot, and Unpin puts it back. One pinned terminal at a time.

## What you see

- In the original tab, the pinned pane is replaced by a theme-coloured card with translucent diagonal stripes, the text "This pane is pinned to the right dock" and an opaque Unpin button.
- The button turns to the accent colour on hover.
- The terminal itself appears only in the dock on the right.

## How it behaves

- Pin: the pane header inserts the `pinned-dock` node and a placeholder pane in the source tab, and writes `herdr.pinnedPane` with `phase: "pinning"`. The placeholder polls every 80 ms. It records its own pane, swaps the source terminal into the anchor's temporary split, parks the terminal once, and sets `phase: "pinned"` when the terminal is no longer attached to a pane.
- Unpin: the `unpin` command (from the Unpin button, or from the pane header) sets `phase: "unpinning"`, selects the pinned tab, focuses the restore target, keeps the terminal with `terminal.keep` placed right, swaps it into the placeholder's slot, removes the dock, clears the shared state and closes the placeholder.
- An unpin that arrives while the pin is still running waits for it (`pendingUnpin`).
- Each phase times out after 12 seconds. A failed pin removes the dock and the placeholder and keeps the original pane. A failed unpin keeps the pin and shows a warning.
- The placeholder is never closed before the terminal is restored.

## Built from

- `mods/herdr-plus-pin/main.js` (the view and the state machine), `stripes.svg` (the background tile) and `mod.json`. Role: chrome, place none.
- State: `shared("herdr.pinnedPane")` with `terminal`, `pane`, `tab`, `restorePane`, `placeholderPane`, `phase`, `pinId`, `pendingUnpin`.
- The pane header (`herdr-plus-pane`) starts the pin and requires this mod through `plus.requires`.
- Tests: `node tools/run-tests.mjs herdr-plus-pin`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- The layout must have a `work-body` node. Without it, the dock cannot be added or removed.
- The mod id appears as a string in the pane header (`herdr-plus-pin`). Renaming the mod breaks pinning.
- Mod commands reach shown copies only. To unpin from another tab, select the pinned tab first, as the pane header does.
- Do not close the placeholder before `terminal.keep` is seen; the terminal is lost if you do.

## Done when

- `herdr-app check` for this mod passes.
- Pinning a terminal docks it on the right, leaves the striped placeholder in its pane and leaves no terminal in the source tab.
- Unpin restores the terminal to the same tab, removes the dock and the placeholder, and clears `herdr.pinnedPane`.
