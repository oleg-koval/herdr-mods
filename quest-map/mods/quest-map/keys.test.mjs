import test from "node:test";
import assert from "node:assert/strict";
import { canonicalKey, focusables, keyAction, moveFocus } from "./keys.js";

const N = [
  { id: "m1", x: 0, y: 100 },
  { id: "m2", x: 100, y: 100 },
  { id: "m3", x: 100, y: 200 },
  { id: "m4", x: 220, y: 110 },
  { id: "m5", x: 100, y: 0 },
];
const card = (key, closeKey = "m") => keyAction(key, { cardOpen: true, closeKey });
const bare = (key, closeKey = "m") => keyAction(key, { cardOpen: false, closeKey });

test("moveFocus picks the nearest node to the right, then null at the edge", () => {
  assert.equal(moveFocus(N, "m2", "ArrowRight"), "m4");
  assert.equal(moveFocus(N, "m4", "ArrowRight"), null);
});

test("moveFocus left, up and down", () => {
  assert.equal(moveFocus(N, "m2", "ArrowLeft"), "m1");
  assert.equal(moveFocus(N, "m1", "ArrowLeft"), null);
  assert.equal(moveFocus(N, "m2", "ArrowUp"), "m5");
  assert.equal(moveFocus(N, "m5", "ArrowUp"), null);
  assert.equal(moveFocus(N, "m2", "ArrowDown"), "m3");
  assert.equal(moveFocus(N, "m3", "ArrowDown"), null);
});

test("moveFocus weights the cross axis double: a closer-in-line node beats a nearer off-line one", () => {
  const nodes = [
    { id: "a", x: 0, y: 0 },
    { id: "near-off", x: 40, y: 30 }, // 40 + 2*30 = 100
    { id: "far-in", x: 90, y: 0 }, // 90
  ];
  assert.equal(moveFocus(nodes, "a", "ArrowRight"), "far-in");
});

test("moveFocus counts the cross distance as an absolute value, at weight exactly 2", () => {
  // Above or below the line costs the same: "up" scores 50 + 60 = 110, "down" 60 + 20 = 80.
  const sides = [
    { id: "me", x: 0, y: 0 },
    { id: "up", x: 50, y: -30 },
    { id: "down", x: 60, y: 10 },
  ];
  assert.equal(moveFocus(sides, "me", "ArrowRight"), "down");
  // Weight 2: "near" scores 40 + 40 = 80, "far" 85. A weight of 3 would pick "far", 1 would pick "near" too
  // but is already pinned by the test above.
  const weight = [
    { id: "a", x: 0, y: 0 },
    { id: "near", x: 40, y: 20 },
    { id: "far", x: 85, y: 0 },
  ];
  assert.equal(moveFocus(weight, "a", "ArrowRight"), "near");
});

test("moveFocus needs at least 8 px in the key's direction", () => {
  const nodes = [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 7, y: 0 },
    { id: "c", x: 8, y: 50 },
  ];
  assert.equal(moveFocus(nodes, "a", "ArrowRight"), "c"); // 7 px is not enough, exactly 8 is
  assert.equal(moveFocus(nodes, "c", "ArrowLeft"), "a");
  assert.equal(moveFocus([{ id: "a", x: 0, y: 0 }, { id: "b", x: 7, y: 0 }], "a", "ArrowRight"), null);
  assert.equal(moveFocus([{ id: "a", x: 0, y: 0 }, { id: "b", x: 0, y: 7.9 }], "a", "ArrowDown"), null);
});

test("moveFocus breaks a tie by the smaller id, whatever the list order", () => {
  const nodes = [
    { id: "z", x: 50, y: 10 },
    { id: "a", x: 50, y: -10 },
    { id: "me", x: 0, y: 0 },
  ];
  assert.equal(moveFocus(nodes, "me", "ArrowRight"), "a");
  assert.equal(moveFocus([...nodes].reverse(), "me", "ArrowRight"), "a");
});

test("moveFocus answers null for an unknown id, an empty list, a bad key or bad input", () => {
  assert.equal(moveFocus(N, "nope", "ArrowRight"), null);
  assert.equal(moveFocus([], "m1", "ArrowRight"), null);
  assert.equal(moveFocus(N, "m1", "Enter"), null);
  assert.equal(moveFocus(null, "m1", "ArrowRight"), null);
  assert.equal(moveFocus(undefined, undefined, undefined), null);
  assert.equal(moveFocus([{ id: "a", x: 0, y: 0 }, { id: "b", x: Number.NaN, y: 0 }, null], "a", "ArrowRight"), null);
});

test("moveFocus does not change its input", () => {
  const copy = JSON.parse(JSON.stringify(N));
  moveFocus(N, "m2", "ArrowRight");
  assert.deepEqual(N, copy);
});

test("Esc closes a card first, then the map; w and t switch views", () => {
  assert.equal(keyAction("Escape", { cardOpen: true, closeKey: "m" }), "close-card");
  assert.equal(keyAction("Escape", { cardOpen: false, closeKey: "m" }), "close-map");
  assert.equal(keyAction("w", { cardOpen: false, closeKey: "m" }), "week");
  assert.equal(keyAction("t", { cardOpen: false, closeKey: "m" }), "today");
});

test("the configured close key closes; others do not", () => {
  assert.equal(keyAction("m", { cardOpen: false, closeKey: "m" }), "close-map");
  assert.equal(keyAction("m", { cardOpen: false, closeKey: "tab" }), null);
  assert.equal(keyAction("Tab", { cardOpen: false, closeKey: "tab" }), "close-map");
  assert.equal(keyAction("Tab", { cardOpen: false, closeKey: "m" }), null);
  assert.equal(keyAction("m", { cardOpen: false, closeKey: "escape-only" }), null);
  assert.equal(keyAction("Tab", { cardOpen: false, closeKey: "escape-only" }), null);
  assert.equal(keyAction("Escape", { cardOpen: false, closeKey: "escape-only" }), "close-map");
  assert.equal(keyAction("Escape", { cardOpen: false, closeKey: "tab" }), "close-map");
});

test("the close key with a card open still closes the map, Esc closes the card", () => {
  assert.equal(card("m"), "close-map");
  assert.equal(card("Tab", "tab"), "close-map");
  assert.equal(card("Escape", "escape-only"), "close-card");
});

test("zoom, fit and next-up keys", () => {
  assert.equal(bare("+"), "zoom-in");
  assert.equal(bare("="), "zoom-in");
  assert.equal(bare("-"), "zoom-out");
  assert.equal(bare("0"), "fit");
  assert.equal(bare("n"), "open-next");
});

test("letters are case-insensitive", () => {
  assert.equal(bare("W"), "week");
  assert.equal(bare("T"), "today");
  assert.equal(bare("N"), "open-next");
  assert.equal(bare("M"), "close-map");
  assert.equal(bare("M", "tab"), null);
  assert.equal(bare("TAB", "tab"), "close-map");
  assert.equal(bare("ESCAPE"), "close-map");
});

test("every other key, and bad input, gives null", () => {
  for (const k of ["a", "Enter", "ArrowLeft", "Space", "1", "", "ww", " "]) assert.equal(bare(k), null, k);
  for (const k of [undefined, null, 5, {}, []]) assert.equal(keyAction(k, { cardOpen: false, closeKey: "m" }), null);
  assert.equal(keyAction("w", undefined), "week");
  assert.equal(keyAction("m", undefined), "close-map"); // an unreadable setting falls back to the default "m"
  assert.equal(keyAction("m", { cardOpen: false, closeKey: "bogus" }), "close-map");
  assert.equal(keyAction("Escape", null), "close-map");
});

test("canonicalKey turns the host's lower-case names into the names the logic uses", () => {
  assert.equal(canonicalKey("escape"), "Escape");
  assert.equal(canonicalKey("enter"), "Enter");
  assert.equal(canonicalKey("tab"), "Tab");
  assert.equal(canonicalKey("left"), "ArrowLeft");
  assert.equal(canonicalKey("right"), "ArrowRight");
  assert.equal(canonicalKey("up"), "ArrowUp");
  assert.equal(canonicalKey("down"), "ArrowDown");
  assert.equal(canonicalKey("w"), "w");
  assert.equal(canonicalKey("+"), "+");
  assert.equal(canonicalKey(undefined), null);
  assert.equal(canonicalKey(7), null);
});

test("focusables lists the shown markers of each goal in order, with their positions", () => {
  const goals = [{ id: "g1" }, { id: "g2" }];
  const byGoal = { g1: [{ id: "a" }, { id: "b" }, { id: "gone" }], g2: [{ id: "c" }] };
  const lanes = { goals: { g1: { pos: { a: { x: 1, y: 2 }, b: { x: 3, y: 4 } } }, g2: { pos: { c: { x: 5, y: 6 } } } } };
  assert.deepEqual(focusables(goals, byGoal, lanes), [
    { id: "a", x: 1, y: 2 },
    { id: "b", x: 3, y: 4 },
    { id: "c", x: 5, y: 6 },
  ]);
  assert.deepEqual(focusables([], {}, { goals: {} }), []);
  assert.deepEqual(focusables(goals, {}, { goals: {} }), []);
  assert.deepEqual(focusables(null, null, null), []);
});
