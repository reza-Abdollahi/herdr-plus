# Upgrading Herdr without losing Herdr Plus

Goal: a new Herdr release keeps all of its new built-in features, and Herdr Plus is re-applied on top.

## What can break and why

| Part | Depends on the shipped Herdr | How it is protected |
|---|---|---|
| The layout | Herdr's `main` layout (node ids and structure) | stored as `overlay.json`, applied to the installed `main.json`; fails loudly if a node id it touches is gone |
| Clones: `-pane`, `-spaces`, `-agents`, `-tabs`, `-chrome` | the shipped mods they were cloned from | pinned baselines in `baselines/` plus a three-way merge tool |
| Original mods | only Herdr's mod API (`herdr.d.ts`) | `herdr-app check` and the test suites |

## After a Herdr release

1. Update Herdr and read its release notes.
2. Get Herdr Plus: `git pull` in your clone.
3. Install into a scratch home first:
   ```sh
   H=$(mktemp -d); cp -R ~/.config/herdr-app/. "$H"
   node tools/install.mjs --home "$H" --layout --force --i-mean-live
   ```
   The scratch copy contains a Herdr home, so the guard requires `--i-mean-live` even for this copy; `--force` backs up an existing Herdr Plus installation. A missing node id deliberately stops installation: go to *Rebase the layout*. For an explicit fallback only, add `--allow-snapshot` to install the committed 0.1.21 layout instead; it may omit changes from the new Herdr release.
4. Check every mod: `for m in "$H"/mods/herdr-plus-*; do HERDR_APP_HOME="$H" herdr-app check "$m"; done`.
5. If it all passes, install for real (`--i-mean-live`) and switch layouts.

## Rebase a clone

The shipped mod changed; ours must carry our edits forward:

```sh
node tools/rebase-shipped.mjs --mod herdr-plus-pane \
  --old baselines/herdr-0.1.21/mods/pane \
  --new <new Herdr's shipped mods/pane> --write
```

The merged files land under `.local/rebase/<id>/` (never over your files). Resolve any `CONFLICT` markers, copy the result into `<id>/mods/<id>/`, run `node tools/run-tests.mjs <id>`, then add the new shipped folder as `baselines/herdr-<new version>/mods/<name>` so the next upgrade starts from it, and update `provenance.json` (`ref`) and `COMPAT.md`.

## Rebase the layout

```sh
node tools/rebase-shipped.mjs --layout \
  --old herdr-plus/baseline/main-0.1.21.json --new <new Herdr's layouts/main.json>
```

It lists overlay entries whose node no longer exists and nodes that are new upstream. Adjust the layout (`herdr-plus/layouts/herdr-plus.json`), then regenerate the overlay against the new baseline:

```sh
node tools/layout-diff.mjs --from <new main.json> --to herdr-plus/layouts/herdr-plus.json --out herdr-plus/overlay.json
```

Copy the new `main.json` to `herdr-plus/baseline/main-<version>.json` and refresh the golden fixture.

## Private extensions

A private repository can add mods and layout blocks without changing this one: its own folders follow the same contract and its layout changes are an overlay applied after ours. Pin the Herdr Plus tools it depends on by commit.

## Moving to another machine

`git clone`, then `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --layout`. Your user data (sessions caches, saved panel choices, kanban cards) lives in Herdr's home and is not part of this repository.
