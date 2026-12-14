# herdr++ Scheduler

![Scheduler](preview.png)

Timed prompts for your agents and small JavaScript jobs that poll for new items, in one panel. Inspect, pause or run any of them now, and see the next runs on a timeline.

## What you see

- A Scheduler toolbar panel with a timeline, schedule rows, script rows, and a footer for Settings, Add schedule, and Add script.
- Each row shows the next run or current state, recent outcomes, and a play control; opening it shows details and history.
- Forms select a schedule, local time, agent command, prompt, destination, and history period.

## How it behaves

Standalone: palette **Scheduler**, `mod.open:herdr-plus-scheduler`, or `herdr-app do mod.open --name herdr-plus-scheduler`.

- The panel checks schedules every five seconds, waits 30 seconds after load before running, and supports interval, daily, weekday, or selected-day schedules.
- Scheduled prompts can run in the background, a selected space, or a Git worktree. Scripts poll and handle new keyed items and may keep threads.
- A background run waits for the agent to accept input, sends its prompt, records status, and retains history. Jobs run as executable code.
- The update badge comes from a daily unauthenticated GitHub releases API request; it is **to be disabled in this fork**.

## Built from

- `mods/herdr-plus-scheduler/main.js`, `engine.js`, `schedule.js`, `prompt.js`, `i18n.js`, `update.js`, `jobs/`, examples, icons, and `mod.json`.
- Uses `hc`, `git`, `fs/promises`, Herdr shared state, and the selected agent executable. Reads and writes jobs plus history beneath the Herdr app home. Commit-based worktree schedules fetch from their configured repository.
- Install by copying `mods/herdr-plus-scheduler/` into `~/.config/herdr-app/mods/`. Merge keys without replacing existing keys; never overwrite existing files.
- Tests: `node tools/run-tests.mjs herdr-plus-scheduler`. Conventions: [contracts](../docs/contracts.md).

## Watch out

- Review each `jobs/*.js` file: scripts execute automatically when due and can use programs, files, terminals, and network through their code.
- Deleting a schedule deletes its schedule file and that schedule's history. A prompt run can start or terminate terminals according to its run lifecycle.
- A commit-based worktree run calls Git fetch; access depends on Git's configured credentials.
- The updater's GitHub GET is present in `update.js`; it is **to be disabled in this fork**. Do not describe the fork as network-free.

## Done when

- `herdr-app check` for this mod passes and its tests pass.
- A schedule can be saved, paused, and run manually; its result appears in history.
- A script job loads and records one poll round, and the timeline reflects the next scheduled time.
