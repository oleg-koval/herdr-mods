import { test } from "node:test";
import assert from "node:assert/strict";
import { isoWeekKey } from "./week.js";

test("ISO weeks start on Monday", () => {
  assert.equal(isoWeekKey("2026-12-07"), "2026-W50");
  assert.equal(isoWeekKey("2026-12-13"), "2026-W50");
  assert.equal(isoWeekKey("2026-12-14"), "2026-W51");
});

test("the Thursday rule decides the week-year at the boundaries", () => {
  assert.equal(isoWeekKey("2026-01-01"), "2026-W01");
  assert.equal(isoWeekKey("2025-12-29"), "2026-W01");
  assert.equal(isoWeekKey("2026-12-31"), "2026-W53");
  assert.equal(isoWeekKey("2027-01-03"), "2026-W53");
  assert.equal(isoWeekKey("2027-01-04"), "2027-W01");
});

test("a YYYY-MM-DD string is a local date and a Date is read in local time", () => {
  assert.equal(isoWeekKey(new Date(2026, 11, 13, 23, 59)), "2026-W50");
  assert.equal(isoWeekKey(new Date(2026, 11, 14, 0, 0)), "2026-W51");
  assert.equal(isoWeekKey("2026-12-13"), isoWeekKey(new Date(2026, 11, 13)));
});

test("impossible dates throw a RangeError", () => {
  assert.throws(() => isoWeekKey("2026-13-45"), RangeError);
  assert.throws(() => isoWeekKey("2026-02-30"), RangeError);
  assert.throws(() => isoWeekKey("2026-00-10"), RangeError);
  assert.throws(() => isoWeekKey(new Date("nope")), RangeError);
  assert.equal(isoWeekKey("2028-02-29"), "2028-W09");
});
