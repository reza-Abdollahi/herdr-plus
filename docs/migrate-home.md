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

Before changes, the tool backs up affected files and records undo actions under `<home>/.herdr-plus/backup/migrate-<time>/`. It does not back up or delete `node_modules`, `__pycache__`, or `.DS_Store` in old directories. Keep the backup until you no longer need to undo the migration. The tool prints the exact undo command:

```sh
node tools/migrate-home.mjs --home /path/to/herdr-home --undo /path/to/herdr-home/.herdr-plus/backup/migrate-<time>
```

Undo restores backed-up files and removes files created by that migration. It keeps the backup. Changes made to affected files after migration can be lost when you undo.

The tool does not overwrite an existing different new mod, data folder, shared key, or binding. It does not migrate unmapped mods or unknown shared keys. It leaves unknown layout nodes intact. Shared-key detection looks for literal keys and named constants in shared-state calls in new mod source files. It cannot recognize every dynamically computed key; check the plan for keys left unchanged. It does not convert the contents of data files or migrate external services.
