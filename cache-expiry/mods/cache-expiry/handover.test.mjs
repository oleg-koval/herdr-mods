import { test } from "node:test";
import assert from "node:assert/strict";
import {
  handoverPaths, sessionKey, parseMeta, handoverState, handoverPrompt, applyPrompt, stamp, delivered, parseProbe, SAVE_MS,
  lockIsLive, LOCK_MS, codexStatusSession,
} from "./handover.js";

test("handoverPaths keeps every file under one state folder", () => {
  assert.deepEqual(handoverPaths("/h", "t7c"), {
    dir: "/h/.local/state/herdr-handover",
    md: "/h/.local/state/herdr-handover/t7c.md",
    meta: "/h/.local/state/herdr-handover/t7c.json",
    lock: "/h/.local/state/herdr-handover/t7c.applying",
    applied: "/h/.local/state/herdr-handover/applied",
  });
});

test("sessionKey reads the Claude or Codex conversation label", () => {
  assert.equal(sessionKey({ "claude.session": "a" }), "a");
  assert.equal(sessionKey({ "codex.cache.session": "b" }), "b");
  assert.equal(sessionKey({}), null);
  assert.equal(sessionKey(undefined), null);
});

test("parseMeta rejects junk", () => {
  assert.equal(parseMeta("nope"), null);
  assert.equal(parseMeta("{}"), null);
  assert.deepEqual(parseMeta('{"requested_at":1,"session":"a"}'), { requested_at: 1, session: "a" });
});

test("handoverState: requested, saved, then ready once cleared", () => {
  const meta = { requested_at: 1, session: "a" };
  const none = { requested: false, saved: false, cleared: false, locked: false, ready: false };
  assert.deepEqual(handoverState(null, true, "a", 0), none);
  assert.deepEqual(handoverState(meta, false, "a", 0), { ...none, requested: true });
  assert.deepEqual(handoverState(meta, true, "a", 0), { ...none, saved: true });
  assert.deepEqual(handoverState(meta, true, "b", 0), { ...none, saved: true, cleared: true, ready: true });
  assert.equal(handoverState({ requested_at: 1, session: null }, true, "b", 0).ready, false);
  assert.equal(handoverState({ requested_at: 1, session: "a" }, true, null, 0).ready, false);
});

test("handoverState requires a new session ID even if the old dialog recorded a clear", () => {
  const meta = { requested_at: 1, session: "a", cleared_at: 1_000 };
  assert.equal(handoverState(meta, true, "a", 120_000).ready, false);
  assert.equal(handoverState(meta, true, "b", 1_001).ready, true);
  assert.equal(handoverState({ ...meta, cleared_session: "b" }, true, "a", 1_001).ready, true);
  assert.equal(handoverState({ ...meta, cleared_session: "b" }, true, "c", 1_001).ready, true);
  assert.equal(handoverState(meta, false, "a", meta.requested_at + SAVE_MS).requested, false);
});

test("handoverState: an apply in progress keeps play off", () => {
  const s = handoverState({ requested_at: 1, session: "a" }, true, "b", 0, true);
  assert.deepEqual([s.cleared, s.locked, s.ready], [true, true, false]);
});

test("lockIsLive expires a leftover lock", () => {
  assert.equal(lockIsLive(100, 100_000 + LOCK_MS - 1), true);
  assert.equal(lockIsLive(100, 100_000 + LOCK_MS), false);
  assert.equal(lockIsLive(Number.NaN, 0), false);
});

test("delivered: a new turn or a working session, never a missing probe", () => {
  assert.equal(delivered({ turn: 10, state: "idle" }, { turn: 10, state: "idle" }), false);
  assert.equal(delivered({ turn: 10, state: "idle" }, { turn: 11, state: "idle" }), true);
  assert.equal(delivered({ turn: 10, state: "idle" }, { turn: 10, state: "working" }), true);
  assert.equal(delivered(null, { turn: 10, state: "working" }), false);
  assert.equal(delivered({ turn: 10, session: "a" }, { turn: 11, session: "b" }), false);
  assert.equal(delivered({ turn: 10, session: "a" }, { turn: 11, session: "b" }, "b"), true);
  assert.equal(delivered(null, { turn: 11, state: "idle" }), false);
  assert.equal(delivered({ turn: 10, state: "idle" }, null), false);
});

test("parseProbe reads turn and status from hc get --json", () => {
  assert.deepEqual(parseProbe('{"turn":11,"status":{"app":"codex","state":"idle"},"labels":{"codex.cache.session":"b"}}'),
    { turn: 11, state: "idle", app: "codex", session: "b" });
  assert.deepEqual(parseProbe('{"turn":3}'), { turn: 3, state: null, app: null, session: null });
  assert.equal(parseProbe("nope"), null);
  assert.equal(parseProbe('{"status":{}}'), null);
});

test("codexStatusSession reads the latest session ID from Codex status output", () => {
  const first = "01a24d48-c08d-7a50-9f79-d15767287684";
  const second = "01a24d48-c08d-7a50-9f79-d15767287685";
  assert.equal(codexStatusSession(`│ Session:  ${first} │\n  Session:    ${second}\n`), second);
  assert.equal(codexStatusSession(`Session: ${first}\n>_ Session status\nOverview\n`), null);
  assert.equal(codexStatusSession("Session: unknown"), null);
});

test("prompts name the file", () => {
  assert.match(handoverPrompt("/x/t1.md"), /\/x\/t1\.md/);
  assert.match(applyPrompt("/x/a.md"), /\/x\/a\.md/);
  assert.equal(stamp(new Date(2026, 10, 25, 16, 30, 5).getTime()), "20261125-163005");
});
