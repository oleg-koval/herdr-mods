// Pure: what a key press means on the map. No host imports; main.js feeds it key names and acts
// on the answers. `canonicalKey` turns the host's lower-case names ("escape", "left") into the
// names used here; letters pass through and are compared case-insensitively.

const MIN_STEP = 8; // a neighbour must lie at least this far in the key's direction (px)
const CROSS_WEIGHT = 2; // drifting off the key's axis costs double

const HOST_KEYS = {
  escape: "Escape",
  enter: "Enter",
  tab: "Tab",
  left: "ArrowLeft",
  right: "ArrowRight",
  up: "ArrowUp",
  down: "ArrowDown",
};

const DIRECTION = {
  ArrowLeft: { axis: "x", sign: -1, cross: "y" },
  ArrowRight: { axis: "x", sign: 1, cross: "y" },
  ArrowUp: { axis: "y", sign: -1, cross: "x" },
  ArrowDown: { axis: "y", sign: 1, cross: "x" },
};

// Letters and symbols are matched lower-cased; the named keys keep their one spelling.
const PLAIN = { w: "week", t: "today", "+": "zoom-in", "=": "zoom-in", "-": "zoom-out", 0: "fit", n: "open-next" };
const CLOSE_KEYS = ["m", "tab", "escape-only"];

export function canonicalKey(hostKey) {
  if (typeof hostKey !== "string") return null;
  return Object.hasOwn(HOST_KEYS, hostKey) ? HOST_KEYS[hostKey] : hostKey;
}

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const usable = (n) => n !== null && typeof n === "object" && typeof n.id === "string" && finite(n.x) && finite(n.y);

// Nearest node strictly in the key's direction, or null at the edge, for an unknown current id or
// for anything that is not an arrow key. Ties go to the smaller id so the answer never depends on
// the order of the list.
export function moveFocus(nodes, currentId, key) {
  const dir = Object.hasOwn(DIRECTION, key) ? DIRECTION[key] : null;
  if (!dir || !Array.isArray(nodes)) return null;
  const from = nodes.find((n) => usable(n) && n.id === currentId);
  if (!from) return null;
  const scored = nodes
    .filter((n) => usable(n) && n.id !== from.id && (n[dir.axis] - from[dir.axis]) * dir.sign >= MIN_STEP)
    .map((n) => ({ id: n.id, score: (n[dir.axis] - from[dir.axis]) * dir.sign + CROSS_WEIGHT * Math.abs(n[dir.cross] - from[dir.cross]) }));
  if (scored.length === 0) return null;
  const best = scored.reduce((a, b) => (b.score < a.score || (b.score === a.score && b.id < a.id) ? b : a));
  return best.id;
}

// What a key does. `state.closeKey` picks the extra key that closes the map; Esc always does, and
// closes an open card first. An unreadable setting means the default, "m".
export function keyAction(key, state) {
  if (typeof key !== "string") return null;
  const k = key.toLowerCase();
  const closeKey = CLOSE_KEYS.includes(state?.closeKey) ? state.closeKey : "m";
  if (k === "escape") return state?.cardOpen === true ? "close-card" : "close-map";
  if (k === "m" || k === "tab") return k === closeKey ? "close-map" : null;
  return Object.hasOwn(PLAIN, k) ? PLAIN[k] : null;
}

export function focusables(goals, byGoal, lanes) {
  if (!Array.isArray(goals) || !byGoal || !lanes?.goals) return [];
  return goals.flatMap((g) =>
    (byGoal[g.id] ?? []).flatMap((m) => {
      const at = lanes.goals[g.id]?.pos?.[m.id];
      return at && finite(at.x) && finite(at.y) ? [{ id: m.id, x: at.x, y: at.y }] : [];
    }));
}
