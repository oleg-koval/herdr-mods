import { test } from "node:test";
import assert from "node:assert/strict";
import { tiers, blockers, undoCascade, nextUp, breakCycles } from "./order.js";

const M = [
  { id: "m1" },
  { id: "m2", after: ["m1"] },
  { id: "m3", after: ["m1"] },
  { id: "m4", after: ["m2", "m3"] },
];

const WITH_PARTY = [
  { id: "plain-first" },
  { id: "today-task", today: true },
  {
    id: "review-pr",
    party: [
      { who: "sam", part: "author", done: true },
      { who: "me", part: "review", you: true },
    ],
  },
];

test("tiers: 1, 2, 2, 3 and parallel steps share a tier", () => {
  assert.deepEqual(tiers(M).tier, { m1: 1, m2: 2, m3: 2, m4: 3 });
});
test("free order gives every mission tier 0", () => {
  assert.deepEqual(tiers(M, { free: true }).tier, { m1: 0, m2: 0, m3: 0, m4: 0 });
});
test("a cycle does not loop: it is reported and treated as any order", () => {
  const r = tiers([{ id: "a", after: ["b"] }, { id: "b", after: ["a"] }]);
  assert.equal(r.cycle, true);
  assert.deepEqual(r.tier, { a: 0, b: 0 });
});
test("a mission depending on a cyclic one still gets a tier", () => {
  const r = tiers([{ id: "a", after: ["b"] }, { id: "b", after: ["a"] }, { id: "c", after: ["a"] }]);
  assert.equal(r.cycle, true);
  assert.deepEqual(r.tier, { a: 0, b: 0, c: 1 });
});
test("a self-loop is a cycle", () => {
  const r = tiers([{ id: "a", after: ["a"] }]);
  assert.equal(r.cycle, true);
  assert.deepEqual(r.tier, { a: 0 });
});
test("m4 is blocked by m2 and m3 until both are done", () => {
  assert.deepEqual(blockers(M[3], new Set(["m1", "m2"])), ["m3"]);
});
test("undo of m1 reopens the done steps that depended on it", () => {
  assert.deepEqual(undoCascade("m1", M, new Set(["m1", "m2", "m4"])), ["m1", "m2", "m4"]);
});
test("undo of a leaf reopens only itself", () => {
  assert.deepEqual(undoCascade("m4", M, new Set(["m1", "m2", "m3", "m4"])), ["m4"]);
});
test("undo does not loop on a cycle", () => {
  const C = [{ id: "a", after: ["b"] }, { id: "b", after: ["a"] }];
  assert.deepEqual(undoCascade("a", C, new Set(["a", "b"])), ["a", "b"]);
});
test("nextUp: a mission someone waits on you for beats today, which beats step order", () => {
  assert.equal(nextUp(WITH_PARTY, new Set(), "week"), "review-pr");
});
test("nextUp: today beats step order when nobody waits on you", () => {
  assert.equal(nextUp(WITH_PARTY.slice(0, 2), new Set(), "week"), "today-task");
});
test("nextUp: lowest tier, then list order, break remaining ties", () => {
  assert.equal(nextUp(M, new Set(), "week"), "m1");
  assert.equal(nextUp(M, new Set(["m1"]), "week"), "m2");
});
test("nextUp ignores locked and done missions and returns null when nothing is ready", () => {
  assert.equal(nextUp(M, new Set(["m1", "m2", "m3", "m4"]), "week"), null);
});
test("nextUp: day view only considers today's missions", () => {
  assert.equal(nextUp(WITH_PARTY, new Set(), "day"), "today-task");
  assert.equal(nextUp(M, new Set(), "day"), null);
});
test("nextUp: nobody waits on you once you are done", () => {
  const ms = [{ id: "a" }, { id: "b", party: [{ who: "sam", part: "author", done: true }, { who: "me", part: "review", you: true, done: true }] }];
  assert.equal(nextUp(ms, new Set(), "week"), "a");
});
test("an after id that is not in the missions list does not lock", () => {
  const ms = [{ id: "a", after: ["ghost"] }];
  assert.deepEqual(blockers(ms[0], new Set(), new Set(["a"])), []);
  assert.deepEqual(tiers(ms).tier, { a: 1 });
  assert.equal(nextUp(ms, new Set(), "week"), "a");
});
test("explicit null after and party do not throw", () => {
  const ms = [{ id: "a", after: null, party: null, today: null }, { id: "b", after: ["a"], party: null }];
  assert.deepEqual(tiers(ms).tier, { a: 1, b: 2 });
  assert.deepEqual(blockers(ms[0], new Set()), []);
  assert.deepEqual(undoCascade("a", ms, new Set(["a", "b"])), ["a", "b"]);
  assert.equal(nextUp(ms, new Set(), "week"), "a");
});

const TRIO = { a: { id: "a", after: ["b", "c"] }, b: { id: "b", after: ["a"] }, c: { id: "c", after: ["b"] } };
test("cycle tiers do not depend on list order", () => {
  for (const order of [["a", "b", "c"], ["c", "a", "b"], ["b", "c", "a"]]) {
    const r = tiers(order.map((id) => TRIO[id]));
    assert.equal(r.cycle, true, order.join());
    assert.deepEqual(r.tier, { a: 0, b: 0, c: 0 }, order.join());
  }
});
test("tiers survive a 5000-step chain without overflowing the stack", () => {
  const chain = Array.from({ length: 5000 }, (_, i) => ({ id: `s${i}`, after: i ? [`s${i - 1}`] : [] }));
  const r = tiers(chain);
  assert.equal(r.cycle, false);
  assert.equal(r.tier.s4999, 5000);
});
test("breakCycles drops after entries inside a cycle, keeps outside ones, and flags it", () => {
  const ms = [{ id: "o" }, { id: "x", after: ["y", "o"] }, { id: "y", after: ["x"] }, { id: "s", after: ["s"] }, { id: "d", after: ["x"] }];
  const r = breakCycles(ms);
  assert.equal(r.cycle, true);
  assert.deepEqual(r.missions, [{ id: "o" }, { id: "x", after: ["o"] }, { id: "y", after: [] }, { id: "s", after: [] }, { id: "d", after: ["x"] }]);
  assert.deepEqual(ms[1].after, ["y", "o"], "input is not mutated");
});
test("breakCycles on an acyclic list reports no cycle and equal missions", () => {
  const r = breakCycles(M);
  assert.equal(r.cycle, false);
  assert.deepEqual(r.missions, M);
});
test("nextUp treats a cycle as any order: the first candidate by normal order wins", () => {
  const ms = [{ id: "x", after: ["y"] }, { id: "y", after: ["x"] }];
  assert.equal(nextUp(ms, new Set(), "week"), "x");
  assert.equal(nextUp([...ms].reverse(), new Set(), "week"), "y");
  assert.equal(nextUp(ms, new Set(["x"]), "week"), "y");
});
test("a mission behind a cycle stays locked until the cycle is done", () => {
  const ms = [{ id: "d", after: ["x"] }, { id: "x", after: ["y"] }, { id: "y", after: ["x"] }];
  assert.equal(nextUp(ms, new Set(), "week"), "x");
  assert.equal(nextUp(ms, new Set(["x", "y"]), "week"), "d");
});
test("ids that match Object.prototype names work", () => {
  const ms = [{ id: "constructor" }, { id: "toString", after: ["constructor"] }, { id: "__proto__", after: ["toString"] }];
  assert.deepEqual(Object.entries(tiers(ms).tier), [["constructor", 1], ["toString", 2], ["__proto__", 3]]);
  assert.deepEqual(blockers(ms[1], new Set()), ["constructor"]);
  assert.equal(nextUp(ms, new Set(), "week"), "constructor");
  assert.equal(nextUp(ms, new Set(["constructor"]), "week"), "toString");
});
