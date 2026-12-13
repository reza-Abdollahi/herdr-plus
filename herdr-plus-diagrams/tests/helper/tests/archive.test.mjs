import { test } from "node:test";
import assert from "node:assert/strict";
import { importMod } from "../../_home.mjs";
const { archiveSession, deleteArchives, generationCost, listArchives } = await importMod("herdr-plus-diagrams", "helper/archive.mjs");

const row = (suffix, values = {}) => ({
  id: `ses_${suffix}`, title: "agent-diagrams", agent: "agent-diagrams", cost: 0.012345,
  time: { archived: 3, created: 1, busy: 1, idle: 2 }, ...values,
});

test("archiveSession patches the session as archived and rejects invalid IDs", async () => {
  const calls = [];
  await archiveSession("ses_background", async (...args) => { calls.push(args); });
  assert.deepEqual(calls, [["patch", "/api/session/ses_background", { archived: true }]]);
  await assert.rejects(() => archiveSession("", async () => {}), /valid OpenCode session ID/);
});

test("archive count reads every page and matches only original archived generator sessions", async () => {
  const paths = [];
  const rows = await listArchives(async (method, route) => {
    assert.equal(method, "get");
    paths.push(route);
    return paths.length === 1 ? { data: [row("1"), row("unarchived", { time: { created: 1 } }),
      row("wrongTitle", { title: "agent-diagrams notes" }), row("wrongAgent", { agent: "build" })], cursor: { next: "next+encoded" } }
      : { data: [row("1"), row("2", { cost: 0 }), row("child", { parentID: "ses_1" }), row("fork", { fork: {} })] };
  });
  assert.equal(paths[1], "/api/session?cursor=next%2Bencoded");
  assert.deepEqual(rows.map(({ id, cost }) => [id, cost]), [["ses_1", 0.012345], ["ses_2", 0]]);
});

test("archive deletion rechecks the confirmation and skips running, open, and changed sessions", async () => {
  const deleted = [];
  const all = [row("target"), row("changed"), row("open"), row("running", { time: { archived: 4, busy: 3, idle: 2 } }),
    row("new"), row("other", { agent: "build" }), row("fails")];
  const result = await deleteArchives(["ses_target", "ses_changed", "ses_open", "ses_running", "ses_other", "ses_fails"], ["ses_open"], async (method, route) => {
    if (method === "delete") {
      if (route.endsWith("ses_fails")) throw new Error("Unavailable");
      deleted.push(route);
      return null;
    }
    if (route.includes("?")) return { data: all };
    if (route.endsWith("ses_changed")) return { data: row("changed", { time: { created: 1 } }) };
    return { data: all.find((item) => route.endsWith(item.id)) };
  });
  assert.deepEqual(deleted, ["/api/session/ses_target"]);
  assert.equal(result.deleted, 1);
  assert.equal(result.skipped, 4);
  assert.equal(result.failed, 1);
  assert.ok(result.sessions.some((item) => item.id === "ses_new"));
});

test("the costs come from the exact generator session; zero and unknown stay distinct", async () => {
  assert.equal(await generationCost("ses_a", async () => ({ data: row("a", { cost: 0 }) })), 0);
  assert.equal(await generationCost("ses_a", async () => ({ data: row("a", { cost: undefined }) })), null);
  assert.equal(await generationCost("ses_a", async () => ({ data: row("b") })), null);
});
