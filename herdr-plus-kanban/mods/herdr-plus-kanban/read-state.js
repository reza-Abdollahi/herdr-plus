// Same source as the Agents mod: a chat is unread while its completed turn count is past the `herdr.seen` label.
export function chatReadState(term) {
  if (!term || term.state !== "live" || !Number.isInteger(term.turn) || term.turn < 1) return null;
  const seen = Number.parseInt(term.labels?.["herdr.seen"] ?? "0", 10);
  return { turn: term.turn, unread: term.turn > (Number.isFinite(seen) ? seen : 0) };
}
