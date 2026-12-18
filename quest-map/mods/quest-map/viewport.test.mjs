import { test } from "node:test";
import assert from "node:assert/strict";
import { drawScale, fit, isLod, lodK, panToFocus, toScreen, wheelFactor, zoomAt } from "./viewport.js";

test("zoomAt keeps the cursor point fixed and clamps z", () => {
  const vp = zoomAt({ x: 0, y: 0, z: 1 }, 1.25, 100, 100);
  assert.equal(vp.z, 1.25);
  assert.equal(vp.x + 100 * 1.25, 100 + 0); // the point (100,100) maps back to (100,100)
  assert.equal(zoomAt({ x: 0, y: 0, z: 2.4 }, 2, 0, 0).z, 2.5);
  assert.equal(zoomAt({ x: 0, y: 0, z: 0.31 }, 0.5, 0, 0).z, 0.3);
});

test("zoomAt keeps the point under the cursor fixed on a panned view too", () => {
  const vp = { x: -40, y: 30, z: 0.8 };
  const world = { x: (200 - vp.x) / vp.z, y: (150 - vp.y) / vp.z };
  const next = zoomAt(vp, 1.5, 200, 150);
  const back = toScreen(next, world);
  assert.ok(Math.abs(back.x - 200) < 1e-9 && Math.abs(back.y - 150) < 1e-9);
});

test("zoomAt does not jump in when asked to zoom out of a fit below the lower limit", () => {
  const out = zoomAt({ x: 0, y: 64, z: 0.227 }, 0.8, 0, 0);
  assert.ok(out.z <= 0.227 && out.z > 0);
  assert.equal(zoomAt({ x: 0, y: 64, z: 0.227 }, 1.25, 0, 0).z > 0.227, true);
});

test("zoomAt ignores a factor that is not a positive number", () => {
  const vp = { x: 5, y: 6, z: 1 };
  for (const f of [0, -1, NaN, Infinity, undefined, "2"]) assert.deepEqual(zoomAt(vp, f, 10, 10), vp);
});

test("fit: a box that fits stays 1:1; a tall box shrinks and is padded at the top", () => {
  assert.deepEqual(fit({ w: 1200, h: 688, vw: 1200, vh: 688 }), { x: 0, y: 0, z: 1 });
  const f = fit({ w: 1200, h: 2750, vw: 1200, vh: 688 });
  assert.ok(f.z < 0.3 && f.y === 64);
});

test("fit: a tall narrow box is centred; a wide short one shrinks to the width without a pad", () => {
  const tall = fit({ w: 600, h: 2000, vw: 1200, vh: 700 });
  assert.equal(tall.z, (700 - 64) / 2000);
  assert.equal(tall.x, (1200 - 600 * tall.z) / 2);
  assert.deepEqual(fit({ w: 2400, h: 300, vw: 1200, vh: 700 }), { x: 0, y: 0, z: 0.5 });
});

test("fit: an unusable box gives the 1:1 view", () => {
  assert.deepEqual(fit({ w: 0, h: 0, vw: 1200, vh: 700 }), { x: 0, y: 0, z: 1 });
  assert.deepEqual(fit(null), { x: 0, y: 0, z: 1 });
});

test("overview detail switches on below 0.5 and goal circles scale up to 3x", () => {
  assert.equal(isLod(0.49), true);
  assert.equal(isLod(0.5), false);
  assert.equal(lodK(0.237) > 1.6 && lodK(0.237) < 1.8, true);
  assert.equal(lodK(0.05), 3);
  assert.equal(lodK(1), 1);
});

test("toScreen scales then offsets", () => {
  assert.deepEqual(toScreen({ x: 10, y: -20, z: 2 }, { x: 5, y: 7 }), { x: 20, y: -6 });
});

test("wheelFactor: scrolling up zooms in, down zooms out, nothing does nothing", () => {
  assert.ok(wheelFactor(-100) > 1);
  assert.ok(wheelFactor(100) < 1);
  assert.equal(wheelFactor(0), 1);
  assert.equal(wheelFactor(NaN), 1);
  assert.ok(wheelFactor(-100000) <= 1.5 && wheelFactor(100000) >= 1 / 1.5);
});

const VIEW = { w: 800, h: 600 };
const MARGIN = 24;
const box = (x, y, w = 100, h = 60) => ({ x, y, w, h });

test("panToFocus: a marker below the fold is brought up to the bottom margin", () => {
  const next = panToFocus({ x: 0, y: 0, z: 1 }, box(300, 900), VIEW);
  assert.equal(next.z, 1);
  assert.equal(next.x, 0);
  assert.equal(next.y, 600 - MARGIN - 960);
});

test("panToFocus: a marker left of the view is brought in to the left margin", () => {
  const next = panToFocus({ x: 0, y: 0, z: 1 }, box(-300, 200), VIEW);
  assert.equal(next.x, MARGIN + 300);
  assert.equal(next.y, 0);
});

test("panToFocus: right of the view and above it", () => {
  const right = panToFocus({ x: 0, y: 0, z: 1 }, box(1200, 100), VIEW);
  assert.equal(right.x, 800 - MARGIN - 1300);
  const above = panToFocus({ x: 0, y: -500, z: 1 }, box(100, 100), VIEW);
  assert.equal(above.y, MARGIN - 100);
});

test("panToFocus: a marker already fully visible leaves the view unchanged", () => {
  const vp = { x: -20, y: 10, z: 1 };
  assert.deepEqual(panToFocus(vp, box(100, 100), VIEW), vp);
});

test("panToFocus: a marker partly clipped is pulled fully in, with the margin", () => {
  const next = panToFocus({ x: 0, y: 0, z: 1 }, box(750, 100), VIEW); // spans 750..850 of 800
  assert.equal(next.x, 800 - MARGIN - 850);
});

test("panToFocus: a marker closer than the margin to an edge is nudged to the margin", () => {
  const next = panToFocus({ x: 0, y: 0, z: 1 }, box(10, 100), VIEW);
  assert.equal(next.x, MARGIN - 10);
});

test("panToFocus: a marker bigger than the view is top-left aligned", () => {
  const next = panToFocus({ x: 0, y: 0, z: 1 }, { x: 500, y: 700, w: 2000, h: 1500 }, VIEW);
  assert.deepEqual(next, { x: MARGIN - 500, y: MARGIN - 700, z: 1 });
});

test("panToFocus: zoom is respected (box is in world units)", () => {
  const next = panToFocus({ x: 0, y: 0, z: 0.5 }, box(400, 1400), VIEW); // screen 200..250, 700..730
  assert.equal(next.z, 0.5);
  assert.equal(next.x, 0);
  assert.equal(next.y, 600 - MARGIN - 730);
});

test("panToFocus: an unusable box or view leaves the view alone", () => {
  const vp = { x: 1, y: 2, z: 1 };
  assert.deepEqual(panToFocus(vp, null, VIEW), vp);
  assert.deepEqual(panToFocus(vp, box(NaN, 0), VIEW), vp);
  assert.deepEqual(panToFocus(vp, box(0, 0), { w: 0, h: 0 }), vp);
});

test("drawScale: overview detail grows goal circles, keeps markers visible and text readable", () => {
  const near = drawScale(1);
  assert.deepEqual(near, { z: 1, lod: false, node: 1, goal: 1, text: 1 });
  const far = drawScale(0.237);
  assert.equal(far.lod, true);
  assert.ok(Math.abs(far.goal - 0.4) < 1e-9); // 0.237 * lodK
  assert.equal(far.node, 0.3);
  assert.equal(far.text, 0.7);
  assert.equal(drawScale(0.05).goal, 0.05 * 3);
  const mid = drawScale(0.6);
  assert.deepEqual([mid.lod, mid.node, mid.goal, mid.text], [false, 0.6, 0.6, 0.7]);
  const big = drawScale(2);
  assert.deepEqual([big.node, big.goal, big.text], [2, 2, 2]);
});
