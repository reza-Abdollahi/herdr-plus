# herdr++ Usage Status

![Usage Status](preview.png)

Agent counts and usage limits in the status bar, with a popover for reset times, spend and cache freshness across Claude, Copilot, Codex, OpenCode Go, OpenRouter and Antigravity. Off until you switch it on.

## What you see

- Active machine/space, branch when available, agent count, and blocked-agent count.
- A usage gauge whose tooltip summarizes the fullest available provider; clicking it opens provider details.
- A zoom percentage and Search or run hint. An optional Mods button appears when mod-manager is installed.

## How it behaves

Standalone: replace Herdr's matching layout block with `"content": {"mod": "herdr-plus-usage"}`.

- Queries providers on different polling intervals and provides a manual refresh control.
- Shows cached values as stale when a provider request fails; caches are kept beside the helper scripts.
- For an installed mod-manager, checks the public mod index daily and compares installed mod folder revisions through GitHub.
- It reads quota and spend only; it does not send an AI prompt.

## Built from

- `mods/herdr-plus-usage/main.js`, provider helpers, SVGs, and `mod.json`.
- Uses `python3`, `node`, `security`, `which`, provider CLIs/SDKs, OpenCode's local API, and HTTP requests to provider usage endpoints. It reads provider login credentials and writes helper cache files.
- Install by copying `mods/herdr-plus-usage/` into `~/.config/herdr-app/mods/`. Merge keys without replacing existing keys; never overwrite existing files.
- No folder-local tests are present. Conventions: [contracts](../docs/contracts.md).

## Watch out

- The Claude helper reads a Keychain OAuth item; Codex reads its CLI auth file; OpenRouter reads a key from environment or OpenCode credential storage. The associated tokens are sent to their respective usage APIs.
- Copilot/Antigravity data depends on their installed CLI/SDK and authentication. Missing or expired credentials can hide a provider or leave cached data marked stale.
- With mod-manager installed, the helper reads its app-home source metadata and contacts `assets.herdr.dev` and GitHub for public mod metadata.

## Done when

- `herdr-app check` for this mod passes.
- Available provider quotas appear with reset/status details; failed requests retain prior values with a stale or error indication.
- The gauge opens and closes its details popover, and Refresh usage re-queries providers.
