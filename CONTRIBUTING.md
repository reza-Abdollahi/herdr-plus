# Contributing

Bug reports, fixes and new mods that follow the framework are welcome.

## Set up

```sh
git clone https://github.com/reza-abdollahi/herdr-plus && cd herdr-plus
node tools/run-tests.mjs        # everything, with a throwaway HOME
node tools/verify.mjs           # structure, naming, licences, manifests
node tools/scrub.mjs --root .   # secrets and personal paths
```

Node 20+ and Python 3 for some mods; no packages to install except the diagram helper (`npm ci` in `herdr-plus-diagrams/mods/herdr-plus-diagrams/helper/`) for its rendering tests.

## Rules

- Naming `herdr-plus-<feature>`; folder shape and manifest as in [docs/contracts.md](docs/contracts.md). Start a mod with `node tools/new-mod.mjs <name>`.
- Tests first for behaviour changes; `node --test`, no dependencies.
- Derived code: keep upstream notices; list your changes in `UPSTREAM.md`; never add code from a project without a licence.
- No personal or employer data in code, tests, fixtures or screenshots. Use fictional names and `/Users/test` paths.
- Tools write only through `tools/lib/guard.mjs`; tests never touch the real Herdr home.
- Commits: small, imperative subject. Use a noreply email if you do not want your address in history.

## Pull requests

Describe the behaviour, link the mod folder, say what you ran (`run-tests`, `verify`, `scrub`, `herdr-app check`). CI runs the same.
