// File IO with injected functions, so the mod's host decides how files are really read and written.
// `io.write(path, text, expected)` must reject when the file no longer holds `expected` (null: it
// must not exist), which is how a write against a stale snapshot is refused.

export async function readJsonFile(path, read) {
  try {
    const text = await read(path);
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

const isPlainObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Like readJsonFile, but a file that exists and cannot be used is told apart from a missing one, so
 * a caller never replaces a file it merely failed to read. `missing` only when `read` resolves null;
 * `corrupt` for text that is not a JSON object, and for a read that rejects.
 * @returns {Promise<{ status: "missing" | "ok" | "corrupt", value: object | null }>}
 */
export async function readJsonStrict(path, read) {
  try {
    const text = await read(path);
    if (text === null) return { status: "missing", value: null };
    const value = JSON.parse(text);
    return isPlainObject(value) ? { status: "ok", value } : { status: "corrupt", value: null };
  } catch {
    return { status: "corrupt", value: null };
  }
}

const messageOf = (e) => (e instanceof Error ? e.message : String(e));

// Read, build the next text from what was read, write it against that snapshot. On a rejection
// read again and retry exactly once; a second failure is returned, not thrown. `next` returns
// the text to write, or null to leave the file alone. A `next` that throws a `fatal` error
// ends the loop at once (no retry).
async function writeFrom(path, next, io) {
  let error;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const expected = await io.read(path);
      const text = next(expected);
      if (text === null) return { ok: true, wrote: false };
      await io.write(path, text, expected);
      return { ok: true, wrote: true };
    } catch (e) {
      error = e;
      if (e?.fatal === true) break;
    }
  }
  return { ok: false, wrote: false, error: messageOf(error), ...(error?.corrupt === true ? { corrupt: true } : {}) };
}

export function writeJsonAtomic(path, value, io) {
  // JSON.stringify yields undefined for undefined, functions and symbols: refuse before touching the file.
  const text = JSON.stringify(value, null, 2);
  if (typeof text !== "string") return Promise.resolve({ ok: false, error: "value cannot be encoded as JSON" });
  return writeFrom(path, () => `${text}\n`, io).then(({ ok, error }) => (ok ? { ok } : { ok, error }));
}

const failure = (message, extra) => Object.assign(new Error(message), { fatal: true }, extra);

/**
 * Read-modify-write of a JSON object file. `update(current)` gets the freshest parsed object (null
 * when the file does not exist) and returns the object to write, or null to write nothing; it runs
 * again on the retry, against the new file. A file that exists but is not a JSON object is never
 * replaced: the result is `{ ok: false, corrupt: true }`.
 */
export function updateJson(path, update, io) {
  return writeFrom(path, (text) => {
    let current = null;
    if (text !== null) {
      try {
        current = JSON.parse(text);
      } catch {
        throw failure("file is not readable JSON", { corrupt: true });
      }
      if (!isPlainObject(current)) throw failure("file is not a JSON object", { corrupt: true });
    }
    const next = update(current);
    if (next === null) return null;
    const out = JSON.stringify(next, null, 2);
    if (typeof out !== "string") throw failure("value cannot be encoded as JSON");
    return `${out}\n`;
  }, io).then((r) => ({ ok: r.ok, ...(r.ok ? { wrote: r.wrote } : { error: r.error, ...(r.corrupt ? { corrupt: true } : {}) }) }));
}


const withNewline = (current) => (current && !current.endsWith("\n") ? `${current}\n` : current ?? "");

// The XP log is append-only JSONL: `line` has no trailing newline.
export const appendLine = (path, line, io) =>
  writeFrom(path, (current) => `${withNewline(current)}${line}\n`, io).then(({ ok, error }) => (ok ? { ok } : { ok, error }));

/**
 * Append what `makeLine(currentText)` returns (a line, or lines joined by "\n"), or nothing when it
 * returns null. `makeLine` sees the text just read, and again the fresh text on the single retry,
 * so a decision such as "already paid" is made on the file as it is at write time. A text that
 * is missing is "".
 * @returns {Promise<{ ok: boolean, appended: boolean, error?: string }>}
 */
export async function appendIfNew(path, makeLine, io) {
  const r = await writeFrom(path, (current) => {
    const line = makeLine(current ?? "");
    return line === null ? null : `${withNewline(current)}${line}\n`;
  }, io);
  return r.ok ? { ok: true, appended: r.wrote } : { ok: false, appended: false, error: r.error };
}
