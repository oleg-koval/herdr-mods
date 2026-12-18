import assert from "node:assert/strict";
import test from "node:test";
import { sendWrapUp, wrapUpTarget } from "./wrap-up.js";

const codex = { pane: "p1", terminal: "t1", app: "codex", status: "idle" };
const claude = { pane: "p2", terminal: "remote/t2", app: "claude-code", status: "idle" };
const shell = { pane: "p3", terminal: "t3", app: null, status: null };

test("wrap up follows the focused provider and terminal in a split tab", async () => {
  for (const [focus, command] of [[codex, "$wrap-up"], [claude, "/wrap-up"]]) {
    const target = wrapUpTarget(focus, [codex, claude, shell]);
    assert.deepEqual(target, { address: focus.terminal, command, idle: true });
    await sendWrapUp(async (program, args) => {
      assert.equal(program, "env");
      assert.deepEqual(args, ["-u", "HC_TERMINAL_ID", "hc", "send", "--if", "idle", focus.terminal, command]);
      return { code: 0 };
    }, target);
  }
});

test("wrap up ignores shells and pane replacements and marks busy sessions unavailable", async () => {
  assert.equal(wrapUpTarget(shell, [codex, claude, shell]), null);
  assert.equal(wrapUpTarget({ pane: codex.pane, terminal: claude.terminal }, [codex, claude]), null);
  assert.equal(wrapUpTarget({ pane: null, terminal: codex.terminal }, [codex, claude]), null);
  assert.equal(wrapUpTarget(codex, [{ ...codex, status: "working" }]).idle, false);
  await assert.rejects(sendWrapUp(async () => ({ code: 10 }), wrapUpTarget(codex, [codex])), /hc send failed/);
});
