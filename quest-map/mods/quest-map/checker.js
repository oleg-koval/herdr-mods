// The status checker's orchestrator. No herdr or gpui import: `exec`, the file IO, the clock, the
// logger and the folders all come in as parameters, so a test drives it with fakes. It is the only
// writer of status.json. It never throws: every failure becomes a per-source "fail" plus one log
// line per distinct message (loud inward); the caller gets the last known states (fail open).
//
//   runCheck(params)       the checks only: no file is read or written; returns the pieces.
//   refreshStatus(params)  read status.json strictly, throttle, runCheck, write once (single flight).
//
// params: { dir, refs (links), me ({slack, email}), io: { exec, read, write, ensureEmptyDir,
//   verifyEmptyDir }, now (Date), logger (entry) => void, cwd, home, mcpConfigPath (absolute, the
//   Linear-only mcp config), claudeVersion (probed when missing), model, force, hidden,
//   sleep ((ms) => Promise, enables the deadline), deadlineMs (at most 10 minutes) }.
//
// The folder contract (the claude runs read `<cwd>/.claude` through --setting-sources project, so an
// empty folder is what keeps a planted settings file from running as the user):
//   io.ensureEmptyDir(cwd) creates the folder when missing (mkdtemp-style, mode 0700, owned by the
//     current user, not a symlink) and returns the VERIFIED REAL PATH as a string, or rejects.
//   io.verifyEmptyDir(realPath) is asked again right before EVERY claude exec and must answer
//     exactly `true` while the folder is still empty, 0700 and owned by the user.
// One flight per status file and one log line per distinct message are kept at module level, keyed by
// the status path, so a fresh io object or logger per call does not double the runs. A second
// window in another runtime still runs twice; the compare-and-swap write keeps the file consistent.
import { readJsonStrict, updateJson } from "./store.js";
import {
  argsFingerprint, argvFingerprint, buildClaudeArgs, buildDiscoveryArgs, buildGhArgs, buildInitArgs, combineStatus, denyPrefixesFrom, gateIsFresh,
  gateOk, isConnected, linksFor, parseGhPr, parseInitTools, parseSourceResult, shouldRefresh, streamViolations, validMe,
} from "./status.js";
import { promptFor } from "./status-prompts.js";

export const GH_TIMEOUT_MS = 20_000;
export const CLAUDE_TIMEOUT_MS = 120_000;
const GATE_TIMEOUT_MS = 90_000;
const VERSION_TIMEOUT_MS = 15_000;
const SKEW_MS = 5 * 60_000;
const GH_PARALLEL = 4;
const CLAUDE_SOURCES = ["linear", "slack", "email"];
const NAME = { linear: "Linear", slack: "Slack", email: "Gmail" };
const connectHint = (source) => `${NAME[source]} is not connected. In Claude, open the connector settings and Connect ${NAME[source]}, then press Retry.`;
// gh must only ever talk to github.com; the enterprise token and host are removed from its environment.
const PR_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/;
const GH_ENV = ["-u", "GH_ENTERPRISE_TOKEN", "-u", "GH_HOST", "gh"];
const MAX_REFS = 200;
const MAX_REF_LEN = 300;
const MAX_DEADLINE_MS = 600_000;

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const msgOf = (e) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
const asMs = (now) => (now instanceof Date ? now.getTime() : typeof now === "number" ? now : Number.NaN);

const logged = new Map();
function makeLog(logger, key) {
  if (typeof logger !== "function") return () => {};
  if (!logged.has(key)) logged.set(key, new Set());
  const done = logged.get(key);
  return (event, message) => {
    const id = `${event}|${message}`;
    if (done.has(id)) return;
    if (done.size > 500) done.clear();
    done.add(id);
    try {
      logger({ event: `quest_map_status_${event}`, message });
    } catch {
      // a broken logger must not break the check
    }
  };
}

// One flight per status file. Test hook: forget both maps.
const flights = new Map();
export function resetCheckerState() {
  flights.clear();
  logged.clear();
}

/**
 * Race `task` against an injected sleep. `{done:true,value}` when the task wins, `{done:false}` when
 * the sleep does (the task is left running; the caller must stop it from doing more). Without a
 * sleep there is no deadline.
 */
export async function withDeadline(task, ms, sleep) {
  if (typeof sleep !== "function") return { done: true, value: await task };
  const timeout = Symbol("deadline");
  const first = await Promise.race([task, Promise.resolve(sleep(ms)).then(() => timeout)]);
  if (first === timeout) {
    Promise.resolve(task).catch(() => {});
    return { done: false };
  }
  return { done: true, value: first };
}

async function execOk(io, cmd, args, options) {
  try {
    const r = await io.exec(cmd, args, options);
    if (!isObj(r) || !isStr(r.stdout)) return { ok: false, error: "no result" };
    if (r.code !== 0) return { ok: false, error: `exit ${String(r.code)}` };
    return { ok: true, stdout: r.stdout };
  } catch (e) {
    return { ok: false, error: msgOf(e) };
  }
}

// A clock that was wrong once leaves times in the future: they are dropped, never copied forward.
function sanitizePrev(prev, nowMs) {
  if (!isObj(prev)) return null;
  const out = { ...prev };
  const at = isStr(prev.checkedAt) ? Date.parse(prev.checkedAt) : Number.NaN;
  if (Number.isFinite(at) && at > nowMs) delete out.checkedAt;
  if (isObj(prev.links)) {
    out.links = Object.fromEntries(
      Object.entries(prev.links).map(([ref, v]) => {
        if (!isObj(v) || !isStr(v.lastGood) || Date.parse(v.lastGood) <= nowMs) return [ref, v];
        const { lastGood, ...rest } = v;
        return [ref, rest];
      }),
    );
  }
  return out;
}

// At most 200 links, and none with a reference over 300 characters: the refs go into argv.
function limitRefs(refs, log) {
  const all = Array.isArray(refs) ? refs : [];
  const tooLong = (l) => ["href", "key", "thread", "page"].some((f) => isStr(l[f]) && l[f].length > MAX_REF_LEN);
  const kept = all.slice(0, MAX_REFS).filter((l) => isObj(l) && !tooLong(l));
  const skipped = all.filter(isObj).length - kept.length;
  if (skipped > 0) log("refs_capped", `${skipped} links were not checked (more than ${MAX_REFS} links, or a reference longer than ${MAX_REF_LEN} characters)`);
  return kept;
}


const lower = (p) => p.toLowerCase(); // macOS paths are case-insensitive
const trimSlash = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
const clean = (p) => isStr(p) && p.startsWith("/") && !p.includes("\0") && !p.split("/").some((seg) => seg === ".." || seg === ".");
const insideHome = (p, home) => lower(p) === lower(home) || lower(p).startsWith(`${lower(home)}/`) || lower(home).startsWith(`${lower(p)}/`);

async function checkCwd({ cwd, home, io }) {
  if (!clean(home) || trimSlash(home) === "/") return { ok: false, reason: "home is unknown, so an empty folder outside it cannot be checked" };
  if (!clean(cwd) || trimSlash(cwd) === "/") return { ok: false, reason: "the checker folder is not a clean absolute path" };
  if (insideHome(trimSlash(cwd), trimSlash(home))) return { ok: false, reason: "the checker folder is inside HOME" };
  if (typeof io?.ensureEmptyDir !== "function" || typeof io?.verifyEmptyDir !== "function") return { ok: false, reason: "no way to verify the checker folder is empty" };
  let real;
  try {
    real = await io.ensureEmptyDir(cwd);
  } catch (e) {
    return { ok: false, reason: `the checker folder is not usable: ${msgOf(e)}` };
  }
  if (!clean(real) || trimSlash(real) === "/") return { ok: false, reason: "the checker folder did not come back as a verified real path" };
  if (insideHome(trimSlash(real), trimSlash(home))) return { ok: false, reason: "the checker folder resolves inside HOME" };
  return { ok: true, cwd: real };
}

async function stillEmpty(io, dir) {
  try {
    return (await io.verifyEmptyDir(dir)) === true ? { ok: true } : { ok: false, error: "the checker folder is no longer an empty folder" };
  } catch (e) {
    return { ok: false, error: `the checker folder could not be verified: ${msgOf(e)}` };
  }
}

const goodVersion = (v) => isStr(v) && v.trim() !== "" && v.length <= 100 && !/[\r\n]/.test(v.trim());


async function checkGithub(refs, io, log) {
  const urls = [...new Set(refs.filter((l) => l.t === "pr" && isStr(l.href) && PR_URL.test(l.href)).map((l) => l.href))];
  const results = {};
  const errors = [];
  for (let i = 0; i < urls.length; i += GH_PARALLEL) {
    await Promise.all(
      urls.slice(i, i + GH_PARALLEL).map(async (url) => {
        const r = await execOk(io, "env", [...GH_ENV, ...buildGhArgs(url)], { timeout: GH_TIMEOUT_MS });
        if (r.ok) results[url] = parseGhPr(r.stdout);
        else errors.push(r.error);
      }),
    );
  }
  if (errors.length > 0) log("gh_failed", `github: gh failed for ${errors.length} of ${urls.length} pull requests (${errors[0]})`);
  return { asked: urls, results };
}


// What is stored for a source: `stdout` is parsed again against the freshest status.json when it is
// written (so a state another writer saved meanwhile is kept with ITS time); "" is a failed check.
const outcome = (c, source, { stdout = "", off = false, hint = null, gate } = {}) => {
  const parsed = parseSourceResult(source, stdout, c.refs, c.prev);
  return { source, stdout, off, hint, ...(gate ? { gate } : {}), result: off ? { ...parsed, state: "off" } : parsed };
};

async function checkSource(source, c) {
  const asked = linksFor(source, c.refs);
  if (asked.length === 0) return null; // nothing to ask: what was known stays
  const failed = (message, gate) => {
    c.log(`${source}_failed`, `${source}: ${message}`);
    return outcome(c, source, { gate });
  };
  const me = validMe(source, c.me);
  if (!me.ok) return outcome(c, source, { off: true, hint: me.hint });

  const cwd = await c.cwd();
  if (!cwd.ok) return failed(`claude was not run: ${cwd.reason}`);
  const version = await c.version();
  if (version === null) return failed("claude was not run: its version could not be read");

  let opts;
  if (source === "linear") {
    if (!(isStr(c.mcpConfigPath) && c.mcpConfigPath.startsWith("/"))) return failed("claude was not run: no absolute Linear mcp config path");
    opts = { mcpConfigPath: c.mcpConfigPath };
  } else {
    const found = await c.discovery();
    if (!found.ok) return failed(`claude was not run: discovery failed (${found.error})`);
    // Sorted, so the same set of connectors always gives the same fingerprint (and the same gate).
    opts = { denyServerPrefixes: denyPrefixesFrom(source, found.tools).sort() };
  }
  if (c.model !== undefined) opts = { ...opts, model: c.model };

  let fingerprint;
  let gateArgs;
  try {
    fingerprint = argsFingerprint(source, opts);
    gateArgs = buildInitArgs(source, opts);
  } catch (e) {
    return failed(`claude was not run: ${msgOf(e)}`);
  }
  // What is executed must be what was fingerprinted (and so gated), read back from the argv itself.
  if (argvFingerprint(gateArgs) !== fingerprint) return failed("the gate argv differs from its fingerprint; claude was not run");

  let gate;
  const stored = isObj(c.prev?.gates) && Object.hasOwn(c.prev.gates, source) ? c.prev.gates[source] : null;
  if (!gateIsFresh(stored, version, source, fingerprint)) {
    const g = await c.claude(gateArgs, GATE_TIMEOUT_MS);
    if (!g.ok) return failed(`gate run failed (${g.error}); claude was not run`);
    const seenTools = streamViolations(g.stdout);
    if (!seenTools.clean) return failed(`gate refused: the gate run used or was denied tools ${[...seenTools.toolUses, ...seenTools.denials].join(", ")}`);
    const tools = parseInitTools(g.stdout);
    if (tools === null) return failed("gate output has no tool list; claude was not run");
    if (!isConnected(source, tools)) return outcome(c, source, { off: true, hint: connectHint(source) });
    const verdict = gateOk(source, tools);
    gate = { version, source, ok: verdict.ok, at: c.nowIso, fingerprint, ...(verdict.ok ? {} : { offending: verdict.offending.slice(0, 20).map((t) => String(t).slice(0, 120)) }) };
    if (!verdict.ok) return failed(`gate refused: unexpected tools ${gate.offending.join(", ")}`, gate);
  }

  let runArgs;
  try {
    runArgs = buildClaudeArgs(source, { ...opts, prompt: promptFor(source, asked.map((a) => a.ref), c.me) });
  } catch (e) {
    return failed(`claude was not run: ${msgOf(e)}`, gate);
  }
  if (argvFingerprint(runArgs) !== fingerprint) return failed("the run argv differs from the gated argv; claude was not run", gate);
  const r = await c.claude(runArgs, CLAUDE_TIMEOUT_MS);
  if (!r.ok) return failed(`the check did not finish (${r.error})`, gate);
  const out = outcome(c, source, { stdout: r.stdout, gate });
  if (out.result.state === "fail") {
    const denied = out.result.denied ?? [];
    if (denied.length > 0) c.log(`${source}_denied`, `${source}: claude tried tools that are not allowed: ${denied.join(", ")}`);
    else c.log(`${source}_failed`, `${source}: the check did not give a usable answer`);
  }
  return out;
}

const once = (fn) => {
  let p = null;
  return () => (p ??= fn());
};

/**
 * Every check, no file IO. @returns {Promise<{ ok: true, results: object[], items: object[], refs: object[],
 * hints: Record<string, string | null>, gates: Record<string, object | null>, gh: { asked: string[], results: object },
 * claudeVersion: string | null } | { ok: false, reason: string }>}
 */
export async function runCheck(params) {
  try {
    const p = isObj(params) ? params : {};
    const nowMs = asMs(p.now);
    if (!Number.isFinite(nowMs)) return { ok: false, reason: "bad_now" };
    if (!isObj(p.io)) return { ok: false, reason: "bad_params" };
    const log = makeLog(p.logger, `${String(p.dir)}/status.json`);
    const signal = isObj(p.signal) ? p.signal : { cancelled: false };
    // After the deadline no further process may start.
    const io = { ...p.io, exec: (...a) => (signal.cancelled ? Promise.reject(new Error("cancelled")) : p.io.exec(...a)) };
    const refs = limitRefs(p.refs, log);
    const prev = sanitizePrev(p.prev, nowMs);
    let versionSeen = null;

    const cwd = once(() => checkCwd({ cwd: p.cwd, home: p.home, io }));
    const claude = async (args, timeout) => {
      const dir = await cwd();
      if (!dir.ok) return { ok: false, error: dir.reason };
      const still = await stillEmpty(io, dir.cwd);
      return still.ok ? execOk(io, "claude", args, { cwd: dir.cwd, timeout }) : still;
    };
    const version = once(async () => {
      if (goodVersion(p.claudeVersion)) return (versionSeen = p.claudeVersion.trim());
      const r = await claude(["--version"], VERSION_TIMEOUT_MS);
      const line = r.ok ? r.stdout.split("\n")[0].trim() : "";
      if (!goodVersion(line)) log("version_failed", `claude: version could not be read${r.ok ? "" : ` (${r.error})`}`);
      return (versionSeen = goodVersion(line) ? line : null);
    });
    // One discovery run per check, shared by Slack and Gmail: which other servers are loaded. It must
    // call no tool: a tool call or a denial in its stream refuses it.
    const discovery = once(async () => {
      let args;
      try {
        args = buildDiscoveryArgs(p.model === undefined ? {} : { model: p.model });
      } catch (e) {
        return { ok: false, error: msgOf(e) };
      }
      const r = await claude(args, GATE_TIMEOUT_MS);
      if (!r.ok) return { ok: false, error: r.error };
      const v = streamViolations(r.stdout);
      if (!v.clean) {
        const names = [...v.toolUses, ...v.denials].join(", ");
        log("discovery_tool_use", `discovery: the run used or was denied tools (${names}); no deny list was taken from it`);
        return { ok: false, error: "the run used tools" };
      }
      const tools = parseInitTools(r.stdout);
      return tools !== null && tools.length > 0 ? { ok: true, tools } : { ok: false, error: "no tool list" };
    });

    const gh = await checkGithub(refs, io, log);
    const ctx = { refs, me: p.me, prev, io, log, cwd, claude, version, discovery, mcpConfigPath: p.mcpConfigPath, model: p.model, nowIso: new Date(nowMs).toISOString() };
    const items = [];
    const hints = {};
    const gates = {};
    for (const source of CLAUDE_SOURCES) {
      let out = null;
      try {
        out = await checkSource(source, ctx);
      } catch (e) {
        log(`${source}_failed`, `${source}: ${msgOf(e)}`);
        out = outcome(ctx, source);
      }
      if (out === null) continue;
      items.push(out);
      hints[source] = out.hint ?? null;
      if (out.gate) gates[source] = out.gate;
      else if (out.off) gates[source] = null;
    }
    return { ok: true, results: items.map((i) => i.result), items: items.map(({ source, stdout, off }) => ({ source, stdout, off })), refs, hints, gates, gh, claudeVersion: versionSeen };
  } catch (e) {
    return { ok: false, reason: `internal: ${msgOf(e)}` };
  }
}

// The next status.json from the freshest one on disk and this check's raw answers: the failure and
// "off" links are rebuilt from `current`, never from the file read before the check. Keys it does
// not own survive.
function buildStatus(current, check, nowMs) {
  const base = sanitizePrev(current, nowMs) ?? {};
  const results = check.items.map(({ source, stdout, off }) => {
    const parsed = parseSourceResult(source, stdout, check.refs, base);
    return off ? { ...parsed, state: "off" } : parsed;
  });
  const combined = combineStatus(base, results, check.gh, new Date(nowMs).toISOString());
  const merge = (old, fresh) => {
    const out = { ...(isObj(old) ? old : {}) };
    for (const [k, v] of Object.entries(fresh)) {
      if (v === null) delete out[k];
      else out[k] = v;
    }
    return out;
  };
  return {
    ...base,
    ...combined,
    gates: merge(base.gates, check.gates),
    hints: merge(base.hints, check.hints),
    ...(check.claudeVersion !== null ? { claudeVersion: check.claudeVersion } : {}),
  };
}

async function refreshWork(p, signal) {
  const path = `${p.dir}/status.json`;
  const log = makeLog(p.logger, path);
  const io = p.io;
  const nowMs = asMs(p.now);

  const first = await readJsonStrict(path, io.read);
  if (first.status === "corrupt") {
    log("status_corrupt", "status.json is not readable JSON: left untouched, no check run");
    return { ok: false, reason: "status_corrupt" };
  }
  const lastMs = isStr(first.value?.checkedAt) ? Date.parse(first.value.checkedAt) : Number.NaN;
  if (Number.isFinite(lastMs) && lastMs - nowMs > SKEW_MS) {
    log("clock_skew", `the clock is behind status.json (last check ${first.value.checkedAt}): its time and as-of times are not trusted`);
  }
  if (p.force !== true) {
    if (p.hidden === true) return { skipped: "hidden" };
    if (!shouldRefresh(nowMs, lastMs, false)) return { skipped: "fresh" };
  }

  const check = await runCheck({ ...p, prev: first.value, now: p.now, signal });
  if (!check.ok) {
    log("check_failed", `the check could not start: ${check.reason}`);
    return { ok: false, reason: check.reason };
  }
  if (signal.cancelled) return { ok: false, reason: "deadline" };
  let latest = null;
  const written = await updateJson(path, (current) => {
    latest = buildStatus(current, check, nowMs);
    return signal.cancelled ? null : latest;
  }, io);
  if (!written.ok) {
    if (written.corrupt === true) {
      log("status_corrupt", "status.json is not readable JSON: left untouched, nothing written");
      return { ok: false, reason: "status_corrupt" };
    }
    log("write_failed", `status.json could not be written (${written.error})`);
    return { ok: false, reason: "write_failed", error: written.error };
  }
  return { ok: true, wrote: written.wrote === true, status: latest, hints: latest?.hints ?? {} };
}

async function refreshOnce(p) {
  const io = p.io;
  if (!isObj(io) || typeof io.read !== "function" || typeof io.write !== "function" || !isStr(p.dir)) return { ok: false, reason: "bad_params" };
  if (!Number.isFinite(asMs(p.now))) return { ok: false, reason: "bad_now" };
  const signal = { cancelled: false };
  const asked = typeof p.deadlineMs === "number" && p.deadlineMs > 0 ? p.deadlineMs : MAX_DEADLINE_MS;
  const done = await withDeadline(refreshWork(p, signal), Math.min(asked, MAX_DEADLINE_MS), p.sleep);
  if (done.done) return done.value;
  signal.cancelled = true;
  makeLog(p.logger, `${p.dir}/status.json`)("deadline", "the check ran past its deadline and was given up: no further process starts and nothing is written for it");
  return { ok: false, reason: "deadline" };
}

/** @returns {Promise<{ ok: true, wrote: boolean, status: object, hints: object } | { ok: false, reason: string } | { skipped: "fresh" | "hidden" }>} */
export function refreshStatus(params) {
  const p = isObj(params) ? params : {};
  const path = isStr(p.dir) ? `${p.dir}/status.json` : null;
  const running = path === null ? undefined : flights.get(path);
  if (running !== undefined) return running;
  const promise = refreshOnce(p)
    .catch((e) => ({ ok: false, reason: `internal: ${msgOf(e)}` }))
    .finally(() => {
      if (path !== null && flights.get(path) === promise) flights.delete(path);
    });
  if (path !== null) flights.set(path, promise);
  return promise;
}
