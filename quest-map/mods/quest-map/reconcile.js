// Pure: the XP events the checker's answers earn. A link the checker reports as finished pays once
// per (mission, event type); the caller appends the events to the log. Nothing here touches files.
import { addEvent, parseLog, xpFor } from "./xp.js";
import { isDoneState } from "./status.js";
import { appendIfNew } from "./store.js";

// Link kind to the event it earns. A reply is paid only when start-of-day marked it as owed.
const EARNS = {
  pr: { type: "pr_merged", needsReplyOwed: false },
  linear: { type: "ticket_done", needsReplyOwed: false },
  slack: { type: "reply_sent", needsReplyOwed: true },
  email: { type: "reply_sent", needsReplyOwed: true },
};

const asArray = (v) => (Array.isArray(v) ? v : []);

function typesFor(m) {
  const types = [];
  for (const l of asArray(m?.links)) {
    const rule = typeof l?.t === "string" && Object.hasOwn(EARNS, l.t) ? EARNS[l.t] : null;
    if (!rule || !isDoneState(l, l.state)) continue;
    if (rule.needsReplyOwed && m.replyOwed !== true) continue;
    if (!types.includes(rule.type)) types.push(rule.type);
  }
  return types;
}

/**
 * @param {{ missions: object[] }} merged
 * @param {Set<string>} doneIds missions the check shows done
 * @param {object[]} log this year's events
 * @param {Record<string, number>} pastPaid keys still paid from earlier years
 * @param {string} ts timestamp for the new events
 * @param {() => string} newId a fresh unique id per call
 * @returns {object[]} events to append, in mission order
 */
export function eventsFor(merged, doneIds, log, pastPaid, ts, newId) {
  if (!(doneIds instanceof Set) || typeof newId !== "function") return [];
  let current = asArray(log);
  const out = [];
  for (const m of asArray(merged?.missions)) {
    if (typeof m?.id !== "string" || !doneIds.has(m.id)) continue;
    for (const type of typesFor(m)) {
      const ev = {
        id: newId(),
        ts,
        missionId: m.id,
        type,
        xp: xpFor(type, { estimate: m.estimate, urgent: m.urgent, partyComplete: false }),
        source: "checker",
        confirmed: true,
      };
      // addEvent refuses a paid key, a reused id and an event without an id; keep only what it takes.
      const next = addEvent(current, ev, pastPaid ?? {});
      if (next.line === null) continue;
      current = next.log;
      out.push(ev);
    }
  }
  return out;
}

/**
 * Pay what the checker shows done, deciding "already paid" from the log text as it is when the
 * write happens (and again on the single retry), so two overlapping runs or two windows cannot
 * both append the same payment. All new events go in one write.
 * @param {{ path: string, merged: object, doneIds: Set<string>, pastPaid: Record<string, number>, ts: string, newId: () => string, io: object }} a
 * @returns {Promise<{ ok: boolean, wrote: boolean, error?: string }>}
 */
export async function payChecked({ path, merged, doneIds, pastPaid, ts, newId, io }) {
  const r = await appendIfNew(path, (text) => {
    const events = eventsFor(merged, doneIds, parseLog(text), pastPaid, ts, newId);
    return events.length === 0 ? null : events.map((e) => JSON.stringify(e)).join("\n");
  }, io);
  return r.ok ? { ok: true, wrote: r.appended } : { ok: false, wrote: false, error: r.error };
}
