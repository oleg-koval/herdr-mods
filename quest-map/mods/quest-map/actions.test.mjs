import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMark, applyForce, applyUndo } from "./actions.js";

const TS = "2026-12-08T10:00:00.000Z";
const counter = () => { let n = 0; return () => `id-${++n}`; };
const mk = (id, over = {}) => ({ id, name: `Mission ${id}`, goal: "g", after: [], links: [], estimate: null, urgent: false, markedDone: false, ...over });
const L = (t, state) => ({ t, label: t, state });
const ctxOf = (missions, over = {}) => ({ missions, doneIds: new Set(), log: [], pastPaid: {}, ts: TS, newId: counter(), ...over });
const STATE = { pinned: ["p"], marks: { other: "manual" }, moved: {} };

test("mark on a mission with no links: manual mark and one manual ticket_done event", () => {
  const m = mk("a", { estimate: 3 });
  const r = applyMark(STATE, m, ctxOf([m]));
  assert.deepEqual(r.state.marks, { other: "manual", a: "manual" });
  assert.deepEqual(r.events, [{ id: "id-1", ts: TS, missionId: "a", type: "ticket_done", xp: 50, source: "manual", confirmed: true }]);
  assert.deepEqual(r.reversals, []);
  assert.equal(r.toast, "Done: Mission a · +50 XP");
  assert.deepEqual(r.state.pinned, ["p"]);
});
test("mark on a mission with a checked link only marks it: pending, no XP", () => {
  for (const link of [L("pr", "open"), L("linear", "todo"), L("slack", "waiting"), L("email", "waiting")]) {
    const m = mk("a", { links: [link] });
    const r = applyMark(STATE, m, ctxOf([m]));
    assert.equal(r.state.marks.a, "manual");
    assert.deepEqual(r.events, []);
    assert.equal(r.toast, "Marked. Waiting for the check to confirm.");
  }
});
test("notion, task and herdr links count as no links: the mark pays XP", () => {
  const m = mk("a", { links: [L("notion", null), L("herdr", null), L("task", null)] });
  const r = applyMark(STATE, m, ctxOf([m]));
  assert.equal(r.events.length, 1);
});
test("mark does not pay a key that is already paid", () => {
  const m = mk("a");
  const log = [{ id: "e", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "manual", confirmed: true }];
  const r = applyMark(STATE, m, ctxOf([m], { log }));
  assert.equal(r.state.marks.a, "manual");
  assert.deepEqual(r.events, []);
  assert.equal(r.toast, "Done: Mission a");
});
test("mark is refused while locked; do it anyway works and says out of order", () => {
  const a = mk("a");
  const b = mk("b", { after: ["a"] });
  const ctx = ctxOf([a, b]);
  const refused = applyMark(STATE, b, ctx);
  assert.equal(refused.state.marks.b, undefined);
  assert.deepEqual(refused.events, []);
  assert.equal(refused.toast, null);
  const r = applyForce(STATE, b, ctxOf([a, b]));
  assert.equal(r.state.marks.b, "manual");
  assert.equal(r.events.length, 1);
  assert.equal(r.toast, "Done: Mission b · +40 XP · out of order");
  const linked = mk("c", { after: ["a"], links: [L("pr", "open")] });
  const rl = applyForce(STATE, linked, ctxOf([a, linked]));
  assert.equal(rl.toast, "Marked. Waiting for the check to confirm. · out of order");
  assert.deepEqual(rl.events, []);
});
test("do it anyway on an unlocked mission behaves like mark without the suffix", () => {
  const a = mk("a");
  const r = applyForce(STATE, a, ctxOf([a]));
  assert.equal(r.toast, "Done: Mission a · +40 XP");
});
test("mark on a mission that is already done or pending changes nothing", () => {
  const done = mk("a", { links: [L("linear", "done")] });
  const pending = mk("b", { links: [L("pr", "open")], markedDone: true });
  for (const [m, ids] of [[done, ["a"]], [pending, []]]) {
    const r = applyMark(STATE, m, ctxOf([done, pending], { doneIds: new Set(ids) }));
    assert.deepEqual(r.state, STATE);
    assert.deepEqual(r.events, []);
    assert.equal(r.toast, null);
  }
});
test("undo clears the mark and the manual marks of its dependents, and asks to reverse their manual payments", () => {
  const a = mk("a", { markedDone: true });
  const b = mk("b", { after: ["a"], markedDone: true });
  const c = mk("c", { after: ["b"], markedDone: true });
  const d = mk("d", { after: ["a"] });
  const marks = { a: "manual", b: "manual", c: "manual", other: "manual" };
  const log = ["a", "b"].map((id) => ({ id: `e-${id}`, ts: TS, missionId: id, type: "ticket_done", xp: 40, source: "manual", confirmed: true }));
  const r = applyUndo({ ...STATE, marks }, "a", ctxOf([a, b, c, d], { doneIds: new Set(["a", "b", "c"]), log }));
  assert.deepEqual(r.state.marks, { other: "manual" });
  assert.deepEqual(r.reversals, [{ missionId: "a", type: "ticket_done" }, { missionId: "b", type: "ticket_done" }]);
  assert.deepEqual(r.events, []);
  assert.equal(r.toast, "Undone: Mission a · 2 later steps locked again");
});
test("undo of a single later step says 1 later step", () => {
  const a = mk("a", { markedDone: true });
  const b = mk("b", { after: ["a"], markedDone: true });
  const r = applyUndo({ marks: { a: "manual", b: "manual" } }, "a", ctxOf([a, b], { doneIds: new Set(["a", "b"]) }));
  assert.equal(r.toast, "Undone: Mission a · 1 later step locked again");
});
test("undo without dependents has the short toast and no reversal when nothing was paid", () => {
  const a = mk("a", { links: [L("pr", "open")], markedDone: true });
  const r = applyUndo({ marks: { a: "manual" } }, "a", ctxOf([a]));
  assert.deepEqual(r.state.marks, {});
  assert.deepEqual(r.reversals, []);
  assert.equal(r.toast, "Undone: Mission a");
});
test("undo leaves dependents confirmed by the check alone, and never reverses a checker payment", () => {
  const a = mk("a", { markedDone: true });
  const b = mk("b", { after: ["a"], links: [L("linear", "done")], markedDone: true });
  const log = [
    { id: "e1", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "manual", confirmed: true },
    { id: "e2", ts: TS, missionId: "b", type: "ticket_done", xp: 40, source: "checker", confirmed: true },
  ];
  const r = applyUndo({ marks: { a: "manual", b: "manual" } }, "a", ctxOf([a, b], { doneIds: new Set(["a", "b"]), log }));
  assert.deepEqual(r.state.marks, { b: "manual" });
  assert.deepEqual(r.reversals, [{ missionId: "a", type: "ticket_done" }]);
  assert.equal(r.toast, "Undone: Mission a");
});
test("undo does not reverse a payment that was already reversed or that came from the checker", () => {
  const a = mk("a", { markedDone: true });
  const log = [
    { id: "e1", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "manual", confirmed: true },
    { id: "e2", ts: TS, missionId: "a", type: "ticket_done", xp: -40, reverses: "e1", source: "manual", confirmed: true },
  ];
  assert.deepEqual(applyUndo({ marks: { a: "manual" } }, "a", ctxOf([a], { log })).reversals, []);
  const checker = [{ id: "e1", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "checker", confirmed: true }];
  assert.deepEqual(applyUndo({ marks: { a: "manual" } }, "a", ctxOf([a], { log: checker })).reversals, []);
});
test("undo of a mission with no manual mark or confirmed by the check changes nothing", () => {
  const a = mk("a", { links: [L("linear", "done")], markedDone: true });
  const r = applyUndo({ marks: { a: "manual" } }, "a", ctxOf([a], { doneIds: new Set(["a"]) }));
  assert.deepEqual(r.state.marks, { a: "manual" });
  assert.equal(r.toast, null);
  const none = applyUndo({ marks: {} }, "zzz", ctxOf([a]));
  assert.deepEqual(none.state.marks, {});
  assert.equal(none.toast, null);
  assert.deepEqual(none.reversals, []);
});
test("mark then undo then mark nets one payment through the log", () => {
  const m = mk("a");
  const first = applyMark({ marks: {} }, m, ctxOf([m]));
  const log = [...first.events];
  const undone = applyUndo(first.state, "a", ctxOf([{ ...m, markedDone: true }], { doneIds: new Set(["a"]), log }));
  assert.deepEqual(undone.reversals, [{ missionId: "a", type: "ticket_done" }]);
});
test("inputs are never mutated", () => {
  const a = mk("a");
  const b = mk("b", { after: ["a"], markedDone: true });
  const state = { marks: { b: "manual" }, pinned: ["p"] };
  const ctx = ctxOf([a, b]);
  const snap = JSON.stringify([state, a, b, ctx.log]);
  applyMark(state, a, ctx);
  applyForce(state, b, ctx);
  applyUndo(state, "b", ctx);
  assert.equal(JSON.stringify([state, a, b, ctx.log]), snap);
});
test("hostile inputs: null state, null mission, missing ctx, junk marks", () => {
  const a = mk("a");
  assert.equal(applyMark(null, a, ctxOf([a])).state.marks.a, "manual");
  assert.deepEqual(applyMark(STATE, null, ctxOf([a])).events, []);
  assert.equal(applyMark(STATE, null, ctxOf([a])).toast, null);
  assert.equal(applyMark(STATE, {}, ctxOf([a])).toast, null);
  assert.equal(applyMark(STATE, a, undefined).state.marks.a, "manual");
  assert.deepEqual(applyMark(STATE, a, undefined).events, []);
  assert.equal(applyUndo(undefined, "a", undefined).toast, null);
  assert.equal(applyUndo({ marks: "nope" }, "a", ctxOf([a])).toast, null);
  assert.equal(applyForce({ marks: [1, 2] }, a, ctxOf([a])).state.marks.a, "manual");
});
test("no timestamp, no event: the mark still lands", () => {
  const a = mk("a");
  const r = applyMark(STATE, a, ctxOf([a], { ts: undefined }));
  assert.equal(r.state.marks.a, "manual");
  assert.deepEqual(r.events, []);
});

import { idMaker } from "./actions.js";

test("idMaker: uses randomUUID when the runtime has it, else a clock and counter that never repeat", () => {
  const withUuid = idMaker({ crypto: { randomUUID: () => "uuid-1" } }, () => 5);
  assert.equal(withUuid(), "uuid-1");
  const fallback = idMaker({}, () => 1000);
  const [a, b] = [fallback(), fallback()];
  assert.notEqual(a, b);
  assert.match(a, /^qm-[0-9a-z]+-1$/);
  assert.equal(typeof idMaker(undefined, undefined)(), "string");
  assert.equal(idMaker({ crypto: { randomUUID: () => "" } }, () => 1)().startsWith("qm-"), true);
  assert.equal(idMaker({ crypto: { randomUUID: () => { throw new Error("x"); } } }, () => 1)().startsWith("qm-"), true);
});

test("a refused mark names what to finish first, and changes nothing", () => {
  const a = mk("a");
  const b = mk("b", { after: ["a"] });
  const c = mk("c", { after: ["a", "b"] });
  const r = applyMark(STATE, c, ctxOf([a, b, c]));
  assert.equal(r.toast, null);
  assert.equal(r.refusal, "Locked: finish Mission a + Mission b first");
  assert.deepEqual(r.events, []);
  assert.deepEqual(r.state.marks, STATE.marks);
});

test("undo with nothing to undo says so; a plain no-op has no refusal text", () => {
  const a = mk("a", { links: [L("linear", "done")], markedDone: true });
  const r = applyUndo({ marks: {} }, "a", ctxOf([a]));
  assert.equal(r.refusal, "Nothing to undo");
  assert.equal(r.toast, null);
  const done = mk("d", { links: [L("linear", "done")] });
  assert.equal(applyMark(STATE, done, ctxOf([done], { doneIds: new Set(["d"]) })).refusal, null);
  assert.equal(applyMark(STATE, null, ctxOf([])).refusal, null);
});

test("an action that works has no refusal", () => {
  const a = mk("a");
  assert.equal(applyMark(STATE, a, ctxOf([a])).refusal, null);
  assert.equal(applyUndo({ marks: { a: "manual" } }, "a", ctxOf([a])).refusal, null);
});

import { manualPayments } from "./actions.js";

test("applyUndo reports every mission it cleared (the cascade), nothing when refused", () => {
  const a = mk("a");
  const b = mk("b", { after: ["a"] });
  const r = applyUndo({ marks: { a: "manual", b: "manual" } }, "a", ctxOf([a, b]));
  assert.deepEqual([...r.cleared].sort(), ["a", "b"]);
  assert.deepEqual(applyUndo({ marks: {} }, "a", ctxOf([a, b])).cleared, []);
});

test("manualPayments: the types of a mission whose latest active payment came from a hand mark", () => {
  const man = [{ id: "e1", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "manual", confirmed: true }];
  const chk = [{ id: "e2", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "checker", confirmed: true }];
  assert.deepEqual(manualPayments("a", man, {}), ["ticket_done"]);
  assert.deepEqual(manualPayments("a", chk, {}), []);
  assert.deepEqual(manualPayments("a", [], {}), []);
});
