import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { importMod, modPath, requireRenderer } from "../../_home.mjs";
const {
  MAX_ANSWER_CHARS, MAX_SESSION_SUMMARY_CHARS, boundContext, buildPrompt, buildSessionSummaryPrompt,
  buildProgressPrompt, cacheKey, parseProgressPatch, parseSessionSummary, readableStyles, parseReply, replyDetails, replyText, validateMermaid,
} = await importMod("herdr-plus-diagrams", "helper/lib.mjs");
const { generate, run: pipeline, updateProgress } = await importMod("herdr-plus-diagrams", "helper/diagram.mjs");
const { MAX_SESSION_CHARS } = await importMod("herdr-plus-diagrams", "model.js");

const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-diagrams-test-"));
after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
const run = (req, options) => pipeline(req, { ...options, cacheDir });

const HELPER = modPath("herdr-plus-diagrams", "helper");
const reply = (o) => JSON.stringify(o);
const uniq = () => `answer ${Date.now()} ${Math.random()}`;

test("prompt keeps the latest answer and marks earlier context", () => {
  const p = buildPrompt({ answer: "LATEST-MARKER", prompt: "ASK-MARKER", context: [{ role: "assistant", text: "EARLIER-MARKER" }] });
  assert.match(p, /<latest_answer>\nLATEST-MARKER\n<\/latest_answer>/);
  assert.match(p, /<earlier_context>[\s\S]*EARLIER-MARKER[\s\S]*<\/earlier_context>/);
  assert.match(p, /ASK-MARKER/);
});

test("explain mode draws the subject; process mode draws how the agent worked", () => {
  const req = { answer: "A", tools: { subagent: 3 } };
  const explain = buildPrompt(req);
  const process = buildPrompt({ ...req, mode: "process" });
  assert.match(explain, /Do NOT draw how the agent produced the answer/);
  assert.doesNotMatch(explain, /tools_used_in_latest_answer/);
  assert.match(process, /HOW the agent worked/);
  assert.match(process, /<tools_used_in_latest_answer>\nsubagent x3/);
  assert.notEqual(cacheKey(req, "m"), cacheKey({ ...req, mode: "process" }, "m"));
  assert.equal(cacheKey(req, "m"), cacheKey({ ...req, mode: "explain" }, "m"));
});

test("the cheap summary prompt requires decisions and conditions and accepts the actual session size", () => {
  const transcript = "USER:\nFirst question\n\nASSISTANT:\n" + "session detail ".repeat(1800);
  const req = { scope: "session", answer: transcript, tools: { Read: 2, Shell: 1 }, mode: "process" };
  const prompt = buildSessionSummaryPrompt(req);
  assert.match(prompt, /whole transcript in chronological order/);
  assert.match(prompt, /every material main point, decision, reason, condition/);
  assert.match(prompt, /<session_transcript>/);
  assert.ok(prompt.includes(transcript));
  assert.match(prompt, /"conditions" \(array of strings\)/);
  assert.match(prompt, /<tools_used_in_session>\nRead x2, Shell x1/);
  assert.ok(transcript.length > 24000 && transcript.length <= MAX_SESSION_CHARS);
  assert.throws(() => buildSessionSummaryPrompt({ answer: "x".repeat(MAX_SESSION_CHARS + 1) }), /summarizer limit/);

  const outline = {
    topic: "Topic", main_points: ["Point"], decisions: ["Decision"], conditions: ["Condition"],
    outcomes: ["Confirmed"], sequence: [], open_questions: [],
  };
  assert.deepEqual(parseSessionSummary(JSON.stringify(outline)), outline);
  assert.throws(() => parseSessionSummary(JSON.stringify({ ...outline, conditions: undefined })), /conditions list/);
  assert.throws(() => parseSessionSummary(JSON.stringify({ ...outline, topic: "x", main_points: ["x".repeat(MAX_SESSION_SUMMARY_CHARS)] })), /exceeds/);
});

test("the diagram prompt consumes the outline and uses a separate model cache key", () => {
  const outline = JSON.stringify({
    topic: "Topic", main_points: ["Point"], decisions: ["Decision marker"], conditions: ["Condition marker"],
    outcomes: ["Confirmed"], sequence: [], open_questions: [],
  });
  const req = { scope: "session-summary", answer: outline, mode: "explain" };
  const explain = buildPrompt(req);
  assert.match(explain, /compact structured summary/);
  assert.match(explain, /Preserve every material main point, decision and condition/);
  assert.match(explain, /<session_summary>/);
  assert.match(explain, /Decision marker/);
  assert.match(explain, /Condition marker/);
  assert.doesNotMatch(explain, /<latest_answer>|<user_request_for_latest_answer>/);
  assert.throws(() => buildPrompt({ scope: "session", answer: "raw transcript" }), /must be summarized/);

  const sessionReq = { scope: "session", answer: "whole transcript", source: "session:1" };
  assert.notEqual(cacheKey(sessionReq, "diagram", "haiku"), cacheKey(sessionReq, "diagram", "other-summary-model"));
  assert.notEqual(cacheKey(sessionReq, "diagram", "haiku"), cacheKey({ ...sessionReq, scope: "answer" }, "diagram", "haiku"));
});

test("live progress prompts request incremental graph patches and validate stable IDs", () => {
  const graph = { topic: "Login", nodes: [{ id: "inspect", title: "Inspect login", status: "done" }], edges: [] };
  const prompt = buildProgressPrompt({ state: graph, delta: "ASSISTANT:\nThe token refresh fallback is required." });
  assert.match(prompt, /ONLY node and edge additions or changes/);
  assert.match(prompt, /<existing_progress_graph>/);
  assert.match(prompt, /<new_session_activity>/);
  assert.throws(() => buildProgressPrompt({ state: graph, delta: "x".repeat(40001) }), /too long/);
  assert.match(buildProgressPrompt({ bootstrap: true, delta: "USER:\nFix login" }), /one-time bootstrap/);

  const patch = parseProgressPatch(JSON.stringify({ topic: "Login", phase: "Testing", currentNode: "tests",
    nodes: [{ id: "tests", kind: "test", status: "passed", title: "Auth tests: 17 passed", evidence: "17 passed", check: "npm test -- auth" }],
    edges: [{ id: "inspect-tests", from: "inspect", to: "tests", label: "then" }] }));
  assert.equal(patch.nodes[0].id, "tests");
  assert.equal(patch.edges[0].from, "inspect");
  assert.deepEqual(parseProgressPatch('{"noop":true,"nodes":[],"edges":[]}'), { noop: true, nodes: [], edges: [] });
  assert.throws(() => parseProgressPatch(JSON.stringify({ nodes: [{ id: "Bad ID", kind: "step", status: "active", title: "Bad" }], edges: [] })), /invalid graph node/);
});

test("live updates use one archived model session per meaningful update and retain its cost", async () => {
  const calls = [];
  const result = await updateProgress({ bootstrap: true, delta: "USER:\nRepair login", summaryModel: "cheap-model" }, {
    gen: async (prompt, model) => {
      calls.push({ prompt, model });
      return { text: JSON.stringify({ topic: "Login", phase: "Investigating", currentNode: "inspect",
        nodes: [{ id: "inspect", kind: "step", status: "active", title: "Inspect login", evidence: "Repair login" }], edges: [] }),
      sessionId: "ses_live_bootstrap", cost: 0.0007 };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "cheap-model");
  assert.deepEqual(result.attempts, [{ sessionId: "ses_live_bootstrap", cost: 0.0007, stage: "bootstrap", model: "cheap-model" }]);
  assert.equal(result.patch.nodes[0].id, "inspect");
});

test("Live milestone patches discard generic tool activity and keep the concrete evidence", () => {
  const state = { nodes: [{ id: "network", kind: "blocker", status: "blocked", title: "Registry unavailable" }] };
  const patch = parseProgressPatch(reply({ currentNode: "tests", phase: "Working", nodes: [
    { id: "read", kind: "step", status: "done", title: "Read reconnect.js" },
    { id: "generic", kind: "step", status: "active", title: "Investigating", evidence: "Read reconnect.js" },
    { id: "testing", kind: "test", status: "active", title: "Checking reconnect fixtures", evidence: "Shell is running" },
    { id: "pivot", kind: "turning_point", status: "done", confidence: "inferred", title: "Moved the guard to the reconnect handler",
      detail: "The initial retry fix still fired callbacks twice after reconnect.", evidence: "retry.test.js expected 1 callback, saw 2" },
    { id: "network", status: "resolved", evidence: "Dependency install completed using the pinned mirror" },
    { id: "tests", kind: "test", status: "passed", confidence: "confirmed", title: "Reconnect suite: 17 passed",
      check: "node --test reconnect.test.js", evidence: "TAP: # pass 17, # fail 0" },
  ], edges: [{ id: "noise-pivot", from: "read", to: "pivot" }] }), { state });
  assert.deepEqual(patch.nodes.map(({ id, kind, status }) => [id, kind, status]), [
    ["pivot", "turning_point", "done"], ["network", "blocker", "resolved"], ["tests", "test", "passed"],
  ]);
  assert.equal(patch.nodes[0].confidence, "inferred");
  assert.match(patch.nodes[0].detail, /twice after reconnect/);
  assert.equal(patch.nodes[2].check, "node --test reconnect.test.js");
  assert.match(patch.nodes[2].evidence, /pass 17, # fail 0/);
  assert.equal(patch.currentNode, "tests");
  assert.equal(patch.phase, undefined);
  assert.deepEqual(patch.edges, []);
  assert.deepEqual(parseProgressPatch(reply({ currentNode: "network", nodes: [{ id: "network", status: "resolved" }], edges: [] }), { state }),
    { noop: true, nodes: [], edges: [] });
});

test("the paid bootstrap accepts the full requested graph size while incremental limits remain smaller", async () => {
  const nodes = Array.from({ length: 24 }, (_, i) => ({ id: `node-${i}`, kind: "step", status: "done", title: `Milestone ${i}`, evidence: `Evidence ${i}` }));
  const edges = Array.from({ length: 36 }, (_, i) => ({ id: `edge-${i}`, from: "node-0", to: "node-1" }));
  const gen = async (prompt) => {
    assert.match(prompt, /at most 24 nodes and 36 edges/);
    return { text: reply({ nodes, edges }), sessionId: "ses_boot", cost: 0.03 };
  };
  const result = await updateProgress({ bootstrap: true, delta: "Existing activity" }, { gen });
  assert.equal(result.patch.nodes.length, 24);
  assert.equal(result.patch.edges.length, 36);
  assert.throws(() => parseProgressPatch(reply({ nodes, edges: [] })), /invalid node patch/);
  assert.throws(() => parseProgressPatch(reply({ nodes: [], edges })), /invalid edge patch/);
  assert.throws(() => parseProgressPatch(reply({ nodes: [...nodes, nodes[0]], edges }), { bootstrap: true }), /invalid node patch/);
});

test("Live timeouts recover session IDs and only account for confirmed cost", async () => {
  const events = (unfinished) => [
    { type: "step_start", sessionID: "ses_timeout" },
    { type: "step_finish", part: { cost: 0.02 } },
    ...(unfinished ? [{ type: "step_start" }] : []),
  ].map(reply).join("\n");
  for (const unfinished of [true, false]) {
    const archived = [];
    const gen = (prompt, model) => generate(prompt, model, {
      timeout: 5, archive: async (id) => archived.push(id), lookupCost: async () => null,
      spawnChild: () => {
        const listeners = {};
        return {
          on(name, fn) { listeners[name] = fn; },
          stdin: { on() {}, end() { listeners.data(events(unfinished)); } },
          stdout: { on(name, fn) { listeners[name] = fn; } }, stderr: { on() {} },
          kill() { queueMicrotask(() => listeners.close(null)); },
        };
      },
    });
    const result = await updateProgress({ delta: "payable work", summaryModel: "fixture" }, { gen });
    assert.match(result.error, /too long to answer/);
    assert.deepEqual(archived, ["ses_timeout"]);
    assert.deepEqual(result.attempts, [{ sessionId: "ses_timeout", cost: unfinished ? null : 0.02,
      ...(unfinished ? { partialCost: 0.02 } : {}), stage: "progress", model: "fixture" }]);
  }
  const failed = await updateProgress({ delta: "payable work", summaryModel: "fixture" }, { gen: async () => { throw new Error("no output"); } });
  assert.deepEqual(failed.attempts, [{ sessionId: null, cost: null, stage: "progress", model: "fixture" }]);
  const invalid = await updateProgress({ delta: "" }, { gen: async () => assert.fail("preflight must reject before launch") });
  assert.deepEqual(invalid.attempts, []);
});

test("a dense retained graph can always be sent as incremental prompt context", () => {
  const nodes = Array.from({ length: 40 }, (_, i) => ({ id: `node-${i}`, kind: "step", status: "done",
    title: "\\".repeat(120), detail: "x".repeat(500), evidence: "y".repeat(260) }));
  const edges = Array.from({ length: 80 }, (_, i) => ({ id: `edge-${i}`, from: "node-0", to: "node-39", label: "x".repeat(100) }));
  const prompt = buildProgressPrompt({ state: { nodes, edges, currentNode: "node-39" }, delta: "New activity" });
  assert.match(prompt, /"currentNode":"node-39"/);
  assert.match(prompt, /"id":"node-0"/);
  assert.match(prompt, /"id":"node-39"/);
});

test("the pipeline summarizes an oversized session before diagram generation", async () => {
  const transcript = `RAW-SESSION-MARKER\n${"session detail ".repeat(1800)}`;
  const outline = {
    topic: "Fixture topic",
    main_points: ["Main point marker"],
    decisions: ["Decision marker"],
    conditions: ["Condition marker"],
    outcomes: ["Confirmed outcome marker"],
    sequence: ["First event", "Second event"],
    open_questions: [],
  };
  const calls = [];
  const gen = async (prompt, model) => {
    calls.push({ prompt, model });
    return model === "summary-model"
      ? { text: JSON.stringify(outline), sessionId: "ses_summary", cost: 0.0002 }
      : { text: JSON.stringify({ diagram: false, reason: "Fixture has no diagram." }), sessionId: "ses_diagram", cost: 0.001 };
  };
  const result = await run({ scope: "session", answer: transcript, model: "diagram-model", summaryModel: "summary-model",
    source: "fixture:whole-session", theme: "dark" }, { gen });

  assert.equal(result.ok, true);
  assert.equal(result.diagram, false);
  assert.deepEqual(calls.map(({ model }) => model), ["summary-model", "diagram-model"]);
  assert.match(calls[0].prompt, /<session_transcript>/);
  assert.ok(calls[0].prompt.includes(transcript));
  assert.match(calls[1].prompt, /<session_summary>/);
  assert.match(calls[1].prompt, /Decision marker/);
  assert.match(calls[1].prompt, /Condition marker/);
  assert.doesNotMatch(calls[1].prompt, /RAW-SESSION-MARKER/);
  assert.equal(result.summaryModel, "summary-model");
  assert.equal(result.model, "diagram-model");
  assert.ok(Math.abs(result.cost - 0.0012) < 1e-12);
  assert.ok(Math.abs(result.costBreakdown.summary - 0.0002) < 1e-12);
  assert.ok(Math.abs(result.costBreakdown.diagram - 0.001) < 1e-12);
  assert.equal(result.costBreakdown.repair, 0);
  assert.deepEqual(result.attempts.map(({ stage }) => stage), ["summary", "diagram"]);
});

test("a failed session summary is reported at its stage and does not call the diagram model", async () => {
  const calls = [];
  const result = await run({ scope: "session", answer: "A session transcript", model: "diagram-model", summaryModel: "summary-model",
    source: "fixture:bad-summary" }, {
    gen: async (_prompt, model) => {
      calls.push(model);
      return { text: "not JSON", sessionId: "ses_bad_summary", cost: 0.0001 };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.stage, "summary");
  assert.deepEqual(calls, ["summary-model"]);
  assert.equal(result.attempts[0].stage, "summary");
  assert.ok(Math.abs(result.costBreakdown.summary - 0.0001) < 1e-12);
  assert.equal(result.costBreakdown.diagram, null);
});

test("styled boxes get a text color that contrasts with their fill", () => {
  const out = readableStyles("flowchart TD\n  classDef done fill:#c8f7c5,stroke:#2e7d32\n  style A fill:#222;\n  classDef kept fill:#fff,color:#333\n  classDef none stroke:#000");
  assert.match(out, /classDef done fill:#c8f7c5,stroke:#2e7d32,color:#111/);
  assert.match(out, /style A fill:#222,color:#fff/);
  assert.match(out, /classDef kept fill:#fff,color:#333$/m);
  assert.match(out, /classDef none stroke:#000$/m);
});

test("an oversized answer is refused, not truncated", () => {
  assert.throws(() => buildPrompt({ answer: "x".repeat(MAX_ANSWER_CHARS + 1) }), /too long/);
  assert.throws(() => buildPrompt({ scope: "session-summary", answer: "x".repeat(MAX_ANSWER_CHARS + 1) }), /session summary is too long/);
});

test("context keeps the newest messages and counts omitted ones", () => {
  const ctx = Array.from({ length: 10 }, (_, i) => ({ role: "user", text: `${i}`.repeat(1400) }));
  const { messages, omitted } = boundContext(ctx);
  assert.ok(omitted > 0);
  assert.equal(messages.at(-1).text[0], "9");
});

test("reply text is read from opencode json events; errors surface", () => {
  const out = [
    JSON.stringify({ type: "step_start" }),
    JSON.stringify({ type: "text", part: { text: '{"diagram":false,"reason":"short"}' } }),
  ].join("\n");
  assert.equal(replyText(out), '{"diagram":false,"reason":"short"}');
  assert.throws(() => replyText(JSON.stringify({ type: "error", error: { message: "no auth" } })), /no auth/);
});

test("V2 CLI stream associates the result with its OpenCode session and records fallback step costs", () => {
  const out = [
    { type: "step_start", sessionID: "ses_gen1" },
    { type: "text", sessionID: "ses_gen1", part: { text: "answer" } },
    { type: "step_finish", sessionID: "ses_gen1", part: { cost: 0.008 } },
    { type: "step_finish", sessionID: "ses_gen1", part: { cost: 0.002 } },
  ].map(JSON.stringify).join("\n");
  assert.deepEqual(replyDetails(out), { text: "answer", sessionId: "ses_gen1", cost: 0.01, error: null, unfinished: 0 });
  assert.equal(replyDetails(out + '\n{"type":"step_finish","part":{}}').cost, null);
});

test("parseReply handles fences and no-diagram replies", () => {
  const r = parseReply('```json\n{"diagram":true,"type":"Flowchart","title":"T","mermaid":"```mermaid\\nflowchart TD\\n A-->B\\n```"}\n```');
  assert.equal(r.type, "flowchart");
  assert.equal(r.mermaid, "flowchart TD\n A-->B");
  assert.deepEqual(parseReply('{"diagram":false,"reason":"ack"}'), { diagram: false, reason: "ack" });
  assert.throws(() => parseReply("sorry"), /JSON/);
});

test("validation rejects config overrides, links, wrong headers and unknown types", () => {
  assert.throws(() => validateMermaid("flowchart", "%%{init: {'theme':'forest'}}%%\nflowchart TD\nA-->B"), /Init/);
  assert.throws(() => validateMermaid("flowchart", "---\nconfig: {}\n---\nflowchart TD\nA-->B"), /Front matter/);
  assert.throws(() => validateMermaid("flowchart", "flowchart TD\nA-->B\nclick A https://x.y"), /Links/);
  assert.throws(() => validateMermaid("sequence", "flowchart TD\nA-->B"), /does not match/);
  assert.throws(() => validateMermaid("zenuml", "zenuml\nA.b()"), /Unsupported/);
  assert.ok(validateMermaid("mindmap", "mindmap\n  root((x))"));
});

test("pipeline: renders, caches, and Refresh (force) regenerates", { timeout: 60000 }, async (t) => {
  if (!requireRenderer(t)) return;
  const answer = uniq();
  let calls = 0;
  const gen = async () => {
    calls++;
    return { text: reply({ diagram: true, type: "flowchart", title: "T", explanation: "E", mermaid: "flowchart TD\n  A --> B" }),
      cost: 0.013, sessionId: `ses_call${calls}` };
  };
  const first = await run({ answer, theme: "dark" }, { gen });
  assert.equal(first.ok, true);
  assert.equal(first.diagram, true);
  assert.equal(first.cost, 0.013);
  assert.equal(first.attempts[0].sessionId, "ses_call1");
  assert.equal(first.attempts[0].cost, 0.013);
  assert.equal(first.attempts[0].stage, "diagram");
  assert.ok(path.resolve(HELPER, "..", "..", "..", first.image).startsWith(`${cacheDir}/`));
  assert.ok(fs.existsSync(path.join(HELPER, "..", "..", "..", first.image)));
  const again = await run({ answer, theme: "dark" }, { gen });
  assert.equal(again.cached, true);
  assert.deepEqual(again.attempts, first.attempts);
  assert.equal(calls, 1);
  const forced = await run({ answer, theme: "dark", force: true }, { gen });
  assert.equal(calls, 2);
  assert.notEqual(forced.cached, true);
  assert.equal(forced.attempts[0].sessionId, "ses_call2");
  assert.ok(!fs.existsSync(path.join(HELPER, "..", "..", "..", first.image)) || first.image === forced.image, "old image removed");
});

test("pipeline: one repair attempt, then a visible error", { timeout: 60000 }, async (t) => {
  if (!requireRenderer(t)) return;
  const bad = reply({ diagram: true, type: "flowchart", title: "T", mermaid: "flowchart TD\n  A --> --> B (((" });
  const good = reply({ diagram: true, type: "flowchart", title: "T", mermaid: "flowchart TD\n  A --> B" });
  let calls = 0;
  const fixed = await run({ answer: uniq() }, { gen: async () => (calls++ === 0
    ? { text: bad, sessionId: "ses_first", cost: 0.01 } : { text: good, sessionId: "ses_repair", cost: 0.005 }) });
  assert.equal(fixed.ok, true);
  assert.equal(fixed.repaired, true);
  assert.equal(fixed.cost, 0.015);
  assert.deepEqual(fixed.attempts.map(({ sessionId }) => sessionId), ["ses_first", "ses_repair"]);

  calls = 0;
  const failed = await run({ answer: uniq() }, { gen: async () => { calls++; return bad; } });
  assert.equal(failed.ok, false);
  assert.equal(failed.stage, "render");
  assert.equal(calls, 2);
});

test("pipeline: no useful diagram is reported as such", async () => {
  const r = await run({ answer: uniq() }, { gen: async () => reply({ diagram: false, reason: "Just an acknowledgement." }) });
  assert.equal(r.diagram, false);
  assert.match(r.reason, /acknowledgement/);
});

test("CLI deletes the request file and reports errors as JSON", () => {
  const file = path.join(os.tmpdir(), `agent-diagrams-req-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ answer: "" }));
  const r = spawnSync(process.execPath, [path.join(HELPER, "diagram.mjs"), "generate", file], { encoding: "utf8" });
  assert.equal(fs.existsSync(file), false);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.ok, false);
  assert.match(out.error, /No answer/);
});

test("live-process prompt and parser support detailed kinds while rejecting unsupported verdicts and tool outcomes", async () => {
  const concisePrompt = buildProgressPrompt({ bootstrap: true, delta: "USER:\nFix auth" });
  const detailedPrompt = buildProgressPrompt({ bootstrap: true, delta: "USER:\nFix auth", liveMode: "live-process" });
  assert.match(concisePrompt, /live, concise progress diagram/);
  assert.match(detailedPrompt, /live, detailed process diagram/);
  assert.match(detailedPrompt, /\btool:.*\bhandoff:.*\breview:/s);

  // Concise parser continues to reject tool and review kinds.
  assert.throws(() => parseProgressPatch(reply({
    nodes: [{ id: "r1", kind: "tool", status: "done", title: "Read main.js", evidence: "Read: main.js (completed)" }],
    edges: [],
  })), /invalid graph node/);
  assert.throws(() => parseProgressPatch(reply({
    nodes: [{ id: "rev1", kind: "review", status: "done", title: "Reviewed main.js", evidence: "Verdict: PASS" }],
    edges: [],
  })), /invalid graph node/);

  // Detailed parser rejects unsupported passed/failed claims on tool, review, and test nodes by dropping them cleanly.
  const deltaNoOutcome = "ASSISTANT:\nI will run tests after fixing failure handling.\nCheck evidence: npm test (outcome inconclusive; no exit code or check result)";
  const filtered = parseProgressPatch(reply({
    currentNode: "fake_test",
    nodes: [
      { id: "read_files", kind: "tool", status: "done", title: "Read main.js & progress.js", evidence: "Read: main.js (completed)" },
      { id: "bad_tool", kind: "tool", status: "passed", title: "Run build", evidence: "tool status: completed" },
      { id: "bad_review", kind: "review", status: "failed", title: "Review failure handling", evidence: "noted failure cases to check" },
      { id: "fake_test", kind: "test", status: "passed", title: "Tests passed", evidence: "tool status: completed" },
      { id: "planned_test", kind: "test", status: "passed", title: "Planned tests", evidence: "will run tests" },
      { id: "incidental_fail", kind: "test", status: "failed", title: "Failure mention", evidence: "handle failure paths" },
      { id: "good_review", kind: "review", status: "failed", title: "Plan review: revise", evidence: "Verdict: REVISE — missing guard" },
      { id: "good_handoff", kind: "handoff", status: "done", title: "Handed off to writer", evidence: "hc send to writer" },
    ],
    edges: [
      { id: "e1", from: "read_files", to: "fake_test" },
      { id: "e2", from: "read_files", to: "good_review" },
    ],
  }), { liveMode: "live-process", delta: `${deltaNoOutcome}\n\nVerdict: REVISE — missing guard` });

  assert.deepEqual(filtered.nodes.map(({ id, kind, status }) => [id, kind, status]), [
    ["read_files", "tool", "done"],
    ["good_review", "review", "failed"],
    ["good_handoff", "handoff", "done"],
  ]);
  assert.deepEqual(filtered.edges.map(({ id }) => id), ["e2"]);
  assert.equal(filtered.currentNode, undefined, "dropped currentNode must be cleared");

  // Hallucinated pass in evidence when delta only says 'will run tests' / 'tool status: completed' is also dropped.
  const hallucinated = await updateProgress({
    liveMode: "live-process",
    delta: "ASSISTANT:\nI will run tests.\nCheck evidence: npm test (tool status: completed)",
  }, {
    gen: async () => ({
      text: reply({
        currentNode: "t1",
        nodes: [{ id: "t1", kind: "test", status: "passed", title: "Auth tests: 17 passed", evidence: "17 passed, 0 failed" }],
        edges: [],
      }),
      sessionId: "ses_proc1",
      cost: 0.001,
    }),
  });
  assert.equal(hallucinated.ok, true);
  assert.deepEqual(hallucinated.patch, { noop: true, nodes: [], edges: [] });
  assert.equal(hallucinated.attempts[0].stage, "process-progress");

  // Concrete check outcome and explicit review verdict pass through updateProgress cleanly.
  const verified = await updateProgress({
    bootstrap: true,
    liveMode: "live-process",
    delta: "Check evidence: npm test (exit 0)\n17 passed, 0 failed\n\nCode review verdict: PASS",
  }, {
    gen: async () => ({
      text: reply({
        currentNode: "rev",
        nodes: [
          { id: "t_ok", kind: "test", status: "passed", title: "Auth tests: 17 passed", check: "npm test", evidence: "exit 0; 17 passed, 0 failed" },
          { id: "rev", kind: "review", status: "passed", title: "Code review passed", evidence: "Code review verdict: PASS" },
        ],
        edges: [{ id: "t-rev", from: "t_ok", to: "rev" }],
      }),
      sessionId: "ses_proc2",
      cost: 0.002,
    }),
  });
  assert.equal(verified.ok, true);
  assert.deepEqual(verified.patch.nodes.map(({ id, status }) => [id, status]), [["t_ok", "passed"], ["rev", "passed"]]);
  assert.equal(verified.attempts[0].stage, "process-bootstrap");

  // Mixed delta containing both a failed run + successful rerun, and a REVISE review + later PASS review.
  const mixedDelta = [
    "Check evidence: npm test -- auth (exit 1)\n16 passed, 1 failed",
    "Review 1 verdict: REVISE — missing null check",
    "Check evidence: npm test -- auth (exit 0)\n17 passed, 0 failed",
    "Review 2 verdict: PASS — null check verified",
  ].join("\n\n");
  const mixed = parseProgressPatch(reply({
    currentNode: "rev_pass",
    nodes: [
      { id: "run_fail", kind: "test", status: "failed", title: "Initial run: 1 failed", check: "npm test -- auth", evidence: "exit 1; 16 passed, 1 failed" },
      { id: "rev_fail", kind: "review", status: "failed", title: "First review: revise", evidence: "Review 1 verdict: REVISE — missing null check" },
      { id: "run_pass", kind: "test", status: "passed", title: "Rerun: 17 passed", check: "npm test -- auth", evidence: "exit 0; 17 passed, 0 failed" },
      { id: "rev_pass", kind: "review", status: "passed", title: "Final review passed", evidence: "Review 2 verdict: PASS — null check verified" },
    ],
    edges: [],
  }), { liveMode: "live-process", delta: mixedDelta });
  assert.deepEqual(mixed.nodes.map(({ id, kind, status }) => [id, kind, status]), [
    ["run_fail", "test", "failed"],
    ["rev_fail", "review", "failed"],
    ["run_pass", "test", "passed"],
    ["rev_pass", "review", "passed"],
  ]);
  assert.equal(mixed.currentNode, "rev_pass");

  // Single failing run in delta (with 16 passed, 1 failed) must NOT allow a fabricated "passed" claim.
  const singleFailDelta = "Check evidence: npm test -- auth (exit 1)\n16 passed, 1 failed";
  const singleFailOnly = parseProgressPatch(reply({
    currentNode: "fake_pass",
    nodes: [
      { id: "fake_pass", kind: "test", status: "passed", title: "Passed", evidence: "16 passed" },
    ],
    edges: [],
  }), { liveMode: "live-process", delta: singleFailDelta });
  assert.deepEqual(singleFailOnly, { noop: true, nodes: [], edges: [] });

  // B1 / S1 / S2 extractor-shaped regressions:
  // 1) OpenCode prose ("OK, I'll run the tests.", "Passed the token...", "Failed to open config") + routine exit 0 / exit 1 / Read error
  const routineAndProseDelta = [
    "ASSISTANT:",
    "OK, I'll run the tests.",
    "Passed the token to the helper.",
    "Failed to open optional config.",
    "bash: git status --short (exit 0)",
    "grep: missing_symbol in src/auth.js (exit 1)",
    "Read: missing.js (tool status: error)",
    "Check evidence: npm test -- auth (outcome inconclusive; no exit code or check result)",
    "Command aborted",
  ].join("\n");
  const fakeFromRoutine = parseProgressPatch(reply({
    currentNode: "t_pass",
    nodes: [
      { id: "t_pass", kind: "test", status: "passed", title: "Tests passed", evidence: "exit 0" },
      { id: "t_fail", kind: "test", status: "failed", title: "Tests failed", evidence: "exit 1" },
      { id: "t_prose_ok", kind: "test", status: "passed", title: "Ran tests", evidence: "OK, I'll run the tests." },
      { id: "t_prose_fail", kind: "test", status: "failed", title: "Config failed", evidence: "Failed to open optional config." },
    ],
    edges: [],
  }), { liveMode: "live-process", delta: routineAndProseDelta });
  assert.deepEqual(fakeFromRoutine, { noop: true, nodes: [], edges: [] });

  // 2) Cargo failing check with passing sub-summary must reject passed, accept failed, and keep separate passing rerun.
  const cargoFailedOnlyDelta = [
    "ASSISTANT:",
    "Running cargo test.",
    "Check evidence: cargo test (exit 101)",
    "test result: ok. 10 passed; 0 failed; 0 ignored",
    "test result: FAILED. 5 passed; 1 failed; 0 ignored",
  ].join("\n");
  const cargoFalsePass = parseProgressPatch(reply({
    nodes: [
      { id: "cargo_pass", kind: "test", status: "passed", title: "Crate A passed", evidence: "10 passed; 0 failed" },
      { id: "cargo_fail", kind: "test", status: "failed", title: "Cargo suite failed", evidence: "exit 101; 5 passed, 1 failed" },
    ],
    edges: [],
  }), { liveMode: "live-process", delta: cargoFailedOnlyDelta });
  assert.deepEqual(cargoFalsePass.nodes.map(({ id, status }) => [id, status]), [["cargo_fail", "failed"]]);

  const cargoThenPassDelta = [
    cargoFailedOnlyDelta,
    "Check evidence: cargo test (exit 0)\ntest result: ok. 16 passed; 0 failed; 0 ignored",
  ].join("\n");
  const cargoMixed = parseProgressPatch(reply({
    currentNode: "cargo_rerun",
    nodes: [
      { id: "cargo_fail", kind: "test", status: "failed", title: "Initial cargo failed", evidence: "exit 101; 1 failed" },
      { id: "cargo_rerun", kind: "test", status: "passed", title: "Cargo rerun passed", evidence: "exit 0; 16 passed, 0 failed" },
    ],
    edges: [{ id: "e_rerun", from: "cargo_fail", to: "cargo_rerun" }],
  }), { liveMode: "live-process", delta: cargoThenPassDelta });
  assert.deepEqual(cargoMixed.nodes.map(({ id, status }) => [id, status]), [
    ["cargo_fail", "failed"],
    ["cargo_rerun", "passed"],
  ]);

  // 3) Review verdict scoping & negations: Jest PASS/FAIL, status: blocked, "not approved", "No changes requested".
  const reviewTrapDelta = [
    "ASSISTANT:",
    "status: blocked on user confirmation",
    "Check evidence: npx jest (exit 0)",
    "PASS src/auth.test.js",
    "FAIL src/legacy.test.js",
    "Review evidence: Plan review",
    "not approved yet; No changes requested on style, still un-approved overall.",
  ].join("\n");
  const reviewTraps = parseProgressPatch(reply({
    nodes: [
      { id: "rev_jest_pass", kind: "review", status: "passed", title: "Jest review", evidence: "PASS src/auth.test.js" },
      { id: "rev_jest_fail", kind: "review", status: "failed", title: "Jest review fail", evidence: "FAIL src/legacy.test.js" },
      { id: "rev_status_blocked", kind: "review", status: "failed", title: "Blocked review", evidence: "status: blocked" },
      { id: "rev_not_approved", kind: "review", status: "passed", title: "Approved", evidence: "not approved yet" },
      { id: "rev_no_changes", kind: "review", status: "failed", title: "Changes requested", evidence: "No changes requested" },
    ],
    edges: [],
  }), { liveMode: "live-process", delta: reviewTrapDelta });
  assert.deepEqual(reviewTraps, { noop: true, nodes: [], edges: [] });

  // S1 items 1-3: same-line review shapes in both plain assistant prose and Review evidence records.
  for (const [label, wrap] of [
    ["assistant prose", (line) => `ASSISTANT:\n${line}`],
    ["review evidence", (line) => `Review evidence: Plan review (completed)\n${line}`],
  ]) {
    const sameLineNotApproved = parseProgressPatch(reply({
      nodes: [{ id: "rev_not", kind: "review", status: "passed", title: "Code review approved", evidence: "Code review: not approved yet." }],
      edges: [],
    }), { liveMode: "live-process", delta: wrap("Code review: not approved yet.") });
    assert.deepEqual(sameLineNotApproved, { noop: true, nodes: [], edges: [] }, `${label}: same-line 'not approved' must drop passed`);

    const sameLineLgtmNoChangesFail = parseProgressPatch(reply({
      nodes: [{ id: "rev_fail", kind: "review", status: "failed", title: "Changes requested", evidence: "Review: LGTM, no changes requested" }],
      edges: [],
    }), { liveMode: "live-process", delta: wrap("Review: LGTM, no changes requested") });
    assert.deepEqual(sameLineLgtmNoChangesFail, { noop: true, nodes: [], edges: [] }, `${label}: 'Review: LGTM, no changes requested' must drop failed`);

    const sameLineLgtmNoChangesPass = parseProgressPatch(reply({
      nodes: [{ id: "rev_pass", kind: "review", status: "passed", title: "Review passed", evidence: "Review: LGTM, no changes requested" }],
      edges: [],
    }), { liveMode: "live-process", delta: wrap("Review: LGTM, no changes requested") });
    assert.deepEqual(sameLineLgtmNoChangesPass.nodes.map(({ id, status }) => [id, status]), [["rev_pass", "passed"]], `${label}: 'Review: LGTM, no changes requested' must keep true passed`);

    const reviewIntent = parseProgressPatch(reply({
      nodes: [{ id: "rev_intent", kind: "review", status: "passed", title: "Plan approved", evidence: "approved" }],
      edges: [],
    }), { liveMode: "live-process", delta: wrap("I'll ask t5 to review and approve the plan.") });
    assert.deepEqual(reviewIntent, { noop: true, nodes: [], edges: [] }, `${label}: 'review and approve' intent must drop passed`);

    const unlabelledBlocking = parseProgressPatch(reply({
      nodes: [{ id: "rev_blk", kind: "review", status: "failed", title: "Blocking issues found", evidence: "Fixed 2 blocking issues" }],
      edges: [],
    }), { liveMode: "live-process", delta: wrap("Fixed 2 blocking issues") });
    assert.deepEqual(unlabelledBlocking, { noop: true, nodes: [], edges: [] }, `${label}: unlabelled blocking count must drop failed`);
  }
});
