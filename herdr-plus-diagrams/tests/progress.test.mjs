import assert from "node:assert/strict";
import { test } from "node:test";
import { addProgressAttempts, legacyTranscriptMarker, mergeProgress, progressCost, progressCostLabel, progressCostRows, visibleProgressEdges } from "../mods/herdr-plus-diagrams/progress.js";

test("legacy transcript migration keeps only a Unicode length and hash", () => {
  assert.equal(legacyTranscriptMarker("a🚀").length, 2);
  assert.notEqual(legacyTranscriptMarker("a🚀").hash, legacyTranscriptMarker("b🚀").hash);
});

test("progress patches upsert nodes and edges without dropping earlier decisions", () => {
  const first = mergeProgress(null, {
    topic: "Improve login", phase: "Investigating", status: "working", currentNode: "inspect",
    nodes: [{ id: "goal", kind: "goal", title: "Fix login", status: "active" },
      { id: "inspect", kind: "step", title: "Inspect flow", status: "completed" }],
    edges: [{ id: "goal-inspect", from: "goal", to: "inspect" }],
  });
  const second = mergeProgress(first, {
    phase: "Testing", currentNode: "tests",
    nodes: [{ id: "inspect", kind: "step", title: "Inspect flow", status: "completed", detail: "Found expired token handling." },
      { id: "decision-token", kind: "decision", title: "Keep refresh-token fallback", status: "completed" },
      { id: "tests", kind: "test", title: "Run auth tests", status: "in-progress" }],
    edges: [{ id: "inspect-decision", from: "inspect", to: "decision-token" },
      { id: "decision-tests", from: "decision-token", to: "tests" }],
  });

  assert.deepEqual(second.nodes.map(({ id }) => id), ["goal", "inspect", "decision-token", "tests"]);
  assert.equal(second.nodes.find(({ id }) => id === "inspect").detail, "Found expired token handling.");
  assert.equal(second.currentNode, "tests");
  assert.equal(second.edges.length, 3);
  const third = mergeProgress(second, {
    nodes: [{ id: "inspect", kind: "step", status: "done", title: "Inspect flow" }], edges: [],
  });
  assert.equal(third.nodes.find(({ id }) => id === "inspect").detail, "Found expired token handling.");
});

test("generation attempts are deduplicated and cumulative cost flags missing reports", () => {
  const previous = { costAttempts: [] };
  const first = addProgressAttempts(previous, [
    { sessionId: "ses_bootstrap", stage: "bootstrap", cost: 0.002 },
    { sessionId: "ses_patch", stage: "progress", cost: 0.003 },
  ], "update-1");
  const repeated = addProgressAttempts({ ...previous, costAttempts: first.costAttempts }, [
    { sessionId: "ses_bootstrap", stage: "bootstrap", cost: 0.002 },
  ], "update-1");
  const next = addProgressAttempts({ ...previous, costAttempts: first.costAttempts }, [
    { sessionId: "ses_next", stage: "progress", cost: null },
  ], "update-2");

  assert.equal(first.costAttempts.length, 2);
  assert.equal(repeated.added.length, 0);
  assert.deepEqual(progressCost(first.costAttempts), {
    total: 0.005, reported: 2, unreported: 0, attempts: 2, sessions: 2, complete: true,
  });
  assert.equal(progressCost(next.costAttempts).total, 0.005);
  assert.equal(progressCost(next.costAttempts).unreported, 1);
  assert.match(progressCostLabel(progressCost(next.costAttempts), String), /1 call with unavailable cost/);
  assert.deepEqual(progressCostRows(next.costAttempts).map(({ sessionId, total, unreported }) => [sessionId, total, unreported]), [
    ["ses_bootstrap", 0.002, 0], ["ses_patch", 0.003, 0], ["ses_next", 0, 1],
  ]);
  let many = { costAttempts: [] };
  for (let index = 0; index < 240; index++) {
    many = addProgressAttempts(many, [{ sessionId: `ses_${index}`, stage: "progress",
      cost: index === 8 ? null : 0.125, partialCost: index === 8 ? 0.0625 : null }], `update-${index}`);
  }
  assert.equal(many.costAttempts.length, 32);
  assert.deepEqual(progressCost(many.costAttempts, many.earlierCost), {
    total: 239 * 0.125 + 0.0625, reported: 239, unreported: 1, attempts: 240, sessions: 240, complete: false,
  });
});

test("graph bounds keep the goal and current node and defer filtering edges until render", () => {
  const graph = mergeProgress(null, {
    currentNode: "active",
    nodes: [{ id: "goal", kind: "goal", title: "Goal" }, { id: "active", title: "Active" },
      { id: "first", title: "Trim me" }, ...Array.from({ length: 40 }, (_, id) => ({ id: `node-${id}`, title: "Milestone" }))],
    edges: [{ id: "trimmed", from: "goal", to: "first" }, { id: "future", from: "active", to: "missing" }],
  });
  assert.equal(graph.nodes.length, 40);
  assert.deepEqual(graph.nodes.slice(0, 2).map(({ id }) => id), ["goal", "active"]);
  assert.equal(graph.edges.length, 2);
  assert.deepEqual(visibleProgressEdges(graph), []);
  const patched = mergeProgress(graph, { nodes: [{ id: "missing", title: "Arrived" }, { id: "first", title: "Restored" }] });
  assert.deepEqual(visibleProgressEdges(patched).map(({ id }) => id), ["trimmed", "future"]);
});

test("decision slots remain capped across updates and blocker resolution preserves earlier evidence", () => {
  const decisions = Array.from({ length: 6 }, (_, index) => ({ id: `choice-${index}`, kind: "decision",
    title: `Keep contract ${index}`, detail: `Constraint ${index}`, evidence: `Approved ${index}`, status: "done" }));
  const first = mergeProgress(null, { currentNode: "registry", nodes: [
    { id: "goal", kind: "goal", title: "Restore reconnect tests" },
    { id: "registry", kind: "blocker", status: "blocked", title: "Registry unavailable",
      detail: "Cannot install dependencies.", evidence: "Registry returned HTTP 503" },
    ...decisions.slice(0, 2),
  ] });
  const next = mergeProgress(first, { currentNode: "choice-5", nodes: [
    { id: "registry", status: "resolved", evidence: "Pinned mirror install succeeded" },
    ...decisions.slice(2), { id: "choice-1", kind: "step", detail: "", evidence: null, status: "done" },
  ] });
  assert.deepEqual(next.nodes.map(({ id }) => id), ["goal", "registry", "choice-0", "choice-1", "choice-2", "choice-3"]);
  assert.equal(next.currentNode, "registry", "a suppressed decision cannot become the current milestone");
  assert.equal(next.nodes[1].detail, "Cannot install dependencies.");
  assert.match(next.nodes[1].evidence, /HTTP 503.*Pinned mirror install succeeded/);
  assert.equal(next.nodes[3].kind, "decision");
  assert.equal(next.nodes[3].detail, "Constraint 1");
  assert.equal(next.nodes[3].evidence, "Approved 1");
});
