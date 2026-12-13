# Install

Herdr Plus needs the Herdr desktop app (tested: app 0.1.21, core 0.1.23) and Node 20+ if you use the installer from a clone. Mods themselves run in Herdr's own runtime.

## With your agent (recommended)

```text
Read ~/.config/herdr-app/AGENTS.md, then add this layout: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus
```

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-sessions
```

The agent follows the folder's `RECIPE.md`. Installing one mod never installs the others except the mods it declares in `plus.requires`.

## With the installer

```sh
git clone https://github.com/reza-abdollahi/herdr-plus && cd herdr-plus
node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --layout --dry-run   # read the plan
node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --layout
node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-kanban
```

`--home` is required: the tools never guess a Herdr home. Writing into your real home (`~/.config/herdr-app`) additionally needs `--i-mean-live`, so a script or test can never change your real setup by accident. Use `--dry-run` first; it prints the plan and writes nothing.

What `--layout` does:

1. installs every mod folder to `<home>/mods/<id>/`;
2. builds `<home>/layouts/herdr-plus.json` from your installed `main.json` plus `herdr-plus/overlay.json`; if the overlay fails, installation stops with the missing node ids unless `--allow-snapshot` explicitly selects the committed 0.1.21 layout;
3. merges `herdr-plus/keys.json` and each mod's `plus.keys` into `<home>/keys.json` without replacing any key you already bound (conflicts are listed);
4. adds the layout's option defaults to `<home>/settings.json` only where you have no value;
5. records what it wrote in `<home>/.herdr-plus/installed.json`.

Then switch: `herdr-app do layout.switch '{"name":"herdr-plus"}'` (or `ctrl-shift-l`). Your own layout stays as it was.

## Check it

```sh
for m in ~/.config/herdr-app/mods/herdr-plus-*; do herdr-app check "$m"; done
herdr-app status        # "errors": []
```

## Remove

```sh
node tools/uninstall.mjs --home ~/.config/herdr-app --i-mean-live --layout     # or --only <id>
```

`--layout` removes the layout and mods recorded as installed through the layout. Mods installed separately with `--only` remain. Without `--layout` or `--only`, all recorded items are selected. Only recorded, unmodified files are removed; modified files are kept and reported. `--force` also removes modified recorded files, but not unrecorded files or folders declared in `plus.userData`. Unchanged installer-owned key bindings and settings are removed; user changes remain.

Add `--restore-backup` to restore the newest available installer backup for each fully removed item. Existing destination files are never overwritten, and declared user-data folders remain untouched; skipped backup files remain in the backup. A force reinstall saves the previous folder under `.herdr-plus/backup/` and copies user-data folders into the new installation without removing them from the backup.

## Requirements by mod

| Mod | Needs |
|---|---|
| diagrams, file-diagrams, change-diagrams | `npm ci` in `mods/herdr-plus-diagrams/helper/` and a Chromium for rendering |
| sessions, edits, commands, activity, prompts, tasks | `python3`; the agent CLIs whose sessions you want to read |
| usage | opt in; reads the agent CLIs' local credentials (see its README) |
| scheduler | an agent CLI to run the jobs |

Each mod's README states exactly what it runs and reads.
