import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { visibleRows } from "./mods/fielddesk-mod-manager/inventory-view.js";

const cli = fileURLToPath(new URL("./mods/fielddesk-mod-manager/inventory.mjs", import.meta.url));

function fixture(t) {
  const app = mkdtempSync(join(tmpdir(), "manager-test-"));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  const file = (name, value) => {
    const target = join(app, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, typeof value === "string" ? value : JSON.stringify(value));
  };
  const request = (command, id = "", live = {}) =>
    JSON.parse(execFileSync(process.execPath, [cli, app, command, id, JSON.stringify(live)], { encoding: "utf8" }));
  const row = (id, live) => request("list", "", live).rows.find((item) => item.id === id);
  const failure = (command, id, live = {}) => {
    const result = spawnSync(process.execPath, [cli, app, command, id, JSON.stringify(live)], { encoding: "utf8" });
    assert.equal(result.status, 1);
    const { error } = JSON.parse(result.stdout);
    assert.ok(error);
    return error;
  };
  return { app, file, request, row, failure };
}

test("inventory and reversible local disable and enable", (t) => {
  const { app, file, request, row } = fixture(t);
  file("mods/sample/main.js", "export default 42");
  file("mods/assets/logo.svg", "<svg/>");
  file("layouts/sample.json", { type: "block" });
  assert.equal(row("mod:assets"), undefined);
  for (const id of ["mod:sample", "layout:sample"]) {
    assert.equal(row(id).present, true);
    assert.equal(row(id).canDisable, true);
    request("disable", id);
    assert.equal(row(id).present, false);
    assert.equal(row(id).canEnable, true);
    request("enable", id);
    assert.equal(row(id).present, true);
  }
  assert.ok(existsSync(join(app, "mods/sample/main.js")));
  assert.equal(request("check").checkState, "unavailable");
});

test("a parked mod cannot take over a dangling link or a newly managed destination", (t) => {
  const { app, file, request, row, failure } = fixture(t);
  file("mods/sample/main.js", "export default 42");
  request("disable", "mod:sample");
  symlinkSync("absent", join(app, "mods", "sample"), "dir");
  assert.equal(row("mod:sample").canEnable, false);
  failure("enable", "mod:sample");
  rmSync(join(app, "mods", "sample"));
  file(".managed.json", { files: { ".config/herdr-app/mods/sample/main.js": "123" } });
  assert.equal(row("mod:sample").canEnable, false);
  failure("enable", "mod:sample");
});

test("in-use, linked, shipped, and managed entries are protected", (t) => {
  const { app, file, row, failure } = fixture(t);
  file("mods/builtin/mod.json", {});
  file("mods/local/mod.json", {});
  file("mods/synced/mod.json", {});
  file("mods/kept/mod.json", {});
  file("mods/open/mod.json", {});
  symlinkSync("open", join(app, "mods", "linked"), "dir");
  file("layouts/desk.json", { type: "block", content: { mod: "local" } });
  file("installed.json", { builtin: {}, "layout:main": {} });
  file(".managed.json", { files: { ".config/herdr-app/mods/synced/mod.json": "123" } });
  file("windows.json", { kept: { desk: { shown: { mod: "kept" } } } });
  assert.equal(row("mod:builtin").source, "Built into Herdr");
  assert.equal(row("mod:synced").source, "Harness sync");
  for (const name of ["builtin", "local", "synced", "kept", "linked"]) {
    assert.equal(row(`mod:${name}`).canDisable, false);
    failure("disable", `mod:${name}`);
  }
  failure("disable", "layout:desk", { active: "desk" });
  failure("disable", "mod:open", { panes: ["open"] });
  failure("disable", "mod:open", { mods: ["open"] });
  failure("disable", "mod:../../mods/local");
});

test("checks all managed files when Marketplace is unavailable and surfaces missing items", (t) => {
  const { app, file, request } = fixture(t);
  const main = "export default 42";
  const layout = JSON.stringify({ type: "block" });
  const digest = (value) => createHash("sha256").update(value).digest("hex");
  file("mods/sample/main.js", main);
  file("layouts/sample.json", layout);
  file("mods/unchecked/main.js", main);
  file("installed.json", { "layout:main": {} });
  file(".managed.json", { files: {
    ".config/herdr-app/mods/sample/main.js": digest(main),
    ".config/herdr-app/layouts/sample.json": digest(layout),
    ".config/herdr-app/mods/absent/main.js": digest(main),
    ".config/herdr-app/mods/unchecked/main.js": "old-marker",
  } });
  const indexed = (command) => Object.fromEntries(request(command).rows.map((entry) => [entry.id, entry]));
  const checked = indexed("check");
  assert.equal(checked["mod:sample"].freshness, "matches");
  assert.equal(checked["layout:sample"].freshness, "matches");
  assert.equal(checked["mod:unchecked"].freshness, "unknown");
  assert.equal(checked["mod:absent"].present, false);
  assert.equal(checked["mod:absent"].freshness, "drift");
  assert.equal(checked["layout:main"].present, false);
  assert.equal(checked["layout:main"].source, "Built into Herdr");
  file("mods/sample/main.js", "export default 1");
  assert.equal(indexed("list")["mod:sample"].freshness, "drift");
  rmSync(join(app, "mods/sample/main.js"));
  symlinkSync("../unchecked/main.js", join(app, "mods/sample/main.js"));
  assert.equal(indexed("check")["mod:sample"].freshness, "drift");
});

test("delegates a clean Marketplace update and protects active layout bundles", (t) => {
  const { file, request, row, failure } = fixture(t);
  const status = {
    ok: true,
    mods: [
      { id: "remote", title: "Remote", state: "update" },
      { id: "edited", title: "Edited", state: "edited" },
      { id: "disabled", title: "Disabled", state: "off", disabled: true },
    ],
    layouts: [{ id: "bundle", installedAs: { one: "alias", two: "other" }, mods: ["bundled"], state: "update" }],
  };
  file("mods/marketplace/mp.mjs", `const args = process.argv.slice(2);
    console.log(JSON.stringify(args[0] === "status" ? ${JSON.stringify(status)} : {ok: true, message: args.join(" ")}));`);
  for (const name of ["remote", "edited", "bundled"]) {
    file(`mods/${name}/mod.json`, {});
    file(`mods/${name}/.marketplace`, { repo: "fixture" });
  }
  file("layouts/alias.json", { content: { mod: "bundled" } });
  file("layouts/other.json", { content: { mod: "bundled" } });
  assert.equal(row("mod:remote").canUpdate, true);
  assert.equal(row("mod:edited").canUpdate, false);
  assert.equal(row("mod:disabled").canEnable, true);
  assert.equal(request("update", "mod:remote").message, "enable mod remote");
  assert.equal(request("enable", "mod:disabled").message, "enable mod disabled");
  assert.equal(request("disable", "layout:alias").message, "disable layout bundle");
  failure("disable", "layout:alias", { active: "other" });
  failure("update", "layout:alias", { panes: ["bundled"] });
  file("keys.json", { global: { "cmd-y": "bundled.action" } });
  failure("disable", "layout:alias");
  file("keys.json", {});
  file(".managed.json", { files: { ".config/herdr-app/layouts/other.json": "123" } });
  failure("update", "layout:alias");
  file(".managed.json", {});
  file("layouts/dependent.json", { content: { mod: "bundled" }, link_handlers: ["remote"] });
  failure("disable", "layout:alias");
  failure("disable", "mod:remote");
});

test("lists local files when the Marketplace is unavailable", (t) => {
  const { file, request, row, failure } = fixture(t);
  file("mods/marketplace/mp.mjs", 'console.log(JSON.stringify({ok:false, message:"Offline"}));');
  file("mods/independent/mod.json", {});
  file("mods/from-store/mod.json", {});
  file("mods/from-store/.marketplace", {});
  const list = request("list");
  assert.match(list.warning, /Marketplace unavailable/);
  assert.equal(row("mod:from-store").source, "Marketplace");
  request("disable", "mod:independent");
  request("enable", "mod:independent");
  file("layouts/broken.json", "{broken");
  assert.equal(row("layout:broken").reason, "Invalid JSON");
  assert.equal(row("mod:independent").canDisable, false);
  failure("disable", "mod:from-store");
});

test("checks version status in a local catalog without refreshing its checkout", (t) => {
  const { app, file, request } = fixture(t);
  const local = { ok: true, repo: join(app, "catalog"), cloned: true, commit: "abc1234",
    mods: [{ id: "sample", state: "update" }], layouts: [] };
  file("mods/sample/mod.json", {});
  file("mods/marketplace/mp.mjs", `if (process.argv[2] !== "status") throw new Error("Unexpected Marketplace mutation");
    console.log(JSON.stringify(${JSON.stringify(local)}));`);
  const checked = request("check");
  assert.equal(checked.checkState, "local");
  assert.match(checked.message, /Checked the local Marketplace catalog \(abc1234\)/);
  assert.equal(checked.rows.find(({ id }) => id === "mod:sample").state, "update");
});

test("a remote catalog refreshes only the marketplace named in settings", (t) => {
  const { app, file, request } = fixture(t);
  const remote = { ok: true, repo: "example-org/plugins", cloned: true, mods: [], layouts: [] };
  file("mods/marketplace/mp.mjs", `console.log(JSON.stringify(${JSON.stringify(remote)}));`);
  const calls = join(app, "claude-calls");
  file("bin/claude", `#!/bin/sh\necho "$@" >> '${calls}'\n`);
  execFileSync("chmod", ["+x", join(app, "bin/claude")]);
  const path = process.env.PATH;
  process.env.PATH = `${join(app, "bin")}:${path}`;
  t.after(() => { process.env.PATH = path; });

  const unset = request("check");
  assert.equal(unset.checkState, "local");
  assert.match(unset.message, /fielddesk_marketplace/);
  assert.equal(existsSync(calls), false);

  file("settings.json", { fielddesk_marketplace: "example-plugins" });
  const refreshed = request("check");
  assert.equal(refreshed.checkState, "remote");
  assert.equal(execFileSync("cat", [calls], { encoding: "utf8" }).trim(), "plugin marketplace update example-plugins");
});

test("a missing local checkout never reports a successful update check", (t) => {
  const { app, file, request } = fixture(t);
  const missing = { ok: true, repo: join(app, "missing"), cloned: false, mods: [], layouts: [] };
  file("mods/marketplace/mp.mjs", `console.log(JSON.stringify(${JSON.stringify(missing)}));`);
  file("mods/independent/mod.json", {});
  const checked = request("check");
  assert.equal(checked.checkState, "failed");
  assert.match(checked.warning, /Marketplace unavailable.*local checkout is unavailable/);
  assert.equal(checked.rows.find(({ id }) => id === "mod:independent").present, true);
});

const gitSource = { type: "git", url: "https://example.com/test/packs.git", ref: "refs/heads/main" };

test("registered manifests index members, show missing items and protect enabled dependents", (t) => {
  const { file, request, row, failure } = fixture(t);
  file("mods/sample/main.js", "export default 42");
  file("layouts/example.json", { type: "block" });
  file("packs/test/tools/herdr.json", {
    schemaVersion: 1, source: gitSource, id: "test/tools", name: "Sample Tools", provides: { mods: ["sample", "extra"] },
  });
  file("packs/test/desk/herdr.json", {
    schemaVersion: 1, source: gitSource, id: "test/desk", name: "Sample Desk", provides: { layouts: ["example"] },
    requires: { packs: { "test/tools": {} } },
  });
  assert.equal(row("mod:sample").packId, "test/tools");
  assert.equal(row("mod:extra").enabled, null);
  assert.match(row("pack:test/tools").reason, /1 missing/);
  assert.equal(row("mod:sample").reason, "Required by Sample Desk");
  failure("disable", "mod:sample");
  request("disable", "layout:example");
  request("disable", "mod:sample");
  assert.equal(row("mod:sample").enabled, false);
  assert.equal(row("pack:test/desk").enabled, false);
  assert.match(row("layout:example").reason, /Needs test\/tools/);
  failure("enable", "layout:example");
  file("mods/extra/main.js", "export default 42");
  request("enable", "mod:sample");
  request("enable", "layout:example");
  assert.equal(row("layout:example").enabled, true);
});

test("unsupported manifests and conflicting declarations are visible and keep mutations safe", (t) => {
  const { file, row, request, failure } = fixture(t);
  file("mods/sample/main.js", "export default 42");
  for (const id of ["one", "two"]) {
    file(`packs/test/${id}/herdr.json`, {
      schemaVersion: 1, source: gitSource, id: `test/${id}`, name: id, provides: { mods: ["sample"] },
    });
  }
  file("packs/test/future/herdr.json", { schemaVersion: 2, id: "test/future" });
  assert.match(request("list").manifestWarnings.join(), /test\/future/);
  assert.equal(row("mod:sample").reason, "Multiple packs declare this item");
  failure("disable", "mod:sample");
});

test("the enabled and disabled filters distinguish unknown items and sort Marketplace plugins", (t) => {
  const { file, request } = fixture(t);
  const catalog = { ok: true, cloned: true, plugins: [
    { id: "beta@store", name: "Beta", on: false },
    { id: "alpha@store", name: "Alpha", on: true },
    { id: "gamma@store", name: "Gamma" },
  ] };
  file("mods/marketplace/mp.mjs", `console.log(JSON.stringify(${JSON.stringify(catalog)}));`);
  const { rows } = request("list");
  const select = (filter, query = "") => visibleRows(rows, {
    kind: "plugin", filter, required: ["plugin:gamma@store"], query, sort: "enabled", descending: false,
  }).map(({ title }) => title);
  assert.deepEqual(select("All"), ["Alpha", "Beta", "Gamma"]);
  assert.deepEqual(select("Enabled"), ["Alpha"]);
  assert.deepEqual(select("Disabled"), ["Beta"]);
  assert.deepEqual(select("Required"), ["Gamma"]);
  assert.deepEqual(select("All", "beta@store"), ["Beta"]);
});
