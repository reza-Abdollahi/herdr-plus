// Pure live-progress state helpers. Keep these independent of Herdr for tests.

const MAX_NODES = 40;
const MAX_EDGES = 80;
const MAX_COST_DETAILS = 32;
export const MAX_PROGRESS_DECISIONS = 4;
export const isOpenProgressBlocker = ({ kind, status }) => kind === "blocker" && (status === "blocked" || status === "active");

const text = (value, max = 600) => typeof value === "string" ? value.trim().slice(0, max) : "";

export function legacyTranscriptMarker(transcript) {
  let length = 0;
  let hash = 2166136261;
  for (const character of transcript) {
    hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
    length++;
  }
  return { length, hash: hash >>> 0 };
}

function mergeById(previous, incoming) {
  const entries = new Map((previous ?? []).map((item) => [item.id, item]));
  for (const item of incoming ?? []) {
    if (!item?.id) continue;
    entries.set(item.id, { ...(entries.get(item.id) ?? {}), ...item });
  }
  return [...entries.values()];
}

export function mergeProgress(previous, patch) {
  const current = previous ?? {
    version: 1, topic: "", phase: "", status: "working", currentNode: null,
    nodes: [], edges: [],
  };
  const previousNodes = new Map((current.nodes ?? []).map((node) => [node.id, node]));
  let decisions = 0;
  let goal;
  const updates = (patch.nodes ?? []).map((node) => {
    const old = previousNodes.get(node.id);
    const fields = Object.fromEntries(Object.entries(node).filter(([, value]) => value != null && value !== ""));
    if (old && isOpenProgressBlocker(old) && node.status === "resolved" && old.evidence &&
        fields.evidence && !fields.evidence.includes(old.evidence)) {
      fields.evidence = `Open: ${text(old.evidence, 110)} · Resolved: ${text(fields.evidence, 128)}`;
    }
    return old ? { ...fields, kind: old.kind ?? fields.kind } : fields;
  });
  const allNodes = mergeById(current.nodes, updates).filter((node) => {
    if (node.kind === "goal") {
      goal ??= node;
      return node === goal;
    }
    return node.kind !== "decision" || ++decisions <= MAX_PROGRESS_DECISIONS;
  });
  const ids = new Set(allNodes.map(({ id }) => id));
  const carriedFocus = current.currentNode === goal?.id ? null : current.currentNode;
  const currentNode = [patch.currentNode, carriedFocus, allNodes.at(-1)?.id]
    .find((id) => ids.has(id)) ?? null;
  const keep = new Set([goal?.id, currentNode].filter(Boolean));
  for (const node of allNodes) if (node.kind === "decision") keep.add(node.id);
  for (const node of allNodes.slice().reverse()) {
    if (keep.size === MAX_NODES) break;
    if (isOpenProgressBlocker(node)) keep.add(node.id);
  }
  for (const { id } of allNodes.slice().reverse()) {
    if (keep.size === MAX_NODES) break;
    keep.add(id);
  }
  const nodes = allNodes.filter(({ id }) => keep.has(id)).map((node) => ({
    ...node,
    title: text(node.title, 120),
    detail: text(node.detail, 500),
    evidence: text(node.evidence, 260),
    check: text(node.check, 220),
  }));
  const edges = mergeById(current.edges, patch.edges).slice(-MAX_EDGES);
  return {
    ...current,
    version: 1,
    topic: text(patch.topic, 180) || current.topic,
    phase: text(patch.phase, 180) || current.phase,
    status: patch.status === undefined ? current.status : patch.status,
    currentNode,
    nodes,
    edges,
    ...(allNodes.length > nodes.length || current.nodesTrimmed ? { nodesTrimmed: true } : {}),
    updatedAt: Date.now(),
  };
}

export function visibleProgressEdges(graph) {
  const ids = new Set(graph?.nodes?.map(({ id }) => id));
  return (graph?.edges ?? []).filter(({ from, to }) => ids.has(from) && ids.has(to));
}

export function addProgressAttempts(previous, attempts, updateId) {
  const known = new Set((previous?.costAttempts ?? []).map((item) => item.key));
  const added = [];
  for (const [index, attempt] of (attempts ?? []).entries()) {
    const key = `${updateId}:${index}:${attempt.sessionId ?? "no-session"}`;
    if (known.has(key)) continue;
    known.add(key);
    added.push({
      key,
      sessionId: typeof attempt.sessionId === "string" ? attempt.sessionId : null,
      stage: text(attempt.stage, 32) || "progress",
      model: text(attempt.model, 100),
      cost: Number.isFinite(attempt.cost) && attempt.cost >= 0 ? attempt.cost : null,
      partialCost: Number.isFinite(attempt.partialCost) && attempt.partialCost >= 0 ? attempt.partialCost : null,
      at: Date.now(),
    });
  }
  const costAttempts = [...(previous?.costAttempts ?? []), ...added];
  return { ...compactProgressCosts(costAttempts, previous?.earlierCost), added };
}

export function compactProgressCosts(attempts = [], earlierCost) {
  const overflow = Math.max(0, attempts.length - MAX_COST_DETAILS);
  return {
    costAttempts: attempts.slice(overflow),
    earlierCost: overflow ? progressCost(attempts.slice(0, overflow), earlierCost) : earlierCost,
  };
}

export function progressCost(attempts = [], earlier = {}) {
  const known = attempts.filter((item) => Number.isFinite(item.cost) && item.cost >= 0);
  const sessions = new Set(attempts.map((item) => item.sessionId).filter(Boolean));
  const count = (earlier.attempts ?? 0) + attempts.length;
  const reported = (earlier.reported ?? 0) + known.length;
  return {
    total: attempts.reduce((sum, item) => sum + (item.cost ?? item.partialCost ?? 0), earlier.total ?? 0),
    reported,
    unreported: count - reported,
    attempts: count,
    sessions: (earlier.sessions ?? 0) + sessions.size,
    complete: count > 0 && count === reported,
  };
}

export function progressCostRows(attempts = []) {
  const rows = new Map();
  for (const [index, item] of attempts.entries()) {
    const key = item.sessionId || item.key || `unidentified-${index}`;
    const row = rows.get(key) ?? { key, sessionId: item.sessionId ?? null, stages: [], attempts: [] };
    if (item.stage && !row.stages.includes(item.stage)) row.stages.push(item.stage);
    row.attempts.push(item);
    rows.set(key, row);
  }
  return [...rows.values()].map(({ attempts: items, ...row }) => ({ ...row, ...progressCost(items) }));
}

export function progressCostLabel(cost, format) {
  if (!cost.attempts) return "No background generation cost yet";
  const missing = `${cost.unreported} call${cost.unreported === 1 ? "" : "s"} with unavailable cost`;
  if (cost.complete) return format(cost.total);
  return cost.reported || cost.total ? `${format(cost.total)} reported · ${missing}` : missing;
}
