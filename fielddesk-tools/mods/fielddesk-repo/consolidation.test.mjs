import assert from "node:assert/strict";
import test from "node:test";
import { collectSource, completedTarget, consolidationPrompt, inspectSource, newTab, sameSource, sourceTabs, supportsGuardedDone } from "./consolidation.js";

test("only local, unpinned single-agent tabs are offered, and live helpers prevent collection", () => {
  const tabs = ["codex", "claude", "pinned", "split", "shell"].map((id) => ({ id, panes: id === "split" ? 2 : 1 }));
  const panes = tabs.map(({ id }) => ({
    tab: id, terminal: id, app: id === "claude" ? "claude-code" : id === "shell" ? null : "codex", status: "idle",
  }));
  const terminals = [
    { address: "codex", state: "live", status: "idle" }, { address: "claude", state: "live", status: "idle" },
    { parent: "codex", state: "live" }, { parent: "claude", state: "finished" },
  ];
  const sources = sourceTabs({ tabs }, panes, terminals, ["pinned"]);
  assert.deepEqual(sources.map(({ tab, ready }) => [tab, ready]), [["codex", false], ["claude", true]]);
  const claude = (status, records, guardedDone) =>
    sourceTabs({ tabs }, panes, [{ address: "claude", state: "live", status, records }], ["pinned"], guardedDone)
      .find(({ tab }) => tab === "claude");
  assert.equal(claude("idle", { worker: { state: "working" } }).ready, false);
  assert.equal(claude("done").ready, true);
  assert.equal(claude("done").canSend, false);
  assert.equal(claude("done", {}, true).canSend, true);
  assert.equal(claude("done", { worker: { state: "working" } }, true).canSend, false);
  assert.equal(claude("working", {}, true).canSend, false);
  assert.equal(claude("idle").canSend, true);
  assert.deepEqual(sourceTabs({ tabs, machine: "remote" }, panes, terminals), []);
});

test("guarded done capability requires explicit Core support", async () => {
  const probe = (values, cli = values) => async (command, args) => {
    assert.equal(command, "hc");
    if (args[0] === "send") {
      assert.deepEqual(args, ["send", "--help"]);
      return { code: 0, stdout: `[possible values: ${cli.join(", ")}]` };
    }
    assert.deepEqual(args, ["schema"]);
    const stdout = JSON.stringify({ components: { schemas: { IdleOrWorking: { enum: values } } } });
    return { code: 0, stdout };
  };
  assert.equal(await supportsGuardedDone(probe(["idle", "working", "done"])), true);
  assert.equal(await supportsGuardedDone(probe(["idle", "working"])), false);
  assert.equal(await supportsGuardedDone(probe(["idle", "working", "done"], ["idle", "working"])), false);
  assert.equal(await supportsGuardedDone(async () => ({ code: 0, stdout: "" })), false);
});

test("only an unambiguous successor to the original tabs can unlock closure", () => {
  const old = { id: "original", name: "Consolidated · Example" };
  const next = { ...old, id: "new" };
  assert.equal(newTab({ tabs: [old] }, [old.id], old.name), null);
  assert.equal(newTab({ tabs: [old, next] }, [old.id], old.name), next);
  assert.equal(newTab({ tabs: [old, next, { ...next, id: "unrelated" }] }, [old.id], old.name), null);
});

test("closure waits for a saved summary and a finished turn in the new Codex tab", async () => {
  const row = { address: "t2", tab: "tab2", name: "Consolidated · Example", app: "codex", ready: true };
  const digest = "/private/run/consolidation.md";
  const task = consolidationPrompt("/private/run/handoffs.json", digest);
  const exec = ({ turn = 1, status = "done", fileCode = 0, tab = "tab2", argv = ["codex", task] } = {}) => async (command, args) => {
    if (command === "test") {
      assert.deepEqual(args, ["-f", digest, "-a", "-s", digest]);
      return { code: fileCode };
    }
    return { code: 0, stdout: JSON.stringify({
      address: "t2", state: "live", status: { app: "codex", state: status }, created_ms: 10, turn, argv,
      labels: { "herdr.space": "space1", "herdr.tab": tab },
    }) };
  };
  const completed = (options) => completedTarget(exec(options), "space1", row, digest);
  assert.equal(await completed(), true);
  assert.equal(await completed({ turn: 0 }), false);
  assert.equal(await completed({ status: "working" }), false);
  assert.equal(await completed({ fileCode: 1 }), false);
  assert.equal(await completed({ tab: "other" }), false);
  assert.equal(await completed({ argv: ["codex", "A different task"] }), false);
  assert.equal(await completedTarget(exec(), "space1", { ...row, ready: false }, digest), false);
});

test("collection requires a saved file and the exact idle session after one guarded turn", async () => {
  const source = { address: "t1", tab: "tab1", app: "codex", name: "Research" };
  const before = { created: 12, session: "session1", turn: 8, status: "idle" };
  const live = {
    address: "t1", state: "live", status: { app: "codex", state: "idle" }, created_ms: 12, turn: 9,
    labels: { "herdr.space": "space1", "herdr.tab": "tab1", "codex.cache.session": "session1" },
  };
  const path = "/private/handoff/source-1.md";
  const exec = ({ fileCode = 0, sendTurn = 8, status = "idle", terminal = live } = {}) => async (command, args) => {
    if (command === "env") {
      assert.deepEqual(args.slice(0, 7), ["-u", "HC_TERMINAL_ID", "hc", "send", "--if", status, "--wait"]);
      assert.ok(args.at(-1).includes(path));
      return { code: 0, stdout: JSON.stringify({ turn: sendTurn, status }) };
    }
    if (command === "test") return { code: fileCode };
    return { code: 0, stdout: JSON.stringify(terminal) };
  };
  const collect = (options) => collectSource(exec(options), "space1", source, path, before);
  const captured = await collect();
  assert.equal(captured.file, path);
  assert.equal(sameSource(captured, { ...before, turn: 9 }), true);
  assert.equal(sameSource(captured, { ...before, turn: 10 }), false);
  const finished = { ...live, status: { ...live.status, state: "done" } };
  assert.equal(sameSource(await collect({ terminal: finished }), captured), true);
  assert.equal((await inspectSource(exec({ terminal: finished }), "space1", source)).status, "done");
  const doneCapture = await collectSource(exec({ status: "done", terminal: finished }),
    "space1", source, path, { ...before, status: "done" });
  assert.equal(sameSource(doneCapture, captured), true);
  await assert.rejects(collect({ fileCode: 1 }), /did not save/);
  await assert.rejects(collect({ sendTurn: 9 }), /did not save/);
  await assert.rejects(collect({ terminal: { ...live, turn: 10 } }), /changed while/);
  await assert.rejects(collect({ terminal: { ...live, records: { worker: { state: "blocked" } } } }), /changed or is still busy/);
  await assert.rejects(collect({ terminal: { ...live, labels: { ...live.labels, "herdr.tab": "other" } } }), /changed or is still busy/);
});
