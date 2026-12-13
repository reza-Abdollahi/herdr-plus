import assert from "node:assert/strict";
import { test } from "node:test";
import { createNavigationHistory, locationKey, normalizeLocation, sameLocation } from "../mods/herdr-plus-tabs/navigation.js";

const a = { space: "space-a", tab: "tab-a", pane: "pane-a", terminal: "term-a", shown: null };
const b = { space: "space-b", tab: "tab-b", pane: "pane-b", terminal: "term-b", shown: null };
const c = { space: "space-b", tab: "tab-b", pane: "pane-c", terminal: "term-c", shown: null };

test("locations require a space and tab and normalize optional targets", () => {
  assert.equal(locationKey(null), null);
  assert.equal(locationKey({ space: "space-a" }), null);
  assert.deepEqual(normalizeLocation({ space: "space-a", tab: "tab-a" }), {
    space: "space-a", tab: "tab-a", pane: null, terminal: null, shown: null,
  });
  assert.equal(sameLocation(a, { ...a }), true);
  assert.equal(sameLocation(a, { ...a, shown: "term-shown" }), false);
});

test("records only distinct locations and traverses Back and Forward", () => {
  const history = createNavigationHistory();
  history.observe(a);
  history.observe({ ...a });
  history.observe(b);

  assert.deepEqual(history.snapshot().back, [a]);
  assert.deepEqual(history.move("back", b, () => true), a);
  assert.deepEqual(history.snapshot().forward, [b]);

  // The destination is confirmed after the app applies the space/tab/pane commands.
  assert.equal(history.observe({ ...a, pane: null, terminal: null }), false);
  assert.deepEqual(history.snapshot().pending, a);
  history.observe(a);
  assert.equal(history.snapshot().pending, null);

  assert.deepEqual(history.move("forward", a, () => true), b);
  history.observe(b);
  assert.deepEqual(history.snapshot().current, b);
});

test("a new location after Back discards the old Forward branch", () => {
  const history = createNavigationHistory();
  history.observe(a);
  history.observe(b);
  history.move("back", b, () => true);
  history.observe(a);
  history.observe(c);

  assert.deepEqual(history.snapshot().back, [a]);
  assert.deepEqual(history.snapshot().forward, []);
});

test("Back and Forward skip destinations that are no longer available", () => {
  const history = createNavigationHistory();
  const deleted = { space: "gone", tab: "gone-tab", pane: "gone-pane" };
  history.observe(deleted);
  history.observe(a);
  assert.equal(history.canMove("back", location => location.space !== "gone"), false);
  assert.equal(history.move("back", a, location => location.space !== "gone"), null);

  history.observe(b);
  history.move("back", b, () => true);
  history.observe(a);
  assert.equal(history.canMove("forward", location => location.space !== "space-b"), false);
});

test("invalid directions and repeated moves during a pending restore do nothing", () => {
  const history = createNavigationHistory();
  history.observe(a);
  history.observe(b);
  assert.equal(history.move("sideways", b, () => true), null);
  assert.deepEqual(history.move("back", b, () => true), a);
  assert.equal(history.move("forward", a, () => true), null);
});
