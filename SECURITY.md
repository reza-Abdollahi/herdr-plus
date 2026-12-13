# Security

## Reporting

Open a private security advisory on the repository (Security tab). Please do not file public issues for vulnerabilities.

## What the mods can do

Mods run inside the Herdr desktop app with the permissions of your user. Herdr Plus mods may: read local agent session stores, run local programs (`python3`, `node`, `git`, agent CLIs) and, for a few, call network services. Each mod's README has a "What it runs and reads" section; read it before installing.

Notable:

- `herdr-plus-usage` reads the local credentials of the agent CLIs it reports on (for example a Keychain item or a local token file) to ask the providers for your usage. It is opt-in: provider polling stays off until you enable it in its settings.
- `herdr-plus-diagrams` and the other diagram mods can start background model sessions through your installed agent CLI to explain content; content may be sent to your model provider under that CLI's settings.
- `herdr-plus-scheduler` runs prompts you schedule through your agent CLI.

## Supply chain

- No mod bundles a binary. Python and JavaScript are readable source; bundled third-party files (a Mermaid build, a json5 wheel) are listed in each `NOTICE` and whitelisted by hash in `scrub-allow.json`.
- The diagram helper installs its npm dependencies from a committed lockfile on your machine.
- The installer only copies a mod's `mods/<id>/` folder and merges key and setting defaults; it never executes mod code.
