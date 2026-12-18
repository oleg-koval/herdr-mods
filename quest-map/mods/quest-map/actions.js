// Pure: what Mark done, Do it anyway and Undo change. Each returns the next state, the XP events to
// append and the payments to reverse, as data. The caller does the file IO and builds the reversal
// lines with xp.js `reverse`. Inputs are never changed.
import { blockers, undoCascade } from "./order.js";
import { confirmedByCheck, hasCheck, missionStatus } from "./done.js";
import { DEFAULT_RULES, addEvent, isPaid, xpFor } from "./xp.js";

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const asArray = (v) => (Array.isArray(v) ? v : []);
const nonEmpty = (v) => typeof v === "string" && v !== "";

const cleanState = (state) => ({ ...(isObj(state) ? state : {}), marks: isObj(state?.marks) ? { ...state.marks } : {} });
// A no-op. `refusal` is the text to show when the user asked for something that is not allowed.
const nothing = (state, refusal = null) => ({ state: cleanState(state), events: [], reversals: [], cleared: [], toast: null, refusal });

const ctxParts = (ctx) => ({
  missions: asArray(ctx?.missions).filter(isObj),
  doneIds: ctx?.doneIds instanceof Set ? ctx.doneIds : new Set(),
  log: asArray(ctx?.log),
  pastPaid: isObj(ctx?.pastPaid) ? ctx.pastPaid : {},
});

function mark(state, m, ctx, force) {
  const { missions, doneIds, log, pastPaid } = ctxParts(ctx);
  if (!isObj(m) || !nonEmpty(m.id) || doneIds.has(m.id) || missionStatus(m) !== "open") return nothing(state);
  const open = blockers(m, doneIds, new Set(missions.map((x) => x.id)));
  const locked = open.length > 0;
  if (locked && !force) {
    const names = open.map((id) => missions.find((x) => x.id === id)?.name).filter(nonEmpty);
    return nothing(state, `Locked: finish ${names.length > 0 ? names.join(" + ") : "the earlier steps"} first`);
  }

  const next = cleanState(state);
  next.marks[m.id] = "manual";
  const suffix = locked ? " · out of order" : "";
  // A linked mission waits for the checker; only a mission nobody can check earns XP now.
  if (hasCheck(m)) {
    return { state: next, events: [], reversals: [], toast: `Marked. Waiting for the check to confirm.${suffix}`, refusal: null, cleared: [] };
  }
  const ev = {
    id: typeof ctx?.newId === "function" ? ctx.newId() : "",
    ts: ctx?.ts,
    missionId: m.id,
    type: "ticket_done",
    xp: xpFor("ticket_done", { estimate: m.estimate, urgent: m.urgent, partyComplete: false }, ctx?.rules ?? DEFAULT_RULES),
    source: "manual",
    confirmed: true,
  };
  const paid = nonEmpty(ev.ts) && addEvent(log, ev, pastPaid).line !== null;
  const name = typeof m.name === "string" ? m.name : "";
  return {
    state: next,
    events: paid ? [ev] : [],
    reversals: [],
    toast: `Done: ${name}${paid ? ` · +${ev.xp} XP` : ""}${suffix}`,
    refusal: null,
    cleared: [],
  };
}

export const applyMark = (state, m, ctx) => mark(state, m, ctx, false);
export const applyForce = (state, m, ctx) => mark(state, m, ctx, true);

export function manualPayments(id, log, pastPaid) {
  return Object.keys(DEFAULT_RULES.base).filter((type) => {
    if (!isPaid(log, id, type, pastPaid)) return false;
    const paid = log.findLast((e) => e?.missionId === id && e?.type === type && (e.reverses === undefined || e.reverses === null));
    return paid?.source === "manual";
  });
}

export function applyUndo(state, id, ctx) {
  const { missions, log, pastPaid } = ctxParts(ctx);
  const next = cleanState(state);
  // Only a hand mark can be undone; a mission the checker confirmed stays done.
  const manual = new Set(missions.filter((m) => next.marks[m.id] === "manual" && !confirmedByCheck(m)).map((m) => m.id));
  if (!manual.has(id)) return nothing(state, "Nothing to undo");

  const cleared = undoCascade(id, missions, manual);
  for (const c of cleared) delete next.marks[c];
  const reversals = cleared.flatMap((c) => manualPayments(c, log, pastPaid).map((type) => ({ missionId: c, type })));
  const name = missions.find((m) => m.id === id)?.name ?? "";
  const later = cleared.length - 1;
  const tail = later > 0 ? ` · ${later} later step${later === 1 ? "" : "s"} locked again` : "";
  return { state: next, events: [], reversals, cleared, toast: `Undone: ${name}${tail}`, refusal: null };
}

export function idMaker(runtime = globalThis, clock = Date.now) {
  let n = 0;
  return () => {
    try {
      const id = runtime?.crypto?.randomUUID?.();
      if (nonEmpty(id)) return id;
    } catch {
    }
    return `qm-${Math.floor(Number(clock?.()) || 0).toString(36)}-${++n}`;
  };
}
