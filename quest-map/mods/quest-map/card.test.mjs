import { test } from "node:test";
import assert from "node:assert/strict";
import { cardModel, linkText, SOURCE_OF } from "./card.js";

const GOAL = { id: "g", name: "Goal G", order: "steps" };
const mk = (id, over = {}) => ({ id, name: `Mission ${id}`, goal: "g", after: [], today: false, side: false, links: [], party: null, estimate: null, urgent: false, replyOwed: false, markedDone: false, ...over });
const lk = (t, state, over = {}) => ({ t, label: `${t}-label`, state, ...over });
const SRC_OK = { linear: "ok", github: "ok", slack: "ok", email: "ok" };

const A = mk("a", { links: [lk("linear", "done")] });
const B = mk("b", { after: ["a"], links: [lk("pr", "open", { href: "https://github.com/x/y/pull/1" })] });
const C = mk("c", { after: ["a"] });
const D = mk("d", { after: ["b", "c"] });
const S = mk("s", { side: true });
const missions = [A, B, C, D, S];
const tiersByGoal = { g: { tier: { a: 1, b: 2, c: 2, d: 3 } } };
const ctxOf = (over = {}) => ({ missions, goals: [GOAL], doneIds: new Set(["a"]), nextId: "b", tiersByGoal, sources: SRC_OK, ...over });

test("title, goal name and a plain order line with after and unlocks", () => {
  const c = cardModel(B, ctxOf());
  assert.equal(c.title, "Mission b");
  assert.equal(c.goalName, "Goal G");
  assert.equal(c.orderLine, "Step 2 of 3 · after Mission a · unlocks Mission d");
});
test("order line: first step and then the goal when there is nothing before or after", () => {
  assert.equal(cardModel(A, ctxOf()).orderLine, "Step 1 of 3 · first step · unlocks Mission b + Mission c");
  assert.equal(cardModel(D, ctxOf()).orderLine, "Step 3 of 3 · after Mission b + Mission c · then the goal");
});
test("order line: any order goal and side quest", () => {
  const free = { ...GOAL, order: "any" };
  assert.equal(cardModel(C, ctxOf({ goals: [free], tiersByGoal: { g: { tier: { c: 0 } } } })).orderLine, "Any order");
  assert.equal(cardModel(S, ctxOf()).orderLine, "Side quest · any time");
});
test("order line: a tier of 0 (a cycle) or a missing tier reads as any order", () => {
  assert.equal(cardModel(C, ctxOf({ tiersByGoal: { g: { tier: { c: 0 } } } })).orderLine, "Any order");
  assert.equal(cardModel(C, ctxOf({ tiersByGoal: {} })).orderLine, "Any order");
});
test("tiersByGoal may be a plain id to step map too", () => {
  assert.equal(cardModel(B, ctxOf({ tiersByGoal: { g: { a: 1, b: 2, c: 2, d: 3 } } })).orderLine.startsWith("Step 2 of 3"), true);
});
test("an open ready mission: mark, not locked, why only for the next one", () => {
  const c = cardModel(B, ctxOf());
  assert.equal(c.status, "open");
  assert.equal(c.locked, false);
  assert.deepEqual(c.lockedBy, []);
  assert.deepEqual(c.actions, ["mark"]);
  assert.equal(c.why, "Ready to start");
  assert.equal(c.outOfOrder, false);
  assert.equal(c.confirmedByCheck, false);
  assert.equal(cardModel(C, ctxOf()).why, null);
});
test("why: planned for today when the next mission is on today's list", () => {
  assert.equal(cardModel({ ...B, today: true }, ctxOf()).why, "Planned for today and ready to start");
});
test("why: someone is waiting on your part", () => {
  const party = [{ who: "Sam", part: "author", done: true }, { who: "me", part: "review", you: true }];
  const m = mk("r", { party });
  const c = cardModel(m, ctxOf({ missions: [m], nextId: "r", tiersByGoal: {} }));
  assert.equal(c.why, "Sam is waiting on your review");
  assert.deepEqual(c.party, [
    { who: "Sam", part: "author", done: true, you: false },
    { who: "me", part: "review", done: false, you: true },
  ]);
});
test("why: not waiting when you are done, when nobody else is done, or without a you member", () => {
  const go = (party) => { const m = mk("r", { party, today: true }); return cardModel(m, ctxOf({ missions: [m], nextId: "r", doneIds: new Set(), tiersByGoal: {} })).why; };
  assert.equal(go([{ who: "Sam", part: "author", done: true }, { who: "me", part: "review", you: true, done: true }]), "Planned for today and ready to start");
  assert.equal(go([{ who: "Sam", part: "author" }, { who: "me", part: "review", you: true }]), "Planned for today and ready to start");
  assert.equal(go([{ who: "Sam", part: "author", done: true }]), "Planned for today and ready to start");
});
test("a locked open mission: force, lockedBy names the open blockers only", () => {
  const c = cardModel(D, ctxOf());
  assert.equal(c.locked, true);
  assert.deepEqual(c.lockedBy, ["Mission b", "Mission c"]);
  assert.deepEqual(c.actions, ["force"]);
  const c2 = cardModel(D, ctxOf({ doneIds: new Set(["a", "b"]) }));
  assert.deepEqual(c2.lockedBy, ["Mission c"]);
});
test("a done mission confirmed by the check has no actions", () => {
  const c = cardModel(A, ctxOf());
  assert.equal(c.status, "done");
  assert.equal(c.confirmedByCheck, true);
  assert.deepEqual(c.actions, []);
});
test("a mission done by hand (no checked link) offers undo, and notion links do not count as a check", () => {
  const m = mk("n", { markedDone: true, links: [{ t: "notion", label: "Page", state: null, page: "p1" }] });
  const c = cardModel(m, ctxOf({ missions: [m], doneIds: new Set(["n"]), nextId: null, tiersByGoal: {} }));
  assert.equal(c.status, "done");
  assert.equal(c.confirmedByCheck, false);
  assert.deepEqual(c.actions, ["undo"]);
});
test("a pending mission (marked, check disagrees) offers undo and is neither done nor confirmed", () => {
  const m = mk("p", { markedDone: true, links: [lk("pr", "open")] });
  const c = cardModel(m, ctxOf({ missions: [m], doneIds: new Set(), nextId: null, tiersByGoal: {} }));
  assert.equal(c.status, "pending");
  assert.equal(c.confirmedByCheck, false);
  assert.deepEqual(c.actions, ["undo"]);
});
test("outOfOrder is computed: done while a blocker is open, never when its blockers are done", () => {
  const m = mk("x", { after: ["a2"], markedDone: true });
  const a2 = mk("a2");
  const c = cardModel(m, ctxOf({ missions: [m, a2], doneIds: new Set(["x"]), nextId: null, tiersByGoal: {} }));
  assert.equal(c.outOfOrder, true);
  assert.equal(c.locked, false);
  assert.deepEqual(c.actions, ["undo"]);
  assert.equal(cardModel(m, ctxOf({ missions: [m, a2], doneIds: new Set(["x", "a2"]), tiersByGoal: {} })).outOfOrder, false);
});
test("links: label, display source, state, href and down from the source status", () => {
  const m = mk("l", { links: [lk("linear", "todo"), lk("pr", "open", { href: "https://github.com/x/y/pull/9" }), lk("slack", "waiting", { href: "https://x.slack.com/a" }), lk("email", "waiting"), lk("notion", null), lk("herdr", null), lk("task", null)] });
  const sources = { linear: "ok", github: "fail", slack: "ok", email: "off" };
  const c = cardModel(m, ctxOf({ missions: [m], doneIds: new Set(), nextId: null, tiersByGoal: {}, sources }));
  assert.deepEqual(c.links.map((l) => [l.source, l.state, l.down, l.href]), [
    ["Linear", "todo", false, null],
    ["GitHub", "open", true, "https://github.com/x/y/pull/9"],
    ["Slack", "waiting", false, "https://x.slack.com/a"],
    ["Email", "waiting", true, null],
    ["Notion", "unknown", false, null],
    ["Herdr", "unknown", false, null],
    ["Task", "unknown", false, null],
  ]);
  assert.equal(c.links[0].label, "linear-label");
});
test("link kind to source mapping", () => {
  assert.deepEqual(SOURCE_OF, { linear: "linear", pr: "github", slack: "slack", email: "email" });
});
test("a missing sources object counts nothing as down but an unknown source status does", () => {
  const m = mk("l", { links: [lk("linear", "todo")] });
  const go = (sources) => cardModel(m, ctxOf({ missions: [m], doneIds: new Set(), nextId: null, tiersByGoal: {}, sources })).links[0].down;
  assert.equal(go(undefined), true);
  assert.equal(go({}), true);
  assert.equal(go({ linear: "ok" }), false);
  assert.equal(go({ linear: "weird" }), true);
});
test("linkText: state when up, unknown when not connected, as of the check when it did not answer", () => {
  const up = { kind: "linear", source: "Linear", state: "todo", down: false, sourceState: "ok" };
  assert.equal(linkText(up, "2026-12-08T10:05:00"), "todo");
  assert.equal(linkText({ ...up, down: true, sourceState: "off" }, null), "unknown · Linear not connected");
  assert.equal(linkText({ ...up, down: true, sourceState: "fail" }, "2026-12-08T10:05:00"), "as of 10:05 · Linear didn't answer");
  assert.equal(linkText({ ...up, down: true, sourceState: "fail" }, null), "as of earlier · Linear didn't answer");
  assert.equal(linkText(null, null), "unknown");
});
test("hostile inputs: null links, unknown states, missing ids, null ctx pieces", () => {
  const m = mk("h", { links: [null, 5, { t: "wat", label: 3, state: 7 }, { t: "pr" }], after: ["ghost", null], party: [null, "x", { who: 1 }] });
  const c = cardModel(m, { missions: [m, null, {}], goals: null, doneIds: new Set(), nextId: undefined, tiersByGoal: null, sources: null });
  assert.equal(c.title, "Mission h");
  assert.equal(c.goalName, "");
  assert.equal(c.status, "open");
  assert.equal(Array.isArray(c.links), true);
  assert.equal(c.links.every((l) => typeof l.label === "string" && typeof l.state === "string"), true);
  assert.deepEqual(c.party, []);
  assert.equal(cardModel(null, ctxOf()), null);
  assert.equal(cardModel({}, undefined).title, "");
  assert.equal(cardModel({ id: "z", name: "Z" }, undefined).status, "open");
});
test("the inputs are not mutated", () => {
  const ctx = ctxOf();
  const before = JSON.stringify([ctx.missions, ctx.tiersByGoal, [...ctx.doneIds]]);
  cardModel(D, ctx);
  assert.equal(JSON.stringify([ctx.missions, ctx.tiersByGoal, [...ctx.doneIds]]), before);
});
test("a mission with no id never gets a why line", () => {
  assert.equal(cardModel({ name: "x" }, { nextId: undefined }).why, null);
  assert.equal(cardModel({ name: "x" }, { nextId: null }).why, null);
});

import { emptyDayList, isEmptyDay } from "./card.js";

test("isEmptyDay: some mission, none for today", () => {
  assert.equal(isEmptyDay([mk("a"), mk("b")]), true);
  assert.equal(isEmptyDay([mk("a"), mk("b", { today: true })]), false);
  assert.equal(isEmptyDay([]), false);
  assert.equal(isEmptyDay(null), false);
  assert.equal(isEmptyDay([null, 3]), false);
});
test("emptyDayList: the next-up step of each of the first 3 goals, goal order, no side quests", () => {
  const goals = ["g1", "g2", "g3", "g4"].map((id) => ({ id, name: `Goal ${id}`, order: "steps" }));
  const ms = [
    mk("a1", { goal: "g1" }), mk("a2", { goal: "g1", after: ["a1"] }),
    mk("b1", { goal: "g2", side: true }), mk("b2", { goal: "g2", after: ["b0"] }), mk("b0", { goal: "g2" }),
    mk("c1", { goal: "g3" }),
    mk("d1", { goal: "g4" }),
  ];
  assert.deepEqual(emptyDayList(goals, ms, new Set()), [
    { goalId: "g1", goalName: "Goal g1", id: "a1", name: "Mission a1" },
    { goalId: "g2", goalName: "Goal g2", id: "b0", name: "Mission b0" },
    { goalId: "g3", goalName: "Goal g3", id: "c1", name: "Mission c1" },
  ]);
});
test("emptyDayList: done steps are skipped, a goal with nothing ready is left out, the limit counts goals listed", () => {
  const goals = [{ id: "g1", name: "One" }, { id: "g2", name: "Two" }, { id: "g3", name: "Three" }, { id: "g4", name: "Four" }];
  const ms = [mk("a1", { goal: "g1" }), mk("a2", { goal: "g1", after: ["a1"] }), mk("b1", { goal: "g2" }), mk("c1", { goal: "g3" }), mk("d1", { goal: "g4" })];
  const out = emptyDayList(goals, ms, new Set(["a1", "b1"]));
  assert.deepEqual(out.map((x) => x.id), ["a2", "c1", "d1"]);
  assert.deepEqual(emptyDayList(goals, ms, new Set(["a1", "a2", "b1", "c1", "d1"])), []);
});
test("emptyDayList: hostile inputs", () => {
  assert.deepEqual(emptyDayList(null, null, null), []);
  assert.deepEqual(emptyDayList([null, {}], [null, mk("x", { goal: "zzz" })], new Set()), []);
});

import { shownInView } from "./card.js";

test("linkText: links of a kind with no status source show no state text at all", () => {
  for (const t of ["notion", "task", "herdr"]) {
    const l = cardModel(mk("x", { links: [{ t, label: "L", state: null }] }), { missions: [], doneIds: new Set(), sources: {} }).links[0];
    assert.equal(linkText(l, null), "", t);
  }
  const lin = cardModel(mk("x", { links: [{ t: "linear", label: "L", state: null }] }), { missions: [], doneIds: new Set(), sources: { linear: "ok" } }).links[0];
  assert.equal(linkText(lin, null), "unknown");
});

test("shownInView: the week shows every mission; today shows today's, done ones and the empty-day list", () => {
  const goals = [{ id: "g", name: "G" }];
  const a = mk("a", { goal: "g", today: true });
  const b = mk("b", { goal: "g", after: ["a"] });
  const c = mk("c", { goal: "g", after: ["b"] });
  const ms = [a, b, c];
  const done = new Set();
  assert.equal(shownInView("week", ms, goals, done, "c"), true);
  assert.equal(shownInView("day", ms, goals, done, "a"), true);
  assert.equal(shownInView("day", ms, goals, done, "b"), false);
  assert.equal(shownInView("day", ms, goals, new Set(["b"]), "b"), true);
  assert.equal(shownInView("day", ms, goals, done, "zzz"), false);
  const none = ms.map((m) => ({ ...m, today: false }));
  assert.equal(shownInView("day", none, goals, done, "a"), true, "the empty-day list shows the next step");
  assert.equal(shownInView("day", none, goals, done, "c"), false);
});

test("cardModel: a link carries its own as-of time; linkText says it with the old state", () => {
  const l = cardModel(mk("x", { links: [{ t: "pr", label: "PR 1", state: "open", href: "https://github.com/x/y/pull/1", asOf: "2026-12-08T10:41:00.000Z" }] }), { missions: [], doneIds: new Set(), sources: { github: "fail" } }).links[0];
  assert.equal(l.asOf, "2026-12-08T10:41:00.000Z");
  assert.match(linkText(l, "2026-12-08T11:22:00", {}), /^open · as of \d\d:\d\d · didn't answer$/);
});

test("linkText: a stale check adds the as-of time to a link that did answer", () => {
  const up = { kind: "linear", source: "Linear", state: "todo", down: false, sourceState: "ok" };
  assert.equal(linkText(up, "2026-12-08T10:05:00", { stale: true }), "todo · as of 10:05");
  assert.equal(linkText(up, "2026-12-08T10:05:00", { stale: false }), "todo");
});
