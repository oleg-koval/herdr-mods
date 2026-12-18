import { test } from "node:test";
import assert from "node:assert/strict";
import { eventsFor } from "./reconcile.js";
import { addEvent } from "./xp.js";

const TS = "2026-12-08T10:00:00.000Z";
const counter = () => { let n = 0; return () => `id-${++n}`; };
const m = (id, links, over = {}) => ({ id, name: id, links, estimate: null, urgent: false, replyOwed: false, ...over });
const L = (t, state) => ({ t, label: t, state });
const merged = (missions) => ({ missions });

test("a merged PR pays pr_merged, a done ticket pays ticket_done, in mission order", () => {
  const ms = [m("a", [L("pr", "merged")]), m("b", [L("linear", "done")])];
  const ev = eventsFor(merged(ms), new Set(["a", "b"]), [], {}, TS, counter());
  assert.deepEqual(ev, [
    { id: "id-1", ts: TS, missionId: "a", type: "pr_merged", xp: 30, source: "checker", confirmed: true },
    { id: "id-2", ts: TS, missionId: "b", type: "ticket_done", xp: 40, source: "checker", confirmed: true },
  ]);
});
test("a mission with both a merged PR and a done ticket pays both types", () => {
  const ev = eventsFor(merged([m("a", [L("pr", "merged"), L("linear", "done")])]), new Set(["a"]), [], {}, TS, counter());
  assert.deepEqual(ev.map((e) => e.type), ["pr_merged", "ticket_done"]);
});
test("xp uses the estimate and urgent flag, never the party bonus", () => {
  const ev = eventsFor(merged([m("a", [L("linear", "done")], { estimate: 5, urgent: true })]), new Set(["a"]), [], {}, TS, counter());
  assert.equal(ev[0].xp, 70);
});
test("reply_sent only when the mission owes a reply, for slack answered and email reply_sent", () => {
  const owed = (id, l) => m(id, [l], { replyOwed: true });
  const ev = eventsFor(merged([owed("s", L("slack", "answered")), owed("e", L("email", "reply_sent")), m("n", [L("slack", "answered")]), m("n2", [L("email", "reply_sent")])]), new Set(["s", "e", "n", "n2"]), [], {}, TS, counter());
  assert.deepEqual(ev.map((e) => [e.missionId, e.type, e.xp]), [["s", "reply_sent", 10], ["e", "reply_sent", 10]]);
});
test("a slack and an email link on one mission still pay reply_sent once", () => {
  const ev = eventsFor(merged([m("a", [L("slack", "answered"), L("email", "reply_sent")], { replyOwed: true })]), new Set(["a"]), [], {}, TS, counter());
  assert.equal(ev.length, 1);
});
test("open, waiting and unknown states pay nothing; a done state on the wrong kind pays nothing", () => {
  const ms = [m("a", [L("pr", "open")]), m("b", [L("linear", "in_progress")]), m("c", [L("slack", "waiting")], { replyOwed: true }), m("d", [L("pr", "done")]), m("e", [L("linear", "merged")]), m("f", [L("notion", "done")]), m("g", [L("pr", null)])];
  assert.deepEqual(eventsFor(merged(ms), new Set(ms.map((x) => x.id)), [], {}, TS, counter()), []);
});
test("a mission that is not done (the check says another source decides) pays nothing", () => {
  const ms = [m("a", [L("pr", "open"), L("slack", "answered")], { replyOwed: true })];
  assert.deepEqual(eventsFor(merged(ms), new Set(), [], {}, TS, counter()), []);
});
test("a manual mark alone, without a done link, pays nothing here", () => {
  const ms = [m("a", [], { markedDone: true })];
  assert.deepEqual(eventsFor(merged(ms), new Set(["a"]), [], {}, TS, counter()), []);
});
test("keys already paid in the log or last year are skipped; a reversed payment is not paid", () => {
  const ms = [m("a", [L("pr", "merged")]), m("b", [L("linear", "done")])];
  const log = [{ id: "old", ts: TS, missionId: "a", type: "pr_merged", xp: 30, source: "checker", confirmed: true }];
  assert.deepEqual(eventsFor(merged(ms), new Set(["a", "b"]), log, {}, TS, counter()).map((e) => e.missionId), ["b"]);
  assert.deepEqual(eventsFor(merged(ms), new Set(["a", "b"]), [], { "a|pr_merged": 30 }, TS, counter()).map((e) => e.missionId), ["b"]);
  const reversed = [...log, { id: "r", ts: TS, missionId: "a", type: "pr_merged", xp: -30, reverses: "old", source: "checker", confirmed: true }];
  assert.deepEqual(eventsFor(merged(ms), new Set(["a", "b"]), reversed, {}, TS, counter()).map((e) => e.missionId), ["a", "b"]);
});
test("running it again on the log it produced yields nothing (idempotent)", () => {
  const ms = [m("a", [L("pr", "merged"), L("linear", "done")])];
  const first = eventsFor(merged(ms), new Set(["a"]), [], {}, TS, counter());
  const log = first.reduce((l, e) => addEvent(l, e).log, []);
  assert.equal(log.length, 2);
  assert.deepEqual(eventsFor(merged(ms), new Set(["a"]), log, {}, TS, counter()), []);
});
test("duplicate mission entries and duplicate links produce one event per (mission, type)", () => {
  const dup = m("a", [L("pr", "merged"), L("pr", "merged")]);
  const ev = eventsFor(merged([dup, dup]), new Set(["a"]), [], {}, TS, counter());
  assert.equal(ev.length, 1);
});
test("an empty or repeated id from newId produces no invalid event", () => {
  const ms = [m("a", [L("pr", "merged")]), m("b", [L("pr", "merged")])];
  assert.deepEqual(eventsFor(merged(ms), new Set(["a", "b"]), [], {}, TS, () => ""), []);
  const ev = eventsFor(merged(ms), new Set(["a", "b"]), [], {}, TS, () => "same");
  assert.equal(ev.length, 1);
});
test("deterministic given newId, and inputs are not mutated", () => {
  const ms = [m("a", [L("pr", "merged")])];
  const log = [];
  const done = new Set(["a"]);
  const one = eventsFor(merged(ms), done, log, {}, TS, counter());
  assert.deepEqual(eventsFor(merged(ms), done, log, {}, TS, counter()), one);
  assert.deepEqual(log, []);
  assert.deepEqual([...done], ["a"]);
});
test("hostile inputs: null merged, null links, junk entries, missing newId", () => {
  assert.deepEqual(eventsFor(null, new Set(), [], {}, TS, counter()), []);
  assert.deepEqual(eventsFor({}, new Set(), null, null, TS, counter()), []);
  assert.deepEqual(eventsFor(merged([null, 3, {}, { id: "x", links: null }, { id: "y", links: [null, 4, "s"] }]), new Set(["x", "y"]), [], {}, TS, counter()), []);
  assert.deepEqual(eventsFor(merged([m("a", [L("pr", "merged")])]), new Set(["a"]), [], {}, TS, undefined), []);
  assert.deepEqual(eventsFor(merged([m("a", [L("pr", "merged")])]), undefined, [], {}, TS, counter()), []);
});

import { payChecked } from "./reconcile.js";
import { memio } from "./memio.helper.mjs";
import { parseLog } from "./xp.js";

const LOG = "xp-log-2026.jsonl";
const run = (io, ms, over = {}) =>
  payChecked({ path: LOG, merged: merged(ms), doneIds: new Set(ms.map((x) => x.id)), pastPaid: {}, ts: TS, newId: counter(), io, ...over });

test("payChecked writes each new event as one line and says so", async () => {
  const io = memio();
  const r = await run(io, [m("a", [L("pr", "merged")]), m("b", [L("linear", "done")])]);
  assert.deepEqual(r, { ok: true, wrote: true });
  assert.deepEqual(parseLog(io.files.get(LOG)).map((e) => [e.missionId, e.type, e.xp]), [["a", "pr_merged", 30], ["b", "ticket_done", 40]]);
});

test("two concurrent runs against one log append exactly one line for one merged PR", async () => {
  const io = memio();
  const ms = [m("a", [L("pr", "merged")])];
  const [one, two] = await Promise.all([run(io, ms), run(io, ms)]);
  assert.equal(one.ok && two.ok, true);
  assert.equal(parseLog(io.files.get(LOG)).length, 1);
  assert.equal([one, two].filter((r) => r.wrote).length, 1);
});

test("two windows with their own id makers still pay once", async () => {
  const io = memio();
  const ms = [m("a", [L("pr", "merged")]), m("b", [L("linear", "done")])];
  await Promise.all([run(io, ms, { newId: () => "w1-" + Math.random() }), run(io, ms, { newId: () => "w2-" + Math.random() })]);
  assert.deepEqual(parseLog(io.files.get(LOG)).map((e) => e.missionId).sort(), ["a", "b"]);
});

test("the stale-write retry recomputes against the new text", async () => {
  const io = memio();
  const other = JSON.stringify({ id: "z", ts: TS, missionId: "a", type: "pr_merged", xp: 30, source: "checker", confirmed: true });
  let first = true;
  const racing = {
    read: io.read,
    write: async (p, t, expected) => {
      if (first) { first = false; io.files.set(LOG, `${other}\n`); }
      return io.write(p, t, expected);
    },
  };
  const r = await run(racing, [m("a", [L("pr", "merged")])]);
  assert.deepEqual(r, { ok: true, wrote: false });
  assert.equal(io.files.get(LOG), `${other}\n`);
});

test("a manual payment first, then the checker: the mission is paid once", async () => {
  const manual = JSON.stringify({ id: "m1", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "manual", confirmed: true });
  const io = memio({ [LOG]: `${manual}\n` });
  const r = await run(io, [m("a", [L("linear", "done")])]);
  assert.deepEqual(r, { ok: true, wrote: false });
  assert.equal(io.files.get(LOG), `${manual}\n`);
});

test("a payment from an earlier year (pastPaid) is not paid again; a failing write is reported", async () => {
  const io = memio();
  assert.deepEqual(await run(io, [m("a", [L("pr", "merged")])], { pastPaid: { "a|pr_merged": 30 } }), { ok: true, wrote: false });
  const bad = { read: async () => null, write: async () => { throw new Error("disk full"); } };
  const r = await run(bad, [m("a", [L("pr", "merged")])]);
  assert.equal(r.ok, false);
  assert.equal(r.wrote, false);
  assert.match(r.error, /disk full/);
});
