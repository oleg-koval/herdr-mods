import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY_STATE, bumpCarry, needsDecision, isoWeekKey } from "./carry.js";

test("carry re-exports isoWeekKey from week.js", () => {
  assert.equal(isoWeekKey("2026-12-07"), "2026-W50");
});

test("bumpCarry bumps once per new week and asks for a decision at 2", () => {
  const s0 = { ...EMPTY_STATE, weekSeen: "2026-W48", carried: { "AB-1": 1 } };
  const s1 = bumpCarry(s0, "2026-12-07");
  assert.equal(s1.carried["AB-1"], 2);
  assert.equal(s1.weekSeen, "2026-W50");
  assert.equal(bumpCarry(s1, "2026-12-09").carried["AB-1"], 2);
  assert.equal(needsDecision({ carried: 2 }), true);
  assert.equal(needsDecision({ carried: 1 }), false);
  assert.equal(needsDecision({ carried: 0 }), false);
});

test("bumpCarry does not mutate its input and keeps the other state fields", () => {
  const s0 = { ...EMPTY_STATE, weekSeen: "2026-W49", carried: { "AB-1": 0, "AB-2": 3 }, pinned: ["P1"] };
  const snapshot = structuredClone(s0);
  const s1 = bumpCarry(s0, "2026-12-07");
  assert.deepEqual(s0, snapshot);
  assert.deepEqual(s1.carried, { "AB-1": 1, "AB-2": 4 });
  assert.deepEqual(s1.pinned, ["P1"]);
  assert.notEqual(s1.carried, s0.carried);
});

test("bumpCarry only records the week the first time: nothing has carried yet", () => {
  const s1 = bumpCarry({ ...EMPTY_STATE, carried: { "AB-1": 0 } }, "2026-12-07");
  assert.equal(s1.weekSeen, "2026-W50");
  assert.equal(s1.carried["AB-1"], 0);
});

test("EMPTY_STATE has every State field and is frozen against accidental edits", () => {
  assert.deepEqual(Object.keys(EMPTY_STATE).sort(), ["carried", "dropped", "handGoals", "later", "marks", "moved", "options", "pending", "pinned", "weekSeen"]);
  assert.throws(() => EMPTY_STATE.pinned.push("x"), TypeError);
});

test("bumpCarry ignores a feed from an earlier or the same week and never rewinds weekSeen", () => {
  const s0 = { ...EMPTY_STATE, weekSeen: "2026-W50", carried: { "AB-1": 1 } };
  const old = bumpCarry(s0, "2026-12-01");
  assert.deepEqual(old, s0);
  assert.equal(old.weekSeen, "2026-W50");
  assert.equal(bumpCarry(old, "2026-12-09").carried["AB-1"], 1);
  assert.equal(bumpCarry(s0, "2026-12-14").carried["AB-1"], 2);
  assert.equal(bumpCarry(s0, "2026-12-14").weekSeen, "2026-W51");
});

test("bumpCarry compares week keys across a year boundary", () => {
  const s0 = { ...EMPTY_STATE, weekSeen: "2027-W01", carried: { "AB-1": 0 } };
  assert.deepEqual(bumpCarry(s0, "2026-12-28"), s0);
  assert.equal(bumpCarry({ ...s0, weekSeen: "2026-W53" }, "2027-01-04").carried["AB-1"], 1);
});
