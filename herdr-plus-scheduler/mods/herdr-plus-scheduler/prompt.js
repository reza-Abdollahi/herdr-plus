// Derived from kimsuhan/herdr-scheduler, MIT. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
// The prompts the panel hands an agent to write or change a script (a code schedule) with the person.
// They say how scripts work and where things are, and make the agent ask what to build or change: the
// panel can't know that. Pure: no herdr or gpui-kit import. `dir`: the mod's folder. `language`: what
// the agent talks in.
export const scriptPrompt = (dir, language) => `Help me add a script to herdr-scheduler, a Herdr app mod that runs things on a schedule.

First, ask me what the script should do. Do not guess and do not write anything yet. Ask one or two questions at a time until you know:
- what it should check or watch, and how often;
- what counts as a new item there (so the same thing is not handled twice);
- what should happen for each new item: start an agent with a prompt, continue an earlier agent's conversation, only notify me, or only record something;
- when an item is finished, if it starts agents that should be let go later.
Talk to me in ${language}.

Then read these two files, comments included:
1. ${dir}/examples/worktree-cleanup.js: the script format and every ctx function.
2. ${dir}/examples/daily-prompt.js: the schedule and where forms.

What a script is:
- One file, ${dir}/jobs/<name>.js. The file name is its name in the panel. Saving the file is all the setup: the panel reloads by itself.
- It default-exports { about, schedule, keepHistory, async poll(ctx), async handle(item, ctx), async ended(thread, ctx) }. ended and keepHistory ("30d", the default: days of history kept) are optional; about is one line saying what it does.
- At each scheduled time, poll returns items [{ key, ...data }], and handle runs once for each key never seen before. Put into the key whatever should make an item count as new again.
- It may use only ctx: exec, start, send, thread, notify, skip, state, spaces, panes, terminals, home. No imports, no setTimeout, no top-level await, nothing kept between rounds except through ctx.state.
- ctx.exec(cmd, args, { cwd, timeout }) stops a program after 30 seconds unless timeout (ms, at most 600000) gives it more: give a slow download or build enough.
- Values that are mine (repo paths, names, prompts) go in constants at the top of the file.
- A script must not delete, push, post, merge or pay on its own. If what I ask needs one of those, ask me first and say so in its about line.

When the file is written:
- Run "herdr-app check ${dir}" and "herdr-app status"; the errors list must be empty.
- Tell me the script's name, how often it runs, and exactly what its first round will do. Nothing runs before its next scheduled time; I can press the play button on its row in the panel to run a round now.
`;

// For an existing script, `name`: the agent reads it, asks what to change, and changes only that.
export const editPrompt = (dir, name, language) => `Help me change a script of herdr-scheduler, a Herdr app mod that runs things on a schedule.

The script is ${dir}/jobs/${name}.js. Read it first, comments included. Then tell me in two or three sentences what it does now, and ask me what I want changed. Do not guess and do not edit anything yet. Ask one or two questions at a time until the change is clear. Talk to me in ${language}.

If the format or a ctx function is unclear, read ${dir}/examples/worktree-cleanup.js (the script format and every ctx function, in its comments) and ${dir}/examples/daily-prompt.js (the schedule and where forms).

Rules for the change:
- Change only what I ask for. Keep the rest of the file, its comments and its style as they are.
- Keep the file's name: it is the script's name, it is in the labels of the terminals that hold its threads, and other mods may read its state under that name.
- A script default-exports { about, schedule, async poll(ctx), async handle(item, ctx), async ended(thread, ctx) } and may use only ctx: exec, start, send, thread, notify, skip, state, spaces, panes, terminals, home. No imports, no setTimeout, no top-level await, nothing kept between rounds except through ctx.state.
- Each key that poll returns is handled once, ever. If the change alters what the keys look like, every item still there counts as new and is handled again on the next round: tell me before you do that, and say what would be handled again.
- The panel may hold its own schedule and about line for this script, laid over the file's. If I only want the times or the description changed, tell me to use Edit in the panel instead, or Reset to the file there if the file's values should win.
- A script must not delete, push, post, merge or pay on its own. If what I ask needs one of those, ask me first and say so in its about line.

When the file is changed:
- Run "herdr-app check ${dir}" and "herdr-app status"; the errors list must be empty.
- Show me what changed, and tell me exactly what the next round will do differently. Saving the file reloads the panel by itself; I can press the play button on the script's row to run a round now.
`;

// For the update page: `home` is Herdr's home, `tag` a release checked to be a plain version (update.js),
// `installed` this copy's version. The agent merges the release into the mod file by file, against the base
// it was built from, so the person's edits stay.
export const updatePrompt = (home, tag, installed, language) => {
  const dir = `${home}/mods/herdr-plus-scheduler`, base = `${home}/data/herdr-plus-scheduler/upstream-base`;
  return `Update herdr-scheduler, the Herdr app mod in ${dir}, from v${installed} to ${tag}. Talk to me in ${language}.
Don't copy the whole release over the mod: I have edited it, and that would undo my edits. Merge file by file. The release uses the upstream names (herdr-scheduler, its data paths and shared keys); this copy was renamed to herdr-plus-scheduler (see UPSTREAM.md in ${dir}). Keep this copy's names in every merged file.

1. Read ${home}/AGENTS.md first.
2. Get the target: app/mods/herdr-scheduler/ of https://github.com/kimsuhan/herdr-scheduler at tag ${tag}. Get the base, the same folder at tag v${installed}: use ${base} if its update.js has VERSION = "${installed}", otherwise get it from the tag. If you can't get the base, stop and tell me. Read every target file before putting anything in, and tell me if the release does something the installed copy doesn't (runs other programs, reaches the network, reads or writes files outside its folder).
3. Back up ${dir} to ${home}/data/herdr-plus-scheduler/backups/before-${tag}/ before changing anything.
4. For each file in the target, compare the base (B), my file (M) and the target (T):
   - T is the same as B: the release didn't change it. Leave M as it is.
   - M is the same as B: I didn't change it. Copy T over M.
   - Both changed: run "git merge-file -p M B T > merged". If it exits with 0 (no conflicts), copy merged over M. If it reports conflicts, leave M as it is and show me the conflicting parts before going on.
   - T has a file that B doesn't: copy it in. If M already has a different file with that name, ask me.
   - M has a file that neither B nor T has (my own file): leave it.
   - B has a file that T dropped: leave it, and tell me.
   - B has a file that M doesn't: I deleted it. Leave it deleted, and tell me.
5. Never delete, move or overwrite anything in ${dir}/jobs/: those are my schedules and scripts.
6. Run "node --test" in ${dir}, then "herdr-app check ${dir}" and "herdr-app status". The tests must pass and the errors list must be empty. If not, restore ${dir} from the backup in step 3 and tell me.
7. Only when steps 4 to 6 are clean, replace ${base} with the target's files, so the next update merges against ${tag}.
8. Tell me in a few lines what changed since v${installed}, from the notes of each release after it, and list any conflicts or dropped files I need to decide on: https://github.com/kimsuhan/herdr-scheduler/releases
`;
};
