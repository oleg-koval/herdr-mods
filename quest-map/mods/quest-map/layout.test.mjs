import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bigGoals, captionRect, fanSide, goalBlock, layoutGoals, shutCentre } from "./layout.js";
import { islandOutline, shortName } from "./draw.js";
import { merge } from "./merge.js";

const BOX = { w: 1200, h: 688 };
const goal = (id, order = "steps") => ({ id, name: id, tag: "", order, source: "pinned", cycle: false });
const mission = (id, g, after = [], side = false) => ({ id, name: id, goal: g, after, today: false, side });
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

const GOALS = [goal("q1"), goal("q2"), goal("q3", "any")];
const BY_GOAL = {
  q1: [
    mission("m1", "q1"),
    mission("m2", "q1", ["m1"]),
    mission("m3", "q1", ["m1"]),
    mission("m4", "q1", ["m2", "m3"]),
  ],
  q2: [mission("n1", "q2"), mission("n2", "q2", ["n1"]), mission("n3", "q2", ["n2"])],
  q3: [mission("a1", "q3"), mission("a2", "q3"), mission("a3", "q3"), mission("a4", "q3")],
};
const EIGHT = Array.from({ length: 8 }, (_, i) => goal(`g${i}`));
const EIGHT_BY = Object.fromEntries(EIGHT.map((g) => [g.id, [mission(`${g.id}a`, g.id), mission(`${g.id}b`, g.id, [`${g.id}a`])]]));

const nodes = (res) => Object.values(res.goals).flatMap((g) => [g.goal, ...Object.values(g.pos)]);

test("tier x strictly increases and parallel missions get distinct y", () => {
  const L = layoutGoals(GOALS, BY_GOAL, BOX).goals.q1;
  assert.ok(L.pos.m1.x < L.pos.m2.x && L.pos.m2.x < L.pos.m4.x);
  assert.notEqual(L.pos.m2.y, L.pos.m3.y);
});
test("no two nodes in the fixture are closer than 40px", () => {
  const all = Object.values(layoutGoals(GOALS, BY_GOAL, BOX).goals).flatMap((g) => Object.values(g.pos));
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y) >= 40);
});
test("an any-order goal has no start flag and its missions sit 150px from the goal", () => {
  const g = layoutGoals(GOALS, BY_GOAL, BOX).goals.q3;
  assert.equal(g.start, null);
  for (const p of Object.values(g.pos)) assert.ok(Math.abs(Math.hypot(p.x - g.goal.x, p.y - g.goal.y) - 150) < 1);
});
test("eight goals stack into a height taller than the box", () => {
  assert.ok(layoutGoals(EIGHT, EIGHT_BY, BOX).height > 688);
});

test("ordered lane geometry: start left, goal at box.w - 170, tiers between, parallel rows 120 apart", () => {
  const L = layoutGoals(GOALS, BY_GOAL, BOX).goals.q1;
  assert.equal(L.start.x, 70);
  assert.equal(L.goal.x, 1030);
  assert.equal(L.start.y, L.goal.y);
  assert.ok(L.pos.m4.x < L.goal.x);
  assert.equal(L.pos.m1.y, L.goal.y);
  assert.equal(L.pos.m2.x, L.pos.m3.x);
  assert.equal(Math.abs(L.pos.m2.y - L.pos.m3.y), 120);
  assert.equal((L.pos.m2.y + L.pos.m3.y) / 2, L.goal.y);
});
test("lanes stack top to bottom from y = 20 and height is the last lane bottom + 20", () => {
  const { goals, height } = layoutGoals(GOALS, BY_GOAL, BOX);
  // q1 is two missions wide (lane 360), q2 one wide (lane 240), q3 is an any-order goal (lane 420).
  assert.equal(goals.q1.goal.y, 20 + 360 / 2 - 20);
  assert.equal(goals.q2.goal.y, 20 + 360 + 240 / 2 - 20);
  assert.equal(goals.q3.goal.y, 20 + 360 + 240 + 250); // a fan's circle sits 250 under its lane top: room for the captions above it
  assert.equal(height, 20 + 360 + 240 + 420 + 20);
});
test("a widest tier of 3 grows the lane so rows never reach the next lane", () => {
  const goals = [goal("a"), goal("b")];
  const by = { a: [mission("x", "a"), mission("y", "a"), mission("z", "a")], b: [mission("w", "b")] };
  const L = layoutGoals(goals, by, BOX);
  assert.equal(L.goals.b.goal.y - L.goals.a.goal.y, 480 / 2 + 240 / 2);
  const ys = Object.values(L.goals.a.pos).map((p) => p.y);
  assert.ok(Math.max(...ys) + 20 < 20 + 480);
  assert.ok(Math.min(...ys) - 20 > 20);
});
test("a goal with a cycle gives tier 0 its own column right of the start flag", () => {
  const L = layoutGoals([goal("c")], { c: [mission("a", "c", ["b"]), mission("b", "c", ["a"]), mission("d", "c", ["a"])] }, BOX).goals.c;
  assert.equal(L.pos.a.x, L.pos.b.x);
  assert.ok(L.pos.a.x > L.start.x);
  assert.ok(L.pos.d.x > L.pos.a.x);
  assert.ok(L.pos.d.x < L.goal.x);
  assert.notEqual(L.pos.a.y, L.pos.b.y);
});
test("self-loop, 2-cycle and 3-cycle missions keep 40px from the start point and each other", () => {
  const cases = {
    self: [mission("a", "c", ["a"])],
    two: [mission("a", "c", ["b"]), mission("b", "c", ["a"])],
    three: [mission("a", "c", ["c3"]), mission("b", "c", ["a"]), mission("c3", "c", ["b"])],
  };
  for (const [name, list] of Object.entries(cases)) {
    const L = layoutGoals([goal("c")], { c: list }, BOX).goals.c;
    const pts = Object.values(L.pos);
    assert.equal(pts.length, list.length, name);
    for (const p of pts) assert.ok(dist(p, L.start) >= 40, `${name} start`);
    for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) assert.ok(dist(pts[i], pts[j]) >= 40, name);
  }
});
test("a goal without a cycle keeps the plain tier columns (x = 70 + step * tier)", () => {
  const L = layoutGoals(GOALS, BY_GOAL, BOX).goals.q1;
  const step = (1030 - 70) / 4; // tiers 1..3, no tier 0
  assert.equal(L.pos.m1.x, 70 + step);
  assert.equal(L.pos.m2.x, 70 + 2 * step);
  assert.equal(L.pos.m4.x, 70 + 3 * step);
});
test("a missing, non-finite or non-positive box falls back to 1200 x 688 and never yields NaN", () => {
  const want = layoutGoals(GOALS, BY_GOAL, { w: 1200, h: 688 });
  for (const box of [undefined, null, {}, { w: NaN, h: 600 }, { w: Infinity, h: 600 }, { w: 0, h: 600 }, { w: -5, h: 600 }]) {
    assert.deepEqual(layoutGoals(GOALS, BY_GOAL, box), want, JSON.stringify(box));
  }
});

test("a single any-order mission goes straight above the goal point", () => {
  const g = layoutGoals([goal("s", "any")], { s: [mission("only", "s")] }, BOX).goals.s;
  assert.ok(Math.abs(g.pos.only.x - g.goal.x) < 1e-9);
  assert.ok(Math.abs(g.goal.y - g.pos.only.y - 150) < 1e-9);
});
test("five or fewer any-order missions fan on the upper arc from -150 to -30 degrees", () => {
  const by = { s: ["a", "b", "c"].map((id) => mission(id, "s")) };
  const g = layoutGoals([goal("s", "any")], by, BOX).goals.s;
  const deg = (p) => (Math.atan2(p.y - g.goal.y, p.x - g.goal.x) * 180) / Math.PI;
  assert.ok(Math.abs(deg(g.pos.a) + 150) < 1e-6);
  assert.ok(Math.abs(deg(g.pos.b) + 90) < 1e-6);
  assert.ok(Math.abs(deg(g.pos.c) + 30) < 1e-6);
  assert.equal(g.goal.x, 300); // first column of a two-column grid, 1200 / 2 across
});
test("six any-order missions are all exactly 150 from the goal point and spread round it", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  const g = layoutGoals([goal("s", "any")], { s: ids.map((id) => mission(id, "s")) }, BOX).goals.s;
  for (const p of Object.values(g.pos)) assert.ok(Math.abs(dist(p, g.goal) - 150) < 1e-9);
  assert.ok(Object.values(g.pos).some((p) => p.y > g.goal.y));
  const all = Object.values(g.pos);
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(dist(all[i], all[j]) >= 40);
});

test("side missions get their own stacked slots, never part of the steps or the fan", () => {
  const by = { q1: [...BY_GOAL.q1, mission("s1", "q1", [], true), mission("s2", "q1", [], true), mission("s3", "q1", [], true)] };
  const L = layoutGoals([goal("q1")], by, BOX);
  const g = L.goals.q1;
  const steps = ["m1", "m2", "m3", "m4"];
  assert.equal(g.pos.s1.x, 70 + 70);
  assert.equal(g.pos.s2.x, g.pos.s1.x);
  assert.equal(g.pos.s1.y - g.pos.s2.y, 60);
  assert.equal(g.pos.s2.y - g.pos.s3.y, 60);
  assert.deepEqual(g.side, g.pos.s1);
  for (const s of ["s1", "s2", "s3"]) for (const m of steps) assert.ok(dist(g.pos[s], g.pos[m]) >= 40);
  const free = layoutGoals([goal("q1")], { q1: BY_GOAL.q1 }, BOX).goals.q1;
  assert.deepEqual(free.pos.m4, { ...g.pos.m4, y: g.pos.m4.y - (g.goal.y - free.goal.y) });
  assert.ok(g.pos.s1.y < L.height);
});
test("side missions of an any-order goal sit left of the fan at goal.x - 250", () => {
  const by = { s: [mission("a", "s"), mission("b", "s"), mission("z", "s", [], true), mission("y", "s", [], true)] };
  const g = layoutGoals([goal("s", "any")], by, BOX).goals.s;
  assert.equal(g.pos.z.x, g.goal.x - 250);
  assert.equal(g.pos.z.y - g.pos.y.y, 60);
  for (const m of ["a", "b"]) for (const s of ["z", "y"]) assert.ok(dist(g.pos[s], g.pos[m]) >= 40);
});
test("side is a slot even when the goal has no side mission", () => {
  const g = layoutGoals(GOALS, BY_GOAL, BOX).goals.q1;
  assert.equal(typeof g.side.x, "number");
  assert.equal(typeof g.side.y, "number");
  assert.equal(g.pos.side, undefined);
});

test("a goal with zero missions yields no positions and still gets a lane and a goal circle", () => {
  const L = layoutGoals([goal("e"), goal("f")], {}, BOX);
  assert.deepEqual(L.goals.e.pos, {});
  assert.equal(L.goals.f.goal.y - L.goals.e.goal.y, 240);
  assert.equal(L.height, 20 + 240 + 240 + 20);
  assert.equal(L.goals.e.start.x, 70);
  const any = layoutGoals([goal("e", "any")], { e: [] }, BOX).goals.e;
  assert.deepEqual(any.pos, {});
  assert.equal(any.start, null);
});
test("missions listed for a goal but unknown to it are ignored; missing by-goal keys are fine", () => {
  const L = layoutGoals([goal("a")], { a: [mission("x", "a")], ghost: [mission("y", "ghost")] }, BOX);
  assert.deepEqual(Object.keys(L.goals), ["a"]);
  assert.deepEqual(Object.keys(L.goals.a.pos), ["x"]);
});

test("the real fixture lays out with nodes 40px apart and every point inside the drawing area", () => {
  const input = JSON.parse(readFileSync(new URL("./fixtures/quest-fixture.json", import.meta.url), "utf8"));
  const m = merge(input);
  const by = {};
  for (const x of m.missions) (by[x.goal] ??= []).push(x);
  const res = layoutGoals(m.goals, by, BOX);
  assert.equal(Object.keys(res.goals).length, 3);
  const all = nodes(res);
  assert.equal(all.length, 3 + 13);
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) assert.ok(dist(all[i], all[j]) >= 40, `${i} ${j}`);
  const pts = [...all, ...Object.values(res.goals).flatMap((g) => [g.side, ...(g.start ? [g.start] : [])])];
  for (const p of pts) assert.ok(p.x >= 0 && p.x <= BOX.w && p.y >= 0 && p.y <= res.height, JSON.stringify(p));
});

test("layoutGoals does not mutate its inputs", () => {
  const goals = structuredClone(GOALS);
  const by = structuredClone(BY_GOAL);
  const box = { ...BOX };
  layoutGoals(goals, by, box);
  assert.deepEqual(goals, GOALS);
  assert.deepEqual(by, BY_GOAL);
  assert.deepEqual(box, BOX);
});

const many = (n, g) => Array.from({ length: n }, (_, i) => mission(`${g}${i}`, g));
const BIG = { w: 1200, h: 688 };

test("an any-order goal of 6 stays on the ring and 7 or more become a list", () => {
  const ring = layoutGoals([goal("a", "any")], { a: many(6, "a") }, BIG).goals.a;
  assert.equal(ring.list, false);
  const list = layoutGoals([goal("a", "any")], { a: many(7, "a") }, BIG).goals.a;
  assert.equal(list.list, true);
});
test("a listed goal of 31 keeps every row at least 52px apart, left of the goal circle, with no overlap", () => {
  const res = layoutGoals([goal("a", "any")], { a: many(31, "a") }, BIG);
  const L = res.goals.a;
  const pts = Object.values(L.pos);
  assert.equal(pts.length, 31);
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const same = pts[i].x === pts[j].x;
    assert.ok(same ? Math.abs(pts[i].y - pts[j].y) >= 52 : Math.abs(pts[i].x - pts[j].x) >= 380);
  }
  for (const p of pts) assert.ok(p.x + 16 + 10 + 300 < L.goal.x - 40, "captions end before the goal circle");
  assert.ok(res.height < 1000, `lane height ${res.height}`);
});
test("a listed goal reads rank down the first column", () => {
  const L = layoutGoals([goal("a", "any")], { a: many(10, "a") }, BIG).goals.a;
  assert.ok(L.pos.a0.y < L.pos.a1.y && L.pos.a0.x === L.pos.a1.x);
});
test("a narrow box gets one column", () => {
  const L = layoutGoals([goal("a", "any")], { a: many(10, "a") }, { w: 700, h: 688 }).goals.a;
  assert.equal(new Set(Object.values(L.pos).map((p) => p.x)).size, 1);
});

test("bigGoals picks only any-order goals with 7 or more steps (side missions do not count)", () => {
  const goals = [goal("a", "any"), goal("b", "any"), goal("c", "steps")];
  const by = { a: many(7, "a"), b: [...many(6, "b"), mission("bs", "b", [], true)], c: many(9, "c") };
  assert.deepEqual([...bigGoals(goals, by)], ["a"]);
});
test("a collapsed goal takes a short lane, has no mission positions, and the next goal starts right under it", () => {
  const shut = layoutGoals([goal("a", "any"), goal("z")], { a: [], z: [mission("z1", "z")] }, BIG, new Set(["a"]));
  assert.equal(shut.goals.a.shut, true);
  assert.deepEqual(shut.goals.a.pos, {});
  assert.ok(shut.goals.z.goal.y - shut.goals.a.goal.y < 400, "the next goal starts right under it");
});

test("shutCentre centres the goal circles only when every goal is collapsed", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `m${i}`, goal: "g", side: false }));
  const goals = [{ id: "g", order: "any" }];
  const shut = layoutGoals(goals, { g: [] }, { w: 1200, h: 800 }, new Set(["g"]));
  assert.equal(shutCentre(shut, 1200), 600 - shut.goals.g.goal.x);
  const open = layoutGoals(goals, { g: many }, { w: 1200, h: 800 });
  assert.equal(shutCentre(open, 1200), null);
  assert.equal(shutCentre({ goals: {} }, 1200), null);
});

// Islands: any-order goals sit in a grid across the full width, each on its own island.
const anyGoals = (n) => Array.from({ length: n }, (_, i) => goal(`i${i}`, "any"));
const anyBy = (gs, steps = 4) => Object.fromEntries(gs.map((g) => [g.id, many(steps, g.id)]));
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (pt, b) => pt.x >= b.x && pt.x <= b.x + b.w && pt.y >= b.y && pt.y <= b.y + b.h;

test("four any-order goals fill two columns across the whole width, two to a row", () => {
  const gs = anyGoals(4);
  const L = layoutGoals(gs, anyBy(gs), BOX).goals;
  const xs = gs.map((g) => L[g.id].goal.x);
  assert.ok(xs[0] < BOX.w / 2 && xs[1] > BOX.w / 2, `x ${xs}`);
  assert.equal(xs[0], xs[2]);
  assert.equal(xs[1], xs[3]);
  assert.equal(L.i0.goal.y, L.i1.goal.y);
  assert.ok(L.i2.goal.y > L.i0.goal.y);
  assert.equal(L.i2.goal.y, L.i3.goal.y);
});
test("a box too narrow for two islands gets one column", () => {
  const gs = anyGoals(3);
  const xs = gs.map((g) => layoutGoals(gs, anyBy(gs), { w: 700, h: 688 }).goals[g.id].goal.x);
  assert.equal(new Set(xs).size, 1);
});
test("an island keeps its goal's missions at the same offsets as before the grid", () => {
  const gs = anyGoals(2);
  const L = layoutGoals(gs, anyBy(gs, 3), BOX).goals;
  for (const g of gs) {
    const l = L[g.id];
    for (const p of Object.values(l.pos)) assert.ok(Math.abs(dist(p, l.goal) - 150) < 1e-9);
  }
});
test("every lane has an island that holds all of its points, and a wide goal fills its own row", () => {
  const gs = [goal("o"), ...anyGoals(2), goal("l", "any")];
  const by = { o: BY_GOAL.q1, i0: many(4, "i0"), i1: many(3, "i1"), l: many(9, "l") };
  const res = layoutGoals(gs, by, BOX);
  for (const g of gs) {
    const l = res.goals[g.id];
    assert.ok(l.island.w > 0 && l.island.h > 0, g.id);
    for (const p of [l.goal, ...(l.start ? [l.start] : []), ...Object.values(l.pos)]) assert.ok(inside(p, l.island), `${g.id} ${JSON.stringify(p)}`);
  }
  assert.ok(res.goals.i0.goal.y === res.goals.i1.goal.y);
  assert.ok(res.goals.l.goal.y > res.goals.i0.goal.y);
});
test("for 1 to 8 goals of every kind no two islands overlap and all lie inside the box", () => {
  const kinds = [
    (id) => [goal(id), [mission(`${id}a`, id), mission(`${id}b`, id, [`${id}a`])]],
    (id) => [goal(id, "any"), many(4, id)],
    (id) => [goal(id, "any"), many(6, id)],
    (id) => [goal(id, "any"), many(9, id)],
    (id) => [goal(id, "any"), [...many(3, id), mission(`${id}s`, id, [], true)]],
  ];
  for (let n = 1; n <= 8; n++) {
    for (let shift = 0; shift < kinds.length; shift++) {
      const made = Array.from({ length: n }, (_, i) => kinds[(i + shift) % kinds.length](`g${i}`));
      const gs = made.map(([g]) => g);
      const by = Object.fromEntries(made.map(([g, list]) => [g.id, list]));
      const res = layoutGoals(gs, by, BOX);
      const boxes = gs.map((g) => res.goals[g.id].island);
      boxes.forEach((b, i) => {
        assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= BOX.w && b.y + b.h <= res.height, `n=${n} shift=${shift} ${i} ${JSON.stringify(b)}`);
        for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(b, boxes[j]), `n=${n} shift=${shift} ${i}/${j}`);
      });
    }
  }
});
test("a collapsed goal sits in a grid cell beside an open one, with an island under its circle", () => {
  const gs = anyGoals(2);
  const res = layoutGoals(gs, { i0: [], i1: many(4, "i1") }, BOX, new Set(["i0"]));
  assert.equal(res.goals.i0.shut, true);
  assert.ok(inside(res.goals.i0.goal, res.goals.i0.island));
  assert.ok(res.goals.i0.goal.x < res.goals.i1.goal.x + 400 && res.goals.i0.goal.x !== res.goals.i1.goal.x);
  assert.ok(!overlap(res.goals.i0.island, res.goals.i1.island));
});
test("islandOutline: a closed ring of finite points that stays inside its box, the same every time", () => {
  const box = { x: 40, y: 30, w: 460, h: 380 };
  const a = islandOutline(box, "alpha");
  assert.deepEqual(a, islandOutline(box, "alpha"));
  assert.notDeepEqual(a, islandOutline(box, "beta"));
  assert.ok(a.length >= 24);
  for (const [x, y] of a) assert.ok(Number.isFinite(x) && Number.isFinite(y) && x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h);
  const xs = a.map((p) => p[0]);
  assert.ok(Math.min(...xs) <= box.x + 12 && Math.max(...xs) >= box.x + box.w - 12);
  assert.ok(islandOutline(box, "alpha", 6).every(([x]) => x >= box.x - 6 && x <= box.x + box.w + 6));
  assert.deepEqual(islandOutline({ x: 0, y: 0, w: NaN, h: 10 }, "x"), []);
});

// Captions: what the real feed showed was names running over each other, over the goal banner and
// out of their island. Placement is pure, so every fan size is checked here.
const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const NODE = 16;
const nodeRect = (p) => [p.x - NODE, p.y - NODE, p.x + NODE, p.y + NODE];
const within = (r, b) => r[0] >= b.x && r[1] >= b.y && r[2] <= b.x + b.w && r[3] <= b.y + b.h;
test("fanSide puts a caption outward from the goal: left, right, above or below its marker", () => {
  assert.deepEqual([-150, -120, -90, -60, -30, 30, 90, 150].map(fanSide), ["left", "left", "above", "right", "right", "right", "below", "left"]);
});
test("fan captions (1 to 6 missions) never overlap each other, a marker, the goal banner, and stay on the island", () => {
  for (let n = 1; n <= 6; n++) {
    const L = layoutGoals([goal("a", "any")], { a: many(n, "a") }, BIG).goals.a;
    const ids = Object.keys(L.pos);
    const caps = ids.map((id) => captionRect(L.pos[id], L.caps[id]));
    const block = goalBlock(L.goal);
    caps.forEach((c, i) => {
      assert.ok(within(c, L.island), `n=${n} caption ${i} leaves the island`);
      assert.ok(!hit(c, block), `n=${n} caption ${i} hits the goal circle or banner`);
      ids.forEach((id, j) => {
        assert.ok(!hit(c, nodeRect(L.pos[id])), `n=${n} caption ${i} hits marker ${j}`);
        if (j > i) assert.ok(!hit(c, caps[j]), `n=${n} captions ${i}/${j} overlap`);
      });
    });
  }
});
test("fan islands in a row still do not overlap, with captions counted", () => {
  const gs = anyGoals(4);
  const res = layoutGoals(gs, Object.fromEntries(gs.map((g, i) => [g.id, many(i + 3, g.id)])), { w: 1300, h: 688 });
  const boxes = gs.map((g) => res.goals[g.id].island);
  boxes.forEach((b, i) => {
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= 1300 && b.y + b.h <= res.height, `${i} ${JSON.stringify(b)}`);
    for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(b, boxes[j]), `${i}/${j}`);
  });
});
test("a collapsed goal's island holds its circle, its banner and the hint line under them", () => {
  const L = layoutGoals([goal("a", "any")], { a: [] }, BIG, new Set(["a"])).goals.a;
  assert.ok(within([L.goal.x - 160, L.goal.y - 50, L.goal.x + 160, L.goal.y + 50 + 8 + 26 + 8 + 24 + 12], L.island));
});
test("shortName keeps a short name, and cuts a long one to about three lines with an ellipsis", () => {
  assert.equal(shortName("Fix the status of ZZZ-26", 160), "Fix the status of ZZZ-26");
  const cut = shortName("Review account-switcher #101 (one failing check) and send the Slack reply to the client", 120, 2);
  assert.ok(cut.endsWith("…") && cut.length <= 2 * Math.floor(120 / 6.5), cut);
  assert.equal(shortName("", 120), "");
});
test("a fan island, captions included, fits one grid cell, so two sit side by side in a 1100 px box", () => {
  const gs = anyGoals(2);
  const res = layoutGoals(gs, { i0: many(6, "i0"), i1: many(4, "i1") }, { w: 1100, h: 688 });
  assert.ok(res.goals.i1.island.x >= res.goals.i0.island.x + res.goals.i0.island.w); // one row, side by side
  for (const g of gs) assert.ok(res.goals[g.id].island.w <= 540, `${g.id} ${res.goals[g.id].island.w}`);
});
