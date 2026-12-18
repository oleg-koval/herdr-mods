import { test } from "node:test";
import assert from "node:assert/strict";
import { edgeStyle, ringArc, ringSegments, edgeSegments, edgeList, markerState } from "./draw.js";

const M1 = { id: "m1" };
const M2 = { id: "m2", after: ["m1"] };
const M3 = { id: "m3", after: ["m1"] };
const M4 = { id: "m4", after: ["m2", "m3"] };

test("edgeStyle: solid when both ends are done, next from a done or start node, else locked", () => {
  assert.equal(edgeStyle(M1, M2, new Set(["m1", "m2"])), "done");
  assert.equal(edgeStyle("start", M1, new Set()), "next");
  assert.equal(edgeStyle(M1, M2, new Set(["m1"])), "next");
  assert.equal(edgeStyle(M2, M4, new Set()), "locked");
});

test("edgeStyle: the start counts as done, the goal is done only when allDone", () => {
  assert.equal(edgeStyle("start", M1, new Set(["m1"])), "done");
  assert.equal(edgeStyle(M4, "goal", new Set(["m4"]), true), "done");
  assert.equal(edgeStyle(M4, "goal", new Set(["m4"]), false), "next");
  assert.equal(edgeStyle(M4, "goal", new Set(), false), "locked");
});

test("ringArc maps 0 to 1 onto a full sweep from the top", () => {
  assert.deepEqual(ringArc(0.25), { startAngle: -90, endAngle: 0 });
  assert.deepEqual(ringArc(1), { startAngle: -90, endAngle: 270 });
  assert.deepEqual(ringArc(0), { startAngle: -90, endAngle: -90 });
});

test("ringArc clamps out-of-range and non-numeric fractions", () => {
  assert.deepEqual(ringArc(2), { startAngle: -90, endAngle: 270 });
  assert.deepEqual(ringArc(-1), { startAngle: -90, endAngle: -90 });
  assert.deepEqual(ringArc(Number.NaN), { startAngle: -90, endAngle: -90 });
});

test("ringSegments: 0 draws nothing, a part is one arc, 1 is two half arcs", () => {
  assert.deepEqual(ringSegments(0), { kind: "none" });
  assert.deepEqual(ringSegments(0.5), { kind: "arc", startAngle: -90, endAngle: 90 });
  assert.deepEqual(ringSegments(1), {
    kind: "full",
    arcs: [
      { startAngle: -90, endAngle: 90 },
      { startAngle: 90, endAngle: 270 },
    ],
  });
  assert.deepEqual(ringSegments(1.5).kind, "full");
  assert.deepEqual(ringSegments(Number.NaN), { kind: "none" });
});

const steps = { id: "g", order: "steps" };
const any = { id: "g", order: "any" };

test("edgeSegments: ordered goal runs start to roots, after links, leaves to goal", () => {
  assert.deepEqual(edgeSegments(steps, [M1, M2, M3, M4]), [
    ["start", "m1"],
    ["m1", "m2"],
    ["m1", "m3"],
    ["m2", "m4"],
    ["m3", "m4"],
    ["m4", "goal"],
  ]);
});

test("edgeSegments: parallel leaves each reach the goal", () => {
  assert.deepEqual(edgeSegments(steps, [M1, M2, M3]), [
    ["start", "m1"],
    ["m1", "m2"],
    ["m1", "m3"],
    ["m2", "goal"],
    ["m3", "goal"],
  ]);
});

test("edgeSegments: side missions have no edges; after ids outside the goal are ignored", () => {
  const side = { id: "s1", side: true, after: [] };
  const far = { id: "m9", after: ["other-goal-mission"] };
  assert.deepEqual(edgeSegments(steps, [M1, side, far]), [
    ["start", "m1"],
    ["start", "m9"],
    ["m1", "goal"],
    ["m9", "goal"],
  ]);
});

test("edgeSegments: an any-order goal is a spoke from the goal to each step", () => {
  const side = { id: "s1", side: true };
  assert.deepEqual(edgeSegments(any, [M1, { id: "x" }, side]), [
    ["goal", "m1"],
    ["goal", "x"],
  ]);
});

test("edgeSegments: a cycle does not draw edges inside the loop", () => {
  const a = { id: "a", after: ["b"] };
  const b = { id: "b", after: ["a"] };
  assert.deepEqual(edgeSegments(steps, [a, b]), [
    ["start", "a"],
    ["start", "b"],
    ["a", "goal"],
    ["b", "goal"],
  ]);
});

test("edgeSegments: no missions, no edges; bad input does not throw", () => {
  assert.deepEqual(edgeSegments(steps, []), []);
  assert.deepEqual(edgeSegments(steps, null), []);
});

test("edgeList styles each pair: done road, next road, locked road, goal done when all are done", () => {
  const list = edgeList(steps, [M1, M2], new Set(["m1"]));
  assert.deepEqual(list, [
    { from: "start", to: "m1", style: "done" },
    { from: "m1", to: "m2", style: "next" },
    { from: "m2", to: "goal", style: "locked" },
  ]);
  const finished = edgeList(steps, [M1, M2], new Set(["m1", "m2"]));
  assert.equal(finished.at(-1).style, "done");
});

test("edgeList: spokes of an any-order goal are next when open and done when done", () => {
  assert.deepEqual(edgeList(any, [M1, { id: "x" }], new Set(["x"])), [
    { from: "goal", to: "m1", style: "next" },
    { from: "goal", to: "x", style: "done" },
  ]);
});

test("markerState: done, pending, locked, next, today, ready", () => {
  const done = new Set(["m1"]);
  assert.equal(markerState(M1, done, "m2"), "done");
  assert.equal(markerState(M4, done, "m2"), "locked");
  assert.equal(markerState(M2, done, "m2"), "next");
  assert.equal(markerState(M3, done, "m2"), "ready");
  assert.equal(markerState({ id: "t", today: true }, done, "m2"), "today");
  assert.equal(markerState({ id: "p", links: [{ t: "pr", label: "x", state: "open" }], markedDone: true }, done, "m2"), "pending");
});

test("markerState: a locked mission stays locked even when it is today; side missions are never locked", () => {
  assert.equal(markerState({ id: "t", today: true, after: ["m1"] }, new Set(), null), "locked");
  assert.equal(markerState({ id: "s", side: true, after: [] }, new Set(), null), "ready");
});

import { viewTitle, dayXp } from "./draw.js";

test("viewTitle: the week shows its number and Monday to Sunday", () => {
  assert.equal(viewTitle("week", "2026-12-08"), "Week 50 · 7 to 13 Dec");
  assert.equal(viewTitle("week", "2026-12-01"), "Week 49 · 30 Nov to 6 Dec");
});

test("viewTitle: the day shows the weekday and date; a bad date falls back", () => {
  assert.equal(viewTitle("day", "2026-12-07"), "Today · Mon 7 Dec");
  assert.equal(viewTitle("week", "nope"), "This week");
  assert.equal(viewTitle("day", ""), "Today");
});

test("dayXp sums the events of one local day and skips unreadable timestamps", () => {
  const log = [
    { ts: "2026-12-07", xp: 40 },
    { ts: "2026-12-07", xp: -10 },
    { ts: "2026-12-06", xp: 30 },
    { ts: "garbage", xp: 99 },
    { xp: 5 },
  ];
  assert.equal(dayXp(log, "2026-12-07"), 30);
  assert.equal(dayXp([], "2026-12-07"), 0);
  assert.equal(dayXp(null, "2026-12-07"), 0);
});

import { metaLine, checkedLabel } from "./draw.js";

test("metaLine: one short line under a marker, from its state and step", () => {
  assert.equal(metaLine("done", 2, 0), "done");
  assert.equal(metaLine("pending", 2, 0), "waiting for the check");
  assert.equal(metaLine("locked", 3, 2), "locked after step 2");
  assert.equal(metaLine("locked", 3, 0), "locked");
  assert.equal(metaLine("next", 1, 0), "next \u00b7 step 1");
  assert.equal(metaLine("today", 2, 0), "today \u00b7 step 2");
  assert.equal(metaLine("ready", 2, 0), "step 2");
});

test("metaLine: step 0 means any order", () => {
  assert.equal(metaLine("ready", 0, 0), "any order");
  assert.equal(metaLine("next", 0, 0), "next");
  assert.equal(metaLine("today", 0, 0), "today");
});

test("checkedLabel: never, a clock time, and a stale mark", () => {
  assert.equal(checkedLabel(null, false), "Never checked");
  assert.equal(checkedLabel("garbage", false), "Never checked");
  assert.match(checkedLabel("2026-12-07T09:00:00.000Z", false), /^Checked \d\d:\d\d$/);
  assert.match(checkedLabel("2026-12-07T09:00:00.000Z", true), /^Checked \d\d:\d\d \u00b7 stale$/);
});

import { drawnEdges, attentionLabel } from "./draw.js";

// Today view: only today's and done missions are drawn, but road states come from the whole goal.
const A = { id: "a" };
const B = { id: "b", after: ["a"], today: true };
const C = { id: "c", after: ["b"] };

test("drawnEdges (today view): a hidden step gets no road and a drawn one keeps its real state", () => {
  const edges = drawnEdges(steps, [A, B, C], new Set(["a"]), new Set(["a", "b"]));
  assert.deepEqual(edges, [
    { from: "start", to: "a", style: "done" },
    { from: "a", to: "b", style: "next" },
  ]);
});

test("drawnEdges: a hidden dependency never makes a road from the start into a locked marker", () => {
  const edges = drawnEdges(steps, [A, B, C], new Set(), new Set(["b"]));
  assert.deepEqual(edges, []);
  assert.equal(markerState(B, new Set(), null), "locked");
});

test("drawnEdges: a partial goal never gets a done road into the goal circle", () => {
  const all = [A, { id: "d", after: ["a"] }, { id: "e", after: ["a"] }, { id: "f", after: ["a"] }];
  const edges = drawnEdges(steps, all, new Set(["a"]), new Set(["a"]));
  assert.ok(!edges.some((e) => e.to === "goal"));
  const full = drawnEdges(steps, all, new Set(["a", "d", "e", "f"]), new Set(["a", "d", "e", "f"]));
  assert.ok(full.filter((e) => e.to === "goal").every((e) => e.style === "done"));
  const lastShown = drawnEdges(steps, all, new Set(["a", "d"]), new Set(["a", "d"]));
  assert.equal(lastShown.find((e) => e.from === "d" && e.to === "goal").style, "next");
});

test("drawnEdges: spokes of an any-order goal follow the shown steps only", () => {
  assert.deepEqual(drawnEdges(any, [M1, { id: "x" }], new Set(["x"]), new Set(["x"])), [
    { from: "goal", to: "x", style: "done" },
  ]);
});

test("attentionLabel: singular and plural", () => {
  assert.equal(attentionLabel(1), "1 needs attention");
  assert.equal(attentionLabel(2), "2 need attention");
});

test("edgeStyle: an edge into a step with another unfinished blocker is locked even from a done source", () => {
  const X = { id: "x" };
  const Z = { id: "z" };
  const Y = { id: "y", after: ["x", "z"] };
  assert.equal(edgeStyle(X, Y, new Set(["x"])), "locked");
  assert.equal(edgeStyle(Z, Y, new Set(["x"])), "locked");
  assert.equal(edgeStyle(X, Y, new Set(["x", "z"])), "next");
  assert.equal(edgeStyle(X, Y, new Set(["x", "z", "y"])), "done");
  assert.equal(edgeStyle(X, Y, new Set(["x", "y"])), "done");
});

test("edgeList and drawnEdges: the same rule in both views", () => {
  const X = { id: "x" };
  const Z = { id: "z" };
  const Y = { id: "y", after: ["x", "z"] };
  const g = { id: "g", order: "steps" };
  const list = edgeList(g, [X, Z, Y], new Set(["x"]));
  assert.equal(list.find((e) => e.from === "x" && e.to === "y").style, "locked");
  assert.equal(list.find((e) => e.from === "start" && e.to === "z").style, "next");
  const day = drawnEdges(g, [X, Z, Y], new Set(["x"]), new Set(["x", "y"]));
  assert.deepEqual(day.map((e) => [e.from, e.to, e.style]), [["start", "x", "done"], ["x", "y", "locked"], ["y", "goal", "locked"]]);
});
