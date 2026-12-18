import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_RULES, xpFor, level, addEvent, reverse, isPaid, rollupYear, lifetimeXp, parseLog, logFile, weekXp } from "./xp.js";

const ev = (over = {}) => ({ id: "e1", ts: "2026-12-08T10:00:00Z", missionId: "AB-12", type: "ticket_done", xp: 40, source: "checker", confirmed: true, ...over });

test("base values and the size bonus", () => {
  assert.equal(xpFor("ticket_done", {}), 40);
  assert.equal(xpFor("ticket_done", { estimate: 3 }), 50);
  assert.equal(xpFor("pr_merged", { estimate: 5 }), 45);
});
test("the size bonus bands: under 2 or none 0, 2 to 4 is 0.25, 5 or more 0.5", () => {
  assert.equal(xpFor("ticket_done", { estimate: 1 }), 40);
  assert.equal(xpFor("ticket_done", { estimate: null }), 40);
  assert.equal(xpFor("ticket_done", { estimate: 2 }), 50);
  assert.equal(xpFor("ticket_done", { estimate: 4 }), 50);
  assert.equal(xpFor("ticket_done", { estimate: 5 }), 60);
});
test("explicit nulls on optional fields read as absent; the result is rounded", () => {
  assert.equal(xpFor("reply_sent", { estimate: null, urgent: null, partyComplete: null }), 10);
  assert.equal(xpFor("reply_sent", { estimate: 3 }), 13);
  assert.equal(xpFor("ticket_done", null), 40);
});
test("party and urgent add 0.25 each and the total is capped at 2", () => {
  assert.equal(xpFor("ticket_done", { estimate: 5, partyComplete: true, urgent: true }), 80);
  assert.equal(xpFor("ticket_done", { estimate: 13, partyComplete: true, urgent: true }), 80);
  assert.equal(xpFor("ticket_done", { partyComplete: true }), 50);
  assert.equal(xpFor("ticket_done", { estimate: 5, partyComplete: true, urgent: true }, { ...DEFAULT_RULES, cap: 1.5 }), 60);
});
test("an unknown event type pays nothing", () => {
  assert.equal(xpFor("nope", { estimate: 5 }), 0);
});
test("level is 1 + floor(xp / 150)", () => {
  assert.deepEqual([0, 149, 150, 300].map((x) => level(x)), [1, 1, 2, 3]);
});
test("the same (mission, event type) pays once", () => {
  const first = addEvent([], ev());
  assert.ok(first.line);
  assert.equal(addEvent(first.log, { ...ev(), id: "e2" }).line, null);
  assert.equal(addEvent(first.log, { ...ev(), id: "e2" }).log.length, 1);
});
test("addEvent returns one JSON line and does not mutate the input log", () => {
  const log = [];
  const r = addEvent(log, ev());
  assert.equal(log.length, 0);
  assert.deepEqual(JSON.parse(r.line), ev());
  assert.equal(r.line.includes("\n"), false);
});
test("a PR merge and a ticket done on one mission both pay", () => {
  const a = addEvent([], ev({ ts: "t" }));
  assert.ok(addEvent(a.log, ev({ id: "e2", ts: "t", type: "pr_merged", xp: 30 })).line);
});
test("undo appends a reversal; redo pays again; lifetime nets to one payment", () => {
  let r = addEvent([], ev({ ts: "t" }));
  r = reverse(r.log, "AB-12", "ticket_done", "e2", "t");
  assert.equal(lifetimeXp({}, r.log), 0);
  r = addEvent(r.log, ev({ id: "e3", ts: "t" }));
  assert.equal(lifetimeXp({}, r.log), 40);
});
test("reverse appends xp -N with reverses, and is a no-op when nothing is paid", () => {
  const paid = addEvent([], ev()).log;
  const r = reverse(paid, "AB-12", "ticket_done", "e2", "2026-12-09T08:00:00Z");
  const last = JSON.parse(r.line);
  assert.equal(last.xp, -40);
  assert.equal(last.reverses, "e1");
  assert.equal(last.id, "e2");
  assert.equal(r.log.length, 2);
  assert.equal(r.log[0].reverses, undefined);
  const again = reverse(r.log, "AB-12", "ticket_done", "e9", "t");
  assert.equal(again.line, null);
  assert.equal(again.log.length, 2);
  assert.equal(reverse([], "AB-12", "ticket_done", "e9", "t").line, null);
});
test("isPaid: a reversed event is unpaid, and a reversal line is never itself 'paid'", () => {
  const paid = addEvent([], ev()).log;
  assert.equal(isPaid(paid, "AB-12", "ticket_done"), true);
  assert.equal(isPaid(paid, "AB-12", "pr_merged"), false);
  assert.equal(isPaid(paid, "AB-99", "ticket_done"), false);
  const undone = reverse(paid, "AB-12", "ticket_done", "e2", "t").log;
  assert.equal(isPaid(undone, "AB-12", "ticket_done"), false);
});
test("finished years collapse into totals and still count toward lifetime", () => {
  const y25 = addEvent([], ev({ ts: "2025-12-30T10:00:00Z", missionId: "AB-1" })).log;
  const closed = rollupYear(y25);
  assert.equal(closed.total, 40);
  assert.deepEqual(closed.paid, { "AB-1|ticket_done": 40 });
  assert.equal(lifetimeXp({ "2025": closed.total }, []), 40);
});
test("lifetime adds past years and the current log", () => {
  const cur = addEvent([], ev()).log;
  assert.equal(lifetimeXp({ "2024": 100, "2025": 60 }, cur), 200);
  assert.deepEqual(rollupYear([]), { total: 0, paid: {} });
});
test("parseLog skips corrupt lines and logFile is one file per year", () => {
  assert.equal(parseLog('{"id":"a","xp":5}\nnot json\n').length, 1);
  assert.equal(parseLog('{"id":"a"}\n\n[1]\nnull\n"s"\n{"id":"b"}').length, 2);
  assert.equal(parseLog("").length, 0);
  assert.equal(logFile(2026), "xp-log-2026.jsonl");
});
test("weekXp sums the events of one local ISO week, reversals included", () => {
  const log = [
    ev({ id: "a", ts: new Date(2026, 11, 7, 9).toISOString(), xp: 40 }),
    ev({ id: "b", ts: new Date(2026, 11, 13, 22).toISOString(), missionId: "AB-2", xp: 30 }),
    ev({ id: "c", ts: new Date(2026, 11, 14, 1).toISOString(), missionId: "AB-3", xp: 20 }),
    ev({ id: "d", ts: new Date(2026, 11, 8, 9).toISOString(), missionId: "AB-2", xp: -30, reverses: "b" }),
  ];
  assert.equal(weekXp(log, "2026-W50"), 40);
  assert.equal(weekXp(log, "2026-W51"), 20);
  assert.equal(weekXp(log, "2026-W49"), 0);
  assert.equal(weekXp([...log, { id: "x", ts: "garbage", xp: 99 }], "2026-W50"), 40);
});


test("paid state replays in order: a later redo with a reused id is still one payment", () => {
  let r = addEvent([], ev({ id: "k" }));
  r = reverse(r.log, "AB-12", "ticket_done", "u1", "t");
  r = addEvent(r.log, ev({ id: "k2" }));
  assert.ok(r.line);
  assert.equal(addEvent(r.log, ev({ id: "k3" })).line, null);
  assert.equal(lifetimeXp({}, r.log), 40);
});
test("a reversal only unpays its own (mission, type), whatever ids say", () => {
  let r = addEvent([], ev({ id: "a" }));
  r = addEvent(r.log, ev({ id: "b", missionId: "AB-2" }));
  r = reverse(r.log, "AB-2", "ticket_done", "u1", "t");
  assert.equal(isPaid(r.log, "AB-12", "ticket_done"), true);
  assert.equal(isPaid(r.log, "AB-2", "ticket_done"), false);
  assert.equal(JSON.parse(r.line).missionId, "AB-2");
});
test("a double undo cannot subtract twice", () => {
  let r = addEvent([], ev());
  r = reverse(r.log, "AB-12", "ticket_done", "u1", "t");
  assert.equal(reverse(r.log, "AB-12", "ticket_done", "u2", "t").line, null);
  assert.equal(lifetimeXp({}, r.log), 0);
});
test("a reversal line for a key that is not active is ignored on replay", () => {
  const log = [{ id: "u0", ts: "t", missionId: "AB-12", type: "ticket_done", xp: -40, reverses: "zz" }];
  assert.equal(isPaid(log, "AB-12", "ticket_done"), false);
  assert.ok(addEvent(log, ev()).line);
});
test("reverses: null is an ordinary payment line", () => {
  assert.equal(isPaid([ev({ reverses: null })], "AB-12", "ticket_done"), true);
});
test("addEvent refuses duplicate ids, pending events and malformed input", () => {
  const log = addEvent([], ev()).log;
  assert.equal(addEvent(log, ev({ missionId: "AB-2" })).line, null);
  assert.equal(addEvent([], ev({ confirmed: false })).line, null);
  assert.equal(addEvent([], ev({ confirmed: undefined })).line, null);
  assert.equal(addEvent([], ev({ missionId: "" })).line, null);
  assert.equal(addEvent([], ev({ missionId: undefined })).line, null);
  assert.equal(addEvent([], ev({ type: "made_up" })).line, null);
  assert.equal(addEvent([], ev({ xp: "40" })).line, null);
  assert.equal(addEvent([], ev({ xp: NaN })).line, null);
  assert.ok(addEvent([], ev({ source: "manual" })).line);
});
test("reverse copies source from the paid event and falls back to checker", () => {
  const r = reverse(addEvent([], ev({ source: "manual" })).log, "AB-12", "ticket_done", "u1", "t");
  assert.equal(JSON.parse(r.line).source, "manual");
  assert.equal(JSON.parse(r.line).confirmed, true);
  const past = reverse([], "AB-12", "ticket_done", "u2", "t", { "AB-12|ticket_done": 40 });
  assert.deepEqual(JSON.parse(past.line), { id: "u2", ts: "t", missionId: "AB-12", type: "ticket_done", xp: -40, reverses: "u2", source: "checker", confirmed: true });
});
test("year boundary: a payment from last year is not paid again", () => {
  const y26 = addEvent([], ev({ ts: "2026-12-30T10:00:00Z" })).log;
  const { paid } = rollupYear(y26);
  assert.equal(isPaid([], "AB-12", "ticket_done", paid), true);
  const seen = addEvent([], ev({ id: "n1", ts: "2027-01-02T10:00:00Z" }), paid);
  assert.equal(seen.line, null);
});
test("year boundary: undo in the new year reverses once, then the key pays exactly once", () => {
  const { paid } = rollupYear(addEvent([], ev({ ts: "2026-12-30T10:00:00Z" })).log);
  let r = reverse([], "AB-12", "ticket_done", "u1", "2027-01-02T10:00:00Z", paid);
  assert.equal(JSON.parse(r.line).xp, -40);
  assert.equal(reverse(r.log, "AB-12", "ticket_done", "u2", "t", paid).line, null);
  r = addEvent(r.log, ev({ id: "n2", ts: "2027-01-03T10:00:00Z" }), paid);
  assert.ok(r.line);
  assert.equal(addEvent(r.log, ev({ id: "n3" }), paid).line, null);
  assert.equal(lifetimeXp({ "2026": 40 }, r.log), 40);
});
test("rollupYear carries pastPaid forward and drops what the year reversed", () => {
  const log = reverse([], "AB-12", "ticket_done", "u1", "t", { "AB-12|ticket_done": 40, "AB-2|pr_merged": 30 }).log;
  const closed = rollupYear(log, { "AB-12|ticket_done": 40, "AB-2|pr_merged": 30 });
  assert.equal(closed.total, -40);
  assert.deepEqual(closed.paid, { "AB-2|pr_merged": 30 });
});
test("lifetimeXp skips non-numeric past totals and non-numeric event xp", () => {
  const cur = [ev(), ev({ id: "x", missionId: "AB-2", xp: "oops" }), ev({ id: "y", missionId: "AB-3", xp: NaN })];
  assert.equal(lifetimeXp({ "2025": "40", "2024": undefined, "2023": NaN, "2022": 10 }, cur), 50);
});
test("a NaN or string estimate gets no size bonus", () => {
  assert.equal(xpFor("ticket_done", { estimate: NaN }), 40);
  assert.equal(xpFor("ticket_done", { estimate: "5" }), 40);
});
test("partial rules fall back to the defaults", () => {
  assert.equal(xpFor("ticket_done", { estimate: 5 }, { base: { ticket_done: 100 } }), 150);
  assert.equal(xpFor("ticket_done", {}, { cap: 1.5 }), 40);
  assert.equal(xpFor("ticket_done", { estimate: 5, partyComplete: true, urgent: true }, { cap: 1.5 }), 60);
  assert.equal(xpFor("ticket_done", {}, {}), 40);
  assert.equal(level(300, undefined), 3);
  assert.equal(level(300, NaN), 3);
  assert.equal(level(300, 0), 3);
});
test("level never drops below 1", () => {
  assert.equal(level(-40), 1);
  assert.equal(level(-1000), 1);
});
test("weekXp reads a date-only ts as a local date and skips impossible ones", () => {
  const log = [ev({ id: "a", ts: "2026-12-14", xp: 20 }), ev({ id: "b", ts: "2026-12-13", missionId: "AB-2", xp: 30 }), ev({ id: "c", ts: "2026-02-30", missionId: "AB-3", xp: 99 })];
  assert.equal(weekXp(log, "2026-W51"), 20);
  assert.equal(weekXp(log, "2026-W50"), 30);
});
test("parseLog strips a leading byte-order mark", () => {
  assert.equal(parseLog('\uFEFF{"id":"a"}\n{"id":"b"}\n').length, 2);
});


test("addEvent refuses an event without a non-empty string id", () => {
  assert.equal(addEvent([], ev({ id: undefined })).line, null);
  assert.equal(addEvent([], ev({ id: "" })).line, null);
  assert.equal(addEvent([], ev({ id: 7 })).line, null);
  assert.equal(addEvent([], ev({ id: undefined })).log.length, 0);
});
test("reverse refuses a missing id and leaves a pastPaid-only payment paid", () => {
  const past = { "AB-12|ticket_done": 40 };
  const r = reverse([], "AB-12", "ticket_done", undefined, "t", past);
  assert.equal(r.line, null);
  assert.equal(r.log.length, 0);
  assert.equal(isPaid(r.log, "AB-12", "ticket_done", past), true);
  assert.equal(reverse([], "AB-12", "ticket_done", "", "t", past).line, null);
  assert.equal(reverse(addEvent([], ev()).log, "AB-12", "ticket_done", undefined, "t").line, null);
});
test("reverse refuses when the paid event in the log has no usable id", () => {
  const log = [ev({ id: undefined })];
  assert.equal(reverse(log, "AB-12", "ticket_done", "u1", "t").line, null);
});
