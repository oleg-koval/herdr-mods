import assert from "node:assert/strict";
import { test } from "node:test";
import { connectedAgents } from "./connected-agents.js";

const agent = (address, space, tab) => ({ address, space, tab, title: address, status: "working" });
const term = (address, props = {}) => ({ address, state: "live", ...props });

test("two agents in one tab have separate targets and workers follow their host", () => {
  const rows = connectedAgents([agent("t1", "s1", "a"), agent("t2", "s1", "a"), agent("box/t1", "box/s1", "box/a")], [
    term("t1", { records: { check: { title: "In-session check", state: "working" } } }),
    term("t2"),
    term("t3", { parent: "t1", status: "blocked" }),
    term("box/t2", { parent: "box/t1", status: "idle" }),
  ]);
  assert.deepEqual(rows.map(({ space, tab, target, command }) => [space, tab, target, command]), [
    ["s1", "a", "t1", "agent.focus"], ["s1", "a", "t2", "agent.focus"],
    ["box/s1", "box/a", "box/t1", "agent.focus"], ["s1", "a", "t1", "agent.focus"],
    ["s1", "a", "t3", "terminal.peek"], ["box/s1", "box/a", "box/t2", "terminal.peek"],
  ]);
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length);
});

test("ancestry crosses an unreported terminal but skips finished, orphaned and cyclic workers", () => {
  const rows = connectedAgents([agent("t1", "s1", "a")], [
    term("t2", { parent: "t1" }), term("t3", { parent: "t2", status: "error" }),
    term("t4", { parent: "t1", state: "finished", status: "blocked" }),
    term("t5", { parent: "missing", status: "blocked" }),
    term("t6", { parent: "t7", status: "blocked" }), term("t7", { parent: "t6" }),
  ]);
  assert.deepEqual(rows.map(({ target, status }) => [target, status]), [["t1", "working"], ["t3", "blocked"]]);
  assert.deepEqual(connectedAgents([], [term("t3", { parent: "t1", status: "blocked" })]), []);
});

test("a worker launched from a plain pane belongs to the pane's Space", () => {
  const rows = connectedAgents([], [
    term("t1"), term("t2", { parent: "t1", status: "working" }),
  ], [{ terminal: "t1", tab: "a" }], [{ id: "s1", tabs: [{ id: "a" }] }]);
  assert.deepEqual(rows.map(({ space, tab, target }) => [space, tab, target]), [["s1", "a", "t2"]]);
});
