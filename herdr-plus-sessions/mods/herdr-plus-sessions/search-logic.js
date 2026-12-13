export function sessionKey(s) {
  return `${s.machine ?? ""}:${s.provider}:${s.id}`;
}

export function parseSearchQuery(rawQuery) {
  const raw = String(rawQuery ?? "").trim().toLowerCase();
  const queryRequiresStarred = /\bis:starred\b/.test(raw);
  const q = raw.replace(/\bis:starred\b/g, " ").replace(/\s+/g, " ").trim();
  return { q, queryRequiresStarred };
}

export function buildStarredByMachine(starredMap) {
  const byMachine = new Map();
  if (!starredMap || typeof starredMap !== "object" || Array.isArray(starredMap)) {
    return byMachine;
  }
  const seen = new Map();
  for (const snap of Object.values(starredMap)) {
    if (!snap || typeof snap !== "object" || !snap.id || !snap.provider) continue;
    const m = snap.machine ?? null;
    if (!byMachine.has(m)) {
      byMachine.set(m, []);
      seen.set(m, new Set());
    }
    const idKey = `${snap.provider}:${snap.id}`;
    if (!seen.get(m).has(idKey)) {
      seen.get(m).add(idKey);
      byMachine.get(m).push({ provider: snap.provider, id: snap.id });
    }
  }
  return byMachine;
}

export function mergeAllSessions(baseSessions, contentMatchedSessions, starredMap, includeContentMatched) {
  const byKey = new Map();
  for (const s of baseSessions ?? []) {
    if (s && s.id && s.provider) {
      byKey.set(sessionKey(s), s);
    }
  }
  if (includeContentMatched) {
    for (const s of contentMatchedSessions ?? []) {
      if (s && s.id && s.provider) {
        const k = sessionKey(s);
        if (!byKey.has(k)) {
          byKey.set(k, s);
        }
      }
    }
  }
  if (starredMap && typeof starredMap === "object" && !Array.isArray(starredMap)) {
    for (const [k, snap] of Object.entries(starredMap)) {
      if (!byKey.has(k) && snap && typeof snap === "object" && snap.id && snap.provider) {
        byKey.set(k, snap);
      }
    }
  }
  return [...byKey.values()].sort((a, b) => (b.created_ms || 0) - (a.created_ms || 0));
}

export function filterSessions(allSessions, filterState, context) {
  const {
    provider = "all",
    onlyRemote = false,
    onlyStarred = false,
    onlySpace = false,
    onlyOpen = false,
    query = "",
    extendedSearch = false,
    contentMatches = null,
    contentSearchedQuery,
  } = filterState ?? {};
  const {
    starredMap = {},
    openMap = new Map(),
    activeSpace = null,
    spaceCwds = new Set(),
    providerLabels = {},
  } = context ?? {};

  const { q, queryRequiresStarred } = parseSearchQuery(query);

  return (allSessions ?? []).filter((s) => {
    const k = sessionKey(s);
    if (provider !== "all" && s.provider !== provider) return false;
    if (onlyRemote && !s.machine) return false;
    if ((onlyStarred || queryRequiresStarred) && !starredMap?.[k]) return false;
    if (onlySpace) {
      if (!activeSpace) return false;
      const inSpace = openMap?.get(k)?.space?.id === activeSpace.id
        || ((s.machine ?? null) === (activeSpace.machine ?? null) && Boolean(s.cwd) && spaceCwds?.has(s.cwd));
      if (!inSpace) return false;
    }
    const isOpen = Boolean(openMap?.has(k));
    if (onlyOpen && !isOpen) return false;
    if (!q) return true;
    const provLabel = (providerLabels?.[s.provider] ?? "").toLowerCase();
    const propMatch = (s.title || "").toLowerCase().includes(q)
      || (s.cwd || "").toLowerCase().includes(q)
      || (s.machine || "").toLowerCase().includes(q)
      || provLabel.includes(q);
    if (propMatch) return true;
    const contentQueryMatches = contentSearchedQuery === undefined || contentSearchedQuery === q;
    if (extendedSearch && contentQueryMatches && contentMatches instanceof Map && contentMatches.has(k)) {
      return true;
    }
    return false;
  });
}

export function resetSearchState(state) {
  if (state.debounceTask?.cancel) {
    state.debounceTask.cancel();
  }
  state.debounceTask = null;
  state.searchSeq = (state.searchSeq || 0) + 1;
  state.searchingContent = false;
  state.pendingSearch = null;
  state.contentMatches = new Map();
  state.contentMatchedSessions = [];
  state.contentSearchedQuery = "";
  return state;
}

export function applySearchResponse(state, { seq, query, matches, matchedSessions }) {
  if (!state.extendedSearch || state.searchSeq !== seq || parseSearchQuery(state.query).q !== query) {
    return false;
  }
  state.contentMatches = matches instanceof Map ? matches : new Map();
  state.contentMatchedSessions = Array.isArray(matchedSessions) ? matchedSessions : [];
  state.contentSearchedQuery = query;
  state.searchingContent = false;
  return true;
}

export function finishSearchBatch(state, seq) {
  state.searchInFlight = false;
  if (state.pendingSearch && state.extendedSearch) {
    const next = state.pendingSearch;
    state.pendingSearch = null;
    return next;
  }
  if (state.searchSeq === seq || !state.extendedSearch) {
    state.searchingContent = false;
  }
  return null;
}
