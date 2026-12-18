import assert from "node:assert/strict";
import { test } from "node:test";
import {
  KEY_TTL, checkJevDashboard, checkJevKey, codexLaunch, jevBin, jevIcon, keyHealth, keyRecord, loadJevRouting,
  looksLikeKey, routingSample, saveJevKey,
} from "./jev.js";

test("reads a selected Codex launch or a fallback and ignores unusable state", () => {
  const selected = { ts: 1_795_982_400, model: "gpt-6-luna", effort: "high" };
  const kept = { ts: selected.ts, model: null, effort: null };
  assert.deepEqual(codexLaunch(JSON.stringify({ ...selected, prompt: "ignored" })), selected);
  assert.deepEqual(codexLaunch(JSON.stringify(kept)), kept);
  for (const text of [null, "truncated", "{}", ...[
    { ...selected, ts: 0 }, { ...selected, model: "x\nraw text" }, { ...kept, effort: "low" },
  ].map(JSON.stringify)]) assert.equal(codexLaunch(text), null);
});

test("checks the loopback dashboard without proxy settings or an unbounded wait", async () => {
  const status = await checkJevDashboard(async (command, args, options) => {
    assert.equal(command, "/usr/bin/curl");
    assert.deepEqual(args, [
      "-q", "--noproxy", "*", "--silent", "--fail", "--max-time", "2",
      "http://127.0.0.1:8791/api/health",
    ]);
    assert.equal(options.timeout, 3_000);
    return { code: 0, stdout: '{"ok":true,"hermes_home":"/hermes","auth_required":false}' };
  });
  assert.equal(status, "connected");
});

test("keeps proposals, tool loops and shared classifier timings out of the wrong denominators", () => {
  const sample = routingSample({ plugin_installed: true, events: [
    { ts: 1, kind: "route", routed: true, mode: "shadow", latency_ms: 100 },
    { ts: 2, kind: "route", latency_ms: 0 },
    { ts: 3, kind: "route", latency_ms: null },
    { ts: 4, kind: "merged", latency_ms: 2_400 },
    { ts: 5, kind: "route_effective", first_request: true, mode: "shadow", applied: false, effective_request_model: "current" },
    { ts: 6, kind: "route_effective", first_request: true, mode: "on", applied: true, effective_request_model: "routed" },
    { ts: 7, kind: "route_effective", first_request: false, applied: true, effective_request_model: "routed" },
    { ts: 8, kind: "route_effective", first_request: true, applied: false },
  ] });
  assert.equal(sample.first, 3);
  assert.equal(sample.applied, 1);
  assert.equal(sample.start, 1);
  assert.equal(sample.end, 8);
  assert.deepEqual(sample.models, [["current", 1], ["Model not recorded", 1], ["routed", 1]]);
  assert.deepEqual(sample.direct, { n: 2, median: 50, p95: 100 });
  assert.deepEqual(sample.shared, { n: 1, median: 2400, p95: 2400 });
  assert.deepEqual(sample.recent.map((event) => event.outcome), ["Kept", "Switched", "Shadow · kept"]);
});

test("uses the dashboard window and rolls up the full count outside the four leaders", () => {
  const events = Array.from({ length: 203 }, (_, i) => ({
    ts: i + 1, kind: "route_effective", first_request: true, applied: false, effective_request_model: `model-${i % 6}`,
  }));
  const sample = routingSample({ plugin_installed: true, events });
  assert.equal(sample.events, 200);
  assert.equal(sample.start, 4);
  assert.equal(sample.applied, 0);
  assert.equal(sample.models.length, 5);
  assert.equal(sample.models.at(-1)[0], "Other models");
  assert.equal(sample.models.reduce((total, [, count]) => total + count, 0), sample.first);
  assert.deepEqual(sample.direct, { n: 0, median: null, p95: null });
});

test("reads only the local dashboard and distinguishes empty data from an authentication failure", async () => {
  const endpoints = new Set();
  const exec = async (command, args, options) => {
    assert.equal(command, "/usr/bin/curl");
    assert.equal(options.timeout, 3_000);
    assert.deepEqual(args.slice(0, 3), ["-q", "--noproxy", "*"]);
    const endpoint = args.at(-1);
    endpoints.add(endpoint);
    if (endpoint.endsWith("/switches")) return {
      code: 0,
      stdout: JSON.stringify({ profiles: {
        one: { own: {}, effective: { routing: "on" } },
        two: { own: { routing: "off" }, effective: { routing: "off" } },
        three: { effective: { routing: "shadow" } },
        four: {},
      } }) + "\n200",
    };
    return { code: 0, stdout: '{"events":[],"plugin_installed":true}\n200' };
  };
  const empty = await loadJevRouting(exec);
  assert.deepEqual(endpoints, new Set(["http://127.0.0.1:8791/api/jev/live", "http://127.0.0.1:8791/api/jev/switches"]));
  assert.deepEqual(empty.modes, { on: 1, shadow: 1, off: 1, unknown: 1 });
  assert.equal(empty.sample.first, 0);
  assert.equal(empty.error, null);
  assert.deepEqual(await loadJevRouting(async () => ({ code: 22, stdout: "\n401" })), {
    sample: null, modes: null, error: "Dashboard requires authentication",
  });
  assert.deepEqual(await loadJevRouting(async () => ({ code: 7, stdout: "\n000" })), {
    sample: null, modes: null, error: "Dashboard unreachable",
  });
});

test("does not report a connection without a valid Jev health response", async () => {
  for (const code of [7, 28]) {
    assert.equal(await checkJevDashboard(async () => ({ code })), "unreachable");
  }
  for (const result of [
    { code: 22 },
    { code: 0, stdout: '{"ok":true}' },
    { code: 0, stdout: 'not JSON' },
  ]) {
    assert.equal(await checkJevDashboard(async () => result), "unknown");
  }
  assert.equal(await checkJevDashboard(async () => { throw new Error("exec failed"); }), "unknown");
});

const JEV = jevBin("/home/acme");
const FAKE_KEY = "ts-test-0123456789abcdefghij";
const doctor = (key, jev) => ({ code: key.present ? 0 : 1, stdout: JSON.stringify({ version: "0.0.0", key, jev }) });

test("accepts only key-shaped input", () => {
  assert.equal(JEV, "/home/acme/.local/bin/jev");
  assert.equal(looksLikeKey(FAKE_KEY), true);
  assert.equal(looksLikeKey(`  ${FAKE_KEY}\n`), true);
  for (const value of ["", "short", `${FAKE_KEY} more`, "x".repeat(513), `${FAKE_KEY}é`, null, 42]) {
    assert.equal(looksLikeKey(value), false, String(value));
  }
});

test("maps jev doctor output to a key state without trusting unknown shapes", () => {
  assert.deepEqual(keyHealth(doctor({ present: true, source: "os-secret-store" }, { reachable: true, latency_ms: 412 }).stdout),
    { state: "connected", source: "os-secret-store", latency: 412 });
  assert.deepEqual(keyHealth(doctor({ present: false, source: "absent" }).stdout), { state: "missing", source: null, latency: null });
  for (const [error, state] of [["auth_failed", "rejected"], ["credits_exhausted", "no-credits"], ["network", "unreachable"], ["timeout", "unreachable"]]) {
    assert.equal(keyHealth(doctor({ present: true, source: "environment" }, { reachable: false, error }).stdout).state, state);
  }
  for (const text of ["", "not JSON", "{}", '{"key":{"present":"yes"}}', JSON.stringify({ key: { present: true }, jev: {} })]) {
    assert.equal(keyHealth(text).state, "unknown", text);
  }
});

test("tests the stored key with an online jev doctor and reports a missing CLI", async () => {
  const calls = [];
  const health = await checkJevKey(async (command, args, options) => {
    calls.push([command, args, options.timeout]);
    return doctor({ present: true, source: "os-secret-store" }, { reachable: true, latency_ms: 90 });
  }, JEV);
  assert.deepEqual(calls, [[JEV, ["doctor"], 20_000]]);
  assert.equal(health.state, "connected");
  assert.equal((await checkJevKey(async () => ({ code: 127, stdout: "" }), JEV)).state, "no-cli");
  assert.equal((await checkJevKey(async () => { throw new Error("spawn failed"); }, JEV)).state, "no-cli");
});

test("stores a key in the Keychain only after TypeSafe accepts it", async () => {
  const calls = [];
  const exec = (reply) => async (command, args) => {
    calls.push([command, args]);
    return command === "/usr/bin/env" ? reply : { code: 0, stdout: "" };
  };
  const accepted = doctor({ present: true, source: "environment" }, { reachable: true, latency_ms: 50 });
  assert.deepEqual(await saveJevKey(exec(accepted), JEV, ` ${FAKE_KEY} `), { state: "saved" });
  assert.deepEqual(calls, [
    ["/usr/bin/env", [`TYPESAFE_API_KEY=${FAKE_KEY}`, "JEV_PROVIDER=typesafe", JEV, "doctor"]],
    ["/usr/bin/security", ["add-generic-password", "-U", "-s", "Hermes TypeSafe API", "-a", "TYPESAFE_API_KEY", "-w", FAKE_KEY]],
  ]);

  calls.length = 0;
  const rejected = doctor({ present: true, source: "environment" }, { reachable: false, error: "auth_failed" });
  assert.equal((await saveJevKey(exec(rejected), JEV, FAKE_KEY)).state, "rejected");
  assert.deepEqual(calls.map(([command]) => command), ["/usr/bin/env"]);

  calls.length = 0;
  assert.deepEqual(await saveJevKey(exec(accepted), JEV, "too short"), { state: "invalid" });
  assert.deepEqual(calls, []);

  const keychainFails = async (command) => command === "/usr/bin/env" ? accepted : { code: 45, stdout: "" };
  assert.deepEqual(await saveJevKey(keychainFails, JEV, FAKE_KEY), { state: "store-failed" });
});

test("reuses a key result only while it is fresh", () => {
  const now = 1_800_000_000;
  assert.deepEqual(keyRecord({ state: "connected", ts: now - 10 }, now), { state: "connected", ts: now - 10 });
  for (const value of [null, "connected", { state: "connected", ts: now - KEY_TTL }, { state: "checking", ts: now },
    { state: "bogus", ts: now }, { state: "connected", ts: now + 3600 }, { state: "connected" }]) {
    assert.equal(keyRecord(value, now), null, JSON.stringify(value));
  }
});

test("draws one green circle only when the key and routing are both connected", () => {
  assert.deepEqual(jevIcon("connected", "connected"), {
    ring: "#16a34a", dot: "#16a34a", merged: true,
    tooltip: "Jev key: Connected · Routing: Connected · click for details",
  });
  const split = jevIcon("rejected", "connected");
  assert.equal(split.merged, false);
  assert.equal(split.ring, "blocked");
  assert.equal(split.dot, "#16a34a");
  assert.deepEqual([jevIcon("connected", "unreachable").ring, jevIcon("connected", "unreachable").dot], ["#16a34a", "blocked"]);
  assert.deepEqual([jevIcon(undefined, "nonsense").ring, jevIcon(undefined, "nonsense").dot], ["muted", "muted"]);
});
