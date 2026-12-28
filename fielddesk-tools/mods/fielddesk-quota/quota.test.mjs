import test from "node:test";
import assert from "node:assert/strict";
import { barColors, codexDue, duration, gradientSlice, nextCodexRead, pace, preferences, reading } from "./quota.js";

const now = Date.parse("2026-11-29T10:00:00Z");
const fixture = {
  provider: "codex", weeklyUsedPercent: 100,
  observedAt: "2026-11-29T09:58:00Z", resetsAt: "2026-12-01T11:00:00Z",
};

test("quota preferences keep provider switches independent and default missing or invalid sizes to Medium", () => {
  const defaults = { codex: true, claude: true, session: true, theme: "classic", size: "medium", codexColor: "automatic", claudeColor: "automatic" };
  assert.deepEqual(preferences({ claude: false, theme: "arcade" }), { ...defaults, claude: false, theme: "arcade" });
  assert.deepEqual(preferences({ codex: false, theme: "invalid", size: "invalid" }), { ...defaults, codex: false });
  for (const size of ["small", "medium", "large", "xlarge"]) {
    assert.equal(preferences({ size }).size, size);
  }
});

test("provider colors are independent and stale meters still dim", () => {
  const { codexColor, claudeColor } = preferences({ codexColor: "ocean", claudeColor: "#invalid" });
  const theme = { dim: "#777777", blocked: "#cc4444", working: "#cc8844", accent: "#4488cc" };
  assert.equal(codexColor, "ocean");
  assert.equal(claudeColor, "automatic");
  assert.deepEqual(barColors(theme, claudeColor, 14), [theme.blocked]);
  assert.deepEqual(barColors(theme, claudeColor, 15), [theme.working]);
  assert.deepEqual(barColors(theme, claudeColor, 35), [theme.accent]);
  assert.deepEqual(barColors(theme, "mint", 25), ["#49c49a"]);
  assert.deepEqual(barColors(theme, codexColor, 25), ["#55c8ff", "#8869f2"]);
  assert.deepEqual(barColors(theme, codexColor, 25, true), [theme.dim]);
});

test("separate fill pieces share one color ramp", () => {
  assert.deepEqual(gradientSlice("#00ff00", "#ff0000", 0, 5, 10), ["#00ff00", "#808000"]);
  assert.deepEqual(gradientSlice("#00ff00", "#ff0000", 5, 5, 10), ["#808000", "#ff0000"]);
});

test("exhausted, stale, and unavailable are distinct", () => {
  assert.equal(reading("codex", fixture, now).remaining, 0);
  assert.equal(reading("codex", { ...fixture, observedAt: "2026-11-29T09:56:00Z" }, now).stale, true);
  assert.equal(reading("codex", { ...fixture, resetsAt: "2026-11-29T10:00:00Z" }, now), null);
  assert.equal(reading("codex", { ...fixture, weeklyUsedPercent: "100" }, now), null);
  assert.equal(reading("claude", fixture, now), null);
});

test("Claude 5h window is on by default, Claude-only, and hidden once its window has reset", () => {
  const claude = {
    ...fixture, provider: "claude", observedAt: "2026-11-29T09:59:00Z",
    sessionUsedPercent: 25, sessionResetsAt: "2026-11-29T12:30:00Z",
  };
  assert.equal(preferences({}).session, true);
  assert.equal(preferences({ session: false }).session, false);
  assert.deepEqual(reading("claude", claude, now).session, { remaining: 75, reset: Date.parse("2026-11-29T12:30:00Z") });
  assert.equal(reading("claude", { ...claude, sessionResetsAt: "2026-11-29T10:00:00Z" }, now).session, null);
  assert.equal(reading("claude", { ...claude, sessionUsedPercent: "25" }, now).session, null);
  assert.equal(reading("claude", { ...claude, sessionUsedPercent: undefined }, now).session, null);
  assert.equal(reading("codex", { ...claude, provider: "codex", sessionUsedPercent: 25 }, now).session, null);
});

test("wake, visibility changes and clock jumps refresh early, failures retry once at 15s", () => {
  const due = nextCodexRead(now, true, true);
  assert.equal(due, now + 60_000);
  assert.equal(codexDue(now, due, now - 5000), false);
  assert.equal(codexDue(now, due, 0), true);
  assert.equal(codexDue(now, due, now - 20_000), true);
  assert.equal(codexDue(now, due, now + 1000), true);
  assert.equal(codexDue(due, due, due - 5000), true);
  assert.equal(nextCodexRead(now, false, false), now + 15_000);
  assert.equal(nextCodexRead(now, false, true), due);
});

test("countdown stays compact and weekly pace uses observation time", () => {
  const hour = 3_600_000;
  assert.equal(duration(30_000), "<1m");
  assert.equal(duration(120_000), "2m");
  assert.equal(duration(2.5 * hour), "2h 30m");
  assert.equal(duration(51 * hour), "2d 3h");
  const halfway = { reset: now + 84 * hour, age: 0, remaining: 60 };
  assert.match(pace(halfway, now), /~20% left/);
  assert.match(pace({ ...halfway, remaining: 49 }, now), /runs out/);
  assert.equal(pace({ ...halfway, stale: true }, now), null);
  assert.equal(pace({ ...halfway, remaining: 0 }, now), null);
  assert.equal(pace({ ...halfway, reset: now + 162 * hour, age: 1000 }, now), null);
});
