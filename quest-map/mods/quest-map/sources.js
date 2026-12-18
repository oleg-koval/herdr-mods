// Pure: what the sources panel, the header button and the per-link "as of" text say. No kit and no
// host calls; main.js turns these answers into elements.

/** The status source that reports on each link kind; notion, task and herdr have none. */
export const KIND_SOURCE = { linear: "linear", pr: "github", slack: "slack", email: "email" };
const SOURCES = [
  { key: "linear", name: "Linear" },
  { key: "github", name: "GitHub" },
  { key: "slack", name: "Slack" },
  { key: "email", name: "Gmail" },
];
const MAX_HINT = 240;
const FIXTURE_KEYS = ["ok", "fail", "off"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o, k) => (isObj(o) && Object.hasOwn(o, k) ? o[k] : undefined);
const pad = (n) => String(n).padStart(2, "0");

/** "11:22" for a time today, "Tue 1 Dec 09:05" for another day, "earlier" when it cannot be read. */
export function clockText(iso, now) {
  const t = typeof iso === "string" ? new Date(iso) : null;
  if (t === null || Number.isNaN(t.getTime())) return "earlier";
  const clock = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  if (!Number.isFinite(now)) return clock;
  const ref = new Date(now);
  const sameDay = ref.getFullYear() === t.getFullYear() && ref.getMonth() === t.getMonth() && ref.getDate() === t.getDate();
  return sameDay ? clock : `${DAYS[t.getDay()]} ${t.getDate()} ${MONTHS[t.getMonth()]} ${clock}`;
}

/** Links per status source (pull requests count for github). */
export function linkCounts(missions) {
  const counts = { linear: 0, github: 0, slack: 0, email: 0 };
  for (const m of Array.isArray(missions) ? missions : []) {
    for (const l of Array.isArray(m?.links) ? m.links : []) {
      const key = typeof l?.t === "string" && Object.hasOwn(KIND_SOURCE, l.t) ? KIND_SOURCE[l.t] : null;
      if (key !== null) counts[key] += 1;
    }
  }
  return counts;
}

const connectText = (name) => `Connect ${name} in Claude (open its connector settings), then press Retry.`;
const clip = (s) => (s.length > MAX_HINT ? `${s.slice(0, MAX_HINT - 1)}…` : s);

// One row per source: state is ok | fail | connect | none | unchecked; `attention` marks the rows the
// header counts. A source off with no links is not a problem, only "no links to check".
function rowOf({ key, name }, input) {
  const raw = own(input.sources, key);
  const linked = (own(input.counts, key) ?? 0) > 0;
  const stored = own(input.hints, key);
  const row = (state, label, hint = "", retry = false) => ({ key, name, state, label, hint, retry, attention: state === "fail" || state === "connect" });
  if (input.checkedAt === null) return row("unchecked", "not checked yet", "Press Refresh to check.");
  if (raw === "ok") return row("ok", "ok");
  if (raw === "off") {
    if (!linked) return row("none", "no links to check");
    if (key === "github") return row("unchecked", "not checked yet", "Press Retry to check.", true);
    return row("connect", "not connected", clip(typeof stored === "string" && stored !== "" ? stored : connectText(name)), true);
  }
  return row("fail", "didn't answer", "It did not answer. The last known states are shown with the time they were known.", true);
}

/** @returns {{ key: string, name: string, state: string, label: string, hint: string, retry: boolean, attention: boolean }[]} */
export function sourceRows(input) {
  const i = isObj(input) ? input : {};
  const checkedAt = typeof i.checkedAt === "string" ? i.checkedAt : null;
  return SOURCES.map((s) => rowOf(s, { ...i, checkedAt }));
}

export const attentionCount = (rows) => (Array.isArray(rows) ? rows.filter((r) => r?.attention === true).length : 0);

/** The header button: "Sources · Checked 11:22 · stale · 2 need attention". It opens the sources panel, so it says so. */
export function statusButtonLabel(input) {
  const i = isObj(input) ? input : {};
  if (typeof i.checkedAt !== "string" || Number.isNaN(new Date(i.checkedAt).getTime())) return "Sources · Never checked";
  const n = attentionCount(i.rows);
  const parts = ["Sources", `Checked ${clockText(i.checkedAt)}`];
  if (i.stale === true) parts.push("stale");
  if (n > 0) parts.push(`${n} ${n === 1 ? "needs" : "need"} attention`);
  return parts.join(" · ");
}

/**
 * What a link row says under its label. `link` is a card link ({ state, source, sourceState, down,
 * asOf? }); `ctx` is { checkedAt, stale, now }. A time is only claimed for a state when the link
 * carries its own as-of time. With one the source name is left out: the row already shows it.
 */
export function asOfText(link, ctx) {
  if (!isObj(link)) return "unknown";
  if (link.sourceState === null) return "";
  const c = isObj(ctx) ? ctx : {};
  const state = typeof link.state === "string" && link.state !== "" ? link.state : "unknown";
  const known = state !== "unknown";
  const name = typeof link.source === "string" ? link.source : "";
  const own = typeof link.asOf === "string" ? link.asOf : null;
  const at = (iso) => `as of ${clockText(iso, c.now)}`;
  if (!link.down) return c.stale === true ? `${state} · ${at(own ?? c.checkedAt)}` : state;
  if (link.sourceState === "fail") {
    return known && own !== null ? `${state} · ${at(own)} · didn't answer` : `${at(c.checkedAt)} · ${name} didn't answer`;
  }
  return known && own !== null ? `${state} · ${at(own)} · not connected` : `unknown · ${name} not connected`;
}

/** Which fixture status file the sample data reads: the preview steering, then the setting, else ok. */
export function fixtureStatusKey(steered, setting) {
  for (const v of [steered, setting]) if (FIXTURE_KEYS.includes(v)) return v;
  return "ok";
}

const minutesAgo = (nowMs, min) => new Date(nowMs - min * 60_000).toISOString();

/** Fixture files hold ages ("checkedAgoMin", "lastGoodAgoMin") so the sample never goes stale; make them times. */
export function freshenFixture(raw, nowMs) {
  if (!isObj(raw)) return null;
  const { checkedAgoMin, links, ...rest } = raw;
  const fresh = Object.fromEntries(
    Object.entries(isObj(links) ? links : {}).map(([ref, v]) => {
      if (!isObj(v) || !Number.isFinite(v.lastGoodAgoMin)) return [ref, v];
      const { lastGoodAgoMin, ...kept } = v;
      return [ref, { ...kept, lastGood: minutesAgo(nowMs, lastGoodAgoMin) }];
    }),
  );
  return { ...rest, ...(Number.isFinite(checkedAgoMin) ? { checkedAt: minutesAgo(nowMs, checkedAgoMin) } : {}), links: fresh };
}

const REF_FIELDS = ["href", "key", "thread", "page"];

/** The link references the checker is asked about: the kind and its id fields, nothing else. */
export function refsOf(missions) {
  const out = [];
  for (const m of Array.isArray(missions) ? missions : []) {
    for (const l of Array.isArray(m?.links) ? m.links : []) {
      if (!isObj(l) || typeof l.t !== "string") continue;
      out.push({ t: l.t, ...Object.fromEntries(REF_FIELDS.filter((f) => typeof l[f] === "string").map((f) => [f, l[f]])) });
    }
  }
  return out;
}

const FAILURE_TEXT = {
  deadline: "The check took too long and was stopped.",
  status_corrupt: "The status file is not readable, so nothing was checked (the file was left untouched).",
  write_failed: "The check finished but its result could not be saved.",
};

/** The toast for a finished check; null when there is nothing to say (only a button press gets one). */
export function checkOutcomeText(result, ctx) {
  if (!isObj(result) || ctx?.manual !== true) return null;
  if (result.skipped === "fresh") return `Already checked at ${clockText(ctx.lastCheckedAt, ctx.now)}. Checks run at most every 10 minutes.`;
  if (result.skipped !== undefined) return null;
  if (result.ok === true) return "Checked just now.";
  return Object.hasOwn(FAILURE_TEXT, result.reason) ? FAILURE_TEXT[result.reason] : "The check could not run. See the log for why.";
}
