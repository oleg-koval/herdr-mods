import { test } from "node:test";
import assert from "node:assert/strict";
import { missionId, parseGhUrl } from "./ids.js";

test("missionId prefers Linear key, then PR, Slack, mail, Notion, then uuid", () => {
  const pr = { t: "pr", label: "x", href: "https://github.com/acme/app/pull/7" };
  assert.equal(missionId({ links: [{ t: "linear", label: "a", key: "AB-12" }, pr] }), "AB-12");
  assert.equal(missionId({ links: [pr] }), "gh:acme/app#7");
  assert.equal(missionId({ links: [{ t: "slack", label: "s", href: "https://x.slack.com/archives/C1/p1" }] }), "https://x.slack.com/archives/C1/p1");
  assert.equal(missionId({ links: [{ t: "email", label: "m", thread: "t9" }] }), "mail:t9");
  assert.equal(missionId({ links: [{ t: "notion", label: "n", page: "p1" }] }), "p1");
  assert.equal(missionId({ links: [] }, () => "u-1"), "u-1");
});

test("missionId ignores rank and name so ids are stable across days", () => {
  const a = { name: "A", rank: 1, links: [{ t: "linear", label: "a", key: "AB-12" }] };
  assert.equal(missionId(a), missionId({ ...a, name: "Renamed", rank: 9 }));
});

test("missionId picks by key kind, not link order", () => {
  const pr = { t: "pr", label: "x", href: "https://github.com/acme/app/pull/7" };
  const lin = { t: "linear", label: "a", key: "AB-12" };
  assert.equal(missionId({ links: [pr, lin] }), "AB-12");
});

test("missionId keeps an existing id, falls back past unusable links, and works with no links", () => {
  assert.equal(missionId({ id: "keep-me", links: [{ t: "linear", label: "a", key: "AB-1" }] }), "keep-me");
  assert.equal(missionId({ links: [{ t: "pr", label: "x", href: "not a url" }, { t: "email", label: "m", thread: "t2" }] }), "mail:t2");
  assert.equal(missionId({}, () => "u-2"), "u-2");
  assert.match(missionId({}), /^[0-9a-f-]{36}$/);
});

test("parseGhUrl reads owner, repo and number, and rejects everything else", () => {
  assert.equal(parseGhUrl("https://github.com/acme/app/pull/7"), "gh:acme/app#7");
  assert.equal(parseGhUrl("https://github.com/acme/app/pull/7/files?x=1#y"), "gh:acme/app#7");
  assert.equal(parseGhUrl("https://github.com/acme/app/issues/7"), null);
  assert.equal(parseGhUrl("https://example.com/acme/app/pull/7"), null);
  assert.equal(parseGhUrl("nope"), null);
  assert.equal(parseGhUrl(""), null);
});

test("parseGhUrl is case-insensitive on the host and lowercases owner and repo", () => {
  assert.equal(parseGhUrl("https://GitHub.com/Acme/App/pull/7"), "gh:acme/app#7");
  assert.equal(parseGhUrl("https://github.com/acme/app/pull/7"), "gh:acme/app#7");
  assert.equal(parseGhUrl("http://www.github.com/acme/app/pull/7"), "gh:acme/app#7");
  assert.equal(missionId({ links: [{ t: "pr", label: "x", href: "https://GitHub.com/Acme/App/pull/7" }] }), "gh:acme/app#7");
});
