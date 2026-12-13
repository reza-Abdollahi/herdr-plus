# Roadmap

Release 1 is the core set. Not included yet, and why:

| Item | Why it is not in release 1 |
|---|---|
| Git review panel (`gitview` family) with a patched diff pane | derived from a third-party project; upstream commit not recorded; ships a platform binary. Planned as a patch overlay applied to the upstream at a pinned commit |
| `worktree-hook` | origin of the code is not verified |
| `pin-pane-placeholder` | small; needs its own docs and tests |
| Screenshots and gallery listing | need a demo workspace and a public repository ([docs/previews.md](docs/previews.md)) |
| Settings dialog for all mods | each mod keeps its own settings for now |

Known follow-ups: disable the upstream update check in `herdr-plus-scheduler`; replace the remaining shared-state coupling to `herdr-plus-files.viewers` with a small documented API; extract more of the duplicated chrome code into `shared/kit`.
