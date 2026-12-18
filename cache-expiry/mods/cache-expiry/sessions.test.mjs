import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionRows, rowsSummary, idleText, kTokens, filterRows, groupBySpace } from "./sessions.js";

const now = 10 * 60 * 60_000;
const opts = { ttlMinutes: 60, hot: "#ff0000", cold: "#0000ff", compactTokens: 100_000 };
const agent = (address, app, status = "idle", extra = {}) =>
  ({ address, app, status, space_name: "S", tab_name: address, title: "", focused: false, ...extra });

test("idleText: minutes, hours and days", () => {
  assert.equal(idleText(12), "12m");
  assert.equal(idleText(120), "2h");
  assert.equal(idleText(125), "2h 5m");
  assert.equal(idleText(3 * 24 * 60 + 5), "3d");
});

test("sessionRows: Claude warmth from the last turn, Codex from its hit rate, hottest first", () => {
  const rows = sessionRows([
    agent("t1", "claude-code"), agent("t2", "codex"), agent("t3", "claude-code"),
    agent("t4", "shell"), agent("t5", "claude-code", "working"),
  ], {
    t1: { at: now - 30 * 60_000, tokens: 120_000 },
    t2: { codexHit: 90, tokens: 250_000 },
    t3: { at: now - 90 * 60_000, tokens: 5_000 },
  }, now, opts);
  assert.deepEqual(rows.map((r) => r.address), ["t2", "t1", "t3", "t5"]);
  const [codex, warm, cold, none] = rows;
  assert.equal(codex.clear, "/new");
  assert.equal(warm.clear, "/clear");
  assert.equal(warm.temp, 0.5);
  assert.equal(warm.detail, "warm · cold in 30m");
  assert.equal(warm.context, 120_000);
  assert.equal(warm.large, true);
  assert.equal(codex.context, 250_000);
  assert.equal(codex.large, true);
  assert.equal(codex.detail, "90% cached on the last request");
  assert.equal(cold.temp, 1);
  assert.equal(cold.color, "#0000ff");
  assert.equal(cold.detail, "cold · idle 1h 30m");
  assert.equal(cold.large, false);
  assert.equal(none.temp, null);
  assert.equal(none.color, null);
  assert.equal(none.clearable, false);
  assert.equal(none.context, null);
  assert.equal(none.large, false);
  assert.equal(kTokens(246_400), "246k");
  assert.equal(warm.clearable, true);
});

test("rowsSummary counts warm, cold and unsampled", () => {
  assert.equal(rowsSummary([]), "No Claude or Codex sessions open");
  assert.equal(rowsSummary([{ temp: 0.2 }, { temp: 1 }, { temp: null }]), "1 warm · 1 cold · 1 unsampled");
  assert.equal(rowsSummary([{ temp: 0.2 }]), "1 warm · 0 cold");
});

test("sessionRows: each session's own cache lifetime; a timed Codex sample cools with time", () => {
  const MIN = 60_000;
  const rows = sessionRows([agent("short", "claude-code"), agent("long", "claude-code"), agent("cx", "codex")], {
    short: { at: now - 10 * MIN, tokens: 1, ttlMs: 5 * MIN },
    long: { at: now - 10 * MIN, tokens: 1, ttlMs: 60 * MIN },
    cx: { at: now - 15 * MIN, tokens: 1, ttlMs: 30 * MIN, codexHit: 97 },
  }, now, opts);
  const by = Object.fromEntries(rows.map((r) => [r.address, r]));
  assert.equal(by.short.temp, 1);
  assert.equal(by.short.detail, "cold · idle 10m");
  assert.equal(by.long.detail, "warm · cold in 50m");
  assert.equal(by.cx.temp, 0.5);
  assert.equal(by.cx.detail, "warm · cold in 15m · 97% cached");
});

test("filterRows: every word must appear in the space or tab name, case ignored", () => {
  const rows = sessionRows([
    agent("t1", "claude-code", "idle", { space_name: "Alpha", tab_name: "fix-login" }),
    agent("t2", "codex", "idle", { space_name: "Beta", tab_name: "", title: "Login page" }),
    agent("t3", "claude-code", "idle", { space_name: "alpha", tab_name: "docs" }),
  ], {}, now, opts);
  assert.equal(filterRows(rows, "").length, 3);
  assert.equal(filterRows(rows, "   ").length, 3);
  assert.deepEqual(filterRows(rows, "LOGIN").map((r) => r.address), ["t1", "t2"]);
  assert.deepEqual(filterRows(rows, "alpha").map((r) => r.address), ["t1", "t3"]);
  assert.deepEqual(filterRows(rows, "alpha login").map((r) => r.address), ["t1"]);
  assert.deepEqual(filterRows(rows, "gamma"), []);
});

test("groupBySpace: hottest space first, rows keep their order, each group summarised", () => {
  const rows = sessionRows([
    agent("t1", "claude-code", "idle", { space_name: "Alpha" }),
    agent("t2", "claude-code", "idle", { space_name: "Beta" }),
    agent("t3", "claude-code", "idle", { space_name: "Alpha" }),
    agent("t4", "claude-code", "idle", { space_name: "" }),
  ], {
    t1: { at: now - 90 * 60_000, tokens: 1 },
    t2: { at: now - 10 * 60_000, tokens: 1 },
    t3: { at: now - 30 * 60_000, tokens: 1 },
  }, now, opts);
  const groups = groupBySpace(rows);
  assert.deepEqual(groups.map((g) => g.space), ["Beta", "Alpha", "No space"]);
  assert.deepEqual(groups[1].rows.map((r) => r.address), ["t3", "t1"]);
  assert.equal(groups[1].summary, "1 warm · 1 cold");
  assert.equal(groups[0].rows[0].tab, "t2");
  assert.deepEqual(groupBySpace([]), []);
});
