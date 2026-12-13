# Notes for coding agents working in this repository

- Read `docs/contracts.md` and `ARCHITECTURE.md` first.
- Never write to the real Herdr home (`~/.config/herdr-app`). Run tests through `node tools/run-tests.mjs` (it sets a temporary `HOME`). Tools refuse the live home unless `--i-mean-live` is passed; do not pass it.
- A mod's code is in `herdr-plus-<x>/mods/herdr-plus-<x>/`; tests in `herdr-plus-<x>/tests/` run with `node --experimental-vm-modules --test`.
- Rename ids only through `tools/rename-map.json` and `tools/lib/rename.mjs`; layout node ids never change.
- After a change: `node tools/run-tests.mjs`, `node tools/verify.mjs`, `node tools/scrub.mjs --root .`, and `herdr-app check <mod folder>` with `HERDR_APP_HOME` set to a scratch folder.
- Derived mods: keep `UPSTREAM.md` and notices accurate; do not copy code from projects without a licence.
- No personal, employer or customer data anywhere (code, tests, docs, screenshots).
