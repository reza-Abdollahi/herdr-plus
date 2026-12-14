# Usage Status

![Usage Status](assets/banner.png)

Agent counts and usage limits in the status bar, with a popover for reset times, spend and cache freshness across Claude, Copilot, Codex, OpenCode Go, OpenRouter and Antigravity. Off until you switch it on.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Usage Status](screenshots/in-app.png)

## What it does

- Shows the active space or machine, Git branch, agent count, and how many agents need input.
- Opens usage details for Claude, Antigravity, Codex, Copilot, OpenCode Go, and OpenRouter when data is available.
- Shows a gauge, reset times, spend/credit data where provided, stale status, and a manual refresh control.
- Usage tracking is **off until you opt in**: while off, nothing is polled, no credentials are read and no network request is made; the status bar shows "Usage: off" with a control to enable it.
- If the optional mod-manager is installed, shows its update count and checks the public mod index daily.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-usage
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-usage`.

Dependencies listed in `plus.requires`: none.

For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Use it in the layout's status bar. Click the gauge for provider details; use Refresh usage to query again. The Mods button appears only when the optional `mod-manager` is installed. Click the palette hint to open Search or run.

## Without the Herdr Plus layout

Replace the matching Herdr mod in a layout block with `"content": {"mod": "herdr-plus-usage"}`.

## Settings

One setting: the shared key `herdr-plus-usage.enabled` (default off), switched from the status bar control. Poll and stale-data intervals are set in the source.

## What it runs and reads

- Makes provider usage requests: Anthropic's usage endpoint, ChatGPT's usage endpoint, OpenRouter's key and credits endpoints. The Copilot SDK/CLI and `agy -p /usage` retrieve account quota; OpenCode Go is queried through the local `opencode` API.
- Runs `python3`, `node`, `security` (macOS Keychain lookup), `which`, and the Copilot CLI as applicable. It reads Claude Code's Keychain OAuth item, Codex's `$CODEX_HOME/auth.json` or `~/.codex/auth.json`, OpenCode's credential database or legacy `auth.json` and `OPENROUTER_API_KEY`, and provider CLI sign-in state.
- Writes usage summaries to cache files beside the helper scripts. With `mod-manager` installed, reads its installed mod/source state and writes update-index/cache files under the app home; requests `assets.herdr.dev` and GitHub's public contents API.
- The usage tokens are sent to their corresponding provider endpoints as authorization headers. The helpers do not print token values. No usage-limit requests are AI prompts.

> Note: This mod reads account credentials to fetch usage data. Install only if you trust the mod and its helper scripts. Provider endpoints receive the account/key associated with that credential.

## Extend

Code: `mods/herdr-plus-usage/`. Tests: `node tools/run-tests.mjs herdr-plus-usage`. See [the contracts](../docs/contracts.md).

## Credits and licence

Based on werlang/herdr-usage-status and Herdr's workspace-status 0.1.12 (MIT). See [UPSTREAM.md](UPSTREAM.md) and LICENSE.
