import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateFeed } from "./shapes.js";

test("validateFeed rejects a wrong date, a non-array missions and a link without t", () => {
  assert.equal(validateFeed({ date: "7 Dec", me: {}, missions: [] }).ok, false);
  assert.equal(validateFeed({ date: "2026-12-07", me: {}, missions: {} }).ok, false);
  assert.equal(validateFeed({ date: "2026-12-07", me: {}, missions: [{ name: "x", links: [{ label: "y" }] }] }).ok, false);
  assert.equal(validateFeed({ date: "2026-12-07", me: {}, missions: [] }).ok, true);
});

test("validateFeed returns a short error string and rejects non-objects", () => {
  for (const bad of [null, undefined, 5, "x", []]) {
    const r = validateFeed(bad);
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, "string");
  }
  const r = validateFeed({ date: "7 Dec", me: {}, missions: [] });
  assert.match(r.error, /date/);
});

test("validateFeed checks me, mission names and optional field types", () => {
  const ok = (m) => validateFeed({ date: "2026-12-07", me: {}, missions: [m] }).ok;
  assert.equal(validateFeed({ date: "2026-12-07", me: null, missions: [] }).ok, false);
  assert.equal(validateFeed({ date: "2026-12-07", me: { github: 5 }, missions: [] }).ok, false);
  assert.equal(ok({ name: "x" }), true);
  assert.equal(ok({}), false);
  assert.equal(ok({ name: "x", links: [{ t: "bogus", label: "y" }] }), false);
  assert.equal(ok({ name: "x", links: [{ t: "pr", label: "y", href: 3 }] }), false);
  assert.equal(ok({ name: "x", rank: "1" }), false);
  assert.equal(ok({ name: "x", blockedBy: [1] }), false);
  assert.equal(ok({ name: "x", party: [{ who: "a" }] }), false);
  assert.equal(ok({ name: "x", party: [{ who: "a", part: "review", done: true, you: false }] }), true);
  assert.equal(ok({ name: "x", parent: { id: "AB-1" } }), false);
});

test("validateFeed accepts the example feed and returns it as the feed", () => {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/quest-feed-example.json", import.meta.url), "utf8"));
  const r = validateFeed(raw);
  assert.equal(r.ok, true, r.ok ? "" : r.error);
  assert.equal(r.feed, raw);
});

test("validateFeed treats an explicit null as absent but still rejects a wrong type", () => {
  const ok = (m) => validateFeed({ date: "2026-12-07", me: {}, missions: [m] }).ok;
  assert.equal(ok({ name: "x", assignee: null, estimate: null, blockedBy: null, party: null }), true);
  assert.equal(ok({ name: "x", links: null, parent: null, project: null, reviewers: null, rank: null, today: null }), true);
  assert.equal(ok({ name: "x", assignee: 5 }), false);
  assert.equal(validateFeed({ date: "2026-12-07", me: { github: null }, missions: [] }).ok, true);
});

test("validateFeed accepts an optional boolean side flag and an optional string link state", () => {
  const ok = (m) => validateFeed({ date: "2026-12-07", me: {}, missions: [m] }).ok;
  assert.equal(ok({ name: "x", side: true }), true);
  assert.equal(ok({ name: "x", side: null }), true);
  assert.equal(ok({ name: "x", side: "yes" }), false);
  assert.equal(ok({ name: "x", links: [{ t: "pr", label: "y", state: "open" }] }), true);
  assert.equal(ok({ name: "x", links: [{ t: "pr", label: "y", state: null }] }), true);
  assert.equal(ok({ name: "x", links: [{ t: "pr", label: "y", state: 3 }] }), false);
});
