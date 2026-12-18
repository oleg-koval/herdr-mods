import { test } from "node:test";
import assert from "node:assert/strict";
import { performAction, rollupYears, payIfCovered, banners, STATE_NOT_READABLE, XP_PAUSED_TOTALS, XP_PAUSED_ROLLUP, STATE_BANNER, XP_SAVED_MARK_NOT } from "./writes.js";
import { readJsonStrict } from "./store.js";
import { xpBlock } from "./rollup.js";
import { memio } from "./memio.helper.mjs";
import { eventsFor, payChecked } from "./reconcile.js";
import { lifetimeXp, parseLog } from "./xp.js";
import { EMPTY_STATE } from "./carry.js";

const D = "/q";
const TS = "2026-12-08T10:00:00.000Z";
const NOW = new Date(TS);
const counter = () => { let n = 0; return () => `id-${++n}`; };
const mk = (id, over = {}) => ({ id, name: `Mission ${id}`, goal: "g", after: [], links: [], estimate: null, urgent: false, markedDone: false, ...over });
const data = (missions, over = {}) => ({ merged: { missions }, done: new Set(), log: [], totals: { years: {}, paid: {} }, totalsCorrupt: false, ...over });
const act = (io, kind, m, d, over = {}) => performAction({ kind, mission: m, data: d, dir: D, io, now: NOW, newId: counter(), ...over });
const log26 = `${D}/xp-log-2026.jsonl`;
const stateP = `${D}/state.json`;
const BIG = { pinned: ["g1"], handGoals: [{ id: "h" }], carried: { a: 1 }, dropped: { x: true }, options: { theme: "dark" }, later: { y: "2026-W50" }, moved: { z: "2026-12-09" }, weekSeen: "2026-W50", pending: {}, marks: { old: "manual" }, extraFromNewerVersion: { deep: [1, 2] } };

test("a missing state.json starts from the empty state; the mark and the manual XP are written", async () => {
  const io = memio();
  const m = mk("a");
  const r = await act(io, "mark", m, data([m]));
  assert.deepEqual(r, { status: "saved", toast: "Done: Mission a · +40 XP" });
  assert.deepEqual(JSON.parse(io.files.get(stateP)), { ...EMPTY_STATE, marks: { a: "manual" } });
  assert.deepEqual(parseLog(io.files.get(log26)).map((e) => [e.missionId, e.type, e.xp, e.source]), [["a", "ticket_done", 40, "manual"]]);
});

test("a corrupt state.json is never overwritten: truncated JSON, an array, null, a string, a failing read", async () => {
  const m = mk("a");
  for (const bad of ['{"pinned":["g1"],"handGoals":[', "[]", "null", '"text"', "42"]) {
    const io = memio({ [stateP]: bad });
    const r = await act(io, "mark", m, data([m]));
    assert.deepEqual(r, { status: "corrupt", toast: "Could not save: state.json is not readable (left untouched)" }, bad);
    assert.equal(io.writes.length, 0, bad);
    assert.equal(io.files.get(stateP), bad);
    assert.equal(io.files.has(log26), false, "no XP line either");
  }
  const io = memio();
  io.read = async () => { throw new Error("EACCES"); };
  assert.equal((await act(io, "mark", m, data([m]))).status, "corrupt");
  assert.equal(STATE_NOT_READABLE, "Could not save: state.json is not readable (left untouched)");
  for (const kind of ["force", "undo"]) {
    const bad = memio({ [stateP]: "{oops" });
    assert.equal((await act(bad, kind, m, data([m]))).status, "corrupt", kind);
    assert.equal(bad.writes.length, 0);
  }
});

test("every key of state.json survives a mark, an unlock-by-force and an undo; only marks change", async () => {
  const io = memio({ [stateP]: JSON.stringify(BIG) });
  const m = mk("a", { links: [{ t: "linear", label: "L", state: "todo" }] });
  await act(io, "mark", m, data([m]));
  assert.deepEqual(JSON.parse(io.files.get(stateP)), { ...BIG, marks: { old: "manual", a: "manual" } });
  const b = mk("b", { after: ["zzz-open"] });
  const open = mk("zzz-open");
  await act(io, "force", b, data([b, open]));
  assert.deepEqual(JSON.parse(io.files.get(stateP)), { ...BIG, marks: { old: "manual", a: "manual", b: "manual" } });
  const und = mk("a", { links: [{ t: "linear", label: "L", state: "todo" }], markedDone: true });
  const r = await act(io, "undo", und, data([und, b, open]));
  assert.equal(r.status, "saved");
  const out = JSON.parse(io.files.get(stateP));
  const { marks, ...rest } = out;
  const { marks: _m, ...restBig } = BIG;
  assert.deepEqual(rest, restBig);
  assert.equal(marks.a, undefined);
});

test("a state.json changed on disk after the first read is kept: the retry merges into the newer file", async () => {
  const io = memio({ [stateP]: JSON.stringify(BIG) });
  let first = true;
  const racing = {
    read: io.read,
    write: async (p, t, expected) => {
      if (p === stateP && first) { first = false; io.files.set(stateP, JSON.stringify({ ...BIG, pinned: ["changed-by-other"] })); }
      return io.write(p, t, expected);
    },
  };
  const m = mk("a");
  assert.equal((await act(racing, "mark", m, data([m]))).status, "saved");
  const out = JSON.parse(io.files.get(stateP));
  assert.deepEqual(out.pinned, ["changed-by-other"]);
  assert.equal(out.marks.a, "manual");
});

test("a refused action writes nothing and says why", async () => {
  const io = memio({ [stateP]: JSON.stringify(BIG) });
  const a = mk("a");
  const c = mk("c", { after: ["a"] });
  assert.deepEqual(await act(io, "mark", c, data([a, c])), { status: "refused", toast: "Locked: finish Mission a first" });
  assert.deepEqual(await act(io, "undo", a, data([a, c])), { status: "refused", toast: "Nothing to undo" });
  assert.equal(io.writes.length, 0);
});

test("undo reverses a manual payment through the log and clears the mark", async () => {
  const io = memio();
  const m = mk("a");
  await act(io, "mark", m, data([m]));
  const marked = { ...m, markedDone: true };
  const before = parseLog(io.files.get(log26));
  const r = await act(io, "undo", marked, data([marked], { log: before, done: new Set(["a"]) }), { newId: () => "rev-1" });
  assert.equal(r.status, "saved");
  const lines = parseLog(io.files.get(log26));
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[1].xp, lines[1].reverses, lines[1].id], [-40, lines[0].id, "rev-1"]);
  assert.deepEqual(JSON.parse(io.files.get(stateP)).marks, {});
});

test("two overlapping clicks on one link-less mission pay once", async () => {
  const io = memio();
  const m = mk("a");
  const d = data([m]);
  await Promise.all([act(io, "mark", m, d), act(io, "mark", m, d)]);
  assert.equal(parseLog(io.files.get(log26)).length, 1);
});

test("a manual payment, then the checker run: paid once", async () => {
  const io = memio();
  const m = mk("a", { links: [] });
  await act(io, "mark", m, data([m]));
  const checked = { ...m, links: [{ t: "linear", label: "L", state: "done" }] };
  const r = await payChecked({ path: log26, merged: { missions: [checked] }, doneIds: new Set(["a"]), pastPaid: {}, ts: TS, newId: counter(), io });
  assert.equal(r.wrote, false);
  assert.equal(parseLog(io.files.get(log26)).length, 1);
});

test("a corrupt xp-totals.json pauses XP: an action that would write XP is refused with the banner text, nothing written", async () => {
  const io = memio();
  const m = mk("a");
  const r = await act(io, "mark", m, data([m], { totals: null, totalsCorrupt: true }));
  assert.deepEqual(r, { status: "paused", toast: XP_PAUSED_TOTALS });
  assert.equal(io.writes.length, 0);
});

test("with XP paused, marking a linked mission (no XP written) is still allowed", async () => {
  const m = mk("a", { links: [{ t: "linear", label: "L", state: "todo" }] });
  for (const paused of [{ totals: null, totalsCorrupt: true }, { totals: { years: {}, paid: {} } }]) {
    const io = memio();
    const r = await act(io, "mark", m, data([m], paused), { now: new Date("2027-01-02T10:00:00Z") });
    assert.equal(r.status, "saved");
    assert.equal(io.files.has(`${D}/xp-log-2027.jsonl`), false);
    assert.deepEqual(JSON.parse(io.files.get(stateP)).marks, { a: "manual" });
  }
});

test("last year not rolled up yet: a link-less mark is refused (no XP line), banner text in the toast", async () => {
  const io = memio();
  const m = mk("a");
  const r = await act(io, "mark", m, data([m], { totals: { years: {}, paid: {} } }), { now: new Date("2027-01-02T10:00:00Z") });
  assert.deepEqual(r, { status: "paused", toast: XP_PAUSED_ROLLUP });
  assert.equal(io.writes.length, 0);
});

test("banners: short plain texts for each blocked state", () => {
  assert.deepEqual(banners({ xpBlock: null, stateCorrupt: false }), []);
  assert.deepEqual(banners({ xpBlock: "corrupt", stateCorrupt: false }), ["XP paused: xp-totals.json is not readable (left untouched)"]);
  assert.deepEqual(banners({ xpBlock: "behind", stateCorrupt: true }), ["XP paused: last year's XP could not be rolled up (will retry)", "marks file is not readable: Mark done is off until it is fixed"]);
  assert.equal(STATE_BANNER, "marks file is not readable: Mark done is off until it is fixed");
});

test("a failing XP write reports Could not save and does not touch state.json", async () => {
  const io = memio({ [stateP]: JSON.stringify(BIG) });
  const failing = { read: io.read, write: async (p, t, e) => { if (p === log26) throw new Error("disk full"); return io.write(p, t, e); } };
  const m = mk("a");
  assert.deepEqual(await act(failing, "mark", m, data([m])), { status: "failed", toast: "Could not save" });
  assert.deepEqual(JSON.parse(io.files.get(stateP)), BIG);
});

// ---- year rollup ----
const ev = (id, missionId, type, xp) => JSON.stringify({ id, ts: "2026-05-01T10:00:00Z", missionId, type, xp, source: "checker", confirmed: true });
const totalsP = `${D}/xp-totals.json`;

test("a 2026 log with one paid event, loaded in 2027: rolled once, nothing is paid twice, lifetime stays right", async () => {
  const io = memio({ [`${D}/xp-log-2026.jsonl`]: `${ev("e1", "m1", "pr_merged", 30)}\n` });
  const r = await rollupYears({ dir: D, io, year: 2027 });
  assert.equal(r.status, "ok");
  assert.deepEqual(JSON.parse(io.files.get(totalsP)), { years: { 2026: 30 }, paid: { "m1|pr_merged": 30 } });
  const merged = { missions: [{ id: "m1", links: [{ t: "pr", state: "merged" }] }] };
  assert.deepEqual(eventsFor(merged, new Set(["m1"]), [], r.totals.paid, TS, counter()), []);
  assert.equal(lifetimeXp(r.totals.years, []), 30);
  const writes = io.writes.length;
  const again = await rollupYears({ dir: D, io, year: 2027 });
  assert.equal(again.status, "ok");
  assert.equal(io.writes.length, writes, "a second run writes nothing");
  assert.deepEqual(again.totals, r.totals);
});

test("rollup in the first year, or with the totals already current, writes nothing", async () => {
  const io = memio();
  assert.equal((await rollupYears({ dir: D, io, year: 2026 })).status, "ok");
  assert.equal(io.writes.length, 0);
  const io2 = memio({ [totalsP]: JSON.stringify({ years: { 2026: 5 }, paid: {} }) });
  await rollupYears({ dir: D, io: io2, year: 2027 });
  assert.equal(io2.writes.length, 0);
});

test("a year with no log is recorded as 0 and several years roll in order", async () => {
  const io = memio({ [`${D}/xp-log-2026.jsonl`]: `${ev("e1", "m1", "pr_merged", 30)}\n`, [`${D}/xp-log-2028.jsonl`]: `${ev("e2", "m2", "ticket_done", 40)}\n` });
  const r = await rollupYears({ dir: D, io, year: 2029 });
  assert.deepEqual(r.totals.years, { 2026: 30, 2027: 0, 2028: 40 });
  assert.deepEqual(r.totals.paid, { "m1|pr_merged": 30, "m2|ticket_done": 40 });
});

test("a corrupt xp-totals.json is not touched and nothing is rolled", async () => {
  for (const bad of ['{"years":{"2026":3', "[]", "null"]) {
    const io = memio({ [totalsP]: bad, [`${D}/xp-log-2026.jsonl`]: `${ev("e1", "m1", "pr_merged", 30)}\n` });
    const r = await rollupYears({ dir: D, io, year: 2027 });
    assert.equal(r.status, "corrupt", bad);
    assert.equal(r.totals, null);
    assert.equal(io.writes.length, 0);
    assert.equal(io.files.get(totalsP), bad);
  }
});

test("a log that cannot be read stops the rollup instead of recording 0 for it", async () => {
  const io = memio({ [`${D}/xp-log-2026.jsonl`]: "x" });
  const flaky = { read: async (p) => { if (p.endsWith("xp-log-2026.jsonl")) throw new Error("EIO"); return io.read(p); }, write: io.write };
  const r = await rollupYears({ dir: D, io: flaky, year: 2027 });
  assert.equal(r.status, "failed");
  assert.equal(io.writes.length, 0);
});

test("other keys of xp-totals.json are kept, and two windows rolling at once agree", async () => {
  const io = memio({ [totalsP]: JSON.stringify({ years: { 2025: 10 }, paid: {}, note: "keep" }), [`${D}/xp-log-2026.jsonl`]: `${ev("e1", "m1", "pr_merged", 30)}\n` });
  const [a, b] = await Promise.all([rollupYears({ dir: D, io, year: 2027 }), rollupYears({ dir: D, io, year: 2027 })]);
  assert.equal(a.status === "ok" && b.status === "ok", true);
  assert.deepEqual(JSON.parse(io.files.get(totalsP)), { years: { 2025: 10, 2026: 30 }, paid: { "m1|pr_merged": 30 }, note: "keep" });
});

const PAY = JSON.stringify({ id: "e1", ts: "2026-12-30T10:00:00Z", missionId: "M1", type: "pr_merged", xp: 30, source: "checker", confirmed: true });
const MERGED = { missions: [{ id: "M1", name: "m1", goal: "g", links: [{ t: "pr", state: "merged", href: "https://x" }] }] };
const log27 = `${D}/xp-log-2027.jsonl`;

// The sequence main.js runs per refresh: roll up, read the totals, pay with the same `now`.
async function refreshOnce(io, now, newId = counter()) {
  const roll = await rollupYears({ dir: D, io, year: now.getFullYear() });
  const t = await readJsonStrict(`${D}/xp-totals.json`, io.read);
  const pay = await payIfCovered({ dir: D, io, now, newId, data: { merged: MERGED, done: new Set(["M1"]), totals: t.value, totalsCorrupt: t.status === "corrupt" } });
  return { roll, pay };
}
const lifetime = (io, year) => {
  const t = io.files.has(totalsP) ? JSON.parse(io.files.get(totalsP)) : { years: {} };
  return lifetimeXp(t.years, parseLog(io.files.get(`${D}/xp-log-${year}.jsonl`) ?? ""));
};
const JAN1 = new Date("2027-01-01T09:00:00");

test("1 Jan: the 2026 log fails to read once, so the rollup fails: nothing is paid, lifetime unchanged, the next refresh recovers", async () => {
  const io = memio({ [`${D}/xp-log-2026.jsonl`]: `${PAY}\n` });
  const real = io.read;
  let fail = true;
  io.read = async (p) => { if (fail && p.endsWith("2026.jsonl")) { fail = false; throw new Error("EIO"); } return real(p); };
  const first = await refreshOnce(io, JAN1);
  assert.equal(first.roll.status, "failed");
  assert.deepEqual(first.pay, { wrote: false, blocked: "behind" });
  assert.equal(io.files.has(log27), false, "no XP line in 2027");
  assert.equal(io.files.has(totalsP), false);
  const second = await refreshOnce(io, JAN1);
  assert.equal(second.roll.status, "ok");
  assert.deepEqual(second.pay, { wrote: false, blocked: null });
  assert.equal(io.files.has(log27), false, "the rolled-up payment is not paid again");
  assert.equal(lifetime(io, 2027), 30);
});

test("1 Jan: the totals write fails twice: nothing is paid in 2027 and lifetime is unchanged", async () => {
  const io = memio({ [`${D}/xp-log-2026.jsonl`]: `${PAY}\n` });
  const w = io.write;
  io.write = async (p, t, e) => { if (p.endsWith("xp-totals.json")) throw new Error("disk full"); return w(p, t, e); };
  const r = await refreshOnce(io, JAN1);
  assert.equal(r.roll.status, "failed");
  assert.equal(r.pay.blocked, "behind");
  assert.equal(io.files.has(log27), false);
});

test("a corrupt xp-totals.json pauses payments and is never written", async () => {
  const io = memio({ [totalsP]: '{"years":', [`${D}/xp-log-2026.jsonl`]: `${PAY}\n` });
  const r = await refreshOnce(io, JAN1);
  assert.equal(r.roll.status, "corrupt");
  assert.deepEqual(r.pay, { wrote: false, blocked: "corrupt" });
  assert.equal(io.files.get(totalsP), '{"years":');
  assert.equal(io.files.has(log27), false);
});

test("payIfCovered pays checker XP when the totals cover the year, into the log of the year of `now`", async () => {
  const io = memio();
  const r = await payIfCovered({ dir: D, io, now: new Date("2026-12-08T10:00:00"), newId: counter(), data: { merged: MERGED, done: new Set(["M1"]), totals: null, totalsCorrupt: false } });
  assert.deepEqual(r, { wrote: true, blocked: null });
  assert.equal(parseLog(io.files.get(log26)).length, 1);
});

test("midnight 31 Dec to 1 Jan between two refreshes: each is paid into its own year, nothing twice, lifetime 30", async () => {
  const io = memio();
  await refreshOnce(io, new Date("2026-12-31T23:59:59"));
  await refreshOnce(io, new Date("2027-01-01T00:00:01"));
  assert.equal(parseLog(io.files.get(log26)).length, 1);
  assert.equal(io.files.has(log27), false);
  assert.equal(lifetime(io, 2027), 30);
});

test("a year taken from the totals read in 2026 can never pay into 2027: the guard uses the year of the write", async () => {
  const io = memio();
  const totals2026 = { years: {}, paid: {} };
  assert.equal(xpBlock(totals2026, false, 2026), null);
  const r = await payIfCovered({ dir: D, io, now: new Date("2027-01-01T00:00:00"), newId: counter(), data: { merged: MERGED, done: new Set(["M1"]), totals: totals2026, totalsCorrupt: false } });
  assert.deepEqual(r, { wrote: false, blocked: "behind" });
  assert.equal(io.files.has(log27), false);
});

test("a stray future year in xp-totals.json does not stop 2026 from rolling or paying twice", async () => {
  const io = memio({ [totalsP]: JSON.stringify({ years: { 2031: 5 }, paid: {} }), [`${D}/xp-log-2026.jsonl`]: `${PAY}\n` });
  const r = await refreshOnce(io, JAN1);
  assert.equal(r.roll.status, "ok");
  assert.deepEqual(JSON.parse(io.files.get(totalsP)).years, { 2026: 30, 2031: 5 });
  assert.equal(io.files.has(log27), false);
});

const manualLine = JSON.stringify({ id: "m1", ts: TS, missionId: "a", type: "ticket_done", xp: 40, source: "manual", confirmed: true });

test("undo reverses the payment found in the log as it is now, even when the display log was stale", async () => {
  const io = memio({ [log26]: `${manualLine}\n`, [stateP]: JSON.stringify({ marks: { a: "manual" } }) });
  const m = { ...mk("a"), markedDone: true };
  const r = await act(io, "undo", m, data([m], { log: [] }), { newId: () => "rev-1" });
  assert.equal(r.status, "saved");
  const lines = parseLog(io.files.get(log26));
  assert.equal(lines.length, 2);
  assert.deepEqual([lines[1].xp, lines[1].reverses], [-40, "m1"]);
  assert.deepEqual(JSON.parse(io.files.get(stateP)).marks, {});
});

test("undo when the log cannot be read is refused: the mark stays, nothing is written", async () => {
  const io = memio({ [log26]: `${manualLine}\n`, [stateP]: JSON.stringify({ marks: { a: "manual" } }) });
  const failing = { read: async (p) => { if (p === log26) throw new Error("EIO"); return io.read(p); }, write: io.write };
  const m = { ...mk("a"), markedDone: true };
  const r = await act(failing, "undo", m, data([m], { log: [] }));
  assert.deepEqual(r, { status: "failed", toast: "Could not save" });
  assert.deepEqual(JSON.parse(io.files.get(stateP)).marks, { a: "manual" });
  assert.equal(io.writes.length, 0);
});

test("undo reads the log too: an unreadable log refuses even the undo of a linked mission", async () => {
  const io = memio({ [stateP]: JSON.stringify({ marks: { a: "manual" } }) });
  const failing = { read: async (p) => { if (p === log26) throw new Error("EIO"); return io.read(p); }, write: io.write };
  const m = { ...mk("a", { links: [{ t: "linear", label: "L", state: "todo" }] }), markedDone: true };
  assert.equal((await act(failing, "undo", m, data([m]))).status, "failed");
});

test("XP written but the state update fails: the toast says what was and was not saved", async () => {
  const io = memio({ [stateP]: JSON.stringify(BIG) });
  const failing = { read: io.read, write: async (p, t, e) => { if (p === stateP) throw new Error("disk full"); return io.write(p, t, e); } };
  const m = mk("a");
  const r = await act(failing, "mark", m, data([m]));
  assert.deepEqual(r, { status: "partial", toast: XP_SAVED_MARK_NOT });
  assert.equal(parseLog(io.files.get(log26)).length, 1);
  assert.deepEqual(JSON.parse(io.files.get(stateP)), BIG);
});

test("no '+N XP' in the toast when the fresh log already holds the payment", async () => {
  const io = memio({ [log26]: `${manualLine}\n` });
  const m = mk("a");
  const r = await act(io, "mark", m, data([m], { log: [] }));
  assert.equal(r.status, "saved");
  assert.equal(r.toast, "Done: Mission a");
  assert.equal(parseLog(io.files.get(log26)).length, 1);
});
