# Migrate an old Herdr home

Use this tool when a Herdr home uses the old personal mod names and you want to install Herdr Plus without replacing your layouts. Close Herdr first. Review the dry-run plan before applying it.

```sh
node tools/migrate-home.mjs --home /path/to/herdr-home
node tools/migrate-home.mjs --home /path/to/herdr-home --apply
```

- `--repo <dir>` selects the public Herdr Plus repository. It defaults to this repository.
- `--private-repo <dir>` also installs every mod folder of a companion repo. Its old ids migrate when the companion repo has `tools/rename-map.private.json` with `{ "mods": { "<old id>": "<new id>" } }`.
- `--apply` performs the plan. Without it, the tool writes nothing.
- `--remove-old` requires `--apply`. It removes old mods and migrated shared keys after installation. It removes old data only if the new copy matches. Conflicting shared keys and data stay in place.
- `--i-mean-live` permits a guarded Herdr home, including a scratch copy that looks like a real home. Use it only when you intend to change that home.

Before changes, the tool backs up affected files and records undo actions under `<home>/.herdr-plus/backup/migrate-<time>/`. It does not back up `node_modules`, `__pycache__`, or `.DS_Store`. The install step of a migration runs `npm ci` for mods that ship a `package-lock.json`, so a migrated Diagrams mod gets its packages again; a failed `npm ci` prints a warning and the migration continues. With `--remove-old`, it deletes an old mod directory whose only remaining entries are `__pycache__`, `.DS_Store`, `gpui-kit.d.ts`, `jsconfig.json`, or `.pytest_cache`. Deleted `__pycache__` and `.DS_Store` entries cannot be restored by undo. It keeps an old mod directory when other excluded entries remain. Keep the backup until you no longer need to undo the migration. The tool prints the exact undo command:

```sh
node tools/migrate-home.mjs --home /path/to/herdr-home --undo /path/to/herdr-home/.herdr-plus/backup/migrate-<time>
```

Undo restores backed-up files and removes files created by that migration. It keeps the backup. Changes made to affected files after migration can be lost when you undo.

If an open tab still refers to a removed old mod, Herdr may report that the mod directory does not exist. The final summary prints a recovery command for each removed mod. Run the printed `cp -R <backup>/mods/<old> <home>/mods/<old>`, close the old tabs, then delete the restored old mod folder. Close Herdr before migration to avoid this problem.

The tool copies explicitly mapped shared keys and all keys under an old mod-id prefix, including dynamically named keys. It keeps the old keys unless you pass `--remove-old`. It reports conflicts and does not overwrite an existing different new mod, data folder, shared key, or binding. Keys without a mapped name or old mod-id prefix stay unchanged.

The tool also copies entries directly under `data/` named with an old mod id followed by `-` or `.`. It matches the longest old id first and skips names ending in `.lock` or containing `.tmp.`. It removes an old data entry only when `--remove-old` is set and its new copy matches.

For JSON files directly under `data/` with `workspace` in the name, the tool also rewrites old `mod` values inside the snapshot. Invalid workspace JSON stops the migration before changes. It renames `mod:<old id>` key sections and merges them into new sections without replacing bindings. Conflicting old bindings stay in the old section and are reported for manual review.

For layouts using `herdr-plus-tabs`, the tool copies missing `props.plus` wiring from matching block ids in the repo layout. It keeps existing block mods and other props. On the tabs block, it adds installed repo-wired include ids without removing existing ones. Existing `props.plus` values are not replaced. The plan lists these changes; the layout backup supports undo.

The tool leaves unknown layout nodes intact. It warns when a personal mod with an existing panel binding lacks `plus.toolbar` and a layout toolbar override; its tab-bar button may no longer appear. Add a toolbar entry as described in [extend.md](extend.md). The tool does not edit that mod. It does not migrate unmapped mods, convert the contents of data files, or migrate external services.
