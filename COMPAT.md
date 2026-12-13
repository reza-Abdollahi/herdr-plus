# Compatibility

| Herdr Plus | Herdr app | herdr-core | Status |
|---|---|---|---|
| 0.1.x | 0.1.21 | 0.1.23 | developed and tested here |

- The baselines in `baselines/` and `herdr-plus/baseline/` are Herdr 0.1.21.
- The installer warns when the installed Herdr is a different version; it never refuses.
- macOS is the tested platform. Mods that run programs (python3, node, git, agent CLIs) assume a POSIX shell; Windows is not tested.
- Test runner: Node 20+; the test suites that load a mod's `main.js` need `node --experimental-vm-modules` (the repo runner passes it).
