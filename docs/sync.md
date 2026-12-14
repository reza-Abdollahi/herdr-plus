# Keep the repo and home in sync

The repo is the source of truth. The home is an installed copy. Home edits do not update the repo or the install record. They can be lost when you install again.

Use this loop:

1. Edit the mod in the repo.
2. Run `node tools/run-tests.mjs <mod-folder>`.
3. Run `node tools/verify.mjs`.
4. Install: `node tools/install.mjs --home <home> --only <id> --force`. For the live home, add `--i-mean-live`. The installer backs up the old folder.
5. Run `node tools/home-status.mjs --home <home>`. Check that the files say `in-sync`.
6. Commit and push the reviewed changes.

Status compares each file with the last install record. It can read a live home without `--i-mean-live`. It does not check the generated layout, keys, or settings. `--only <id>` selects mods, and `--json` produces machine-readable output. A clean status exits 0; any difference exits 1. Installed mods absent from the chosen repo are reported as `not in this repo` and do not count as differences. Use `--repo <companion repo>` to compare them; they cannot be pulled into a repo that does not contain them.

- `repo-changed` or `repo-only`: test and install the repo copy.
- `home-changed` or `home-only`: the home has a hot-fix or a new file.
- `both-changed`: both copies changed since installation. Resolve by hand.

To bring a hot-fix into the repo, run `node tools/home-status.mjs --home <home> --pull <id>` for a dry run. Review the plan, then add `--apply`. The pull writes only to the repo and never updates the install record. It refuses a dirty mod folder unless you use `--force`. It always refuses conflicts. It does not copy `_kit/`: regenerate it with `node tools/sync-kit.mjs`. If a home file was deleted, resolve that deletion by hand. A pull exits 1 when the initial comparison found differences, even if it copied the files. Review the git status, run the tests and verify, then install again.
