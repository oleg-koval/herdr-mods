// The edge for handovers: files under ~/.local/state/herdr-handover and the prompts sent with hc.
// Lifecycle and wording live in handover.js.

import { exec, home, readTextFile, writeTextFile, terminals } from "herdr";
import {
  handoverPaths, sessionKey, parseMeta, handoverState, handoverPrompt, applyPrompt, stamp, delivered, parseProbe,
  lockIsLive, isIdle, codexStatusSession, DELIVERY_MS, SAVE_MS,
} from "./handover.js";

const labelsOf = (address) => terminals().find((t) => t.address === address)?.labels ?? {};

// hc wraps text sent from inside a Herdr terminal in <hc from=...> tags, and a wrapped "/clear" is
// read as a message, not a command. Herdr started from such a terminal would inherit its id.
export async function send(address, text) {
  const result = await exec("env", ["-u", "HC_TERMINAL_ID", "hc", "send", address, text], { timeout: 30_000 });
  if (result?.code !== 0) throw new Error((result?.stderr || "hc send failed").trim());
}

async function writeMeta(path, meta) {
  const current = await readTextFile(path);
  await writeTextFile(path, JSON.stringify(meta) + "\n", current);
}

/** { address: handoverState } for the given terminals that have a handover in progress. */
export async function scanHandovers(addresses) {
  const { dir } = handoverPaths(home(), "");
  const listing = await exec("ls", ["-1", dir], { timeout: 5_000 }).catch(() => null);
  const names = new Set(listing?.code === 0 ? listing.stdout.split("\n") : []);
  const states = {};
  for (const address of addresses) {
    if (!names.has(`${address}.json`) && !names.has(`${address}.applying`)) continue;
    const paths = handoverPaths(home(), address);
    const meta = parseMeta(await readTextFile(paths.meta).catch(() => null));
    const locked = names.has(`${address}.applying`) && await liveLock(paths.lock);
    states[address] = handoverState(meta, names.has(`${address}.md`), sessionKey(labelsOf(address)), Date.now(), locked);
  }
  return states;
}

async function savedMeta(paths) {
  const meta = parseMeta(await readTextFile(paths.meta));
  if (!meta || !(await readTextFile(paths.md))?.trim()) throw new Error("Save a handover first.");
  return meta;
}

async function save(paths, address) {
  const before = await idleProbe(address);
  const removed = await exec("rm", ["-f", paths.md]);
  if (removed.code !== 0) throw new Error(removed.stderr.trim() || "Could not replace the old handover.");
  await writeMeta(paths.meta, { requested_at: Date.now(), session: before.session });
  await send(address, handoverPrompt(paths.md));
  const saved = await waitFor(SAVE_MS, async (left) => {
    if (!(await readTextFile(paths.md))?.trim()) return null;
    const current = await probe(address, left);
    return isIdle(current) ? current : null;
  });
  if (!saved) throw new Error("The session did not finish writing a handover. Check the tab and try saving again.");
  await writeMeta(paths.meta, { requested_at: Date.now(), session: saved.session });
  return paths.md;
}

async function clear(paths, address, command) {
  const meta = await savedMeta(paths);
  const before = await idleProbe(address);
  const codex = before.app === "codex";
  const session = codex ? await codexSession(address) : before.session;
  if (!session) throw new Error("The current conversation ID is unavailable. Check this tab before clearing.");
  if (meta.session && session !== meta.session) {
    await writeMeta(paths.meta, { ...meta, cleared_session: session });
    return session;
  }
  await writeMeta(paths.meta, { ...meta, session });
  await send(address, command);
  const fresh = codex ? await codexSession(address) : await waitFor(DELIVERY_MS, async (left) => {
    const current = await probe(address, left);
    return isIdle(current) && current.session !== session ? current.session : null;
  });
  if (!fresh || fresh === session) throw new Error(`${command} did not confirm a fresh conversation. The saved handover is available.`);
  await writeMeta(paths.meta, { ...meta, session, cleared_session: fresh });
  return fresh;
}

async function liveLock(path) {
  const result = await exec("stat", ["-f", "%m", path], { timeout: 5_000 }).catch(() => null);
  return result?.code === 0 && lockIsLive(Number(result.stdout.trim()), Date.now());
}

// mkdir keeps save, clear and apply from overlapping even across dialog copies.
async function takeLock(path) {
  if ((await exec("mkdir", [path])).code === 0) return true;
  if (await liveLock(path)) return false;
  await exec("rmdir", [path]);
  return (await exec("mkdir", [path])).code === 0;
}

async function withLock(address, task) {
  const paths = handoverPaths(home(), address);
  const created = await exec("mkdir", ["-p", paths.dir]);
  if (created.code !== 0) throw new Error(created.stderr.trim() || "Could not create the handover directory.");
  if (!(await takeLock(paths.lock))) throw new Error("A handover action is already running for this tab.");
  try {
    return await task(paths);
  } finally {
    await exec("rmdir", [paths.lock]);
  }
}

async function probe(address, timeout = 5_000) {
  const result = await exec("hc", ["get", address, "--json"], { timeout: Math.min(timeout, 5_000) }).catch(() => null);
  return result?.code === 0 ? parseProbe(result.stdout) : null;
}

async function idleProbe(address) {
  const current = await probe(address);
  if (!isIdle(current)) throw new Error("Wait for this tab to be idle.");
  return current;
}

// Codex defers SessionStart until its first model turn. Its status panel already has the ID.
async function codexSession(address) {
  const screen = async () => (await exec("hc", ["read", address], { timeout: 3_000 })).stdout;
  const before = await screen();
  await send(address, "/status");
  const status = await waitFor(3_000, async () => {
    const text = await screen();
    return text !== before && (/\bSession status\b/.test(text) || codexStatusSession(text)) ? text : null;
  });
  if (!status) return null;
  if (!/\besc close\b/.test(status)) return codexStatusSession(status);
  try {
    const session = codexStatusSession(status);
    if (session) return session;
    await exec("hc", ["keys", address, "right", "right"], { timeout: 3_000 });
    return await waitFor(3_000, async () => codexStatusSession(await screen()));
  } finally {
    await exec("hc", ["keys", address, "esc"], { timeout: 3_000 });
  }
}

async function waitFor(ms, check) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const result = await check(deadline - Date.now());
    if (result) return result;
    await exec("sleep", ["1"]);
  }
  return null;
}

// The archived copy is never deleted: a prompt that lands after the deadline still needs its file.
async function deliver(paths, address, before, fresh) {
  const archived = `${paths.applied}/${address}-${stamp(Date.now())}.md`;
  await exec("mkdir", ["-p", paths.applied]);
  const copied = await exec("cp", [paths.md, archived]);
  if (copied.code !== 0) throw new Error(copied.stderr.trim() || "the handover file is gone");
  await send(address, applyPrompt(archived));
  if (!(await waitFor(DELIVERY_MS, async (left) => delivered(before, await probe(address, left), fresh)))) {
    throw new Error("The session did not react within 15 s. The handover is kept; check the tab before pressing play again.");
  }
  const removed = await exec("rm", ["-f", paths.md, paths.meta]);
  if (removed.code !== 0) throw new Error(`Applied, but the handover could not be removed: ${removed.stderr.trim()}`);
  return archived;
}

async function apply(paths, address, expected) {
  const meta = await savedMeta(paths);
  const before = await idleProbe(address);
  const fresh = before.app === "codex" ? await codexSession(address) : before.session;
  if (!meta.session || !fresh || fresh === meta.session) {
    throw new Error("Clear the conversation before applying the handover.");
  }
  if (expected && fresh !== expected) {
    throw new Error("The conversation changed during restart. Press Play to use the saved handover.");
  }
  return deliver(paths, address, before, fresh);
}

export const requestHandover = (address) => withLock(address, (paths) => save(paths, address));
export const clearHandover = (address, command) => withLock(address, (paths) => clear(paths, address, command));
export const applyHandover = (address) => withLock(address, (paths) => apply(paths, address));

export function restartWithHandover(address, command) {
  return withLock(address, async (paths) => {
    await save(paths, address);
    const fresh = await clear(paths, address, command);
    return apply(paths, address, fresh);
  });
}
