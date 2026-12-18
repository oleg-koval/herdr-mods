// Pure: the persisted State default and carry-over counting. A mission "carries" when it is still
// open as a later ISO week begins; two carries ask the user to decide (do it, move it, drop it).
import { isoWeekKey } from "./week.js";

export { isoWeekKey } from "./week.js";

/**
 * @typedef {{ id: string, name: string, tag: string, order: "steps"|"any", source: "linear-project"|"hand"|"table"|"loose-ends", cycle: boolean }} Goal
 * @typedef {{ pinned: string[], handGoals: Goal[], marks: Record<string, "manual">, moved: Record<string, string>, carried: Record<string, number>, weekSeen: string, dropped: Record<string, true>, later: Record<string, string>, pending: Record<string, true>, options: Record<string, unknown> }} State
 */

const freeze = (o) => Object.freeze(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "object" ? Object.freeze(v) : v])));

/** @type {State} */
export const EMPTY_STATE = freeze({
  pinned: [],
  handGoals: [],
  marks: {},
  moved: {},
  carried: {},
  weekSeen: "",
  dropped: {},
  later: {},
  pending: {},
  options: {},
});

export const CARRY_LIMIT = 2;

export const needsDecision = (m) => m.carried >= CARRY_LIMIT;

// The caller seeds `carried[id] = 0` when a mission first appears, so every id in `carried` was
// open at the last feed. The first week ever seen only records itself: nothing has carried yet.
// An impossible `feedDate` throws RangeError (from isoWeekKey); the caller validated the feed.
export function bumpCarry(state, feedDate) {
  const week = isoWeekKey(feedDate);
  // Week keys sort as text across the year boundary. An older feed never rewinds weekSeen.
  if (state.weekSeen !== "" && week <= state.weekSeen) return state;
  const carried = state.weekSeen === ""
    ? { ...state.carried }
    : Object.fromEntries(Object.entries(state.carried).map(([id, n]) => [id, n + 1]));
  return { ...state, carried, weekSeen: week };
}
