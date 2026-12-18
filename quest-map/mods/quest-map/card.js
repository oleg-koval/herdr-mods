// Pure: everything the mission card shows and offers, derived from one mission and the map's
// context. No kit, no host calls; main.js turns the answer into elements.
import { blockers, nextUp } from "./order.js";
import { confirmedByCheck as confirmed, missionStatus } from "./done.js";
import { KIND_SOURCE, asOfText } from "./sources.js";

/** Link kind to the status source that reports on it; notion, task and herdr have none. */
export const SOURCE_OF = KIND_SOURCE;
const SOURCE_NAME = { linear: "Linear", pr: "GitHub", slack: "Slack", email: "Email", notion: "Notion", task: "Task", herdr: "Herdr" };

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const asArray = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v : "");
const nameOf = (list, id) => str(list.find((x) => x?.id === id)?.name);

function cardLink(raw, sources) {
  const link = isObj(raw) ? raw : {};
  const kind = str(link.t);
  const key = Object.hasOwn(SOURCE_OF, kind) ? SOURCE_OF[kind] : null;
  const sourceState = key === null ? null : isObj(sources) && typeof sources[key] === "string" ? sources[key] : "off";
  return {
    kind,
    label: str(link.label),
    source: SOURCE_NAME[kind] ?? "",
    state: str(link.state) || "unknown",
    down: sourceState !== null && sourceState !== "ok",
    sourceState,
    href: typeof link.href === "string" && link.href !== "" ? link.href : null,
    ...(typeof link.asOf === "string" ? { asOf: link.asOf } : {}),
  };
}

export const linkText = (link, checkedAt, opts = {}) => asOfText(link, { ...opts, checkedAt });

const partyOf = (m, status) =>
  asArray(m.party).filter((p) => isObj(p) && typeof p.who === "string").map((p) => ({
    who: str(p.who),
    part: str(p.part),
    done: p.you === true ? status === "done" : p.done === true,
    you: p.you === true,
  }));

// Tiers may arrive as { tier: {id: n} } (order.js) or as the plain id to step map.
function tierMap(tiersByGoal, goalId) {
  const t = isObj(tiersByGoal) && Object.hasOwn(tiersByGoal, goalId) ? tiersByGoal[goalId] : null;
  return isObj(t?.tier) ? t.tier : isObj(t) ? t : {};
}

function orderLine(m, steps, goalId, tiersByGoal, missions, order) {
  if (m.side === true) return "Side quest · any time";
  const tier = tierMap(tiersByGoal, goalId);
  const step = Number.isFinite(tier[m.id]) ? tier[m.id] : 0;
  if (order === "any" || step === 0) return "Any order";
  const total = steps.reduce((hi, s) => Math.max(hi, Number.isFinite(tier[s.id]) ? tier[s.id] : 0), 0);
  const before = asArray(m.after).map((id) => nameOf(missions, id)).filter((n) => n !== "");
  const unlocks = steps.filter((s) => asArray(s.after).includes(m.id)).map((s) => str(s.name));
  return [
    `Step ${step} of ${total}`,
    before.length > 0 ? `after ${before.join(" + ")}` : "first step",
    unlocks.length > 0 ? `unlocks ${unlocks.join(" + ")}` : "then the goal",
  ].join(" · ");
}

function why(m, status, ctx) {
  if (typeof m.id !== "string" || m.id !== ctx.nextId) return null;
  const party = asArray(m.party).filter(isObj);
  const you = party.find((p) => p.you === true);
  const waiting = status !== "done" && you !== undefined && you.done !== true ? party.find((p) => p.you !== true && p.done === true) : undefined;
  if (waiting) return `${str(waiting.who)} is waiting on your ${str(you.part)}`;
  return m.today === true ? "Planned for today and ready to start" : "Ready to start";
}

const actionsFor = (status, locked, confirmedBy) => {
  if (confirmedBy) return [];
  if (status !== "open") return ["undo"];
  return [locked ? "force" : "mark"];
};

/**
 * @param {object} m a merged mission
 * @param {{ missions: object[], goals: object[], doneIds: Set<string>, nextId: string | null, tiersByGoal: object, sources: object }} ctx
 */
export function cardModel(m, ctx) {
  if (!isObj(m)) return null;
  const missions = asArray(ctx?.missions).filter(isObj);
  const doneIds = ctx?.doneIds instanceof Set ? ctx.doneIds : new Set();
  const goal = asArray(ctx?.goals).find((g) => g?.id === m.goal);
  const status = doneIds.has(m.id) ? "done" : missionStatus(m) === "pending" ? "pending" : "open";
  const open = blockers(m, doneIds, new Set(missions.map((x) => x.id)));
  const locked = status !== "done" && open.length > 0;
  const confirmedBy = status === "done" && confirmed(m);
  const steps = missions.filter((x) => x.goal === m.goal && x.side !== true);
  return {
    title: str(m.name),
    goalName: str(goal?.name),
    orderLine: orderLine(m, steps, m.goal, ctx?.tiersByGoal, missions, goal?.order),
    why: why(m, status, { nextId: ctx?.nextId }),
    links: asArray(m.links).map((l) => cardLink(l, ctx?.sources)),
    party: partyOf(m, status),
    status,
    locked,
    lockedBy: locked ? open.map((id) => nameOf(missions, id)).filter((n) => n !== "") : [],
    confirmedByCheck: confirmedBy,
    outOfOrder: status === "done" && open.length > 0,
    actions: actionsFor(status, locked, confirmedBy),
  };
}

export const isEmptyDay = (missions) => {
  const list = asArray(missions).filter(isObj);
  return list.length > 0 && list.every((m) => m.today !== true);
};

/**
 * Next steps for a day with nothing planned. Side quests are not steps. @returns {{ goalId: string, goalName: string, id: string, name: string }[]}
 */
export function emptyDayList(goals, missions, doneIds, limit = 3) {
  const all = asArray(missions).filter(isObj);
  const done = doneIds instanceof Set ? doneIds : new Set();
  const out = [];
  for (const g of asArray(goals).filter(isObj)) {
    if (out.length >= limit) break;
    const mine = all.filter((m) => m.goal === g.id && m.side !== true);
    const id = nextUp(mine, done, "week");
    const m = mine.find((x) => x.id === id);
    if (m) out.push({ goalId: str(g.id), goalName: str(g.name), id: m.id, name: str(m.name) });
  }
  return out;
}

/**
 * Is this mission on screen in `view` ("week" or "day")? The week shows every mission; today shows
 * the missions planned for today, the done ones, and on a day with nothing planned the steps
 * listed as next steps. Used to close a card when the view changes under it.
 */
export function shownInView(view, missions, goals, doneIds, id) {
  const list = asArray(missions).filter(isObj);
  const m = list.find((x) => x.id === id);
  if (!m) return false;
  if (view !== "day") return true;
  const done = doneIds instanceof Set ? doneIds : new Set();
  if (m.today === true || done.has(id)) return true;
  return isEmptyDay(list) && emptyDayList(goals, list, done).some((n) => n.id === id);
}
