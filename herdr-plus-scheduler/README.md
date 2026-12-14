# Scheduler

![Scheduler](assets/banner.png)

Timed prompts for your agents and small JavaScript jobs that poll for new items, in one panel. Inspect, pause or run any of them now, and see the next runs on a timeline.

Part of [herdr++](../README.md).

## Screenshots

![Screenshot of Scheduler](screenshots/in-app.png)

## What it does

- Lists schedules and scripts with their next run, recent run history, pause state, and a timeline.
- Creates, edits, pauses, resumes, runs, and deletes prompt schedules; scripts can be added from examples or a prompt for an agent.
- Runs prompts in the background, a selected space, or a Git worktree. Shows run output and keeps dated history.
- Supports `every`, daily, weekdays, and selected-day schedules, optional catch-up windows, and history retention.
- Includes an updater check that makes a public GitHub releases API request; **to be disabled in this fork**.

## Install

To install one mod, give your agent this line:

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/reza-abdollahi/herdr-plus/tree/main/herdr-plus-scheduler
```

Or, from a clone, run `node tools/install.mjs --home ~/.config/herdr-app --i-mean-live --only herdr-plus-scheduler`.

Dependencies listed in `plus.requires`: none. The toolbar manifest registers Scheduler with mnemonic `u`; see the [toolbar mod](../herdr-plus-tabs/README.md). For the complete layout, see [Herdr Plus](../herdr-plus/README.md).

## Use

Open Scheduler from the toolbar. Use Add schedule to choose the time, agent, prompt, and location. A row's play control runs it now; hover for Pause, or open a row for history and details. In Settings, choose English or Korean. Add script opens a guide; scripts in the jobs folder load when saved.

## Without the Herdr Plus layout

Open **Scheduler** in the command palette or run `mod.open:herdr-plus-scheduler` (`herdr-app do mod.open --name herdr-plus-scheduler`).

## Settings

No `mod.json` settings. The panel's Language selection is kept in shared state as `herdr-plus-scheduler.lang` (English or Korean). Each schedule can set its run time, destination, catch-up window, and history retention.

## What it runs and reads

- Once per day, the updater performs one unauthenticated GET to `https://api.github.com/repos/kimsuhan/herdr-scheduler/releases/latest`; on failure it retries after an hour. It sends no schedule or user details. **This request is to be disabled in this fork.**
- Runs `git` for worktree operations and `hc` to start, wait for, message, label, read, and clean up scheduled agent terminals. It launches the agent command saved in each schedule. A configured commit-based worktree can run `git fetch`.
- Loads and executes JavaScript in `mods/herdr-plus-scheduler/jobs/`. Reads/writes schedule files there and dated history under `~/.config/herdr-app/data/herdr-plus-scheduler/history/`; it also reads configured repositories and Herdr state. Worktree jobs use the configured worktree directory. One bundled project-specific job reads and updates an external checklist and invokes OpenCode; its user-specific path and permission details are omitted.
- No credentials are read directly by the scheduler engine. Git and agent commands may use credentials already configured for those programs.

> Note: Job scripts are executable code and can run programs, access files, or use the network. Review every job before leaving schedules enabled.

## Extend

Code: `mods/herdr-plus-scheduler/`. Tests: `node tools/run-tests.mjs herdr-plus-scheduler`. See [the contracts](../docs/contracts.md).

## Credits and licence

Based on kimsuhan/herdr-scheduler v0.3.2 (MIT; upstream commit not recorded). See [UPSTREAM.md](UPSTREAM.md) and LICENSE.
