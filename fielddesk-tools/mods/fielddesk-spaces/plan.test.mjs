import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeRowIndex, allToggleLabel, avatarColor, avatarInk, avatarLetter, closeConfirm, expandAll, groupAttention, groupConnection, isExpanded, isMachineExpanded, liveSelection, machineGroups, mergeConfirm,
  mergeSnapshot, mergeSummary, planMerge, renamePlan, renamed, rowTail, selectState, spacesSize, tally, toggleAllSelected,
  toggleExpanded, toggleMachineExpanded, toggleSelected,
} from "./plan.js";
import { tabLead, tabTitle } from "./tab-title.js";

const tab = (id, name, extra = {}) => ({ id, name, named: true, active: false, status: null, ...extra });
const space = (id, name, tabs, extra = {}) => ({ id, name, machine: null, branch: null, active: false, status: null, tabs, ...extra });
const spaces = [
  space("s1", "alpha", [tab("a1", "build")]),
  space("s2", "beta", [tab("b1", "1", { named: false }), tab("b2", "logs")]),
  space("s3", "gamma", [tab("c1", "ui")]),
  space("s4", "remote", [tab("d1", "x")], { machine: "box" }),
];
const panes = [
  { pane: "p1", terminal: "t1", tab: "a1" },
  { pane: "p2", terminal: "t2", tab: "b1" },
  { pane: "p3", terminal: "t3", tab: "b1" },
  { pane: "p4", terminal: "t4", tab: "b2" },
  { pane: "p5", terminal: null, mod: "files", tab: "c1" },
  { pane: "p6", terminal: "box/t9", tab: "d1" },
];

test("toggleSelected adds and removes without touching the input", () => {
  const before = ["s1"];
  assert.deepEqual(toggleSelected(before, "s2"), ["s1", "s2"]);
  assert.deepEqual(toggleSelected(before, "s1"), []);
  assert.deepEqual(before, ["s1"]);
});

test("liveSelection keeps list order and drops spaces that are gone", () => {
  assert.deepEqual(liveSelection(["s3", "gone", "s1"], spaces), ["s1", "s3"]);
});

test("machineGroups put local first, sort machines by name, and preserve each machine's space order", () => {
  const grouped = machineGroups([
    space("s1", "remote z", [], { machine: "z-host" }),
    space("s2", "remote one", [], { machine: "archiso" }),
    space("s3", "local one", [], { machine: null }),
    space("s4", "local two", [], { machine: null }),
    space("s5", "remote z again", [], { machine: "z-host" }),
  ]);
  assert.deepEqual(grouped.map(({ id, name, spaces: entries }) => [id, name, entries.map((entry) => entry.id)]), [
    ["local", "This computer", ["s3", "s4"]],
    ["machine:archiso", "archiso", ["s2"]],
    ["machine:z-host", "z-host", ["s1", "s5"]],
  ]);
});

test("groupAttention shows the highest urgency across collapsed spaces", () => {
  assert.equal(groupAttention([space("s1", "done", [], { status: "done" }), space("s2", "blocked", [], { status: "blocked" })]), "blocked");
  assert.equal(groupAttention([space("s1", "done", [], { status: "done" })]), "done");
  assert.equal(groupAttention([space("s1", "idle", [])]), null);
});

test("merge targeting follows the grouped order shown in the sidebar", () => {
  const visible = machineGroups([
    space("s1", "local one", []),
    space("s2", "remote", [], { machine: "box" }),
    space("s3", "local two", []),
  ]).flatMap((group) => group.spaces);
  const plan = planMerge(visible, [], ["s2", "s3"]);
  assert.equal(plan.target.id, "s3");
  assert.deepEqual(plan.sources, []);
});

test("mergeSnapshot changes when confirmed moves or counts change", () => {
  const plan = planMerge(spaces, panes, ["s1", "s2", "s3"]);
  const snapshot = mergeSnapshot(plan, tally(spaces, panes, [], ["s2", "s3"]));
  assert.deepEqual(snapshot.moves.map((move) => move.terminals), [["t2", "t3"], ["t4"]]);
  assert.notDeepEqual(snapshot, mergeSnapshot(plan, tally(spaces, panes, [{ space: "s2", status: "working" }], ["s2", "s3"])));
  const changed = planMerge(spaces, [...panes, { pane: "p7", terminal: "t7", tab: "c1" }], ["s1", "s2", "s3"]);
  assert.notDeepEqual(snapshot, mergeSnapshot(changed, tally(spaces, [...panes, { pane: "p7", terminal: "t7", tab: "c1" }], [], ["s2", "s3"])));
});

test("machine groups open by default, toggle immutably, and reveal the active row or group", () => {
  const groups = machineGroups([
    space("s1", "local", [tab("a1", "tab")]),
    space("s2", "remote", [tab("b1", "tab")], { machine: "box", active: true }),
  ]);
  const before = {};
  const collapsed = toggleMachineExpanded(before, "machine:box");
  assert.deepEqual(collapsed, { "machine:box": true });
  assert.deepEqual(before, {});
  assert.equal(isMachineExpanded({}, "local"), true);
  assert.equal(isMachineExpanded(collapsed, "machine:box"), false);
  assert.deepEqual(toggleMachineExpanded(collapsed, "machine:box"), {});
  assert.equal(activeRowIndex(groups, {}, {}), 3);
  assert.equal(activeRowIndex(groups, {}, collapsed), 2);
  assert.equal(activeRowIndex(groups, { s1: true }, {}, { a1: 2 }), 6);
  assert.equal(activeRowIndex(machineGroups([]), {}, {}), -1);
});

test("selectState and toggleAllSelected: none, some, all", () => {
  assert.equal(selectState([], spaces), "none");
  assert.equal(selectState(["s1"], spaces), "some");
  assert.equal(selectState(["s1", "s2", "s3", "s4"], spaces), "all");
  assert.equal(selectState(["gone"], spaces), "none");
  assert.deepEqual(toggleAllSelected([], spaces), ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(toggleAllSelected(["s1"], spaces), ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(toggleAllSelected(["s1", "s2", "s3", "s4"], spaces), []);
});

test("expansion stores only open spaces and flips the header label", () => {
  const open = toggleExpanded({}, "s1");
  assert.deepEqual(open, { s1: true });
  assert.equal(isExpanded(open, "s1"), true);
  assert.equal(isExpanded(open, "s2"), false);
  assert.deepEqual(toggleExpanded(open, "s1"), {});
  assert.deepEqual(toggleExpanded(undefined, "s1"), { s1: true });
  const groups = machineGroups(spaces);
  assert.equal(allToggleLabel(groups), "Expand all");
  assert.equal(allToggleLabel(groups, expandAll(spaces)), "Collapse all");
  assert.equal(Object.keys(expandAll(spaces)).length, 4);
  assert.equal(allToggleLabel([], {}), "Expand all");
});

test("renamed is prefix + name + suffix, and renamePlan skips unchanged names", () => {
  assert.equal(renamed("api", "fd-", " (old)"), "fd-api (old)");
  assert.equal(renamed("api", "", ""), "api");
  assert.deepEqual(renamePlan(spaces, ["s2", "s1"], "x-", ""), [
    { id: "s1", from: "alpha", name: "x-alpha" },
    { id: "s2", from: "beta", name: "x-beta" },
  ]);
  assert.deepEqual(renamePlan(spaces, ["s1"], "", ""), []);
});

test("planMerge moves every other selected space into the first one in list order", () => {
  const plan = planMerge(spaces, panes, ["s3", "s2", "s1"]);
  assert.equal(plan.target.id, "s1");
  assert.deepEqual(plan.sources.map((s) => s.id), ["s2", "s3"]);
  assert.deepEqual(plan.moves, [
    { space: "s2", tabName: null, terminals: ["t2", "t3"] },
    { space: "s2", tabName: "logs", terminals: ["t4"] },
  ]);
  assert.equal(plan.stranded, 1, "gamma's only tab holds a mod pane, so it can't move");
  assert.deepEqual(plan.skipped, []);
});

test("planMerge leaves other machines out and handles a lone or empty selection", () => {
  const plan = planMerge(spaces, panes, ["s1", "s4"]);
  assert.deepEqual(plan.sources, []);
  assert.deepEqual(plan.skipped.map((s) => s.id), ["s4"]);
  assert.deepEqual(plan.moves, []);
  assert.equal(planMerge(spaces, panes, []).target, null);
  assert.deepEqual(planMerge(spaces, panes, ["s2"]).sources, []);
});

test("tally counts spaces, tabs, terminals with a pane and live agents", () => {
  const agents = [
    { space: "s2", status: "working" }, { space: "s2", status: "idle" }, { space: "s1", status: "blocked" },
  ];
  assert.deepEqual(tally(spaces, panes, agents, ["s2", "s3"]), { spaces: 2, tabs: 3, terminals: 3, agents: 2, working: 1 });
  assert.deepEqual(tally(spaces, panes, [], ["gone"]), { spaces: 0, tabs: 0, terminals: 0, agents: 0, working: 0 });
});

test("mergeConfirm names the target, the counts and what is not merged", () => {
  const plan = planMerge(spaces, panes, ["s1", "s2", "s3", "s4"]);
  const t = tally(spaces, panes, [{ space: "s2", status: "working" }], plan.sources.map((s) => s.id));
  const { title, detail } = mergeConfirm(plan, t);
  assert.equal(title, "Merge 2 spaces into “alpha”?");
  assert.match(detail, /Moves 2 tabs \(3 terminals\) from “beta”, “gamma”\./);
  assert.match(detail, /1 live agent \(1 working\) move\./);
  assert.match(detail, /1 tab with no terminal stays/);
  assert.match(detail, /1 space on another machine isn't merged\./);
  const none = mergeConfirm(planMerge(spaces, panes, ["s1", "s2"]), tally(spaces, panes, [], ["s2"]));
  assert.match(none.detail, /No live agents\./);
  assert.equal(mergeConfirm(planMerge(spaces, panes, ["s2", "s3"]), tally(spaces, panes, [], ["s3"])).title, "Merge 1 space into “beta”?");
});

test("closeConfirm shows spaces, tabs, terminals and agents that stop", () => {
  const t = tally(spaces, panes, [{ space: "s1", status: "idle" }, { space: "s2", status: "working" }], ["s1", "s2"]);
  assert.deepEqual(closeConfirm(t), {
    title: "Close 2 spaces?",
    detail: "Ends 3 tabs and 4 terminals. 2 live agents (1 working) stop. This can't be undone.",
  });
  assert.match(closeConfirm(t, spaces.slice(0, 4)).detail, /Selected: “alpha” on This computer, “beta” on This computer, “gamma” on This computer, “remote” on box\./);
  assert.ok(closeConfirm(t, spaces).detail.indexOf("Ends") < closeConfirm(t, spaces).detail.indexOf("Selected"));
  const many = Array.from({ length: 12 }, (_, index) => space(`s${index}`, `A very long project name ${index} with more detail`, [], { machine: index > 5 ? "box" : null }));
  const bounded = closeConfirm({ spaces: 12, tabs: 12, terminals: 12, agents: 0, working: 0 }, many).detail;
  assert.match(bounded, /8 more spaces on This computer, box/);
  assert.ok(bounded.length < 400);
  assert.match(closeConfirm(tally(spaces, panes, [], ["s3"])).detail, /No live agents\./);
});

test("mergeSummary is a success only when everything moved and the sources closed", () => {
  const plan = planMerge(spaces, panes, ["s1", "s2"]);
  assert.deepEqual(mergeSummary(plan, { moved: 3, failed: [] }, []), {
    title: "Spaces merged", body: "Moved 3 of 3 terminals into “alpha”.", level: "success",
  });
  const bad = mergeSummary(plan, { moved: 2, failed: [{ terminal: "t3", step: "adopt" }] }, [spaces[1]]);
  assert.equal(bad.level, "warning");
  assert.match(bad.body, /Moved 2 of 3 terminals/);
  assert.match(bad.body, /Not moved: t3 \(adopt\)/);
  assert.match(bad.body, /Still open: “beta”/);
});

test("row text: tab label, tail, avatar", () => {
  const lead = { tab: "x", title: "● Review routing", program: { name: "Codex", key: "codex", agent: true } };
  assert.equal(tabLead([{ tab: "x" }, lead, { ...lead, tab: "y" }], "x"), lead);
  assert.equal(tabTitle(tab("x", "logs"), lead), "logs");
  assert.equal(tabTitle(tab("x", "2", { named: false }), lead), "Review routing");
  assert.equal(tabTitle(tab("x", "2", { named: false }), { ...lead, title: "~/project" }), "Codex");
  assert.equal(tabTitle(tab("x", "2", { named: false })), "Terminal");
  assert.equal(rowTail(space("s", "n", [], { machine: "box", branch: "dev" })), "box");
  assert.equal(rowTail(space("s", "n", [], { branch: "main" })), "");
  assert.equal(rowTail(space("s", "n", [], { branch: "fix-x" })), "fix-x");
  assert.equal(rowTail(space("s", "n", [])), "");
  assert.equal(avatarLetter("alpha"), "A");
  assert.equal(avatarLetter("🚀 launch"), "🚀");
  assert.equal(avatarLetter(""), "?");
});

test("avatarColor prefers the stored colour, resolves theme names and falls back by position", () => {
  const colors = { ansi6: "#111", ansi3: "#222", accent: "#999" };
  assert.equal(avatarColor("#abcdef", 0, colors), "#abcdef");
  assert.equal(avatarColor("ansi3", 0, colors), "#222");
  assert.equal(avatarColor(undefined, 0, colors), "#111");
  assert.equal(avatarColor(undefined, 1, colors), "#222");
  assert.equal(avatarColor("unknown", 0, colors), "#999");
});

test("machine headers follow connection state and keep local status independent", () => {
  const [local, remote] = machineGroups(spaces);
  assert.equal(groupConnection(local, new Map()), null);
  assert.equal(groupConnection(remote, new Map()), "Offline");
  assert.equal(groupConnection(remote, new Map([["box", "unavailable"]])), "Offline");
  assert.equal(groupConnection(remote, new Map([["box", "loading"]])), "Connecting");
  assert.equal(groupConnection(remote, new Map([["box", "ready"]])), null);
});

test("short lists give height back while long or constrained lists keep the regular split", () => {
  assert.deepEqual(spacesSize(720, 6, false, 1), { px: 230 });
  assert.deepEqual(spacesSize(720, 6, true, 1), { px: 266 });
  assert.deepEqual(spacesSize(720, 20, false, 1), { weight: 2 });
  assert.deepEqual(spacesSize(300, 6, false, 1), { weight: 2 });
  assert.deepEqual(spacesSize(300, 6, false, 0.5), { px: 230 });
});

test("avatar letters are dark on pastel fills and white on deep ones", () => {
  for (const pastel of ["#8cbdc3", "#d8be87", "#96b2d7", "#b5a2ce", "#a6bd91", "#dc8c95"]) assert.equal(avatarInk(pastel), "#101114");
  assert.equal(avatarInk("#1f3a5f"), "#ffffff");
  assert.equal(avatarInk("accent"), "#ffffff");
});
