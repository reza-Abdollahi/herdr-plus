import test from "node:test";
import assert from "node:assert/strict";
import { VERSION, newer, available, checkUpdate } from "../mods/herdr-plus-scheduler/update.js";
import { updatePrompt } from "../mods/herdr-plus-scheduler/prompt.js";

const DAY = 86_400_000, HOUR = 3_600_000;

test("newer", () => {
  assert.ok(newer("v0.10.0", "0.9.2"));
  assert.ok(newer("1.0.0", "v0.9.9"));
  assert.ok(!newer("v0.2.0", "0.2.0"));
  assert.ok(!newer("0.1.9", "0.2.0"));
});

test("available: only a release newer than this copy", () => {
  assert.equal(available({ latest: "v99.0.0" }), "v99.0.0");
  assert.equal(available({ latest: `v${VERSION}` }), null);
  assert.equal(available({}), null);
  assert.equal(available(undefined), null);
});

// A fake shared state and GitHub: `answer` is what fetch resolves to, or throws when it is an Error.
function setup(state, answer, enabled = true) {
  const box = { state, asked: 0 };
  globalThis.fetch = async () => {
    box.asked++;
    if (answer instanceof Error) throw answer;
    return { ok: answer.status === 200, status: answer.status, json: async () => answer.body };
  };
  return [box, (key) => {
    if (key === "herdr-plus-scheduler.checkUpdates") return enabled;
    assert.equal(key, "herdr-plus-scheduler.update");
    return box.state;
  }, (key, v) => { assert.equal(key, "herdr-plus-scheduler.update"); box.state = v; }];
}

test("update checks are off by default and clear a previously cached release", async () => {
  const [box, get, set] = setup({ checked: 1, latest: "v99.0.0" }, { status: 200 }, false);
  await checkUpdate(get, set, 10 * DAY);
  assert.equal(box.asked, 0);
  assert.equal(available(box.state), null);
});

test("disabling an in-flight check does not retain its release", async () => {
  const state = { "herdr-plus-scheduler.checkUpdates": true, "herdr-plus-scheduler.update": { latest: "v1.0.0" } };
  let finish;
  globalThis.fetch = () => new Promise((resolve) => { finish = resolve; });
  const pending = checkUpdate((key) => state[key], (key, value) => { state[key] = value; }, 10 * DAY);
  state["herdr-plus-scheduler.checkUpdates"] = false;
  finish({ ok: true, json: async () => ({ tag_name: "v99.0.0" }) });
  await pending;
  assert.equal(state["herdr-plus-scheduler.update"], null);
});

test("checkUpdate", async () => {
  const now = 10 * DAY;
  let [box, get, set] = setup(undefined, { status: 200, body: { tag_name: "v9.0.0" } });
  await checkUpdate(get, set, now);
  assert.deepEqual(box.state, { checked: now, latest: "v9.0.0" });

  await checkUpdate(get, set, now + DAY - 1); // asked within a day
  assert.equal(box.asked, 1);

  [box, get, set] = setup({ checked: now - DAY, latest: "v1.0.0" }, { status: 200, body: { tag_name: "v1.0.0\nrm -rf ~" } });
  await checkUpdate(get, set, now);
  assert.deepEqual(box.state, { checked: now, latest: "v1.0.0" }); // a tag that isn't a version is not kept

  [box, get, set] = setup({ checked: 0 }, new Error("offline"));
  await checkUpdate(get, set, now);
  assert.deepEqual(box.state, { checked: now - DAY + HOUR }); // asked again in an hour

  [box, get, set] = setup({ checked: 0 }, { status: 403 });
  await checkUpdate(get, set, now);
  assert.deepEqual(box.state, { checked: now - DAY + HOUR });

  [box, get, set] = setup({ checked: now + DAY }, { status: 200, body: { tag_name: "v2.0.0" } });
  await checkUpdate(get, set, now); // a check stamped in the future
  assert.equal(box.state.latest, "v2.0.0");
});

test("updatePrompt keeps the person's schedules", () => {
  const p = updatePrompt("~/.config/herdr-app", "v9.0.0", "0.2.0", "Korean");
  assert.match(p, /from v0\.2\.0 to v9\.0\.0/);
  assert.match(p, /at tag v9\.0\.0/);
  assert.match(p, /Never delete, move or overwrite anything in ~\/\.config\/herdr-app\/mods\/herdr-plus-scheduler\/jobs\//);
  assert.match(p, /Talk to me in Korean/);
});

test("updatePrompt merges the release file by file, against the base it was built from", () => {
  const p = updatePrompt("~/.config/herdr-app", "v9.0.0", "0.2.0", "English");
  assert.doesNotMatch(p, /Copy those files over/);
  assert.match(p, /git merge-file -p M B T/);
  assert.match(p, /tag v0\.2\.0/);
  assert.match(p, /~\/\.config\/herdr-app\/customizations\/baselines\/herdr-scheduler/);
  assert.match(p, /stop and tell me/);
});
