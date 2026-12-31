import assert from "node:assert/strict";
import test from "node:test";
import { cpuUsage, diskUsage, localTime, memoryPressure, metricLevel } from "./metrics.js";
import { healthPrompt } from "./prompt.js";

test("CPU use comes from the one-second sample and preserves zero", () => {
  const first = "cpu load average\nus sy id 1m 5m 15m\n19 10 70 285.90 321.56 246.61\n";
  assert.equal(cpuUsage(first + " 25 29 47 285.90 321.56 246.61\n"), 53);
  assert.equal(cpuUsage(first + " 0 0 100 0.00 0.00 0.00\n"), 0);
  assert.equal(cpuUsage(first), null);
  assert.equal(cpuUsage(first + " 0 0 101 0.00 0.00 0.00\n"), null);
});

test("memory pressure decodes the macOS userspace levels", () => {
  assert.equal(memoryPressure("1\n"), "Normal");
  assert.equal(memoryPressure("2\n"), "High");
  assert.equal(memoryPressure("4\n"), "Critical");
  assert.equal(memoryPressure(""), null);
});

test("disk use reads the data volume and rejects a different mount", () => {
  const row = "/dev/disk3s5 1948455240 1441182000 434305656 77%";
  assert.equal(diskUsage(`${row} /System/Volumes/Data\n`), 77);
  assert.equal(diskUsage(`${row} /\n`), null);
});

test("clock uses local hours and zero-pads midnight", () => {
  assert.equal(localTime(new Date(2026, 10, 29, 0, 5)), "00:05");
  assert.equal(localTime(new Date(2026, 10, 29, 21, 59)), "21:59");
});

test("troubleshooting prompts use the reading and focus on the selected metric", () => {
  assert.match(healthPrompt("cpu", "0%").text, /reported 0% for CPU usage over one second.*Sample CPU use again/);
  assert.match(healthPrompt("memory", "Critical").text, /reported Critical.*swap activity/);
  assert.match(healthPrompt("disk", null).text, /reported unavailable.*Verify free space/);
  assert.match(healthPrompt("disk", "95%").text, /Ask before stopping processes, deleting files, or changing settings/);
  assert.equal(healthPrompt("constructor"), null);
});

test("a nearly full disk or a busy CPU stands out, and unknown readings stay quiet", () => {
  assert.deepEqual([84, 85, 94, 95].map((value) => metricLevel("disk", value)), ["muted", "working", "working", "blocked"]);
  assert.deepEqual([89, 90, 100].map((value) => metricLevel("cpu", value)), ["muted", "working", "working"]);
  assert.deepEqual(["Normal", "High", "Critical"].map((value) => metricLevel("memory", value)), ["muted", "working", "blocked"]);
  assert.equal(metricLevel("disk", null), "muted");
  assert.equal(metricLevel("cpu", undefined), "muted");
});
