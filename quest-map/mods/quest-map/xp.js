// Pure: XP rules and the append-only log. The log is a list of events; "paid" is derived from it,
// and undo appends a reversal instead of editing a line. Callers do the file IO with `line`.
import { isoWeekKey } from "./week.js";

export const DEFAULT_RULES = {
  base: { ticket_done: 40, pr_merged: 30, review_given: 20, reply_sent: 10 },
  perLevel: 150,
  cap: 2,
};

const isNum = (v) => Number.isFinite(v);

const sizeBonus = (estimate) => {
  if (!isNum(estimate) || estimate < 2) return 0;
  return estimate < 5 ? 0.25 : 0.5;
};

// xp-rules.json is hand-edited, so any part of it may be missing: fall back per field.
const rulesOf = (rules) => ({
  base: rules?.base ?? DEFAULT_RULES.base,
  cap: isNum(rules?.cap) ? rules.cap : DEFAULT_RULES.cap,
  perLevel: isNum(rules?.perLevel) && rules.perLevel > 0 ? rules.perLevel : DEFAULT_RULES.perLevel,
});

export function xpFor(type, m, rules = DEFAULT_RULES) {
  const { base, cap } = rulesOf(rules);
  if (typeof base[type] !== "number") return 0;
  const multiplier = Math.min(
    cap,
    1 + sizeBonus(m?.estimate) + (m?.partyComplete ? 0.25 : 0) + (m?.urgent ? 0.25 : 0),
  );
  return Math.round(base[type] * multiplier);
}

export const level = (xp, perLevel) => Math.max(1, 1 + Math.floor(xp / rulesOf({ perLevel }).perLevel));

export const logFile = (year) => `xp-log-${year}.jsonl`;

// One bad line must not lose the rest of the year. A BOM would hide the first line.
export function parseLog(text) {
  const events = [];
  for (const line of String(text ?? "").replace(/^\uFEFF/, "").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const v = JSON.parse(line);
      if (v !== null && typeof v === "object" && !Array.isArray(v)) events.push(v);
    } catch {
    }
  }
  return events;
}

const keyOf = (missionId, type) => `${missionId}|${type}`;
const isReversal = (e) => e.reverses !== undefined && e.reverses !== null;

// Replay the log in order on top of last year's still-active payments. A payment line makes its
// (mission, type) key active; a reversal line removes its own key (ignored when not active).
// addEvent refuses a key that is already active, so a reused id or a re-seen event pays nothing.
function activeMap(log, pastPaid = {}) {
  const active = new Map(Object.entries(pastPaid ?? {}).filter(([, xp]) => isNum(xp)));
  for (const e of log) {
    const key = keyOf(e.missionId, e.type);
    if (isReversal(e)) active.delete(key);
    else if (isNum(e.xp)) active.set(key, e.xp);
  }
  return active;
}

export const isPaid = (log, missionId, type, pastPaid = {}) => activeMap(log, pastPaid).has(keyOf(missionId, type));

const nonEmpty = (v) => typeof v === "string" && v !== "";

const validEvent = (log, ev) =>
  ev?.confirmed === true &&
  nonEmpty(ev.id) &&
  nonEmpty(ev.missionId) &&
  Object.hasOwn(DEFAULT_RULES.base, ev.type) &&
  isNum(ev.xp) &&
  !log.some((e) => e.id === ev.id);

// Event ids must be unique per event: callers generate a uuid, never `${missionId}:${type}`. The
// duplicate-id check only sees the log it is given (the current year), so it cannot catch reuse
// across years.
export function addEvent(log, ev, pastPaid = {}) {
  if (!validEvent(log, ev) || isPaid(log, ev.missionId, ev.type, pastPaid)) return { log, line: null };
  return { log: [...log, ev], line: JSON.stringify(ev) };
}

export function reverse(log, missionId, type, id, ts, pastPaid = {}) {
  const xp = activeMap(log, pastPaid).get(keyOf(missionId, type));
  if (xp === undefined) return { log, line: null };
  const paid = log.findLast((e) => !isReversal(e) && e.missionId === missionId && e.type === type);
  const reverses = paid ? paid.id : id;
  // A reversal without a real id, or one that points at no id, would be replayed as a payment.
  if (!nonEmpty(id) || !nonEmpty(reverses)) return { log, line: null };
  const reversal = {
    id, ts, missionId, type, xp: -xp,
    reverses,
    source: paid?.source ?? "checker",
    confirmed: true,
  };
  return { log: [...log, reversal], line: JSON.stringify(reversal) };
}

const sumXp = (log) => log.reduce((total, e) => total + (isNum(e.xp) ? e.xp : 0), 0);

export const rollupYear = (log, pastPaid = {}) => ({
  total: sumXp(log),
  paid: Object.fromEntries(activeMap(log, pastPaid)),
});

export const lifetimeXp = (pastYears, current) =>
  Object.values(pastYears ?? {}).reduce((total, n) => total + (isNum(n) ? n : 0), 0) + sumXp(current);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// A date-only ts is a local date; an unreadable or impossible ts belongs to no week and must not throw.
const inWeek = (e, weekKey) => {
  try {
    const when = typeof e.ts === "string" && DATE_ONLY.test(e.ts) ? e.ts : new Date(e.ts);
    return isoWeekKey(when) === weekKey;
  } catch {
    return false;
  }
};

export const weekXp = (log, weekKey) => sumXp(log.filter((e) => inWeek(e, weekKey)));
