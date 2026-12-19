import assert from "node:assert/strict";
import { test } from "node:test";
import { chatReadState } from "../mods/herdr-plus-kanban/read-state.js";

const live = (turn, seen) => ({ state: "live", turn, labels: seen === undefined ? {} : { "herdr.seen": String(seen) } });

test("a chat is unread while its turn is past herdr.seen", () => {
  assert.deepEqual(chatReadState(live(3, 2)), { turn: 3, unread: true });
  assert.deepEqual(chatReadState(live(3, 3)), { turn: 3, unread: false });
  assert.equal(chatReadState(live(2)).unread, true);
});

test("no read state without a live terminal or a completed turn", () => {
  assert.equal(chatReadState(null), null);
  assert.equal(chatReadState({ state: "finished", turn: 2, labels: {} }), null);
});

test("a restored chat with no completed turn can still be unread", () => {
  assert.deepEqual(chatReadState(live(0)), { turn: 0, unread: false });
  assert.deepEqual(chatReadState(live(0, -1)), { turn: 0, unread: true });
});
