import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as model from "../mods/herdr-plus-files/files/model.js";
import { RADIUS, stroke, strokeColor } from "../mods/herdr-plus-files/_kit/ui-tokens.js";

// Format: pretty-printed JSON that means exactly what the file says.
assert.equal(model.isFormattable("/a/b.json"), true);
assert.equal(model.isFormattable("/a/b.md"), false);
const raw = '{"a":1,"b":[1,2,{"c":"x\\"y,{"}],"e":{},"f":[],"big":12345678901234567890,"a":2}';
const pretty = model.formatText("x.json", raw).text;
assert.equal(pretty, [
  "{", '  "a": 1,', '  "b": [', "    1,", "    2,", "    {", '      "c": "x\\"y,{"', "    }", "  ],",
  '  "e": {},', '  "f": [],', '  "big": 12345678901234567890,', '  "a": 2', "}",
].join("\n"));
assert.deepEqual(JSON.parse(pretty), JSON.parse(raw));
assert.equal(model.formatText("x.json", "\uFEFF[ ]").text, "[]");
assert.match(model.formatText("x.json", "{bad").problem, /not valid JSON/);
assert.match(model.formatText("x.txt", "{}").problem, /can't be formatted/);

// Wrap: a line's runs cut into screen rows that keep their colours.
assert.equal(model.wrapCount(0, 10), 1);
assert.equal(model.wrapCount(10, 10), 1);
assert.equal(model.wrapCount(11, 10), 2);
assert.deepEqual(model.wrapRuns([{ text: "abc", kind: "a" }, { text: "defgh", kind: "b" }, { text: "", kind: "c" }], 3), [
  [{ text: "abc", kind: "a" }], [{ text: "def", kind: "b" }], [{ text: "gh", kind: "b" }],
]);
assert.deepEqual(model.wrapRuns([], 3), [[]]);
for (const text of ["", "x", "abcdef", "a".repeat(101)]) {
  assert.equal(model.wrapRuns([{ text }], 10).length, model.wrapCount(text.length, 10));
}

// Lines: tabs and carriage returns are cleaned only when there are any.
assert.deepEqual(model.fileLinesOf("a\nb"), ["a", "b"]);
assert.deepEqual(model.fileLinesOf("a\r\n\tb"), ["a", "    b"]);

// The viewer methods, with the native UI replaced by fakes.
const source = readFileSync(new URL("../mods/herdr-plus-files/views/viewer.js", import.meta.url), "utf8")
  .replace(/import\s+[\s\S]*?\s+from\s+["'][^"']+["'];\s*/g, "")
  .replace("export const viewerMethods =", "globalThis.viewerMethods =");
const context = { ...model, RADIUS, stroke, strokeColor };
vm.runInNewContext(source, context);
const methods = context.viewerMethods;
const make = (extra = {}) => Object.assign(Object.create(methods), {
  file: { path: "/example.json" }, text: raw, viewerId: "v1", hunks: [], openHunks: new Set(),
  editing: false, viewOptions: {}, searchOpen: false, searchMatches: [], searchIndex: -1,
  viewerEntry: () => null, ...extra,
});

// Per-tab options: the registry for a tab, the viewer itself for an overlay, else the settings.
const cx = { notify() {} };
const entries = {};
const tab = make({ setViewer: (id, change) => { entries[id] = { ...entries[id], ...change }; }, viewerEntry: () => entries.v1 ?? null });
assert.equal(tab.wrapOn(), false);
tab.wrapDefault = true;
assert.equal(tab.wrapOn(), true);
tab.setViewOption("wrap", false, cx);
assert.equal(tab.wrapOn(), false);
assert.deepEqual(entries.v1, { wrap: false });
const overlay = make({ overlay: "o1", setViewer() { assert.fail("an overlay has no registry entry"); } });
overlay.setViewOption("format", true, cx);
assert.equal(overlay.formatWanted(), true);

// Format shows the pretty text, and git's changes (numbers in the file on disk) go away.
const formatted = make({ formatDefault: true, hunks: [{ line: 0, count: 1, kind: "added", oldStart: 0, old: [] }] });
assert.equal(formatted.displayText(), pretty);
assert.equal(formatted.formatApplied(), true);
assert.equal(formatted.activeHunks().length, 0);
assert.equal(make({ hunks: formatted.hunks }).activeHunks(), formatted.hunks);
assert.equal(make({ formatDefault: true, text: "{bad" }).displayText(), "{bad");
assert.equal(make({ formatDefault: true, file: { path: "/x.txt" } }).displayText(), raw);
assert.equal(make({ formatDefault: true, text: "{}", truncated: true }).formatApplied(), false);
assert.equal(make({ formatDefault: true, editing: true }).displayText(), raw, "the editor works on the file itself");

// Wrapped lines become one row per screen row; short lines stay as they are.
const rows = [
  { key: "line-0", type: "line", number: 1, text: "x".repeat(25) },
  { key: "line-1", type: "line", number: 2, text: "short" },
  { key: "removed-2", type: "removed" },
];
const visual = make().visualRows(rows, 10);
assert.deepEqual(Array.from(visual, (row) => row.key), ["line-0~0", "line-0~1", "line-0~2", "line-1", "removed-2"]);
assert.equal(visual[1].source, rows[0]);
assert.equal(visual[1].seg, 1);
assert.equal(visual[3], rows[1]);
assert.equal(make().visualRows(rows, 0), rows);

// Rows are rebuilt only when the lines, hunks, open changes or width change.
const memoViewer = make();
const lines = ["a", "b"];
const first = memoViewer.screenRows(lines, 0);
assert.equal(memoViewer.screenRows(lines, 0), first);
assert.notEqual(memoViewer.screenRows(lines, 5), first);
assert.notEqual(memoViewer.screenRows(["a", "b"], 5), memoViewer.screenRows(lines, 5));

// A search left alone while the file is rewritten keeps its place.
let query = "a";
const searching = make({ text: "a\na\na\na", searchInput: { value: () => query }, searchOpen: true });
searching.revealFileMatch = () => assert.fail("a quiet update must not scroll");
searching.updateFileSearch(cx, false);
assert.equal(searching.searchMatches.length, 4);
assert.equal(searching.searchIndex, 0);
searching.searchIndex = 2;
searching.updateFileSearch(cx, false, true);
assert.equal(searching.searchIndex, 2);
searching.text = "a\na";
searching.updateFileSearch(cx, false, true);
assert.equal(searching.searchIndex, 1, "clamped to the last match");
searching.updateFileSearch(cx, false);
assert.equal(searching.searchIndex, 0, "typing a new query starts at the first match");
query = "zzz";
searching.updateFileSearch(cx, false, true);
assert.equal(searching.searchIndex, -1);
console.log("format, wrap and quiet search tests passed");
