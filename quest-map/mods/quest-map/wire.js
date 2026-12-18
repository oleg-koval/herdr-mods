// The glue between the mod and checker.js that is not drawing: the throwaway folder the claude runs
// start in, the Linear-only mcp config, and one call that runs a check inside them. `exec` and the
// file IO are parameters, so tests drive it with fakes; main.js passes the host's. macOS commands
// (BSD `stat`, `mktemp -t`), by absolute path so a PATH entry cannot stand in for them.
import { refreshStatus as realRefresh } from "./checker.js";
import { shouldRefresh } from "./status.js";

export const LINEAR_MCP_TEXT = `${JSON.stringify({ mcpServers: { linear: { type: "http", url: "https://mcp.linear.app/mcp" } } }, null, 2)}\n`;
export const linearConfigPath = (dir) => `${dir}/linear-mcp.json`;

const SCRATCH_PREFIX = "quest-map-check";
const SHORT_MS = 15_000;
const isStr = (v) => typeof v === "string";
const absolute = (p) => isStr(p) && p.startsWith("/") && !p.includes("\0") && !p.split("/").some((s) => s === ".." || s === ".");
const msgOf = (e) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** `stat -f '%HT %u %Lp'` output: "Directory 501 700" (a symlink reads "Symbolic Link"). */
export function parseStat(text) {
  const m = /^(.+) (\d+) (\d{3,4})$/.exec(isStr(text) ? text.trim() : "");
  return m === null ? null : { type: m[1], uid: m[2], mode: m[3] };
}

export function makeDirIo(exec) {
  const run = async (cmd, args) => {
    const r = await exec(cmd, args, { timeout: SHORT_MS });
    if (r?.code !== 0 || !isStr(r.stdout)) throw new Error(`${cmd} failed`);
    return r.stdout;
  };
  const statOf = async (path) => {
    try {
      return parseStat(await run("/usr/bin/stat", ["-f", "%HT %u %Lp", path]));
    } catch {
      return null;
    }
  };

  async function verifyEmptyDir(path) {
    try {
      if (!absolute(path)) return false;
      const st = await statOf(path);
      const me = (await run("/usr/bin/id", ["-u"])).trim();
      if (st === null || st.type !== "Directory" || st.uid !== me || st.mode !== "700") return false;
      return (await run("/bin/ls", ["-A", "--", path])).trim() === "";
    } catch {
      return false;
    }
  }

  async function makeScratch() {
    const path = (await run("/usr/bin/mktemp", ["-d", "-t", SCRATCH_PREFIX])).trim();
    if (!absolute(path)) throw new Error("mktemp did not give an absolute path");
    return path;
  }

  async function ensureEmptyDir(path) {
    if (!absolute(path)) throw new Error("the folder path is not absolute");
    const given = await statOf(path);
    if (given === null) await run("/bin/mkdir", ["-m", "700", "--", path]);
    else if (given.type !== "Directory") throw new Error("the folder path is a link or a file, not a folder");
    const real = (await run("/bin/sh", ["-c", 'cd -P -- "$1" && pwd -P', "sh", path])).trim();
    if (!(await verifyEmptyDir(real))) throw new Error("the folder is not an empty folder of mine with mode 700");
    return real;
  }

  // rmdir only works on an empty folder, so nothing that was written there can be deleted by this.
  async function removeScratch(path) {
    if (!absolute(path) || !path.split("/").pop().startsWith(SCRATCH_PREFIX)) return;
    try {
      await run("/bin/rmdir", ["--", path]);
    } catch {
      // left in place: it was not empty, which is worth a person's look, not a retry
    }
  }
  return { makeScratch, ensureEmptyDir, verifyEmptyDir, removeScratch };
}

// The mcp config is rewritten from the constant whenever it differs, so a changed file is never run.
async function ensureLinearConfig(path, readFile, writeFile) {
  const current = await readFile(path);
  if (current !== LINEAR_MCP_TEXT) await writeFile(path, LINEAR_MCP_TEXT, current);
}

/**
 * One status check: throttle first (so nothing is created for a skipped check), then the config, a
 * fresh scratch folder, `refreshStatus`, and the folder removed. Never throws.
 * @returns {Promise<object>} what refreshStatus returns, or { ok: false, reason }
 */
export async function wiredCheck(p) {
  const nowMs = p.now instanceof Date ? p.now.getTime() : Number.NaN;
  const last = isStr(p.lastCheckedAt) ? Date.parse(p.lastCheckedAt) : Number.NaN;
  if (p.force !== true) {
    if (p.hidden === true) return { skipped: "hidden" };
    if (!shouldRefresh(nowMs, last, false)) return { skipped: "fresh" };
  }
  const dirs = makeDirIo(p.exec);
  let scratch = null;
  try {
    const mcpConfigPath = linearConfigPath(p.dir);
    try {
      await ensureLinearConfig(mcpConfigPath, p.readFile, p.writeFile);
    } catch (e) {
      p.logger?.({ event: "quest_map_status_config_failed", message: msgOf(e) });
      return { ok: false, reason: "config_failed" };
    }
    try {
      scratch = await dirs.makeScratch();
    } catch (e) {
      p.logger?.({ event: "quest_map_status_scratch_failed", message: msgOf(e) });
      return { ok: false, reason: "scratch_failed" };
    }
    const io = { exec: p.exec, read: p.readFile, write: p.writeFile, ensureEmptyDir: dirs.ensureEmptyDir, verifyEmptyDir: dirs.verifyEmptyDir };
    const run = p.refreshStatus ?? realRefresh;
    return await run({
      dir: p.dir, refs: p.refs, me: p.me, io, now: p.now, logger: p.logger, cwd: scratch, home: p.home,
      mcpConfigPath, force: p.force === true, hidden: p.hidden === true, sleep: p.sleep, deadlineMs: p.deadlineMs,
    });
  } catch (e) {
    return { ok: false, reason: `internal: ${msgOf(e)}` };
  } finally {
    if (scratch !== null) await dirs.removeScratch(scratch);
  }
}
