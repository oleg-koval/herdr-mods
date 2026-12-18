import assert from "node:assert/strict";
import { test } from "node:test";
import { configStatus, fielddeskFiles, machineStatus, modStatus, syncSummary } from "./mod-status-data.js";
import { machineGroups } from "./plan.js";

const approved = "a".repeat(40);
const reference = { approved };
const check = (present, different) => ({ verified: true, last: { approved, present, different } });

test("connectivity overrides old results and revision changes require a new check", () => {
  assert.equal(modStatus("Offline", reference, check(2, 0)), "Offline");
  assert.equal(modStatus(null, { approved: "b".repeat(40) }, check(2, 0)), "Unchecked");
  assert.equal(modStatus(null, reference, { ...check(2, 0), verified: false }), "Unchecked");
  assert.equal(modStatus(null, reference, check(2, 0)), "Current");
  assert.equal(modStatus(null, reference, check(1, 1)), "Drift");
  assert.equal(modStatus(null, reference, check(0, 2)), "No mods");
});

test("the reference contains only installable Fielddesk files and must be complete", () => {
  const blob = (path) => ({ path, type: "blob", sha: approved });
  const root = "fielddesk-tools/mods/fielddesk-spaces/";
  const tree = [blob(root + "main.js"), blob(root + "plan.test.mjs"), blob(root + "gpui-kit.d.ts"),
    blob(root + "jsconfig.json"), blob(root + "../elsewhere.txt"), blob("other/mod.js")];
  assert.deepEqual(fielddeskFiles({ truncated: false, tree }), { "mods/fielddesk-spaces/main.js": approved });
  assert.throws(() => fielddeskFiles({ truncated: true, tree }), /Incomplete/);
});

test("configured machines without Spaces are included in the status list", () => {
  const space = { machine: "qa-mac" };
  assert.deepEqual(machineGroups([space], [null, "qa-mac", "build-mac"]), [
    { id: "local", name: "This computer", spaces: [] },
    { id: "machine:build-mac", name: "build-mac", spaces: [] },
    { id: "machine:qa-mac", name: "qa-mac", spaces: [space] },
  ]);
});

test("the config updater status is read from its JSON even when it exits non-zero", () => {
  const main = "c".repeat(40);
  const sync = (fields) => JSON.stringify({ sources: { dotfiles: main }, failure: null, drift: {}, ...fields });
  assert.deepEqual(syncSummary("", 127), { enrolled: false });
  assert.equal(syncSummary("not json", 1), null);
  assert.equal(syncSummary(sync({ sources: { dotfiles: "short" } }), 0), null);
  assert.deepEqual(syncSummary(sync({ drift: { "herdr-config": "x", "codex-portable-files": "y" } }), 1),
    { enrolled: true, installed: main, failure: null, drift: ["codex-portable-files", "herdr-config"] });
  assert.equal(configStatus(null, main), "Unchecked");
  assert.equal(configStatus({ enrolled: false }, main), "Not enrolled");
  assert.equal(configStatus(syncSummary(sync({ failure: "git fetch failed" }), 1), main), "Sync failed");
  assert.equal(configStatus(syncSummary(sync({ drift: { "herdr-config": "x" } }), 1), main), "Config drift");
  assert.equal(configStatus(syncSummary(sync({}), 0), "d".repeat(40)), "Outdated");
  assert.equal(configStatus(syncSummary(sync({}), 0), null), "Unchecked");
  assert.equal(configStatus(syncSummary(sync({}), 0), main), "Current");
});

test("the badge raises config states that need action without hiding connection or pin drift", () => {
  assert.equal(machineStatus("Current", "Outdated"), "Outdated");
  assert.equal(machineStatus("Unchecked", "Sync failed"), "Sync failed");
  assert.equal(machineStatus("Current", "Not enrolled"), "Current");
  assert.equal(machineStatus("Drift", "Outdated"), "Drift");
  assert.equal(machineStatus("Offline", "Outdated"), "Offline");
});
