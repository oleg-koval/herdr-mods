import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { merge } from "./merge.js";
import { EMPTY_STATE } from "./carry.js";
import { validateFeed } from "./shapes.js";

const lin = (key) => ({ t: "linear", label: key, key });
const FEED = {
  date: "2026-12-07",
  me: {},
  missions: [
    { name: "One", links: [lin("AB-1")], project: { id: "P1", name: "Project one" } },
    { name: "Two", links: [lin("AB-2")], project: { id: "P2", name: "Project two" }, blockedBy: ["AB-1"] },
    { name: "Three", links: [lin("AB-3")] },
  ],
};
const PIN = { ...EMPTY_STATE, pinned: ["P1"] };
const byId = (m, id) => m.missions.find((x) => x.id === id);
const feedOf = (...missions) => ({ date: "2026-12-07", me: {}, missions });
const goalOf = (m, id) => m.goals.find((g) => g.id === id);

test("merge: a mission whose project is not pinned lands in Loose ends; Move to goal wins", () => {
  const m = merge({ feed: FEED, status: null, state: PIN });
  assert.equal(byId(m, "AB-2").goal, "loose-ends");
  assert.equal(byId(m, "AB-1").goal, "P1");
  assert.deepEqual(m.goals.map((g) => g.id), ["P1", "loose-ends"]);
  assert.equal(goalOf(m, "loose-ends").name, "Loose ends");
  assert.equal(goalOf(m, "loose-ends").source, "loose-ends");
  const moved = merge({ feed: FEED, status: null, state: { ...PIN, moved: { "AB-2": "P1" } } });
  assert.equal(byId(moved, "AB-2").goal, "P1");
  assert.equal(byId(moved, "AB-3").goal, "loose-ends");
});

test("merge: a move to a goal that does not exist is ignored; hand goals can be targets", () => {
  const ghost = merge({ feed: FEED, status: null, state: { ...PIN, moved: { "AB-3": "nope" } } });
  assert.equal(byId(ghost, "AB-3").goal, "loose-ends");
  const hand = { id: "h1", name: "Hand goal", tag: "x", order: "any", source: "hand", cycle: false };
  const m = merge({ feed: FEED, status: null, state: { ...PIN, handGoals: [hand], moved: { "AB-3": "h1" } } });
  assert.equal(byId(m, "AB-3").goal, "h1");
  assert.deepEqual(goalOf(m, "h1"), { id: "h1", name: "Hand goal", tag: "x", order: "any", source: "hand", cycle: false });
});

test("merge: pinned goals take the feed project name and an empty tag", () => {
  const g = goalOf(merge({ feed: FEED, status: null, state: PIN }), "P1");
  assert.deepEqual(g, { id: "P1", name: "Project one", tag: "", order: "any", source: "linear-project", cycle: false });
});

test("merge with no feed is the empty state, not an error", () => {
  const m = merge({ feed: null, status: null, state: EMPTY_STATE });
  assert.equal(m.empty, true);
  assert.deepEqual(m.missions, []);
  assert.equal(m.checkedAt, null);
  assert.deepEqual(m.sources, { linear: "off", github: "off", slack: "off", email: "off" });
  assert.equal(m.stale, false);
  assert.equal(m.cycle, false);
});

test("merge: a feed from a past week still merges", () => {
  assert.equal(merge({ feed: { ...FEED, date: "2026-11-02" }, status: null, state: EMPTY_STATE }).missions.length, FEED.missions.length);
});

test("merge never throws on odd input and treats an invalid feed as null", () => {
  for (const input of [undefined, null, {}, { feed: 5 }, { feed: { date: "x" } }, { feed: FEED, status: 3, state: null }, { feed: FEED, status: null, state: { pinned: "P1", moved: 4, later: [], dropped: null, carried: 2, handGoals: [null, 3, {}] } }]) {
    assert.doesNotThrow(() => merge(input));
  }
  assert.equal(merge({ feed: { date: "x", me: {}, missions: [] }, status: null, state: EMPTY_STATE }).empty, true);
  assert.equal(merge({ feed: FEED, status: null, state: null }).missions.length, 3);
});

test("merge: blockedBy becomes after, ids not in the feed do not lock, the order is the feed order", () => {
  const m = merge({ feed: feedOf(
    { name: "A", links: [lin("A")], blockedBy: ["Z", "B"] },
    { name: "B", links: [lin("B")] },
  ), status: null, state: EMPTY_STATE });
  assert.deepEqual(m.missions.map((x) => x.id), ["A", "B"]);
  assert.deepEqual(byId(m, "A").after, ["B"]);
  assert.deepEqual(byId(m, "B").after, []);
});

test("merge: duplicate ids keep the first, later ones are dropped", () => {
  const m = merge({ feed: feedOf({ name: "First", links: [lin("D")] }, { name: "Second", links: [lin("D")] }), status: null, state: EMPTY_STATE });
  assert.deepEqual(m.missions.map((x) => x.name), ["First"]);
});

test("merge: side quests are never locked", () => {
  const m = merge({ feed: feedOf({ name: "A", links: [lin("A")] }, { name: "S", links: [lin("S")], side: true, blockedBy: ["A"] }), status: null, state: EMPTY_STATE });
  assert.deepEqual(byId(m, "S").after, []);
  assert.equal(byId(m, "S").side, true);
  assert.equal(byId(m, "A").side, false);
  assert.equal(goalOf(m, "loose-ends").order, "any");
});

test("merge: a goal is steps when a mission waits on another, any otherwise", () => {
  const m = merge({ feed: FEED, status: null, state: { ...EMPTY_STATE, pinned: ["P1", "P2"], moved: { "AB-3": "P1" } } });
  assert.equal(goalOf(m, "P1").order, "any");
  assert.equal(goalOf(m, "P2").order, "steps");
  const steps = merge({ feed: FEED, status: null, state: { ...EMPTY_STATE, pinned: ["P1"], moved: { "AB-2": "P1" } } });
  assert.equal(goalOf(steps, "P1").order, "steps");
});

test("merge: a cycle in a goal sets that goal's cycle and the top-level cycle", () => {
  const feed = feedOf(
    { name: "A", links: [lin("A")], blockedBy: ["B"], project: { id: "P", name: "P" } },
    { name: "B", links: [lin("B")], blockedBy: ["A"], project: { id: "P", name: "P" } },
    { name: "C", links: [lin("C")], project: { id: "Q", name: "Q" } },
  );
  const m = merge({ feed, status: null, state: { ...EMPTY_STATE, pinned: ["P", "Q"] } });
  assert.equal(goalOf(m, "P").cycle, true);
  assert.equal(goalOf(m, "Q").cycle, false);
  assert.equal(m.cycle, true);
  assert.deepEqual(byId(m, "A").after, ["B"]);
  assert.equal(merge({ feed: FEED, status: null, state: PIN }).cycle, false);
});

test("merge: dropped missions are excluded; later missions return on their date", () => {
  const dropped = merge({ feed: FEED, status: null, state: { ...EMPTY_STATE, dropped: { "AB-1": true } } });
  assert.equal(byId(dropped, "AB-1"), undefined);
  assert.deepEqual(byId(dropped, "AB-2").after, []);
  const later = (date) => merge({ feed: { ...FEED, date }, status: null, state: { ...EMPTY_STATE, later: { "AB-1": "2026-12-10" } } });
  assert.equal(byId(later("2026-12-09"), "AB-1"), undefined);
  assert.ok(byId(later("2026-12-10"), "AB-1"));
  assert.ok(byId(later("2026-12-11"), "AB-1"));
});

test("merge: empty is true when filtering removes every mission", () => {
  const all = { dropped: { "AB-1": true, "AB-2": true, "AB-3": true } };
  assert.equal(merge({ feed: FEED, status: null, state: { ...EMPTY_STATE, ...all } }).empty, true);
  assert.equal(merge({ feed: FEED, status: null, state: EMPTY_STATE }).empty, false);
});

test("merge: mission fields, carry-over, manual marks and null feed fields", () => {
  const feed = feedOf({
    name: "Full", links: [lin("F")], today: true, rank: 4, estimate: 3, urgent: true, replyOwed: true,
    assignee: "sam", reviewers: ["kim"], party: [{ who: "sam", part: "author", done: true }],
  }, { name: "Bare", links: [lin("G")], today: null, rank: null, estimate: null, assignee: null, reviewers: null, party: null, blockedBy: null, side: null, urgent: null, replyOwed: null });
  const m = merge({ feed, status: null, state: { ...EMPTY_STATE, carried: { F: 2 }, marks: { G: "manual" } } });
  assert.deepEqual(byId(m, "F"), {
    id: "F", name: "Full", goal: "loose-ends", after: [], today: true, side: false, rank: 4,
    links: [{ t: "linear", label: "F", key: "F", state: null }], party: [{ who: "sam", part: "author", done: true }],
    estimate: 3, urgent: true, replyOwed: true, assignee: "sam", reviewers: ["kim"], carried: 2, needsDecision: true, markedDone: false,
  });
  assert.deepEqual(byId(m, "G"), {
    id: "G", name: "Bare", goal: "loose-ends", after: [], today: false, side: false, rank: null,
    links: [{ t: "linear", label: "G", key: "G", state: null }], party: null,
    estimate: null, urgent: false, replyOwed: false, assignee: null, reviewers: [], carried: 0, needsDecision: false, markedDone: true,
  });
});

test("merge: link state comes from status by href or key, else the feed link, else null", () => {
  const pr = "https://github.com/acme/widgets/pull/7";
  const feed = feedOf({
    name: "L", links: [lin("L"), { t: "pr", label: "PR 7", href: pr }, { t: "pr", label: "own", href: "https://github.com/acme/widgets/pull/8", state: "open" }, { t: "notion", label: "n", page: "p" }],
  });
  const status = { checkedAt: null, sources: { linear: "ok", github: "ok", slack: "off", email: "off" }, links: { L: { state: "done" }, [pr]: { state: "merged" }, "https://github.com/acme/widgets/pull/8": {} } };
  const links = byId(merge({ feed, status, state: EMPTY_STATE }), "L").links;
  assert.deepEqual(links.map((l) => l.state), ["done", "merged", "open", null]);
});

test("merge: sources, checkedAt and stale come from status and now", () => {
  const sources = { linear: "ok", github: "fail", slack: "off", email: "ok" };
  const at = Date.parse("2026-12-07T09:00:00.000Z");
  const run = (now, checkedAt = "2026-12-07T09:00:00.000Z") => merge({ feed: FEED, status: { checkedAt, sources, links: {} }, state: EMPTY_STATE, now });
  assert.deepEqual(run(at).sources, sources);
  assert.equal(run(at).checkedAt, "2026-12-07T09:00:00.000Z");
  assert.equal(run(at + 30 * 60_000).stale, false);
  assert.equal(run(at + 30 * 60_000 + 1).stale, true);
  assert.equal(run(at, null).stale, false);
  assert.equal(run(at, null).checkedAt, null);
  assert.equal(merge({ feed: FEED, status: null, state: EMPTY_STATE, now: at }).stale, false);
  assert.equal(merge({ feed: FEED, status: { checkedAt: "2020-01-01T00:00:00Z", sources, links: {} }, state: EMPTY_STATE }).stale, true);
});

test("merge does not mutate its input", () => {
  const feed = structuredClone(FEED);
  const state = structuredClone({ ...EMPTY_STATE, pinned: ["P1"] });
  merge({ feed, status: null, state });
  assert.deepEqual(feed, FEED);
  assert.deepEqual(state, { ...EMPTY_STATE, pinned: ["P1"] });
});

test("fixture: three goals, thirteen missions, one any-order goal, and a valid feed", () => {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/quest-fixture.json", import.meta.url), "utf8"));
  const v = validateFeed(raw.feed);
  assert.equal(v.ok, true, v.ok ? "" : v.error);
  const m = merge({ ...raw, now: Date.parse(raw.status.checkedAt) });
  assert.equal(m.empty, false);
  assert.equal(m.goals.length, 3);
  assert.equal(goalOf(m, "loose-ends"), undefined);
  assert.equal(m.missions.length, 13);
  assert.equal(m.missions.filter((x) => x.side).length, 3);
  assert.deepEqual(m.goals.map((g) => g.order), ["steps", "steps", "any"]);
  assert.equal(m.missions.filter((x) => x.party).length, 1);
  assert.equal(m.cycle, false);
  assert.deepEqual(byId(m, "SR-4").after, ["SR-2", "SR-3"]);
  assert.equal(byId(m, "SR-2").carried, 1);
  assert.equal(byId(m, "AC-1").links[0].state, "done");
});

test("merge: ids are stable across merges, including a mission with no usable link", () => {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/quest-fixture.json", import.meta.url), "utf8"));
  const a = merge(raw);
  const b = merge(raw);
  assert.deepEqual(a.missions.map((m) => m.id), b.missions.map((m) => m.id));
  const plant = a.missions.find((m) => m.name === "Water the office plant");
  assert.equal(plant.id, "feed:proj-review/water the office plant");
  const state = { ...raw.state, marks: { [plant.id]: "manual" }, carried: { [plant.id]: 2 } };
  const again = merge({ ...raw, state }).missions.find((m) => m.name === "Water the office plant");
  assert.equal(again.markedDone, true);
  assert.equal(again.carried, 2);
  const dropped = merge({ ...raw, state: { ...raw.state, dropped: { [plant.id]: true } } });
  assert.equal(dropped.missions.length, 12);
});

test("merge: the fallback id uses the project id and a normalised name", () => {
  const m = merge({ feed: feedOf({ name: "  Do   The\tThing " }, { name: "Other", project: { id: "P", name: "P" } }), status: null, state: EMPTY_STATE });
  assert.deepEqual(m.missions.map((x) => x.id), ["feed:none/do the thing", "feed:P/other"]);
});

test("merge: top-level cycle also reports a cycle that spans two goals", () => {
  const feed = feedOf(
    { name: "A", links: [lin("A")], blockedBy: ["B"], project: { id: "P", name: "P" } },
    { name: "B", links: [lin("B")], blockedBy: ["A"], project: { id: "Q", name: "Q" } },
  );
  const m = merge({ feed, status: null, state: { ...EMPTY_STATE, pinned: ["P", "Q"] } });
  assert.deepEqual(m.goals.map((g) => g.cycle), [false, false]);
  assert.equal(m.cycle, true);
});

test("merge: a goal id of loose-ends from pinned or hand goals is ignored", () => {
  const hand = { id: "loose-ends", name: "Mine", tag: "", order: "any", source: "hand", cycle: false };
  const m = merge({ feed: FEED, status: null, state: { ...EMPTY_STATE, pinned: ["loose-ends", "P1"], handGoals: [hand] } });
  assert.deepEqual(m.goals.map((g) => [g.id, g.source]), [["P1", "linear-project"], ["loose-ends", "loose-ends"]]);
  assert.equal(goalOf(m, "loose-ends").name, "Loose ends");
});

test("merge: a malformed later date does not hide a mission", () => {
  for (const later of ["soon", "2026-12-9", "", 5, "2026-12-10T00:00:00Z"]) {
    const m = merge({ feed: FEED, status: null, state: { ...EMPTY_STATE, later: { "AB-1": later } } });
    assert.ok(byId(m, "AB-1"), String(later));
  }
});

test("merge: now may be a number or a Date; anything else means the clock", () => {
  const at = Date.parse("2020-01-01T00:00:00.000Z");
  const status = { checkedAt: "2020-01-01T00:00:00.000Z", sources: {}, links: {} };
  const stale = (now) => merge({ feed: FEED, status, state: EMPTY_STATE, now }).stale;
  assert.equal(stale(new Date(at + 31 * 60_000)), true);
  assert.equal(stale(new Date(at + 29 * 60_000)), false);
  assert.equal(stale(at + 31 * 60_000), true);
  assert.equal(stale(at + 29 * 60_000), false);
  assert.equal(stale("nope"), true);
  assert.equal(stale(new Date(NaN)), true);
});

test("merge: sources always has the four keys, odd values become fail, and it is a copy", () => {
  const input = { linear: "ok", github: "weird", extra: "ok" };
  const m = merge({ feed: FEED, status: { checkedAt: null, sources: input, links: {} }, state: EMPTY_STATE });
  assert.deepEqual(m.sources, { linear: "ok", github: "fail", slack: "off", email: "off" });
  assert.notEqual(m.sources, input);
  assert.deepEqual(input, { linear: "ok", github: "weird", extra: "ok" });
});

test("merge: reviewers are a copy of the feed array", () => {
  const feed = feedOf({ name: "R", links: [lin("R")], reviewers: ["kim"] });
  const m = merge({ feed, status: null, state: EMPTY_STATE });
  assert.deepEqual(byId(m, "R").reviewers, ["kim"]);
  assert.notEqual(byId(m, "R").reviewers, feed.missions[0].reviewers);
});

test("merge: stale when checkedAt cannot be trusted (unparsable or in the future)", () => {
  const at = Date.parse("2026-12-07T09:00:00.000Z");
  const stale = (checkedAt) => merge({ feed: FEED, status: { checkedAt, sources: {}, links: {} }, state: EMPTY_STATE, now: at }).stale;
  assert.equal(stale("not a date"), true);
  assert.equal(stale("2026-12-07T09:00:01.000Z"), true);
  assert.equal(stale("2026-12-07T09:00:00.000Z"), false);
});

test("merge: a link with only a thread id reads its state from status.links[thread]; page is the last resort", () => {
  const feed = feedOf(
    { name: "Mail", links: [{ t: "email", label: "Mail", thread: "thr-1" }] },
    { name: "Doc", links: [{ t: "notion", label: "Doc", page: "pg-1" }] },
  );
  const status = { checkedAt: "2026-12-07T10:00:00Z", sources: {}, links: { "thr-1": { state: "reply_sent" }, "pg-1": { state: "x" } } };
  const m = merge({ feed, status, state: EMPTY_STATE });
  const states = m.missions.flatMap((x) => x.links.map((l) => l.state));
  assert.deepEqual(states, ["reply_sent", "x"]);
});

test("merge: a link carries asOf only when the status recorded when its state was last good", () => {
  const pr = "https://github.com/acme/widgets/pull/7";
  const feed = feedOf({ name: "L", links: [lin("L"), { t: "pr", label: "PR 7", href: pr }, lin("M")] });
  const status = { checkedAt: null, sources: {}, links: { L: { state: "done" }, [pr]: { state: "open", lastGood: "2026-12-08T10:41:00.000Z" }, M: { state: "todo", lastGood: 5 } } };
  const links = byId(merge({ feed, status, state: EMPTY_STATE }), "L").links;
  assert.deepEqual(links.map((l) => l.asOf), [undefined, "2026-12-08T10:41:00.000Z", undefined]);
});

test("merge: a goal: project from the owner's table is a goal without a pin, in feed order", () => {
  const tbl = (id, name) => ({ id, name });
  const feed = feedOf(
    { name: "a", links: [lin("AB-1")], project: tbl("goal:shop", "Shop") },
    { name: "b", links: [lin("AB-2")], project: tbl("goal:infra", "Infra") },
    { name: "c", links: [lin("AB-3")], project: tbl("goal:shop", "Shop") },
    { name: "d", links: [lin("AB-4")], project: tbl("P9", "Linear project") },
  );
  const m = merge({ feed, status: null, state: EMPTY_STATE });
  assert.deepEqual(m.goals.map((g) => [g.id, g.source]), [["goal:shop", "table"], ["goal:infra", "table"], ["loose-ends", "loose-ends"]]);
  assert.deepEqual(m.missions.map((x) => x.goal), ["goal:shop", "goal:infra", "goal:shop", "loose-ends"]);
  assert.equal(goalOf(m, "goal:infra").name, "Infra");
  const pinned = merge({ feed, status: null, state: { ...EMPTY_STATE, pinned: ["goal:infra"] } });
  assert.deepEqual(pinned.goals.map((g) => [g.id, g.source]).slice(0, 2), [["goal:infra", "linear-project"], ["goal:shop", "table"]]);
});
