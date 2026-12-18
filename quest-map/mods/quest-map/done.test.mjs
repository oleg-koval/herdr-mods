import { test } from "node:test";
import assert from "node:assert/strict";
import { missionStatus, doneSet } from "./done.js";

const pr = (state) => ({ t: "pr", label: "PR 1", href: "https://github.com/acme/app/pull/1", state });
const lin = (state) => ({ t: "linear", label: "AC-1", key: "AC-1", state });
const slack = (state) => ({ t: "slack", label: "thread", href: "https://example.slack.com/p1", state });
const mail = (state) => ({ t: "email", label: "inbox", thread: "t1", state });
const m = (id, links, markedDone = false) => ({ id, links, markedDone });

test("no links: done only when marked by hand", () => {
  assert.equal(missionStatus(m("a", [], true)), "done");
  assert.equal(missionStatus(m("a", [], false)), "open");
  assert.equal(missionStatus({ id: "a", markedDone: true }), "done");
});

test("a pr or linear link decides: a done state is done even when not marked", () => {
  assert.equal(missionStatus(m("a", [pr("merged")])), "done");
  assert.equal(missionStatus(m("a", [lin("done")])), "done");
  assert.equal(missionStatus(m("a", [pr("open"), lin("done")])), "done");
});

test("a pr or linear link not yet done: pending when marked, open when not", () => {
  assert.equal(missionStatus(m("a", [pr("open")], true)), "pending");
  assert.equal(missionStatus(m("a", [lin(null)], true)), "pending");
  assert.equal(missionStatus(m("a", [pr("open")])), "open");
  assert.equal(missionStatus(m("a", [lin("in_progress")])), "open");
});

test("slack and email only: some done link is done, else pending or open", () => {
  assert.equal(missionStatus(m("a", [slack("answered")])), "done");
  assert.equal(missionStatus(m("a", [mail("reply_sent")])), "done");
  assert.equal(missionStatus(m("a", [slack("waiting")], true)), "pending");
  assert.equal(missionStatus(m("a", [mail("waiting")])), "open");
});

test("a pr or linear link outranks a slack link in the same mission", () => {
  assert.equal(missionStatus(m("a", [pr("open"), slack("answered")])), "open");
});

test("links that cannot be checked (notion, task, herdr) act like no links", () => {
  const notion = { t: "notion", label: "page", page: "p", state: "done" };
  assert.equal(missionStatus(m("a", [notion])), "open");
  assert.equal(missionStatus(m("a", [notion], true)), "done");
});

test("garbage in does not throw", () => {
  assert.equal(missionStatus(null), "open");
  assert.equal(missionStatus({ id: "a", links: null }), "open");
  assert.equal(missionStatus({ id: "a", links: [null, 3] }), "open");
});

test("doneSet holds the ids of done missions only", () => {
  const set = doneSet([m("a", [pr("merged")]), m("b", [pr("open")], true), m("c", [], true), m("d", [])]);
  assert.deepEqual([...set].sort(), ["a", "c"]);
  assert.deepEqual([...doneSet(null)], []);
});

test("confirmedByCheck: done by a pr, linear, slack or email link; never a hand mark, never notion", async () => {
  const { confirmedByCheck } = await import("./done.js");
  assert.equal(confirmedByCheck(m("a", [pr("merged")])), true);
  assert.equal(confirmedByCheck(m("a", [lin("done")], true)), true);
  assert.equal(confirmedByCheck(m("a", [slack("answered")])), true);
  assert.equal(confirmedByCheck(m("a", [pr("open")], true)), false);
  assert.equal(confirmedByCheck(m("a", [], true)), false);
  assert.equal(confirmedByCheck(m("a", [{ t: "notion", label: "n", state: null }], true)), false);
  assert.equal(confirmedByCheck(null), false);
});

test("hasCheck: a pr, linear, slack or email link exists", async () => {
  const { hasCheck } = await import("./done.js");
  assert.equal(hasCheck(m("a", [pr("open")])), true);
  assert.equal(hasCheck(m("a", [mail(null)])), true);
  assert.equal(hasCheck(m("a", [{ t: "notion", label: "n" }])), false);
  assert.equal(hasCheck({ id: "a", links: [null, 3] }), false);
  assert.equal(hasCheck(undefined), false);
});
