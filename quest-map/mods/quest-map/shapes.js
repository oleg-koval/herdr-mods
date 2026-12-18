// Pure: shape checks for feed.json. Unknown keys are allowed (the feed may grow); only the fields
// this mod reads are checked. Returns the first problem as a short string.

/** @typedef {{ t: "linear"|"pr"|"slack"|"email"|"notion"|"task"|"herdr", label: string, href?: string, key?: string, thread?: string, page?: string, state?: string | null }} Link */
/** @typedef {{ name: string, today?: boolean, rank?: number, links?: Link[], parent?: { id: string, title: string }, project?: { id: string, name: string }, blockedBy?: string[], assignee?: string, reviewers?: string[], estimate?: number, urgent?: boolean, replyOwed?: boolean, side?: boolean | null, party?: { who: string, part: string, done?: boolean, you?: boolean }[] }} FeedMission */
/** @typedef {{ date: string, me: { github?: string, linear?: string, slack?: string, email?: string }, missions: FeedMission[] }} Feed */

export const LINK_KINDS = ["linear", "pr", "slack", "email", "notion", "task", "herdr"];

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const isBool = (v) => typeof v === "boolean";
const isDate = (s) => {
  if (!isStr(s) || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

// Each check returns an error string or null. An explicit null counts as absent.
const isAbsent = (v) => v === undefined || v === null;
const optional = (obj, key, ok, what) =>
  isAbsent(obj[key]) || ok(obj[key]) ? null : `${key} must be ${what}`;
const strArray = (v) => Array.isArray(v) && v.every(isStr);

function linkError(link) {
  if (!isObj(link)) return "link must be an object";
  if (!LINK_KINDS.includes(link.t)) return "link needs a known t";
  if (!isStr(link.label)) return "link needs a label";
  for (const k of ["href", "key", "thread", "page", "state"]) {
    const e = optional(link, k, isStr, "a string");
    if (e) return `link ${e}`;
  }
  return null;
}

function partyError(p) {
  if (!isObj(p)) return "party entry must be an object";
  if (!isStr(p.who) || !isStr(p.part)) return "party entry needs who and part";
  return optional(p, "done", isBool, "a boolean") ?? optional(p, "you", isBool, "a boolean");
}

const pair = (a, b) => (v) => isObj(v) && isStr(v[a]) && isStr(v[b]);

function missionError(m) {
  if (!isObj(m)) return "mission must be an object";
  if (!isStr(m.name) || m.name === "") return "mission needs a name";
  const flat =
    optional(m, "today", isBool, "a boolean") ??
    optional(m, "urgent", isBool, "a boolean") ??
    optional(m, "replyOwed", isBool, "a boolean") ??
    optional(m, "side", isBool, "a boolean") ??
    optional(m, "rank", Number.isFinite, "a number") ??
    optional(m, "estimate", Number.isFinite, "a number") ??
    optional(m, "assignee", isStr, "a string") ??
    optional(m, "blockedBy", strArray, "an array of strings") ??
    optional(m, "reviewers", strArray, "an array of strings") ??
    optional(m, "parent", pair("id", "title"), "{ id, title }") ??
    optional(m, "project", pair("id", "name"), "{ id, name }");
  if (flat) return `mission ${flat}`;
  for (const [key, check] of [["links", linkError], ["party", partyError]]) {
    if (isAbsent(m[key])) continue;
    if (!Array.isArray(m[key])) return `mission ${key} must be an array`;
    for (const entry of m[key]) {
      const e = check(entry);
      if (e) return e;
    }
  }
  return null;
}

export function validateFeed(obj) {
  const fail = (error) => ({ ok: false, error });
  if (!isObj(obj)) return fail("feed must be an object");
  if (!isDate(obj.date)) return fail("date must be YYYY-MM-DD");
  if (!isObj(obj.me)) return fail("me must be an object");
  for (const k of ["github", "linear", "slack", "email"]) {
    const e = optional(obj.me, k, isStr, "a string");
    if (e) return fail(`me.${e}`);
  }
  if (!Array.isArray(obj.missions)) return fail("missions must be an array");
  for (const [i, m] of obj.missions.entries()) {
    const e = missionError(m);
    if (e) return fail(`missions[${i}]: ${e}`);
  }
  return { ok: true, feed: obj };
}
