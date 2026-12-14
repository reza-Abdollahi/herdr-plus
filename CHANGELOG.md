# Changelog

## 0.1.0 (unreleased)

First public extraction of the author's Herdr setup:

- 20 mods and the `herdr-plus` layout, renamed to one convention (`herdr-plus-<feature>`).
- Manifest-driven, extensible tab-bar toolbar (`plus.toolbar`), replacing a hardcoded button list.
- Layout stored as an overlay on Herdr's shipped `main` layout (0.1.21), with a golden fixture.
- Installer and uninstaller with a live-home guard and write audit; verify, scrub, sync-kit and rebase tooling.
- Per-folder licences, notices and upstream records.
- One design language: shared tokens (`shared/kit/ui-tokens.js`) for radii and borders, adopted by all mods and enforced by the `design` check.
- `tools/home-status.mjs` (installed home vs repo, pull hot-fixes) and `tools/migrate-home.mjs` (old-name homes, with backup and undo).
- Previews and banners for every folder (Activity, Tasks and Diagrams use their banner as the preview).
