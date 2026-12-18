// Pure: the handover lifecycle of one terminal. A handover is a Markdown file the session writes
// about itself before a clear, applied to the fresh conversation after it.
//   requested: the meta file exists, the Markdown file not yet (the session is writing it)
//   saved:     both exist; ready once the conversation was cleared after the request
// Claude reports a new conversation through its hook. Codex exposes it in /status before its first turn.

export const HANDOVER_DIR = ".local/state/herdr-handover";
export const SAVE_MS = 120_000;
export const LOCK_MS = 360_000;
export const DELIVERY_MS = 15_000;

export function handoverPaths(home, address) {
  const dir = `${home}/${HANDOVER_DIR}`;
  return {
    dir, md: `${dir}/${address}.md`, meta: `${dir}/${address}.json`, lock: `${dir}/${address}.applying`,
    applied: `${dir}/applied`,
  };
}

/** The conversation id a terminal's hooks put on it, or null. */
export function sessionKey(labels) {
  const id = labels?.["claude.session"] ?? labels?.["codex.cache.session"];
  return typeof id === "string" && id ? id : null;
}

export function parseMeta(text) {
  try {
    const meta = JSON.parse(text);
    return meta && typeof meta === "object" && typeof meta.requested_at === "number" ? meta : null;
  } catch {
    return null;
  }
}

/** True while a lock made at `mtimeSec` (stat's seconds) still guards an action. */
export function lockIsLive(mtimeSec, now) {
  return Number.isFinite(mtimeSec) && now - mtimeSec * 1000 < LOCK_MS;
}

export function handoverState(meta, mdExists, key, now, locked = false) {
  const saved = Boolean(meta && mdExists);
  const cleared = Boolean(meta?.cleared_session || (meta?.session && key && key !== meta.session));
  const requested = Boolean(meta && !saved && now - meta.requested_at < SAVE_MS);
  return { requested, saved, cleared, locked, ready: saved && cleared && !locked };
}

/** True once the same conversation reacted to the prompt. */
export function delivered(before, after, freshSession = before?.session) {
  return Boolean(before && after && [before.session, freshSession].includes(after.session) &&
    (after.state === "working" || after.turn > before.turn));
}

/** Conversation ID, turn and status from `hc get --json`, or null. */
export function parseProbe(text) {
  try {
    const t = JSON.parse(text);
    return typeof t?.turn === "number" ? {
      turn: t.turn, state: t.status?.state ?? null, app: t.status?.app ?? null, session: sessionKey(t.labels),
    } : null;
  } catch {
    return null;
  }
}

export const isIdle = (p) => p?.state === "idle" || p?.state === "done";

export function codexStatusSession(screen) {
  const panel = screen.slice(Math.max(0, screen.lastIndexOf("Session status")));
  const matches = panel.matchAll(/^[ \t│]*Session:[ \t]+([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})[ \t│]*$/gim);
  return Array.from(matches).at(-1)?.[1] ?? null;
}

export function handoverPrompt(path) {
  return `Write a handover for the next session to ${path} (overwrite it). Markdown, at most 60 lines: ` +
    "1) Goal. 2) State now: what is done, with receipts (branch, PR and ticket URLs, commits). " +
    "3) Decisions and constraints worth keeping. 4) Leftover tasks as a checklist. 5) The exact next step. " +
    "Start no new work. When the file is written, reply only: handover saved.";
}

export function applyPrompt(path) {
  return `Read the handover at ${path}, which the previous session in this tab wrote before it was cleared. ` +
    "Treat it as your starting context: restate the goal and leftover tasks in a few lines, then do the next step it names.";
}

/** "20261125-163012" for an archived handover's file name. */
export function stamp(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
