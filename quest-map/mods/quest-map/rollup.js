// Pure: closing a year. Once a year is over its XP log is summed into xp-totals.json along with the
// payments still active, so the new year's empty log cannot pay a confirmed mission a second time.
import { rollupYear } from "./xp.js";

/** The first year the mod could have written an XP log; a totals file with no years starts here. */
export const FIRST_YEAR = 2026;
const MAX_YEARS = 100; // a safety cap on one pass, never reached in practice

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isYear = (v) => Number.isInteger(v) && v > 1900 && v < 10000;

const rolledYears = (totals) =>
  Object.keys(isObj(totals?.years) ? totals.years : {}).map(Number).filter(isYear);

/**
 * The years whose logs still have to be rolled up: every finished year, from `firstYear` up to
 * `currentYear - 1`, that is missing from the totals. A stray year in the file (a wrong clock)
 * does not hide an earlier missing one. The first year the mod existed is the floor, so a first
 * load in that year returns [].
 * @param {{ years?: Record<string, number> } | null} totals
 * @returns {number[]}
 */
export function yearsToRoll(totals, currentYear, firstYear = FIRST_YEAR) {
  if (!isYear(currentYear)) return [];
  const rolled = new Set(rolledYears(totals));
  const out = [];
  for (let y = firstYear; y < currentYear && out.length < MAX_YEARS; y++) if (!rolled.has(y)) out.push(y);
  return out;
}

/**
 * Why XP must not be written in `year`, or null. Payments need totals that cover every finished
 * year (`paid` carries what was paid before) and that could be read.
 * @returns {null | "corrupt" | "behind"}
 */
export function xpBlock(totals, corrupt, year) {
  if (corrupt === true) return "corrupt";
  return yearsToRoll(totals, year).length > 0 ? "behind" : null;
}

/**
 * The totals after closing `year` with its log. A year already rolled is left alone, so running the
 * rollup again changes nothing. Inputs are not changed; other keys of the totals file are kept.
 * @returns {{ years: Record<string, number>, paid: Record<string, number> }}
 */
export function applyRollup(totals, year, log) {
  const base = isObj(totals) ? totals : {};
  const years = isObj(base.years) ? base.years : {};
  const paid = isObj(base.paid) ? base.paid : {};
  if (Object.hasOwn(years, String(year))) return { ...base, years: { ...years }, paid: { ...paid } };
  const closed = rollupYear(Array.isArray(log) ? log : [], paid);
  return { ...base, years: { ...years, [year]: closed.total }, paid: closed.paid };
}
