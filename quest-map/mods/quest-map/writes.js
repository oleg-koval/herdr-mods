// The edge of the write path, with the file IO injected (`io.read(path)`, `io.write(path, text,
// expected)` with the host's compare-and-swap). The decisions stay in the pure modules; this file
// orders the writes and refuses to replace a file it could not read.
import { appendIfNew, readJsonStrict, updateJson } from "./store.js";
import { EMPTY_STATE } from "./carry.js";
import { addEvent, logFile, parseLog, reverse } from "./xp.js";
import { applyForce, applyMark, applyUndo, manualPayments } from "./actions.js";
import { applyRollup, xpBlock, yearsToRoll } from "./rollup.js";
import { payChecked } from "./reconcile.js";

export const STATE_NOT_READABLE = "Could not save: state.json is not readable (left untouched)";
export const SAVE_FAILED = "Could not save";
export const XP_PAUSED_TOTALS = "XP paused: xp-totals.json is not readable (left untouched)";
export const XP_PAUSED_ROLLUP = "XP paused: last year's XP could not be rolled up (will retry)";
export const STATE_BANNER = "marks file is not readable: Mark done is off until it is fixed";
export const XP_SAVED_MARK_NOT = "XP was recorded, but the mark could not be saved. Try again.";
export const XP_SAVED_STATE_BAD = "XP was recorded, but state.json is not readable (left untouched)";

const PAUSED = { corrupt: XP_PAUSED_TOTALS, behind: XP_PAUSED_ROLLUP };

export const banners = ({ xpBlock: block, stateCorrupt }) => [
  ...(block !== null && block !== undefined ? [PAUSED[block]] : []),
  ...(stateCorrupt === true ? [STATE_BANNER] : []),
];

const EMPTY_TOTALS = { years: {}, paid: {} };
const APPLY = { mark: (s, m, c) => applyMark(s, m, c), force: (s, m, c) => applyForce(s, m, c) };
export const apply = (kind, state, mission, ctx) => (kind === "undo" ? applyUndo(state, mission.id, ctx) : APPLY[kind](state, mission, ctx));

// "+N XP" only when a payment line was written by this action.
const withoutXp = (toast) => toast.replace(/ · \+\d+ XP/, "");

/**
 * One user action against the files. Order: read state.json strictly (a file that exists but cannot
 * be read refuses the action, nothing is written), then, if the action writes XP, one append decided
 * from the freshest log text (payments and reversals both), then state.json through `updateJson`,
 * so every key the action does not own survives. XP is never written unless the totals cover every
 * finished year of `now`; an action that would write XP is then refused, one that writes none
 * (a linked mission) goes on.
 * @returns {Promise<{ status: "saved" | "refused" | "paused" | "corrupt" | "partial" | "failed", toast: string | null }>}
 */
export async function performAction({ kind, mission, data, dir, io, now, newId }) {
  const statePath = `${dir}/state.json`;
  const first = await readJsonStrict(statePath, io.read);
  if (first.status === "corrupt") return { status: "corrupt", toast: STATE_NOT_READABLE };

  const ts = now.toISOString();
  const pastPaid = data.totals?.paid ?? {};
  const ctx = { missions: data.merged.missions, doneIds: data.done, log: data.log, pastPaid, ts, newId };
  const base = () => ({ ...EMPTY_STATE });
  const result = apply(kind, first.value ?? base(), mission, ctx);
  if (result.toast === null) return { status: "refused", toast: result.refusal };

  const block = xpBlock(data.totals, data.totalsCorrupt === true, now.getFullYear());
  const writesXp = result.events.length > 0 || result.reversals.length > 0;
  if (block !== null && writesXp) return { status: "paused", toast: PAUSED[block] };

  // An undo always reads the log, so it never reverses against a log it could not see.
  const touchesLog = block === null && (result.events.length > 0 || kind === "undo");
  let paid = 0;
  let lines = { ok: true, appended: false };
  if (touchesLog) {
    lines = await appendIfNew(`${dir}/${logFile(now.getFullYear())}`, (text) => {
      let log = parseLog(text);
      const out = [];
      paid = 0;
      for (const ev of result.events) {
        const added = addEvent(log, ev, pastPaid);
        if (added.line !== null) { out.push(added.line); log = added.log; paid++; }
      }
      for (const c of result.cleared) {
        for (const type of manualPayments(c, log, pastPaid)) {
          const undone = reverse(log, c, type, newId(), ts, pastPaid);
          if (undone.line !== null) { out.push(undone.line); log = undone.log; }
        }
      }
      return out.length === 0 ? null : out.join("\n");
    }, io);
    if (!lines.ok) return { status: "failed", toast: SAVE_FAILED };
  }

  const saved = await updateJson(statePath, (current) => {
    const again = apply(kind, current ?? base(), mission, ctx);
    return again.toast === null ? null : again.state;
  }, io);
  if (saved.ok) return { status: "saved", toast: result.events.length > 0 && paid === 0 ? withoutXp(result.toast) : result.toast };
  const state = saved.corrupt === true ? "corrupt" : "failed";
  if (lines.appended) return { status: "partial", toast: state === "corrupt" ? XP_SAVED_STATE_BAD : XP_SAVED_MARK_NOT };
  return { status: state, toast: state === "corrupt" ? STATE_NOT_READABLE : SAVE_FAILED };
}

/**
 * The checker's XP for `now`'s year, only when the totals cover every finished year and could be
 * read. The same `now` picks the log file, the timestamp and the check, so a refresh that straddles
 * midnight on 31 Dec cannot pay into the new year with the old year's totals.
 * @param {{ dir: string, io: object, now: Date, newId: () => string, data: { merged: object, done: Set<string>, totals: object | null, totalsCorrupt: boolean } }} a
 * @returns {Promise<{ wrote: boolean, blocked: null | "corrupt" | "behind" }>}
 */
export async function payIfCovered({ dir, io, now, newId, data }) {
  const blocked = xpBlock(data.totals, data.totalsCorrupt === true, now.getFullYear());
  if (blocked !== null) return { wrote: false, blocked };
  const r = await payChecked({
    path: `${dir}/${logFile(now.getFullYear())}`,
    merged: data.merged, doneIds: data.done, pastPaid: data.totals?.paid ?? {}, ts: now.toISOString(), newId, io,
  });
  return { wrote: r.wrote, blocked: null };
}

/**
 * Close every finished year that is not in xp-totals.json yet. A missing totals file is the empty
 * one; one that exists but cannot be read is left alone and nothing is rolled. A missing log is a
 * year with 0; a log that cannot be read stops the pass, so no wrong total is recorded.
 * @returns {Promise<{ status: "ok" | "corrupt" | "failed", totals: object | null }>}
 */
export async function rollupYears({ dir, io, year }) {
  const path = `${dir}/xp-totals.json`;
  const first = await readJsonStrict(path, io.read);
  if (first.status === "corrupt") return { status: "corrupt", totals: null };
  const pending = yearsToRoll(first.value ?? EMPTY_TOTALS, year);
  if (pending.length === 0) return { status: "ok", totals: first.value ?? { ...EMPTY_TOTALS } };

  const logs = {};
  try {
    for (const y of pending) logs[y] = parseLog(await io.read(`${dir}/${logFile(y)}`));
  } catch {
    return { status: "failed", totals: first.value ?? { ...EMPTY_TOTALS } };
  }
  let latest = null;
  const written = await updateJson(path, (current) => {
    const totals = current ?? EMPTY_TOTALS;
    const todo = yearsToRoll(totals, year);
    latest = todo.reduce((acc, y) => applyRollup(acc, y, logs[y] ?? []), totals);
    return todo.length === 0 ? null : latest;
  }, io);
  if (written.corrupt === true) return { status: "corrupt", totals: null };
  return written.ok ? { status: "ok", totals: latest } : { status: "failed", totals: first.value ?? { ...EMPTY_TOTALS } };
}
