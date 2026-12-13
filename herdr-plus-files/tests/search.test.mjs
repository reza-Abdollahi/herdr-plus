import assert from "node:assert/strict";
import { findFileMatches, moveFileMatch, samplePreviewScroll } from "../mods/herdr-plus-files/files/model.js";

assert.deepEqual(findFileMatches("", ""), []);
assert.deepEqual(findFileMatches("One one\n\tONE!", "one"), [
  { start: 0, end: 3, line: 0, column: 0, displayColumn: 0, displayLength: 3 },
  { start: 4, end: 7, line: 0, column: 4, displayColumn: 4, displayLength: 3 },
  { start: 9, end: 12, line: 1, column: 1, displayColumn: 4, displayLength: 3 },
]);
assert.equal(findFileMatches("x a.b aXb", "a.b").length, 1);
assert.equal(findFileMatches("😀Hello\r\nHello", "hello")[1].start, 9);
assert.deepEqual(findFileMatches("nothing", "missing"), []);
assert.equal(moveFileMatch(0, -1, 3), 2);
assert.equal(moveFileMatch(2, 1, 3), 0);
assert.equal(moveFileMatch(0, 1, 0), -1);
// Native tab changes can report zero on return: preserve the last visible offset.
const scroll = {};
assert.equal(samplePreviewScroll(scroll, true, 2398, 700), false);
assert.equal(samplePreviewScroll(scroll, false, 2398, 700), false);
assert.equal(samplePreviewScroll(scroll, true, 0, 700), true);
assert.equal(scroll.y, 2398);
assert.equal(scroll.markerY, 3097);
samplePreviewScroll(scroll, true, 2398, 700);
samplePreviewScroll(scroll, true, 300, 700);
samplePreviewScroll(scroll, false, 300, 700);
assert.equal(samplePreviewScroll(scroll, true, 0, 700), true);
assert.equal(scroll.y, 300);
const top = {};
assert.equal(samplePreviewScroll(top, true, 0, 700), false);
assert.equal(samplePreviewScroll(top, false, 0, 700), false);
assert.equal(samplePreviewScroll(top, true, 0, 700), false);
console.log("file search and preview scroll model tests passed");
