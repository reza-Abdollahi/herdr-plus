import test from "node:test";
import assert from "node:assert/strict";
import { importMod } from "../../_home.mjs";
const { providerOf, sessionIdFromArgv, pickTarget, answerText, sourceText, sameSelection, incompleteState, replaceQueued, bindingFingerprint } = await importMod("herdr-plus-diagrams", "model.js");

test("provider comes from the program, the report, or argv", () => {
  assert.equal(providerOf({ program: { key: "claude" } }, null), "claude");
  assert.equal(providerOf({ app: "claude-code", program: { key: "agent" } }, null), "claude");
  assert.equal(providerOf({ program: { key: "agent" } }, { foreground: { argv: ["node", "/opt/homebrew/bin/copilot"] } }), "copilot");
  assert.equal(providerOf({ app: "codex", program: { key: "codex" } }, { foreground: { argv: ["codex"] } }), null);
});

test("session id from argv", () => {
  assert.equal(sessionIdFromArgv(["opencode", "-s", "ses_1"]), "ses_1");
  assert.equal(sessionIdFromArgv(["claude", "--resume=abc"]), "abc");
  assert.equal(sessionIdFromArgv(["copilot", "--resume"]), null);
  assert.equal(sessionIdFromArgv(["copilot", "--resume", "--yolo"]), null);
});

test("target stays in the shown tab and never picks one of several at random", () => {
  const ag = [{ address: "a", tab: "T1" }, { address: "b", tab: "T1" }, { address: "c", tab: "T2" }];
  assert.equal(pickTarget({ tab: "T1", terminal: "b" }, ag, null).agent.address, "b");
  assert.equal(pickTarget({ tab: "T1", terminal: "c" }, ag, null).agent, null);
  assert.equal(pickTarget({ tab: "T1", terminal: null }, ag, "a").agent.address, "a");
  assert.equal(pickTarget({ tab: "T1", terminal: null }, ag, null).reason, "several");
  assert.equal(pickTarget({ tab: "T2", terminal: null }, ag, null).agent.address, "c");
});

test("long turns fall back to the final message, then refuse", () => {
  assert.equal(answerText({ answer: "abc", final: "c" }, 5).text, "abc");
  const f = answerText({ answer: "abcdefgh", final: "gh" }, 5);
  assert.equal(f.text, "gh");
  assert.ok(f.note);
  assert.equal(answerText({ answer: "abcdefgh", final: "abcdefg" }, 5).text, null);
});

test("whole-session text stays whole and never falls back to the final answer", () => {
  const transcript = "USER:\nFirst question\n\nASSISTANT:\nFinal reply";
  assert.deepEqual(sourceText({ answer: transcript, final: "Final reply" }, "session", 100), { text: transcript, note: null });
  const actualOversize = "x".repeat(26205);
  assert.equal(sourceText({ answer: actualOversize, final: "short" }, "session", 24000).text, actualOversize);
  const tooLong = sourceText({ answer: "x".repeat(6), final: "short" }, "session", 5, 5);
  assert.equal(tooLong.text, null);
  assert.match(tooLong.note, /whole session/);
});

test("whole-session selections are distinct from answer selections", () => {
  const session = { scope: "session", sessionId: "s" };
  assert.ok(sameSelection(session, { ...session }));
  assert.ok(!sameSelection(session, { id: "last", sessionId: "s" }));
  assert.ok(!sameSelection(session, { scope: "session", sessionId: "other" }));
  assert.ok(sameSelection(null, null));
});

test("incomplete answers stop retrying and offer the limit fallback", () => {
  assert.equal(incompleteState(3, 4).state, "incomplete");
  assert.deepEqual(incompleteState(4, 4), { state: "limit", limit: "incomplete" });
});

test("replaced queued jobs can be scheduled again on return", () => {
  const sigs = { a: "old-a", b: "new-b" };
  const next = { target: { key: "b" } };
  assert.equal(replaceQueued({ target: { key: "a" } }, next, sigs), next);
  assert.equal(sigs.a, undefined);
  assert.equal(sigs.b, "new-b");
});

test("a session binding expires when the terminal changes session title or process", () => {
  const term = { title: "First", foreground: { pid: 1, argv: ["opencode"] } };
  assert.notEqual(bindingFingerprint(term), bindingFingerprint({ ...term, title: "Second" }));
  assert.notEqual(bindingFingerprint(term), bindingFingerprint({ ...term, foreground: { ...term.foreground, pid: 2 } }));
});
