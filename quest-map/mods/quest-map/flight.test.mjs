import { test } from "node:test";
import assert from "node:assert/strict";
import { singleFlight } from "./flight.js";

const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

test("never runs two at once; calls during a run cause exactly one more run", async () => {
  let running = 0;
  let peak = 0;
  let runs = 0;
  const g = gate();
  const task = async () => {
    runs++;
    running++;
    peak = Math.max(peak, running);
    if (runs === 1) await g.p;
    running--;
  };
  const go = singleFlight(task);
  const first = go();
  const more = [go(), go(), go()];
  g.open();
  await Promise.all([first, ...more]);
  assert.equal(runs, 2);
  assert.equal(peak, 1);
});

test("every caller's promise settles only after the follow-up run has finished", async () => {
  const g = gate();
  const log = [];
  let n = 0;
  const go = singleFlight(async () => {
    const mine = ++n;
    log.push(`start${mine}`);
    if (mine === 1) await g.p;
    log.push(`end${mine}`);
  });
  const a = go().then(() => log.push("a"));
  const b = go().then(() => log.push("b"));
  g.open();
  await Promise.all([a, b]);
  assert.deepEqual(log.slice(0, 4), ["start1", "end1", "start2", "end2"]);
});

test("a call after the run finished starts a fresh run; no extra run without an overlap", async () => {
  let runs = 0;
  const go = singleFlight(async () => { runs++; });
  await go();
  assert.equal(runs, 1);
  await go();
  assert.equal(runs, 2);
});

test("a failing run does not wedge the gate and the error reaches the caller", async () => {
  let n = 0;
  const go = singleFlight(async () => { if (++n === 1) throw new Error("boom"); });
  await assert.rejects(go(), /boom/);
  await go();
  assert.equal(n, 2);
});
