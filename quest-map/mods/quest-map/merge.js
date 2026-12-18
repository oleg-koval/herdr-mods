// Pure: combine the day's feed, the checker's status and the user's saved state into the one shape
// every view reads. Never throws: a missing or malformed part is treated as absent.
import { missionId } from "./ids.js";
import { validateFeed } from "./shapes.js";
import { breakCycles } from "./order.js";
import { EMPTY_STATE, needsDecision } from "./carry.js";

/**
 * @typedef {{ id: string, name: string, goal: string, after: string[], today: boolean, side: boolean, rank: number | null, links: (import("./shapes.js").Link & { state: string | null })[], party: { who: string, part: string, done?: boolean, you?: boolean }[] | null, estimate: number | null, urgent: boolean, replyOwed: boolean, assignee: string | null, reviewers: string[], carried: number, needsDecision: boolean, markedDone: boolean }} Mission
 * @typedef {{ empty: boolean, goals: import("./carry.js").Goal[], missions: Mission[], checkedAt: string | null, sources: Record<string, "ok"|"off"|"fail">, stale: boolean, cycle: boolean }} Merged
 */

export const LOOSE_ENDS = "loose-ends";
const STALE_MS = 30 * 60_000;
const SOURCE_KEYS = ["linear", "github", "slack", "email"];
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const asObj = (v) => (isObj(v) ? v : {});
const asArray = (v) => (Array.isArray(v) ? v : []);
const asString = (v) => (typeof v === "string" ? v : null);

// Own-property read, so an id such as "constructor" can never hit the prototype.
const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);

function cleanState(state) {
  const s = asObj(state);
  return {
    pinned: asArray(s.pinned).filter((id) => typeof id === "string" && id !== LOOSE_ENDS),
    handGoals: asArray(s.handGoals).filter((g) => isObj(g) && typeof g.id === "string" && g.id !== "" && g.id !== LOOSE_ENDS),
    marks: asObj(s.marks),
    moved: asObj(s.moved),
    carried: asObj(s.carried),
    dropped: asObj(s.dropped),
    later: asObj(s.later),
  };
}

// A mission with no id and no usable link still needs an id that is the same on every merge, or
// its marks, carry count and drop would be lost. Project and name are all such a mission has.
const fallbackId = (raw) => `feed:${raw.project?.id ?? "none"}/${raw.name.trim().toLowerCase().replace(/\s+/g, " ")}`;

// Feed missions in feed order with their ids; a later duplicate id, a dropped mission and a mission
// parked until a later date are left out.
function liveMissions(feed, state) {
  const seen = new Set();
  const out = [];
  for (const raw of feed ? feed.missions : []) {
    const id = missionId(raw, () => fallbackId(raw));
    const until = own(state.later, id);
    const parked = typeof until === "string" && LOCAL_DATE.test(until) && feed.date < until;
    if (seen.has(id) || own(state.dropped, id) === true || parked) continue;
    seen.add(id);
    out.push({ id, raw });
  }
  return out;
}

function linkState(link, status) {
  const links = asObj(status?.links);
  for (const key of [link.href, link.key, link.thread, link.page]) {
    const state = typeof key === "string" ? asString(asObj(own(links, key)).state) : null;
    if (state !== null) return state;
  }
  return asString(link.state);
}

// When the state of a link was last good: only a recorded time string, never invented.
function linkAsOf(link, status) {
  const links = asObj(status?.links);
  for (const key of [link.href, link.key, link.thread, link.page]) {
    const entry = typeof key === "string" ? asObj(own(links, key)) : {};
    if (asString(entry.state) !== null) return asString(entry.lastGood);
  }
  return null;
}

function buildMission({ id, raw }, ctx) {
  const side = raw.side === true;
  const carried = Number.isFinite(own(ctx.state.carried, id)) ? ctx.state.carried[id] : 0;
  const project = raw.project?.id;
  const moved = own(ctx.state.moved, id);
  const pick = (goalId) => (typeof goalId === "string" && ctx.goalIds.has(goalId) ? goalId : null);
  const mission = {
    id,
    name: raw.name,
    goal: pick(moved) ?? pick(project) ?? LOOSE_ENDS,
    after: side ? [] : asArray(raw.blockedBy).filter((b) => ctx.known.has(b)),
    today: raw.today === true,
    side,
    rank: Number.isFinite(raw.rank) ? raw.rank : null,
    links: asArray(raw.links).map((l) => {
      const asOf = linkAsOf(l, ctx.status);
      return { ...l, state: linkState(l, ctx.status), ...(asOf !== null ? { asOf } : {}) };
    }),
    party: Array.isArray(raw.party) ? raw.party.map((p) => ({ ...p })) : null,
    estimate: Number.isFinite(raw.estimate) ? raw.estimate : null,
    urgent: raw.urgent === true,
    replyOwed: raw.replyOwed === true,
    assignee: asString(raw.assignee),
    reviewers: [...asArray(raw.reviewers)],
    carried,
  };
  return { ...mission, needsDecision: needsDecision(mission), markedDone: own(ctx.state.marks, id) === "manual" };
}

// The owner's goals.json, applied by quest-feed, writes projects with a "goal:" id. That table is a
// standing pin, so those projects are goals without pinning; any other project still needs a pin.
const TABLE_GOAL = /^goal:/;

function baseGoals(state, live) {
  const nameOf = (projectId) => live.find((m) => m.raw.project?.id === projectId)?.raw.project.name ?? projectId;
  const pinned = state.pinned.map((id) => ({ id, name: nameOf(id), tag: "", source: "linear-project" }));
  const hand = state.handGoals.map((g) => ({ id: g.id, name: asString(g.name) ?? g.id, tag: asString(g.tag) ?? "", source: "hand" }));
  const table = live
    .map((m) => m.raw.project)
    .filter((p) => typeof p?.id === "string" && TABLE_GOAL.test(p.id) && typeof p.name === "string")
    .map((p) => ({ id: p.id, name: p.name, tag: "", source: "table" }));
  const seen = new Set();
  return [...pinned, ...hand, ...table].filter((g) => !seen.has(g.id) && seen.add(g.id));
}

function finishGoal(goal, missions) {
  const mine = missions.filter((m) => m.goal === goal.id);
  return {
    ...goal,
    order: mine.some((m) => m.after.length > 0) ? "steps" : "any",
    cycle: breakCycles(mine).cycle,
  };
}

const asClock = (v) => (v instanceof Date ? v.getTime() : v);

// Every source key is present; anything but ok/off is reported as fail.
function cleanSources(raw) {
  const given = asObj(raw);
  const clean = (v) => (v === undefined || v === "off" ? "off" : v === "ok" ? "ok" : "fail");
  return Object.fromEntries(SOURCE_KEYS.map((k) => [k, clean(given[k])]));
}

/** @returns {Merged} */
export function merge(input) {
  const { feed: rawFeed, status: rawStatus, state: rawState } = asObj(input);
  const feed = validateFeed(rawFeed).ok ? rawFeed : null;
  const status = isObj(rawStatus) ? rawStatus : null;
  const state = cleanState(rawState ?? EMPTY_STATE);
  const now = Number.isFinite(asClock(input?.now)) ? asClock(input.now) : Date.now();

  const live = liveMissions(feed, state);
  const bases = baseGoals(state, live);
  const ctx = { state, status, known: new Set(live.map((m) => m.id)), goalIds: new Set([...bases.map((g) => g.id), LOOSE_ENDS]) };
  const missions = live.map((m) => buildMission(m, ctx));

  const loose = missions.some((m) => m.goal === LOOSE_ENDS)
    ? [{ id: LOOSE_ENDS, name: "Loose ends", tag: "", source: "loose-ends" }]
    : [];
  const goals = [...bases, ...loose].map((g) => finishGoal(g, missions));

  const checkedAt = asString(status?.checkedAt);
  const checkedMs = checkedAt === null ? NaN : Date.parse(checkedAt);
  return {
    empty: missions.length === 0,
    goals,
    missions,
    checkedAt,
    sources: cleanSources(status?.sources),
    // A checkedAt that is unparsable or in the future cannot be trusted, so it counts as stale.
    stale: checkedAt !== null && !(checkedMs <= now && now - checkedMs <= STALE_MS),
    cycle: goals.some((g) => g.cycle) || breakCycles(missions).cycle,
  };
}
