import { test } from "node:test";
import assert from "node:assert/strict";
import { ATLAS, hexToRgba } from "./theme.js";

test("ATLAS carries the ten tokens as #rrggbb", () => {
  assert.deepEqual(Object.keys(ATLAS).sort(), ["accent", "bg", "bg2", "done", "ink", "line", "muted", "sea", "shore", "side"]);
  for (const v of Object.values(ATLAS)) assert.match(v, /^#[0-9a-f]{6}$/);
});

test("hexToRgba returns the kit's #rrggbbaa form", () => {
  assert.equal(hexToRgba("#9b2d20", 1), "#9b2d20ff");
  assert.equal(hexToRgba("#9b2d20", 0), "#9b2d2000");
  assert.equal(hexToRgba("#9b2d20", 0.5), "#9b2d2080");
});

test("hexToRgba clamps alpha, expands #rgb and keeps an unreadable colour as it was", () => {
  assert.equal(hexToRgba("#fff", 2), "#ffffffff");
  assert.equal(hexToRgba("#000000", -1), "#00000000");
  assert.equal(hexToRgba("#000000", Number.NaN), "#000000ff");
  assert.equal(hexToRgba("accent", 0.5), "accent");
});
