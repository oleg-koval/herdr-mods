import assert from "node:assert/strict";
import { test } from "node:test";
import { TAIL_LINES, loadRequests, parseLog, searchRequests } from "./jev-requests.js";

const ledgerLine = (extra) => JSON.stringify({
  ts: 1_796_000_000.5, feature: "lanes", policy: "lane@1#0bd52404", action: "keep_current", source: "jev",
  status: "ok", jev_model: "jev-1.14.0", latency_ms: 180, cost_usd: 0.00003, error: null, ...extra,
});

test("turns ledger lines into rows, newest first, and counts lines it cannot read", () => {
  const blob = [
    ledgerLine({ ts: 10 }),
    ledgerLine({ ts: 30, source: "fallback", fallback_used: true, error: "drift" }),
    ledgerLine({ ts: 20, status: "error", error: "timeout" }),
    "{truncated", JSON.stringify({ feature: "no time" }), "",
  ].join("\n");
  const { rows, unreadable } = parseLog(blob, "ledger");
  assert.equal(unreadable, 2);
  assert.deepEqual(rows.map((r) => [r.ts, r.result, r.state, r.error]), [
    [30, "fallback", "fallback", "drift"], [20, "error", "error", "timeout"], [10, "jev", "ok", ""],
  ]);
  assert.deepEqual({ title: rows[2].title, detail: rows[2].detail, model: rows[2].model, latency: rows[2].latency },
    { title: "lanes", detail: "lane@1 → keep_current", model: "jev-1.14.0", latency: 180 });
});

test("reads the older shadow logs with their own titles and Jev's pick", () => {
  const claude = parseLog(JSON.stringify({
    ts: "2026-10-08T12:58:36Z", description: "Fix  the\nacme widget", subagent_type: "leaf-worker",
    jev_pick: "haiku", jev_confidence: 0.81, jev_model: "jev-1.13", latency_ms: 400, error: null,
  }), "claude").rows[0];
  assert.deepEqual([claude.ts, claude.title, claude.detail, claude.result, claude.state],
    [Date.parse("2026-10-08T12:58:36Z") / 1000, "Fix the acme widget", "Claude subagent · leaf-worker", "haiku 81%", "ok"]);
  const prompt = parseLog(JSON.stringify({ ts: "2026-10-01T10:00:00Z", prompt: "rename acme", actual_model: "gpt-6-luna",
    jev_pick: null, error: "curl: (28) timed out" }), "codex-prompt").rows[0];
  assert.deepEqual([prompt.title, prompt.detail, prompt.result, prompt.state],
    ["rename acme", "Codex prompt · ran gpt-6-luna", "no answer", "error"]);
});

test("reads only the tail of each log under the home folder and reports a missing ledger", async () => {
  const calls = [];
  const result = await loadRequests(async (command, args, options) => {
    calls.push(args[2]);
    assert.equal(command, "/usr/bin/tail");
    assert.deepEqual(args.slice(0, 2), ["-n", String(TAIL_LINES)]);
    assert.equal(options.timeout, 3_000);
    if (args[2].endsWith("jev-ledger.jsonl")) return { code: 1, stdout: "" };
    if (args[2].endsWith("prompts.jsonl")) throw new Error("spawn failed");
    return { code: 0, stdout: JSON.stringify({ ts: args[2].includes(".claude") ? 2 : 1, task_name: "acme" }) };
  }, "/home/acme");
  assert.deepEqual(calls, [
    "/home/acme/.hermes/logs/jev-ledger.jsonl",
    "/home/acme/.claude/delegation-metrics/jev-shadow.jsonl",
    "/home/acme/.codex/delegation-metrics/jev-shadow.jsonl",
    "/home/acme/.codex/delegation-metrics/jev-shadow-prompts.jsonl",
  ]);
  assert.deepEqual(result.current, { rows: [], unreadable: 0, missing: true });
  assert.deepEqual(result.older.rows.map((r) => [r.ts, r.log]), [[2, "claude"], [1, "codex-task"]]);
});

test("fuzzy search needs every word, ranks close matches first and ignores scattered letters", () => {
  const row = (ts, title, result = "jev") => ({ ts, title, detail: "", result, model: "jev-1.14.0", error: "", log: "ledger" });
  const rows = [row(3, "video_qa"), row(2, "lanes", "fallback"), row(1, "lane kanban")];
  assert.equal(searchRequests(rows, "  "), rows);
  assert.deepEqual(searchRequests(rows, "lane").map((r) => r.ts), [2, 1]);
  assert.deepEqual(searchRequests(rows, "lns fall").map((r) => r.ts), [2]);
  assert.deepEqual(searchRequests(rows, "vqa").map((r) => r.ts), [3]);
  assert.deepEqual(searchRequests([row(1, "a long prompt about very different things")], "zqx"), []);
  assert.deepEqual(searchRequests([row(1, "pick a fine thing")], "ikn"), []);
});
