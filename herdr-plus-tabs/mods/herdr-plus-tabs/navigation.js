// Derived from herdrdev/herdr-app (defaults/mods/tabs), Apache-2.0. Modified by Reza Abdollahi, 2026. See UPSTREAM.md.
export function locationKey(value) {
  if (!value || typeof value.space !== "string" || !value.space
    || typeof value.tab !== "string" || !value.tab) return null;
  return JSON.stringify([
    value.space,
    value.tab,
    typeof value.pane === "string" ? value.pane : null,
    typeof value.terminal === "string" ? value.terminal : null,
    typeof value.shown === "string" ? value.shown : null,
  ]);
}

export function normalizeLocation(value) {
  const key = locationKey(value);
  if (!key) return null;
  return {
    space: value.space,
    tab: value.tab,
    pane: typeof value.pane === "string" ? value.pane : null,
    terminal: typeof value.terminal === "string" ? value.terminal : null,
    shown: typeof value.shown === "string" ? value.shown : null,
  };
}

export function sameLocation(left, right) {
  const leftKey = locationKey(left);
  return leftKey !== null && leftKey === locationKey(right);
}

export function createNavigationHistory() {
  const back = [];
  const forward = [];
  let current = null;
  let pending = null;

  function observe(value) {
    const next = normalizeLocation(value);
    if (!next) return false;

    if (pending) {
      if (!sameLocation(next, pending)) return false;
      current = next;
      pending = null;
      return true;
    }

    if (!current) {
      current = next;
      return true;
    }
    if (sameLocation(current, next)) return false;

    back.push(current);
    current = next;
    forward.length = 0;
    return true;
  }

  function clean(stack, isAvailable) {
    if (typeof isAvailable !== "function") return;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (!isAvailable(stack[i])) stack.splice(i, 1);
    }
  }

  function canMove(direction, isAvailable) {
    if (pending || (direction !== "back" && direction !== "forward")) return false;
    const stack = direction === "back" ? back : forward;
    clean(stack, isAvailable);
    return stack.length > 0;
  }

  function move(direction, actual, isAvailable) {
    if (pending || (direction !== "back" && direction !== "forward")) return null;
    observe(actual);

    const source = direction === "back" ? back : forward;
    const destination = direction === "back" ? forward : back;
    while (source.length) {
      const target = source.pop();
      if (typeof isAvailable === "function" && !isAvailable(target)) continue;
      if (!current || sameLocation(target, current)) continue;
      destination.push(current);
      current = target;
      pending = target;
      return { ...target };
    }
    return null;
  }

  return {
    observe,
    canMove,
    move,
    snapshot() {
      return {
        current: current ? { ...current } : null,
        back: back.map(item => ({ ...item })),
        forward: forward.map(item => ({ ...item })),
        pending: pending ? { ...pending } : null,
      };
    },
  };
}
