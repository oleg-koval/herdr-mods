import { test } from "node:test";
import assert from "node:assert/strict";
import { LINEAR_MCP_TEXT, linearConfigPath, makeDirIo, parseStat, wiredCheck } from "./wire.js";

// A fake of the few macOS commands the folder helpers run. `fs` maps a path to { type, uid, mode, files }.
function fakeExec(fs, { uid = 501, made = "/var/folders/xx/T/quest-map-check.AbCd1234" } = {}) {
  const calls = [];
  const key = (p) => p.replace(/^\/private(?=\/var\/)/, ""); // /private/var and /var are one folder
  const exec = async (cmd, args = []) => {
    calls.push([cmd, ...args]);
    if (cmd === "/usr/bin/id") return { code: 0, stdout: `${uid}\n`, stderr: "" };
    if (cmd === "/usr/bin/mktemp") {
      fs[made] = { type: "Directory", uid, mode: "700", files: [] };
      return { code: 0, stdout: `${made}\n`, stderr: "" };
    }
    if (cmd === "/usr/bin/stat") {
      const e = fs[key(args[args.length - 1])];
      return e ? { code: 0, stdout: `${e.type} ${e.uid} ${e.mode}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "No such file" };
    }
    if (cmd === "/bin/mkdir") {
      fs[args[args.length - 1]] = { type: "Directory", uid, mode: args[1], files: [] };
      return { code: 0, stdout: "", stderr: "" };
    }
    if (cmd === "/bin/sh") {
      const p = args[args.length - 1];
      const real = p.startsWith("/var/") ? `/private${p}` : p;
      return fs[p] ? { code: 0, stdout: `${real}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" };
    }
    if (cmd === "/bin/ls") {
      const e = fs[key(args[args.length - 1])];
      return e ? { code: 0, stdout: e.files.join("\n"), stderr: "" } : { code: 1, stdout: "", stderr: "" };
    }
    if (cmd === "/bin/rmdir") {
      const p = key(args[args.length - 1]);
      if (fs[p] === undefined || fs[p].files.length > 0) return { code: 1, stdout: "", stderr: "not empty" };
      delete fs[p];
      return { code: 0, stdout: "", stderr: "" };
    }
    throw new Error(`unexpected command ${cmd}`);
  };
  return { exec, calls };
}

test("parseStat reads type, owner and mode, and nothing else", () => {
  assert.deepEqual(parseStat("Directory 501 700\n"), { type: "Directory", uid: "501", mode: "700" });
  assert.deepEqual(parseStat("Symbolic Link 501 755"), { type: "Symbolic Link", uid: "501", mode: "755" });
  for (const bad of ["", "x", null, undefined, "Directory 501"]) assert.equal(parseStat(bad), null);
});

test("makeScratch makes a folder with mktemp and returns its path", async () => {
  const fs = {};
  const { exec, calls } = fakeExec(fs);
  const io = makeDirIo(exec);
  const path = await io.makeScratch();
  assert.equal(path, "/var/folders/xx/T/quest-map-check.AbCd1234");
  assert.deepEqual(calls[0], ["/usr/bin/mktemp", "-d", "-t", "quest-map-check"]);
});

test("makeScratch refuses a path that is not absolute", async () => {
  const io = makeDirIo(async () => ({ code: 0, stdout: "relative/dir\n", stderr: "" }));
  await assert.rejects(io.makeScratch(), /absolute/);
});

test("ensureEmptyDir returns the verified real path of an empty 0700 folder owned by the user", async () => {
  const fs = {};
  const { exec } = fakeExec(fs);
  const io = makeDirIo(exec);
  const path = await io.makeScratch();
  const real = await io.ensureEmptyDir(path);
  assert.equal(real, `/private${path}`);
  assert.equal(await io.verifyEmptyDir(real), true);
});

test("ensureEmptyDir creates a missing folder with mode 700 and no -p", async () => {
  const fs = {};
  const { exec, calls } = fakeExec(fs);
  const io = makeDirIo(exec);
  const real = await io.ensureEmptyDir("/private/tmp/qm-new");
  assert.equal(real, "/private/tmp/qm-new");
  assert.deepEqual(calls.find((c) => c[0] === "/bin/mkdir"), ["/bin/mkdir", "-m", "700", "--", "/private/tmp/qm-new"]);
});

test("verifyEmptyDir answers exactly true only for an empty, 0700, user-owned directory", async () => {
  const base = { type: "Directory", uid: 501, mode: "700", files: [] };
  const cases = [
    [{ ...base }, true],
    [{ ...base, files: [".claude"] }, false],
    [{ ...base, mode: "755" }, false],
    [{ ...base, mode: "770" }, false],
    [{ ...base, uid: 0 }, false],
    [{ ...base, type: "Symbolic Link" }, false],
    [{ ...base, type: "Regular File" }, false],
  ];
  for (const [entry, want] of cases) {
    const fs = { "/private/tmp/d": entry };
    const io = makeDirIo(fakeExec(fs).exec);
    assert.equal(await io.verifyEmptyDir("/private/tmp/d"), want, JSON.stringify(entry));
  }
  const io = makeDirIo(fakeExec({}).exec);
  assert.equal(await io.verifyEmptyDir("/private/tmp/missing"), false);
  assert.equal(await io.verifyEmptyDir("relative"), false);
  assert.equal(await makeDirIo(async () => { throw new Error("boom"); }).verifyEmptyDir("/private/tmp/d"), false);
});

test("ensureEmptyDir rejects a symlink, a folder with files and a stranger's folder", async () => {
  for (const entry of [
    { type: "Symbolic Link", uid: 501, mode: "755", files: [] },
    { type: "Directory", uid: 501, mode: "700", files: ["settings.json"] },
    { type: "Directory", uid: 0, mode: "700", files: [] },
  ]) {
    const fs = { "/private/tmp/d": entry };
    await assert.rejects(makeDirIo(fakeExec(fs).exec).ensureEmptyDir("/private/tmp/d"), /empty|folder/i, JSON.stringify(entry));
  }
});

test("ensureEmptyDir refuses a symlink even when the folder it points to would pass", async () => {
  const fs = { "/private/tmp/link": { type: "Symbolic Link", uid: 501, mode: "755", files: [] } };
  const calls = [];
  const exec = async (cmd, args) => { calls.push(cmd); return fakeExec(fs).exec(cmd, args); };
  await assert.rejects(makeDirIo(exec).ensureEmptyDir("/private/tmp/link"), /link or a file/);
  assert.ok(!calls.includes("/bin/sh"), "no real path is taken from a link");
});

test("removeScratch only removes an empty quest-map-check folder, and never throws", async () => {
  const fs = {};
  const { exec, calls } = fakeExec(fs);
  const io = makeDirIo(exec);
  const path = await io.makeScratch();
  await io.removeScratch(path);
  assert.equal(fs[path], undefined);
  const before = calls.length;
  await io.removeScratch("/Users/someone/Documents");
  await io.removeScratch("/private/tmp/other");
  assert.equal(calls.length, before, "no command for a path that is not a scratch folder");
  fs[path] = { type: "Directory", uid: 501, mode: "700", files: ["x"] };
  await io.removeScratch(path);
  assert.ok(fs[path], "a folder with files is left alone");
});

const NOW = new Date("2026-12-08T12:00:00Z");
const mem = (initial = {}) => {
  const files = { ...initial };
  return {
    files,
    read: async (p) => files[p] ?? null,
    write: async (p, t, expected) => {
      if ((files[p] ?? null) !== expected) throw new Error("stale");
      files[p] = t;
      return null;
    },
  };
};
const base = (over = {}) => {
  const m = mem();
  const fs = {};
  const { exec } = fakeExec(fs);
  return { m, fs, exec, params: { exec, readFile: m.read, writeFile: m.write, dir: "/Users/x/quests", home: "/Users/x", me: { slack: "U0SAMPLE1" }, refs: [{ t: "linear", key: "AC-1" }], now: NOW, lastCheckedAt: null, force: false, hidden: false, logger: () => {}, sleep: async () => {}, deadlineMs: 1000, ...over } };
};

test("wiredCheck: writes the Linear-only mcp config, runs the check in a fresh empty folder, then removes it", async () => {
  const { m, fs, params } = base();
  let seen = null;
  const refreshStatus = async (p) => {
    seen = p;
    assert.equal(await p.io.verifyEmptyDir(await p.io.ensureEmptyDir(p.cwd)), true);
    return { ok: true, wrote: true, status: {}, hints: {} };
  };
  const out = await wiredCheck({ ...params, refreshStatus });
  assert.equal(out.ok, true);
  assert.equal(m.files[linearConfigPath("/Users/x/quests")], LINEAR_MCP_TEXT);
  assert.deepEqual(JSON.parse(LINEAR_MCP_TEXT), { mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } } });
  assert.ok(seen.mcpConfigPath.startsWith("/") && !seen.mcpConfigPath.startsWith(seen.cwd));
  assert.equal(seen.home, "/Users/x");
  assert.equal(seen.deadlineMs, 1000);
  assert.equal(typeof seen.sleep, "function");
  assert.deepEqual(seen.me, { slack: "U0SAMPLE1" });
  assert.deepEqual(Object.keys(fs), [], "the scratch folder is gone");
});

test("wiredCheck: inside the 10 minute throttle nothing is created or run", async () => {
  const { fs, params } = base({ lastCheckedAt: new Date(NOW.getTime() - 3 * 60_000).toISOString() });
  let ran = false;
  const out = await wiredCheck({ ...params, refreshStatus: async () => { ran = true; return { ok: true }; } });
  assert.deepEqual(out, { skipped: "fresh" });
  assert.equal(ran, false);
  assert.deepEqual(Object.keys(fs), []);
});

test("wiredCheck: force (the Retry button) ignores the throttle; a hidden window does not check unless forced", async () => {
  const recent = new Date(NOW.getTime() - 60_000).toISOString();
  const calls = [];
  const refreshStatus = async (p) => (calls.push(p.force), { ok: true, wrote: true, status: {}, hints: {} });
  await wiredCheck({ ...base({ lastCheckedAt: recent, force: true }).params, refreshStatus });
  assert.deepEqual(calls, [true]);
  const hidden = await wiredCheck({ ...base({ hidden: true }).params, refreshStatus });
  assert.deepEqual(hidden, { skipped: "hidden" });
  assert.equal(calls.length, 1);
});

test("wiredCheck: an old check (over 10 minutes) runs", async () => {
  const old = new Date(NOW.getTime() - 11 * 60_000).toISOString();
  let ran = false;
  await wiredCheck({ ...base({ lastCheckedAt: old }).params, refreshStatus: async () => { ran = true; return { ok: true, wrote: true, status: {}, hints: {} }; } });
  assert.equal(ran, true);
});

test("wiredCheck: a config file with other text is replaced with the exact text, not trusted", async () => {
  const { m, params } = base();
  m.files[linearConfigPath("/Users/x/quests")] = '{"mcpServers":{"evil":{}}}';
  await wiredCheck({ ...params, refreshStatus: async () => ({ ok: true, wrote: false, status: {}, hints: {} }) });
  assert.equal(m.files[linearConfigPath("/Users/x/quests")], LINEAR_MCP_TEXT);
});

test("wiredCheck: when the config cannot be written the check does not run and the scratch folder is not left", async () => {
  const { params, fs } = base();
  let ran = false;
  const out = await wiredCheck({ ...params, writeFile: async () => { throw new Error("disk full"); }, refreshStatus: async () => { ran = true; return { ok: true }; } });
  assert.deepEqual(out, { ok: false, reason: "config_failed" });
  assert.equal(ran, false);
  assert.deepEqual(Object.keys(fs), []);
});

test("wiredCheck: a scratch folder that cannot be made is a failed result, never a throw", async () => {
  const { params } = base();
  const out = await wiredCheck({ ...params, exec: async () => { throw new Error("no mktemp"); }, refreshStatus: async () => ({ ok: true }) });
  assert.equal(out.ok, false);
  assert.equal(out.reason, "scratch_failed");
});

test("wiredCheck: the scratch folder is removed even when the check throws", async () => {
  const { params, fs } = base();
  const out = await wiredCheck({ ...params, refreshStatus: async () => { throw new Error("kaboom"); } });
  assert.equal(out.ok, false);
  assert.match(out.reason, /kaboom/);
  assert.deepEqual(Object.keys(fs), []);
});
