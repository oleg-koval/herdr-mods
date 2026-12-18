// The Requests tab: every Jev call this Mac logged. jevkit writes one line per call to its ledger
// (numbers and names, never the question). The shadow logs stopped on 2026-10-08 and are shown
// as older history; one of them holds Codex prompt text, which stays on this Mac.

export const TAIL_LINES = 500;
export const LEDGER_LOG = ".hermes/logs/jev-ledger.jsonl";
export const OLDER_LOGS = [
  [".claude/delegation-metrics/jev-shadow.jsonl", "claude"],
  [".codex/delegation-metrics/jev-shadow.jsonl", "codex-task"],
  [".codex/delegation-metrics/jev-shadow-prompts.jsonl", "codex-prompt"],
];

const text = (value) => (typeof value === "string" ? value : value == null ? "" : String(value));
const oneLine = (value) => text(value).replace(/\s+/g, " ").trim();
const number = (value) => (Number.isFinite(value) ? value : null);
const seconds = (ts) => (typeof ts === "number" ? ts : Date.parse(text(ts)) / 1000);
const percent = (value) => (Number.isFinite(value) ? ` ${Math.round(value * 100)}%` : "");

function ledgerRow(r) {
  const failed = Boolean(r.status) && r.status !== "ok";
  const fallback = r.fallback_used === true || r.source === "fallback";
  return {
    title: oneLine(r.feature) || "unknown",
    detail: [text(r.policy).split("#")[0], text(r.action)].filter(Boolean).join(" → "),
    result: failed ? text(r.status) : fallback ? "fallback" : text(r.source) || "jev",
    state: failed ? "error" : fallback ? "fallback" : "ok",
    cost: number(r.cost_usd),
  };
}

const OLDER_TITLES = {
  claude: (r) => [r.description, `Claude subagent · ${text(r.subagent_type)}`],
  "codex-task": (r) => [r.task_name, `Codex task · ran ${text(r.actual_model)}`],
  "codex-prompt": (r) => [r.prompt, `Codex prompt · ran ${text(r.actual_model)}`],
};

function olderRow(r, log) {
  const [title, detail] = OLDER_TITLES[log](r);
  return {
    title: oneLine(title) || "—", detail,
    result: r.jev_pick ? `${r.jev_pick}${percent(r.jev_confidence)}` : "no answer",
    state: r.error ? "error" : "ok", cost: null,
  };
}

/** Rows of one JSONL log, newest first, plus how many lines could not be read. */
export function parseLog(blob, log) {
  const rows = [];
  let unreadable = 0;
  for (const line of text(blob).split("\n")) {
    if (!line.trim()) continue;
    try {
      const raw = JSON.parse(line);
      const ts = seconds(raw?.ts);
      if (!raw || typeof raw !== "object" || !Number.isFinite(ts)) throw new Error("no time");
      const shape = log === "ledger" ? ledgerRow(raw) : olderRow(raw, log);
      rows.push({ ...shape, ts, log, model: text(raw.jev_model), latency: number(raw.latency_ms), error: oneLine(raw.error) });
    } catch {
      unreadable += 1;
    }
  }
  return { rows: rows.sort((a, b) => b.ts - a.ts), unreadable };
}

async function tail(exec, path) {
  try {
    const result = await exec("/usr/bin/tail", ["-n", String(TAIL_LINES), path], { timeout: 3_000 });
    return result.code === 0 ? result.stdout : null;
  } catch {
    return null;
  }
}

/** The ledger and the older logs, each newest first; a missing file is reported, not an error. */
export async function loadRequests(exec, home) {
  const read = async (path, log) => {
    const blob = await tail(exec, `${home}/${path}`);
    return blob === null ? { rows: [], unreadable: 0, missing: true } : { ...parseLog(blob, log), missing: false };
  };
  const [current, ...older] = await Promise.all([read(LEDGER_LOG, "ledger"), ...OLDER_LOGS.map(([p, log]) => read(p, log))]);
  return {
    current,
    older: {
      rows: older.flatMap((part) => part.rows).sort((a, b) => b.ts - a.ts),
      unreadable: older.reduce((sum, part) => sum + part.unreadable, 0),
    },
  };
}

const isBoundary = (s, i) => i === 0 || /[-_./\s]/.test(s[i - 1]);

// The scorer fielddesk-spaces/repos.js uses; copied because each mod is installed on its own.
export function fuzzyScore(query, value) {
  const q = query.toLowerCase();
  const s = value.toLowerCase();
  let at = -1;
  let score = 0;
  let run = 0;
  for (const ch of q) {
    const next = s.indexOf(ch, at + 1);
    if (next < 0) return -1;
    const adjacent = next === at + 1;
    run = adjacent ? run + 1 : 0;
    score += 1 + (adjacent ? 2 + run : 0) + (isBoundary(s, next) ? 3 : 0) - (adjacent || at < 0 ? 0 : Math.min(next - at - 1, 3));
    at = next;
  }
  return score + (s.startsWith(q) ? 6 : 0) + (s.includes(q) ? 4 : 0) - s.length / 50;
}

const fields = (row) => [row.title, row.detail, row.result, row.model, row.error, row.log];

/** Rows matching every word of `query` (fuzzy, per field), best first; a blank query keeps them all. */
export function searchRequests(rows, query) {
  const words = text(query).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  const scored = rows.map((row) => {
    const best = words.map((word) => Math.max(...fields(row).map((field) => fuzzyScore(word, field))));
    return { row, score: best.every((score) => score > 0) ? best.reduce((a, b) => a + b, 0) : -1 };
  });
  return scored.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.row.ts - a.row.ts)
    .map(({ row }) => row);
}
