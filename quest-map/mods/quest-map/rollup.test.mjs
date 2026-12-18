import { test } from "node:test";
import assert from "node:assert/strict";
import { yearsToRoll, applyRollup, xpBlock, FIRST_YEAR } from "./rollup.js";
import { eventsFor } from "./reconcile.js";
import { lifetimeXp, parseLog } from "./xp.js";

const TOTALS = { years: {}, paid: {} };
const ev = (id, missionId, type, xp, extra = {}) => ({ id, ts: "2026-03-01T10:00:00Z", missionId, type, xp, source: "checker", confirmed: true, ...extra });

test("yearsToRoll: nothing to roll in the first year, or with a missing totals file", () => {
  assert.deepEqual(yearsToRoll(TOTALS, FIRST_YEAR), []);
  assert.deepEqual(yearsToRoll(null, FIRST_YEAR), []);
  assert.deepEqual(yearsToRoll(undefined, 2026), []);
});

test("yearsToRoll: from the first year after the last rolled one up to the year before this", () => {
  assert.deepEqual(yearsToRoll({ years: { 2026: 90 }, paid: {} }, 2027), []);
  assert.deepEqual(yearsToRoll({ years: { 2026: 90 }, paid: {} }, 2028), [2027]);
  assert.deepEqual(yearsToRoll({ years: { 2026: 90 }, paid: {} }, 2030), [2027, 2028, 2029]);
  // every finished year that is missing, not only the ones after the highest rolled one
  assert.deepEqual(yearsToRoll({ years: { 2026: 1, 2028: 5 }, paid: {} }, 2030), [2027, 2029]);
});

test("yearsToRoll: an empty totals file starts at the first year the mod existed", () => {
  assert.deepEqual(yearsToRoll(TOTALS, 2027), [2026]);
  assert.deepEqual(yearsToRoll(TOTALS, 2028), [2026, 2027]);
});

test("yearsToRoll ignores a year key that is not a year and refuses unusable years", () => {
  assert.deepEqual(yearsToRoll({ years: { abc: 1, 2026: 1 }, paid: {} }, 2028), [2027]);
  assert.deepEqual(yearsToRoll(TOTALS, NaN), []);
  assert.deepEqual(yearsToRoll(TOTALS, "2027"), []);
  assert.deepEqual(yearsToRoll({ years: "nope" }, 2027), [2026]);
  assert.deepEqual(yearsToRoll(TOTALS, 99999).length < 200, true);
});

test("applyRollup adds the year total and the payments still active", () => {
  const log = [ev("e1", "m1", "pr_merged", 30), ev("e2", "m2", "ticket_done", 40), ev("e3", "m2", "ticket_done", -40, { reverses: "e2" })];
  const next = applyRollup({ years: { 2025: 10 }, paid: { "old|pr_merged": 30 } }, 2026, log);
  assert.deepEqual(next, { years: { 2025: 10, 2026: 30 }, paid: { "old|pr_merged": 30, "m1|pr_merged": 30 } });
});

test("applyRollup does not change its input and keeps unknown keys; rolling a year twice is a no-op", () => {
  const totals = { years: { 2025: 10 }, paid: {}, note: "keep" };
  const frozen = JSON.parse(JSON.stringify(totals));
  const once = applyRollup(totals, 2026, [ev("e1", "m1", "pr_merged", 30)]);
  assert.deepEqual(totals, frozen);
  assert.equal(once.note, "keep");
  const twice = applyRollup(once, 2026, [ev("e1", "m1", "pr_merged", 30), ev("e9", "m9", "pr_merged", 30)]);
  assert.deepEqual(twice, once);
});

test("applyRollup copes with an empty or missing totals object and log", () => {
  assert.deepEqual(applyRollup(null, 2026, []), { years: { 2026: 0 }, paid: {} });
  assert.deepEqual(applyRollup({ years: { 2026: 5 } }, 2027, undefined), { years: { 2026: 5, 2027: 0 }, paid: {} });
});

test("a 2026 payment rolled at 2027: the same mission pays nothing in 2027 and lifetime XP stays right", () => {
  const log2026 = parseLog(JSON.stringify(ev("e1", "m1", "pr_merged", 30)));
  const merged = { missions: [{ id: "m1", links: [{ t: "pr", state: "merged" }] }] };
  const done = new Set(["m1"]);
  // 2027 load without a rollup: everything is paid again.
  assert.equal(eventsFor(merged, done, [], {}, "2027-01-01T00:00:00Z", () => "x1").length, 1);
  const totals = applyRollup(TOTALS, 2026, log2026);
  assert.deepEqual(yearsToRoll(totals, 2027), []);
  assert.deepEqual(eventsFor(merged, done, [], totals.paid, "2027-01-01T00:00:00Z", () => "x2"), []);
  assert.equal(lifetimeXp(totals.years, []), 30);
});

test("yearsToRoll: a stray future year in the totals does not stop 2026 from rolling", () => {
  assert.deepEqual(yearsToRoll({ years: { 2031: 5 }, paid: {} }, 2027), [2026]);
  assert.deepEqual(yearsToRoll({ years: { 2027: 5 }, paid: {} }, 2028), [2026]);
  assert.deepEqual(yearsToRoll({ years: { 2026: 1, 2031: 5 }, paid: {} }, 2028), [2027]);
});

test("xpBlock: nothing blocks when the totals cover every finished year", () => {
  assert.equal(xpBlock({ years: {}, paid: {} }, false, 2026), null);
  assert.equal(xpBlock(null, false, 2026), null);
  assert.equal(xpBlock({ years: { 2026: 3 }, paid: {} }, false, 2027), null);
});

test("xpBlock: a finished year missing from the totals is 'behind'; unreadable totals are 'corrupt'", () => {
  assert.equal(xpBlock(null, false, 2027), "behind");
  assert.equal(xpBlock({ years: {}, paid: {} }, false, 2027), "behind");
  assert.equal(xpBlock({ years: { 2027: 1 }, paid: {} }, false, 2028), "behind");
  assert.equal(xpBlock(null, true, 2026), "corrupt");
  assert.equal(xpBlock({ years: { 2026: 1 }, paid: {} }, true, 2027), "corrupt");
});
