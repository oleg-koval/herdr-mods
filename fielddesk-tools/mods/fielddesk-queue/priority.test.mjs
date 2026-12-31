import { test } from "node:test";
import assert from "node:assert/strict";
import { blockedRecords, liveCount, navigationOrder, queueAgentName, queueGroups, queueHelpers, queueOwners, urgentBlock, urgentHeight, URGENT_ROW_HEIGHT } from "./priority.js";

test("urgent placement opts in with the expected mod and props", () => {
  const block = { id: "fielddesk-urgent", content: { mod: "fielddesk-queue", props: { urgent: true } }, hidden: true };
  assert.equal(urgentBlock({ children: [{ children: [block] }] }), block);
  assert.equal(urgentBlock({ children: [{ ...block, content: { mod: "fielddesk-queue" } }] }), null);
});

test("urgent section collapses when empty and reserves at most three rows", () => {
  assert.equal(urgentHeight(0), 0);
  assert.equal(urgentHeight(1), 32 + URGENT_ROW_HEIGHT);
  assert.equal(urgentHeight(12), urgentHeight(3));
});

test("urgent names identify the pane or terminal in a named tab", () => {
  const agent = { pane_name: "Review agent", tab_name: "Build", title: "Review task", program: { name: "Codex" } };
  assert.equal(queueAgentName(agent, true, true), "Review agent");
  assert.equal(queueAgentName({ ...agent, pane_name: null }, true, true), "Review task");
  assert.equal(queueAgentName({ ...agent, pane_name: null, title: "" }, true, true), "Codex");
  assert.equal(queueAgentName(agent, true, false), "Build");
  assert.equal(queueAgentName(agent, false, false), "Review task");
});

test("navigation follows displayed group and row order, skipping stopped or duplicate targets", () => {
  const groups = queueGroups([
    { address: "t1", status: "working" },
    { address: "t3", status: "stopped" },
    { address: "t2", status: "blocked" },
    { address: "t1", key: "report", status: "blocked" },
    { address: "t4", status: "idle" },
  ]);
  assert.deepEqual(groups.map(({ status }) => status), ["blocked", "working", "idle", "stopped"]);
  assert.deepEqual(navigationOrder(groups), ["t2", "t1", "t4"]);
});

test("blocked in-session worker records remain discoverable and open their host", () => {
  const host = { address: "t1", pane: "p1", name: "Root", status: "working", focused: true };
  const terms = new Map([["t1", { state: "live", records: {
    audit: { state: "blocked", title: "Audit worker" },
    retry: { state: "error" },
    notes: { state: "working" },
  } }]]);
  const rows = blockedRecords(terms, [host, { address: "t2" }]);
  assert.deepEqual(rows.map(({ address, pane, name, status, focused }) => [address, pane, name, status, focused]), [
    ["t1", "p1", "Audit worker", "blocked", false],
    ["t1", "p1", "retry", "blocked", false],
  ]);
  assert.notEqual(rows[0].key, rows[1].key);
});

test("blocked workers and records can belong to an attached plain terminal", () => {
  const spaces = [{ id: "docs", name: "Docs", tabs: [{ id: "edit" }] }];
  const owners = queueOwners(spaces, [{ terminal: "t1", pane: "p1", tab: "edit" }], []);
  const terms = new Map([
    ["t1", { address: "t1", state: "live", records: { review: { state: "blocked", title: "Review" } } }],
    ["t2", { address: "t2", parent: "t1", state: "live" }],
    ["t3", { address: "t3", parent: "t2", state: "live", status: "error" }],
    ["t4", { address: "t4", parent: "t4", state: "live", status: "blocked" }],
    ["t5", { address: "t5", parent: "t1", state: "finished", status: "blocked" }],
  ]);
  const helpers = queueHelpers(terms, owners);
  assert.deepEqual(helpers.map(({ address, space, status }) => [address, space, status]), [
    ["t2", "docs", undefined], ["t3", "docs", "blocked"],
  ]);
  assert.deepEqual(blockedRecords(terms, [...owners.values(), ...helpers]).map(({ address, pane, name, space }) =>
    [address, pane, name, space]), [["t1", "p1", "Review", "docs"]]);
});

test("the heading counts live agents and leaves stopped ones out", () => {
  const groups = queueGroups([{ status: "working" }, { status: "idle" }, { status: "stopped" }, { status: "stopped" }]);
  assert.equal(liveCount(groups), 2);
  assert.equal(liveCount(queueGroups([{ status: "stopped" }])), 0);
});
