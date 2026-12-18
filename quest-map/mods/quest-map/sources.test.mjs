import { test } from "node:test";
import assert from "node:assert/strict";
import { asOfText, attentionCount, checkOutcomeText, clockText, fixtureStatusKey, freshenFixture, linkCounts, refsOf, sourceRows, statusButtonLabel } from "./sources.js";

const OK = { linear: "ok", github: "ok", slack: "ok", email: "ok" };
const COUNTS = { linear: 3, github: 2, slack: 1, email: 1 };
const rows = (over = {}) => sourceRows({ checkedAt: "2026-12-08T11:22:00", sources: OK, hints: {}, counts: COUNTS, ...over });
const byKey = (list, key) => list.find((r) => r.key === key);

test("clockText: HH:MM today, weekday and date on another day, earlier when unreadable", () => {
  const now = new Date("2026-12-08T15:00:00").getTime();
  assert.equal(clockText("2026-12-08T11:22:00", now), "11:22");
  assert.equal(clockText("2026-12-01T09:05:00", now), "Tue 1 Dec 09:05");
  assert.equal(clockText("not a time", now), "earlier");
  assert.equal(clockText(null, now), "earlier");
  assert.equal(clockText("2026-12-08T11:22:00"), "11:22");
});

test("sourceRows: the four sources in a fixed order, ok ones need nothing", () => {
  const r = rows();
  assert.deepEqual(r.map((x) => x.name), ["Linear", "GitHub", "Slack", "Gmail"]);
  assert.ok(r.every((x) => x.state === "ok" && x.label === "ok" && !x.retry && !x.attention && x.hint === ""));
});

test("sourceRows: a source that did not answer gets Retry and counts as needing attention", () => {
  const gh = byKey(rows({ sources: { ...OK, github: "fail" } }), "github");
  assert.equal(gh.state, "fail");
  assert.equal(gh.label, "didn't answer");
  assert.equal(gh.retry, true);
  assert.equal(gh.attention, true);
  assert.match(gh.hint, /last known/i);
});

test("sourceRows: an off source with links is not connected and shows how to Connect it", () => {
  const hint = "Gmail is not connected. In Claude, open the connector settings and Connect Gmail, then press Retry.";
  const mail = byKey(rows({ sources: { ...OK, email: "off" }, hints: { email: hint } }), "email");
  assert.equal(mail.state, "connect");
  assert.equal(mail.label, "not connected");
  assert.equal(mail.hint, hint);
  assert.equal(mail.retry, true);
  assert.equal(mail.attention, true);
});

test("sourceRows: off with no stored hint still says how to connect, for the kinds that connect", () => {
  const mail = byKey(rows({ sources: { ...OK, email: "off" } }), "email");
  assert.equal(mail.state, "connect");
  assert.match(mail.hint, /Connect Gmail/);
  assert.match(mail.hint, /Claude/);
});

test("sourceRows: off with nothing linked is not a problem", () => {
  const slack = byKey(rows({ sources: { ...OK, slack: "off" }, counts: { ...COUNTS, slack: 0 } }), "slack");
  assert.equal(slack.state, "none");
  assert.equal(slack.label, "no links to check");
  assert.equal(slack.attention, false);
  assert.equal(slack.retry, false);
});

test("sourceRows: a hint text from the file is shown as text and never longer than a line or two", () => {
  const long = "x".repeat(900);
  const mail = byKey(rows({ sources: { ...OK, email: "off" }, hints: { email: long } }), "email");
  assert.ok(mail.hint.length <= 240);
});

test("sourceRows: GitHub off means not checked yet, not a connector to Connect", () => {
  const gh = byKey(rows({ sources: { ...OK, github: "off" } }), "github");
  assert.equal(gh.state, "unchecked");
  assert.doesNotMatch(gh.hint, /Connect/);
});

test("sourceRows: never checked, every row is unchecked and nothing needs attention", () => {
  const r = rows({ checkedAt: null, sources: { linear: "off", github: "off", slack: "off", email: "off" } });
  assert.ok(r.every((x) => x.state === "unchecked" && !x.attention));
  assert.equal(attentionCount(r), 0);
});

test("sourceRows: junk input gives four unchecked rows, no throw", () => {
  for (const bad of [undefined, null, {}, { sources: "x", hints: 5, counts: [] }]) {
    const r = sourceRows(bad);
    assert.equal(r.length, 4);
    assert.ok(r.every((x) => x.attention === false));
  }
  assert.equal(byKey(sourceRows({ checkedAt: "2026-12-08T11:22:00", sources: { linear: "weird" } }), "linear").state, "fail");
});

test("attentionCount counts rows that need attention", () => {
  const r = rows({ sources: { ...OK, github: "fail", email: "off" }, hints: {} });
  assert.equal(attentionCount(r), 2);
});

test("statusButtonLabel: Checked HH:MM, stale marker, and grammar of the attention part", () => {
  const ok = rows();
  assert.equal(statusButtonLabel({ checkedAt: "2026-12-08T11:22:00", stale: false, rows: ok }), "Sources · Checked 11:22");
  assert.equal(statusButtonLabel({ checkedAt: "2026-12-08T11:22:00", stale: true, rows: ok }), "Sources · Checked 11:22 · stale");
  const one = rows({ sources: { ...OK, github: "fail" } });
  assert.equal(statusButtonLabel({ checkedAt: "2026-12-08T11:22:00", stale: false, rows: one }), "Sources · Checked 11:22 · 1 needs attention");
  const two = rows({ sources: { ...OK, github: "fail", email: "off" } });
  assert.equal(statusButtonLabel({ checkedAt: "2026-12-08T11:22:00", stale: true, rows: two }), "Sources · Checked 11:22 · stale · 2 need attention");
  assert.equal(statusButtonLabel({ checkedAt: null, stale: true, rows: ok }), "Sources · Never checked");
  assert.equal(statusButtonLabel({}), "Sources · Never checked");
});

test("asOfText: an answered, fresh link shows its state only", () => {
  const l = { state: "open", source: "GitHub", sourceState: "ok", down: false };
  assert.equal(asOfText(l, { checkedAt: "2026-12-08T11:22:00", stale: false }), "open");
});

test("asOfText: stale adds the as-of time of the link, falling back to the check time", () => {
  const l = { state: "open", source: "GitHub", sourceState: "ok", down: false };
  assert.equal(asOfText(l, { checkedAt: "2026-12-08T11:22:00", stale: true }), "open · as of 11:22");
  assert.equal(asOfText({ ...l, asOf: "2026-12-08T10:41:00" }, { checkedAt: "2026-12-08T11:22:00", stale: true }), "open · as of 10:41");
});

test("asOfText: a source that did not answer keeps the old state with its own as-of time", () => {
  const l = { state: "open", source: "GitHub", sourceState: "fail", down: true, asOf: "2026-12-08T10:41:00" };
  assert.equal(asOfText(l, { checkedAt: "2026-12-08T11:22:00", stale: false }), "open · as of 10:41 · didn't answer");
});

test("asOfText: without a recorded as-of time no state is claimed, only the last check time", () => {
  const l = { state: "open", source: "GitHub", sourceState: "fail", down: true };
  assert.equal(asOfText(l, { checkedAt: "2026-12-08T11:22:00" }), "as of 11:22 · GitHub didn't answer");
  assert.equal(asOfText(l, { checkedAt: null }), "as of earlier · GitHub didn't answer");
});

test("asOfText: an off source shows the old state with its as-of time, or unknown", () => {
  const old = { state: "done", source: "Gmail", sourceState: "off", down: true, asOf: "2026-12-01T09:05:00" };
  const now = new Date("2026-12-08T15:00:00").getTime();
  assert.equal(asOfText(old, { checkedAt: "2026-12-08T11:22:00", now }), "done · as of Tue 1 Dec 09:05 · not connected");
  const none = { state: "unknown", source: "Gmail", sourceState: "off", down: true };
  assert.equal(asOfText(none, {}), "unknown · Gmail not connected");
});

test("asOfText: links with no status source show nothing; junk is unknown", () => {
  assert.equal(asOfText({ state: "unknown", source: "Notion", sourceState: null, down: false }, {}), "");
  assert.equal(asOfText(null, {}), "unknown");
});

test("linkCounts: links per status source, github for pull requests", () => {
  const missions = [
    { links: [{ t: "linear" }, { t: "pr" }, { t: "notion" }] },
    { links: [{ t: "pr" }, { t: "slack" }, { t: "email" }, { t: "herdr" }] },
    { links: null },
  ];
  assert.deepEqual(linkCounts(missions), { linear: 1, github: 2, slack: 1, email: 1 });
  assert.deepEqual(linkCounts(undefined), { linear: 0, github: 0, slack: 0, email: 0 });
});

test("fixtureStatusKey: the preview steering wins, then the setting, else ok", () => {
  assert.equal(fixtureStatusKey("fail", "off"), "fail");
  assert.equal(fixtureStatusKey(null, "off"), "off");
  assert.equal(fixtureStatusKey(undefined, undefined), "ok");
  assert.equal(fixtureStatusKey("../x", "nope"), "ok");
  assert.equal(fixtureStatusKey(5, {}), "ok");
});

test("freshenFixture: relative minutes become absolute times from now; the input is not changed", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const raw = { checkedAgoMin: 4, sources: { linear: "ok" }, links: { A: { state: "open", lastGoodAgoMin: 30 }, B: { state: "done" } } };
  const frozen = JSON.stringify(raw);
  const out = freshenFixture(raw, now);
  assert.equal(out.checkedAt, "2026-12-08T11:56:00.000Z");
  assert.equal(out.links.A.lastGood, "2026-12-08T11:30:00.000Z");
  assert.equal(out.links.A.lastGoodAgoMin, undefined);
  assert.deepEqual(out.links.B, { state: "done" });
  assert.equal(out.checkedAgoMin, undefined);
  assert.equal(JSON.stringify(raw), frozen);
  assert.equal(freshenFixture(null, now), null);
  assert.equal(freshenFixture({ sources: {}, links: {} }, now).checkedAt, undefined);
});

test("refsOf: only the reference fields of each link, never the label or state", () => {
  const missions = [
    { links: [{ t: "linear", label: "Secret title", key: "AC-1", state: "done", asOf: "x" }, { t: "pr", href: "https://github.com/a/b/pull/1", label: "PR" }] },
    { links: [{ t: "slack", href: "https://x.slack.com/archives/C1/p1" }, { t: "email", thread: "t-1" }, { t: "notion", page: "p-1" }, null, { label: "no kind" }] },
    { links: null },
  ];
  assert.deepEqual(refsOf(missions), [
    { t: "linear", key: "AC-1" },
    { t: "pr", href: "https://github.com/a/b/pull/1" },
    { t: "slack", href: "https://x.slack.com/archives/C1/p1" },
    { t: "email", thread: "t-1" },
    { t: "notion", page: "p-1" },
  ]);
  assert.deepEqual(refsOf(undefined), []);
});

test("checkOutcomeText: a message only for what a person pressed, in plain words for each failure", () => {
  const at = "2026-12-08T11:22:00";
  const now = new Date("2026-12-08T11:25:00").getTime();
  const t = (result, manual = true) => checkOutcomeText(result, { manual, lastCheckedAt: at, now });
  assert.equal(t({ skipped: "fresh" }), "Already checked at 11:22. Checks run at most every 10 minutes.");
  assert.equal(t({ skipped: "fresh" }, false), null);
  assert.equal(t({ skipped: "hidden" }), null);
  assert.equal(t({ ok: true, wrote: true }), "Checked just now.");
  assert.equal(t({ ok: true, wrote: true }, false), null);
  assert.equal(t({ ok: false, reason: "deadline" }), "The check took too long and was stopped.");
  assert.match(t({ ok: false, reason: "status_corrupt" }), /not readable/);
  assert.match(t({ ok: false, reason: "write_failed" }), /could not be saved/);
  assert.match(t({ ok: false, reason: "scratch_failed" }), /could not run/);
  assert.match(t({ ok: false, reason: "internal: boom" }), /could not run/);
  assert.doesNotMatch(t({ ok: false, reason: "internal: boom" }), /boom/);
  assert.equal(t({ ok: false, reason: "deadline" }, false), null, "the open-time check stays quiet; the header shows what failed");
  assert.equal(t(null), null);
});
