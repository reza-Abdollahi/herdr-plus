# Diagrams

![Diagrams](assets/banner.png)

Read an agent's answer as a Mermaid diagram instead of a wall of text. Explain draws the focused answer, Process draws how the work went, and the Live views follow along while the agent works once you press Start. Works with OpenCode, Copilot CLI and Claude Code sessions.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Diagrams](screenshots/in-app.png)

## What it does

- Reads a selected answer or session from OpenCode, Copilot, or Claude Code and generates an **Explain** or **Process** diagram.
- Offers a paste fallback, answer/session selection, a full-size viewer, zoom, Mermaid copy, and a manager for archived generation sessions.
- Offers **Live**, **Live Detailed**, and **Live Process** views; live following starts only after clicking **Start**.
- Renders diagrams locally and caches generated images and manifests.

## Install

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-diagrams
```

From a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-diagrams`.

Requires: none. For the whole layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open **Session Diagrams** in the Agent toolbar (shortcut `d`). Select **Explain** or **Process**, choose the answer or whole session when needed, then click **Generate**. If the session is unreadable, use the session picker or paste text. **Live** modes require **Start**; use Pause or Resume to control following. Use **Refresh**, **Open full size**, zoom, and **Copy Mermaid** to inspect the result. **Manage archive** lists archived generator sessions; deletion requires confirmation.

## Without the Herdr Plus layout

Open **Diagrams** in the command palette or run `mod.open:herdr-plus-diagrams` (`herdr-app do mod.open --name herdr-plus-diagrams`).

## Settings

There is no `settings.js`. View preferences use `localStorage` keys `mode`, `viewMode`, `summaryModel`, and `bindings`. Environment overrides are `AGENT_DIAGRAMS_MODEL`, `AGENT_DIAGRAMS_SUMMARY_MODEL`, `AGENT_DIAGRAMS_OPENCODE`, and `AGENT_DIAGRAMS_BROWSER`. The default diagram model is `github-copilot/claude-sonnet-5.5`; whole-session summary defaults to `github-copilot/claude-haiku-4.5`.

## What it runs and reads

- Runs `python3` on the agent machine to read transcripts, then runs the local `opencode` CLI for generation, archive listing, cost lookup, and confirmed archive deletion. OpenCode reads `opencode.db` under `$XDG_DATA_HOME/opencode`, `~/.local/share/opencode`, or `~/Library/Application Support/opencode`. Copilot reads `~/.copilot/session-state/*/workspace.yaml`, `events.jsonl`, and live `inuse.<pid>.lock` files. Claude reads `~/.claude/projects/**/*.jsonl` and `~/.claude/sessions/<pid>.json`. OpenCode, Copilot, and Claude are supported; Antigravity is not.
- Sends the selected answer/session text, or live progress deltas, through OpenCode to the configured model provider. Whole-session mode first sends session text to the summary model, then sends that summary to the diagram model. Generation prompts disable tools and deny permissions. The helper archives generated sessions in OpenCode; the model CLI uses its existing authentication. The mod does not read credential files directly.
- Runs Node with the helper in `mods/herdr-plus-diagrams/helper/`. To install the locked helper dependency, `tools/install.mjs` runs `npm ci` there for you (`--no-deps` skips it); by hand, run `cd ~/.config/herdr-app/mods/herdr-plus-diagrams/helper && PUPPETEER_SKIP_DOWNLOAD=1 npm ci`. Install Chrome, Chromium, or Edge separately; rendering runs locally in headless mode with external network access blocked.
- Stores static manifests and PNGs in `<app-home>/data/herdr-plus-diagrams`; live progress state in `<app-home>/data/herdr-plus-diagrams-live.json` and `herdr-plus-diagrams-live-process.json`; live render images in `<app-home>/data/herdr-plus-diagrams-live-images`. Temporary request files are removed after the helper reads them. Progress state includes session-derived summaries and model-call metadata.

> Note: Generating and following live progress sends conversation-derived content to the selected model provider. Manage archive deletion affects archived generator sessions only; it does not delete source conversations or cached images.

## Extend

Code: `mods/herdr-plus-diagrams/`, including `helper/`. Run `node tools/run-tests.mjs herdr-plus-diagrams` from the repository root. Follow [the mod contracts](../docs/contracts.md).

## Credits and licence

Apache-2.0, see [LICENSE](LICENSE).
