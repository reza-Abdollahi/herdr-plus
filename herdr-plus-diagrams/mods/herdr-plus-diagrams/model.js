// Pure logic for agent-diagrams. No "herdr" imports, so node --test can load it.

export const SUPPORTED = ["opencode", "copilot", "claude"];
// Whole sessions go to a large-context summary model before the smaller diagram prompt.
export const MAX_SESSION_CHARS = 160_000;
export const SUMMARY_MODELS = {
  haiku: { id: "github-copilot/claude-haiku-4.5", label: "Haiku" },
  luna: { id: "github-copilot/gpt-6-luna", label: "GPT-6 Luna" },
};
export const DEFAULT_SUMMARY_MODEL = SUMMARY_MODELS.haiku.id;

export function providerOf(agent, term) {
  const keys = [agent?.program?.key, agent?.app, term?.status?.app, term?.report?.app];
  for (const k of keys) {
    const v = String(k ?? "").toLowerCase();
    if (v === "claude" || v === "claude-code") return "claude";
    if (SUPPORTED.includes(v)) return v;
  }
  for (const a of term?.foreground?.argv ?? []) {
    const base = String(a).split("/").pop().toLowerCase();
    if (SUPPORTED.includes(base)) return base;
  }
  return null;
}

/** An explicit session ID on the agent's command line, if any. */
export function sessionIdFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    const eq = /^--(?:resume|session|session-id)=(.+)$/.exec(a);
    if (eq) return eq[1];
    if (["-s", "--session", "--session-id", "-r", "--resume"].includes(a)) {
      const next = argv[i + 1];
      if (typeof next === "string" && next && !next.startsWith("-")) return next;
    }
  }
  return null;
}

/**
 * The agent this panel follows: the focused terminal if it is an agent in the shown tab,
 * else the one remembered for this tab, else the only agent in the tab. Never an agent
 * from another tab, and never an arbitrary one of several.
 */
export function pickTarget(focus, agents, remembered) {
  const tab = focus?.tab;
  if (!tab) return { agent: null, reason: "no-tab" };
  const inTab = agents.filter((a) => a.tab === tab);
  const byAddr = (addr) => inTab.find((a) => a.address === addr) ?? null;
  const hit = byAddr(focus.terminal) ?? byAddr(focus.agent) ?? byAddr(remembered);
  if (hit) return { agent: hit, reason: "focused" };
  if (inTab.length === 1) return { agent: inTab[0], reason: "only" };
  return { agent: null, reason: inTab.length ? "several" : "none" };
}

export const isFinished = (status) => status === "idle" || status === "done";

export function bindingFingerprint(term) {
  return JSON.stringify([term?.created_ms, term?.foreground?.pid, term?.title, term?.foreground?.argv]);
}

export function incompleteState(attempts, maxAttempts) {
  return attempts >= maxAttempts
    ? { state: "limit", limit: "incomplete" }
    : { state: "incomplete" };
}

export function replaceQueued(previous, next, signatures) {
  if (previous && previous.target.key !== next.target.key) delete signatures[previous.target.key];
  return next;
}

/** Text to send: the whole turn when it fits, else the final message, else refuse. */
export function answerText(extract, limit) {
  if (extract.answer && extract.answer.length <= limit) return { text: extract.answer, note: null };
  if (extract.final && extract.final.length <= limit) {
    return { text: extract.final, note: "The turn was long, so only its final message is explained." };
  }
  return { text: null, note: `The answer is longer than ${limit} characters. Paste the part you want explained.` };
}

/** A whole-session source must stay whole; never silently fall back to its last answer. */
export function sourceText(extract, scope, limit, sessionLimit = MAX_SESSION_CHARS) {
  if (scope !== "session") return answerText(extract, limit);
  const text = typeof extract.answer === "string" ? extract.answer : "";
  if (!text.trim()) return { text: null, note: "The session does not contain any text to explain." };
  if (text.length <= sessionLimit) return { text, note: null };
  return { text: null, note: `The whole session is longer than ${sessionLimit} characters, the summarizer input limit. Choose an answer or paste a smaller part.` };
}

export function sameSelection(a, b) {
  if (a?.scope === "session" || b?.scope === "session") {
    return a?.scope === "session" && b?.scope === "session" && a.sessionId === b.sessionId;
  }
  return a?.id === b?.id && a?.sessionId === b?.sessionId;
}

export function targetKey(machine, address) {
  return `${machine ?? ""}/${address}`;
}

export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
