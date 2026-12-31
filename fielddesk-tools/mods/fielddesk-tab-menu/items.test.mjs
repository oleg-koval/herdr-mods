import { test } from "node:test";
import assert from "node:assert/strict";
import { closeTargets, pinPlan, tabMenuItems, tabSessions, shortcutFor, shortcutLabel } from "./items.js";

const agent = (address, extra) => ({ address, tab: "tb1", app: "claude-code", focused: false, seq: 1, tab_name: "", title: "Claude Code", ...extra });

const session = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const otherSession = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const target = { id: "tb1", space: "sp1" };
const term = (address, labels) => ({ address, labels });
const fork = (agents, ctx = {}) => tabMenuItems(target, agents, ctx).find((item) => item.label === "Fork session");

test("fork opens a new tab for the focused provider, with the exact session and source folder", () => {
  const agents = [agent("t1", { seq: 99 }), agent("t2", { app: "codex", focused: true }), agent("t3", { tab: "tb2" })];
  const terminals = [term("t1", { "claude.session": otherSession }), term("t2", { "codex.cache.session": session })];
  const row = fork(agents, { terminals, panes: [{ terminal: "t2", cwd: "/project with spaces" }] });
  assert.equal(row.command, "tab.new");
  assert.equal(row.disabled, false);
  assert.deepEqual(row.args, { space: "sp1", folder: "/project with spaces", argv: ["codex", "fork", session] });
});

test("fork keeps the source Claude profile and ignores a previous provider's label", () => {
  const row = fork([agent("t1")], {
    terminals: [term("t1", { "claude.session": session, "claude.profile": "/profile with spaces", "codex.cache.session": otherSession })],
  });
  assert.deepEqual(row.args.argv, ["env", "CLAUDE_CONFIG_DIR=/profile with spaces", "claude", "--resume", session, "--fork-session"]);
});

test("fork stays disabled when the target agent has no valid session id and ignores other tabs", () => {
  assert.equal(fork([agent("t1", { app: "codex" })], {
    terminals: [term("t1", { "codex.cache.session": "--last", "claude.session": session })],
  }).disabled, true);
  assert.equal(fork([agent("t1", { tab: "tb2" })]), undefined);
});

test("the menu offers Pin or Unpin and the browser-style closes", () => {
  const ctx = { tabIds: ["a", "b", "c", "d"], pinned: ["a"] };
  assert.deepEqual(tabMenuItems({ id: "c", space: "sp1" }, [], ctx).map((i) => i.label),
    ["Rename", "New tab", "Copy session id", "Copy herdr session id", "Pin tab", "Close", "Close others", "Close to the right", "Close to the left"]);
  assert.equal(tabMenuItems({ id: "a", space: "sp1" }, [], ctx).map((i) => i.label)[4], "Unpin tab");
});

test("bulk closes name only unpinned tabs on the chosen side and are disabled when there are none", () => {
  const ids = ["a", "b", "c", "d", "e"];
  assert.deepEqual(closeTargets("others", ids, ["a", "e"], "c"), ["b", "d"]);
  assert.deepEqual(closeTargets("right", ids, ["d"], "b"), ["c", "e"]);
  assert.deepEqual(closeTargets("left", ids, ["a"], "d"), ["b", "c"]);
  assert.deepEqual(closeTargets("right", ids, [], "gone"), []);
  const items = tabMenuItems({ id: "b", space: "sp1" }, [], { tabIds: ["a", "b"], pinned: ["a"] });
  const byLabel = Object.fromEntries(items.map((i) => [i.label, i]));
  assert.equal(byLabel["Close to the left"].disabled, true);
  assert.equal(byLabel["Close to the right"].disabled, true);
  assert.equal(byLabel["Close others"].disabled, true);
  assert.deepEqual(byLabel["Close"].args, { id: "b" });
});

test("pinPlan puts a pinned tab at the end of the pinned group and an unpinned one at the start of the rest", () => {
  assert.deepEqual(pinPlan(["a", "b", "c", "d"], ["a"], "d"), { pinned: ["a", "d"], moveTo: 2 });
  assert.deepEqual(pinPlan(["a", "b", "c"], [], "c"), { pinned: ["c"], moveTo: 1 });
  assert.deepEqual(pinPlan(["a", "b", "c", "d"], ["a", "b"], "a"), { pinned: ["b"], moveTo: 2 });
});

test("pinPlan drops pinned ids that no longer exist", () => {
  assert.deepEqual(pinPlan(["a", "b"], ["a", "closed"], "b", ["a", "b"]), { pinned: ["a", "b"], moveTo: 2 });
});

test("shortcutFor finds the bound key and skips the palette pseudo-binding", () => {
  const bindings = [{ action: "tab.new", keys: "command" }, { action: "tab.new", keys: "cmd-t" }, { action: "tab.rename", keys: "f2" }];
  assert.equal(shortcutFor(bindings, "tab.new"), "cmd-t");
  assert.equal(shortcutFor(bindings, "tab.rename"), "f2");
  assert.equal(shortcutFor(bindings, "tab.close"), "");
});

test("tabSessions resolves a saved session on a labelled terminal and otherwise keeps the Herdr address", () => {
  const saved = tabSessions("tb1", [], [term("t9", { "herdr.tab": "tb1", "claude.session": session })]);
  assert.equal(saved.session, session);
  assert.equal(saved.herdr, "t9");
  const unlabelled = tabSessions("tb1", [agent("t5", { app: "codex" })], [term("t5", {})]);
  assert.equal(unlabelled.session, null);
  assert.equal(unlabelled.herdr, "t5");
});

test("the copy rows carry the ids and are disabled when the tab has none", () => {
  const target = { id: "tb1", space: "sp1" };
  const items = tabMenuItems(target, [agent("t1")], { terminals: [term("t1", { "claude.session": session })] });
  const rows = Object.fromEntries(items.map((i) => [i.label, i]));
  assert.deepEqual([rows["Copy session id"].copy, rows["Copy session id"].disabled], [session, false]);
  assert.deepEqual([rows["Copy herdr session id"].copy, rows["Copy herdr session id"].disabled], ["t1", false]);
  const bare = Object.fromEntries(tabMenuItems(target, []).map((i) => [i.label, i]));
  assert.equal(bare["Copy session id"].disabled, true);
  assert.equal(bare["Copy herdr session id"].disabled, true);
});

test("shortcutLabel shows Mac symbols in Apple's order and words elsewhere", () => {
  assert.equal(shortcutLabel("cmd-shift-t", true), "⇧⌘T");
  assert.equal(shortcutLabel("f2", true), "F2");
  assert.equal(shortcutLabel("ctrl-tab", true), "⌃Tab");
  assert.equal(shortcutLabel("cmd--", true), "⌘-");
  assert.equal(shortcutLabel("ctrl-w", false), "Ctrl+W");
  assert.equal(shortcutLabel("", true), "");
});
