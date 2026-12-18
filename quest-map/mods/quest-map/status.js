// Pure: parse the status checkers' output, build their argument lists and decide freshness. No
// process is spawned here; the wiring task passes these lists to `exec`. The headless claude runs
// must be provably read only (tool-list gate) and must not persist transcripts.
/** @typedef {import("./shapes.js").Link} Link */
/** @typedef {{ checkedAt: string, sources: Record<string, "ok"|"off"|"fail">, links: Record<string, { state: string, lastGood?: string }> }} Status */
/** @typedef {{ source: string, state: "ok"|"fail", links: Record<string, { state: string, lastGood?: string }> }} SourceResult */

export const SOURCES = ["linear", "slack", "email"];
const ALL_SOURCES = ["linear", "github", "slack", "email"];
const REFRESH_MS = 10 * 60_000;
const STALE_MS = 30 * 60_000;

// The only states ever accepted; anything else becomes "unknown".
const VOCAB = {
  github: ["merged", "open", "draft", "approved", "changes_requested"],
  linear: ["backlog", "todo", "in_progress", "in_review", "done", "canceled"],
  slack: ["answered", "waiting"],
  email: ["reply_sent", "waiting"],
};
const DONE = { pr: "merged", linear: "done", slack: "answered", email: "reply_sent" };
const LINK_SOURCE = { linear: "linear", slack: "slack", email: "email" };
// Which Link field names the item for each claude source.
const REF_FIELD = { linear: "key", slack: "href", email: "thread" };

const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v) => typeof v === "string";
const parseJson = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const isDoneState = (link, state) => isObj(link) && Object.hasOwn(DONE, link.t) && DONE[link.t] === state;


export const buildGhArgs = (prUrl) => ["pr", "view", prUrl, "--json", "state,isDraft,reviewDecision"];

export function parseGhPr(text) {
  const j = parseJson(text);
  if (!isObj(j)) return { state: "unknown" };
  if (j.state === "MERGED") return { state: "merged" };
  if (j.state !== "OPEN") return { state: "unknown" };
  if (j.isDraft === true) return { state: "draft" };
  if (j.reviewDecision === "APPROVED") return { state: "approved" };
  if (j.reviewDecision === "CHANGES_REQUESTED") return { state: "changes_requested" };
  return { state: "open" };
}


export function linksFor(source, links) {
  const field = Object.hasOwn(REF_FIELD, source) ? REF_FIELD[source] : null;
  if (field === null || !Array.isArray(links)) return [];
  const seen = new Set();
  const out = [];
  for (const link of links) {
    if (!isObj(link) || link.t !== LINK_SOURCE[source]) continue;
    const ref = link[field];
    if (!isStr(ref) || ref === "" || seen.has(ref)) continue;
    seen.add(ref);
    out.push({ ref, link });
  }
  return out;
}

// Tool names a run may expose; the init-list gate refuses anything else.
export const READ_ONLY_PATTERNS = {
  linear: /^mcp__linear__(get_|list_|whoami|search_documentation|extract_images)/,
  slack: /^mcp__claude_ai_Slack__slack_(read_|search_)/,
  email: /^mcp__claude_ai_Gmail__(get_|list_|search_|download_)/,
};

// Tools the run may call.
export const ALLOWED_TOOLS = {
  linear: ["mcp__linear__list_issues", "mcp__linear__get_issue", "mcp__linear__list_comments"],
  slack: [
    "mcp__claude_ai_Slack__slack_search_public_and_private",
    "mcp__claude_ai_Slack__slack_read_thread",
    "mcp__claude_ai_Slack__slack_read_channel",
  ],
  email: ["mcp__claude_ai_Gmail__search_threads", "mcp__claude_ai_Gmail__get_thread"],
};

const globs = (prefix, names) => names.map((n) => `${prefix}${n}`);
// Write verbs by server. A denylist is a second layer (the allowlist and the init-list gate are
// the main controls); a missed verb is caught by the gate.
export const WRITE_GLOBS = {
  linear: globs("mcp__linear__", [
    "save_*", "create_*", "delete_*", "update_*", "share_*", "unshare_*", "restore_*", "retire_*",
    "merge_*", "resolve_*", "submit_*", "mark_*", "prepare_*",
  ]),
  slack: globs("mcp__claude_ai_Slack__", ["slack_send_*", "slack_schedule_*", "slack_create_*", "slack_update_*", "slack_add_*"]),
  email: globs("mcp__claude_ai_Gmail__", [
    "send_*", "create_*", "update_*", "delete_*", "reply", "forward", "trash_*", "untrash_*",
    "label_*", "unlabel_*", "apply_*", "mark_*", "unmark_*",
  ]),
  notion: globs("mcp__claude_ai_Notion__", [
    "notion-create-*", "notion-update-*", "notion-delete-*", "notion-move-*", "notion-restore-*",
    "notion-duplicate-*", "notion-send-*", "notion-spawn-*", "notion-stop-*", "notion-upload-*",
    "notion-set-*", "notion-calendar-cancel-*", "notion-calendar-create-*", "notion-calendar-update-*",
    "notion-complete-*", "notion-resolve-*", "notion-convert-*", "notion-link-*",
  ]),
  drive: globs("mcp__claude_ai_Google_Drive__", ["create_*", "update_*", "delete_*", "trash_*", "share_*", "copy_*", "request_*"]),
  calendar: globs("mcp__claude_ai_Google_Calendar__", ["create_*", "update_*", "delete_*", "respond_*"]),
  // Servers a discovery run loads besides its target. Runs deny them wholesale; discovery keeps them
  // loaded to learn their prefixes, so their write verbs are denied by name.
  linearAi: globs("mcp__claude_ai_Linear__", [
    "save_*", "create_*", "delete_*", "update_*", "share_*", "unshare_*", "restore_*", "retire_*",
    "merge_*", "resolve_*", "submit_*", "mark_*", "prepare_*",
  ]),
  sentry: globs("mcp__claude_ai_Sentry__", [
    "add_*", "analyze_*", "create_*", "delete_*", "link_*", "unlink_*", "onboarding_*", "remove_*", "submit_*", "update_*",
  ]),
  axiom: globs("mcp__claude_ai_Axiom__", ["create*", "delete*", "update*", "replace*", "manage*", "set*", "prepare*", "send*"]),
  shopify: globs("mcp__claude_ai_Shopify__", [
    "bulk-*", "create*", "publish-*", "upload*", "import-*", "open-*", "switch-*", "graphql_mutation", "theme_bash", "theme_commit", "theme_publish",
  ]),
  docs: globs("mcp__claude_ai_Claude_Docs__", ["batch", "create", "delete", "update"]),
  data: globs("mcp__claude_ai_Claude_Data__", ["certify_*", "uncertify_*", "set_*", "share_*", "unshare_*"]),
  meetings: globs("mcp__claude_ai_Meetings__", ["follow_*"]),
};

const assertSource = (source) => {
  if (!SOURCES.includes(source)) throw new Error(`status: unknown source "${String(source)}"`);
};
const serverGlob = (prefix) => `mcp__${prefix}__*`;

const OWN_PREFIX = { linear: "linear", slack: "claude_ai_Slack", email: "claude_ai_Gmail" };
const noDash = (v, what) => {
  if (!isStr(v) || v === "" || v.startsWith("-")) throw new Error(`status: ${what} must be a non-empty string that does not start with "-"`);
};

// The other connectors' server globs. A discovery run must have found them: without it the run
// would expose every other connector's write tools, so an empty list is refused, not defaulted.
function otherServerGlobs(source, list) {
  const prefixes = [...new Set((Array.isArray(list) ? list : []).filter((p) => isStr(p) && p.trim() !== "" && p !== OWN_PREFIX[source]))];
  if (prefixes.length === 0) throw new Error(`status: the ${source} run needs denyServerPrefixes from a discovery run`);
  return prefixes.map(serverGlob);
}

function baseArgs(source, o, mode) {
  assertSource(source);
  if (o.model !== undefined) noDash(o.model, "model");
  if (source === "linear" && !(isStr(o.mcpConfigPath) && o.mcpConfigPath.startsWith("/"))) {
    throw new Error("status: the linear run needs an absolute mcpConfigPath");
  }
  const own = source === "linear" ? WRITE_GLOBS.linear : [...WRITE_GLOBS[source], ...WRITE_GLOBS.notion, ...WRITE_GLOBS.drive, ...WRITE_GLOBS.calendar];
  const others = source === "linear" ? [] : otherServerGlobs(source, o.denyServerPrefixes);
  // The prompt stays right after -p, --tools "" stays two elements and the variadic lists stay last.
  return [
    "-p", mode.prompt,
    "--model", o.model ?? "haiku",
    ...mode.output,
    "--no-session-persistence",
    "--permission-mode", "dontAsk",
    "--setting-sources", "project",
    "--tools", "",
    ...(source === "linear" ? ["--strict-mcp-config", "--mcp-config", o.mcpConfigPath] : []),
    "--allowedTools", ...ALLOWED_TOOLS[source],
    "--disallowedTools", ...own, ...others,
  ];
}

export function buildClaudeArgs(source, opts) {
  const o = isObj(opts) ? opts : {};
  assertSource(source);
  noDash(o.prompt, "prompt");
  return baseArgs(source, o, { prompt: o.prompt, output: ["--output-format", "json", "--max-turns", "4"] });
}

// Same argv with a trivial prompt and stream-json, for the tool-list gate; it calls no tool.
export function buildInitArgs(source, opts) {
  const o = isObj(opts) ? opts : {};
  return baseArgs(source, o, {
    prompt: "List no tools. Reply OK.",
    output: ["--output-format", "stream-json", "--verbose", "--max-turns", "1"],
  });
}

// Discovery for the deny list: the same safety flags with no allowed tool, so nothing can be
// called, and every known write verb denied on top. The init event it produces lists the server
// prefixes that are loaded; it calls no tool.
export function buildDiscoveryArgs(opts) {
  const o = isObj(opts) ? opts : {};
  if (o.model !== undefined) noDash(o.model, "model");
  return [
    "-p", "List no tools. Reply OK.",
    "--model", o.model ?? "haiku",
    "--output-format", "stream-json", "--verbose", "--max-turns", "1",
    "--no-session-persistence",
    "--permission-mode", "dontAsk",
    "--setting-sources", "project",
    "--tools", "",
    "--disallowedTools", ...Object.values(WRITE_GLOBS).flat(),
  ];
}

// Everything that decides which tools a run can reach, without the prompt and output mode. The
// gate record stores it; a changed deny list, config path or model makes the old gate stale.
export function argsFingerprint(source, opts) {
  const o = isObj(opts) ? opts : {};
  return JSON.stringify(baseArgs(source, o, { prompt: "", output: [] }).slice(2));
}

// The same value, read back from a built argv (a run or a gate): drops `-p <prompt>` and the output
// flags. What is compared is the argv that is actually executed, not the options it came from.
export function argvFingerprint(argv) {
  if (!Array.isArray(argv) || argv[0] !== "-p") return null;
  const out = [];
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--output-format" || rest[i] === "--max-turns") i++;
    else if (rest[i] !== "--verbose") out.push(rest[i]);
  }
  return JSON.stringify(out);
}

export function parseInitTools(streamJsonText) {
  if (!isStr(streamJsonText)) return null;
  for (const line of streamJsonText.split("\n")) {
    const e = parseJson(line.trim());
    if (isObj(e) && e.type === "system" && e.subtype === "init") {
      return Array.isArray(e.tools) && e.tools.every(isStr) ? e.tools : null;
    }
  }
  return null;
}

export function gateOk(source, tools) {
  if (!Object.hasOwn(READ_ONLY_PATTERNS, source)) return { ok: false, offending: ["<unknown source>"] };
  if (!Array.isArray(tools)) return { ok: false, offending: ["<no init list>"] };
  const offending = tools.filter((t) => !(isStr(t) && READ_ONLY_PATTERNS[source].test(t)));
  return { ok: tools.length > 0 && offending.length === 0, offending };
}

export function denyPrefixesFrom(source, tools) {
  const own = Object.hasOwn(OWN_PREFIX, source) ? OWN_PREFIX[source] : null;
  const found = new Set();
  for (const name of Array.isArray(tools) ? tools : []) {
    const m = isStr(name) ? /^mcp__(.+?)__./.exec(name) : null;
    if (m && m[1] !== own) found.add(m[1]);
  }
  return [...found];
}

// True when the target's own server is among the loaded tools. A list with none of them means the
// connector is not signed in: "off", not a failure.
export const isConnected = (source, tools) =>
  Object.hasOwn(OWN_PREFIX, source) && Array.isArray(tools) && tools.some((t) => isStr(t) && t.startsWith(`mcp__${OWN_PREFIX[source]}__`));

// The user's ids go into a prompt, so their format is checked first (a quote, a bracket or a line
// break would add instructions). The hint never repeats the raw value.
const SLACK_ID = /^[UW][A-Z0-9]{2,30}$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/;
export const isSlackId = (v) => isStr(v) && SLACK_ID.test(v);
export const isEmail = (v) => isStr(v) && v.length <= 254 && EMAIL.test(v);
export function validMe(source, me) {
  const o = isObj(me) ? me : {};
  if (source === "slack" && !isSlackId(o.slack)) return { ok: false, hint: "Your Slack member id is missing or not valid in the feed (it looks like U01ABCDEF), so Slack was not checked." };
  if (source === "email" && !isEmail(o.email)) return { ok: false, hint: "Your email address is missing or not valid in the feed, so Gmail was not checked." };
  return { ok: true };
}

export const gateIsFresh = (gate, claudeVersion, source, fingerprint) =>
  isObj(gate) &&
  gate.ok === true &&
  isStr(claudeVersion) &&
  claudeVersion !== "" &&
  isStr(gate.version) &&
  gate.version === claudeVersion &&
  gate.source === source &&
  isStr(fingerprint) &&
  gate.fingerprint === fingerprint;

const FENCE = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/i;

// A failed check keeps the last known state with the time it was last good: an older as-of time
// that is already recorded wins; with no recorded time none is invented.
const withAsOf = (old, prev) => {
  const lastGood = isStr(old.lastGood) ? old.lastGood : isStr(prev?.checkedAt) ? prev.checkedAt : null;
  return lastGood === null ? { state: old.state } : { state: old.state, lastGood };
};

const toolName = (d) => (isObj(d) && isStr(d.tool_name) && d.tool_name !== "" ? d.tool_name.slice(0, 120) : "<unnamed>");
const denialsOf = (o) => {
  if (!isObj(o) || o.permission_denials === undefined) return [];
  return Array.isArray(o.permission_denials) ? o.permission_denials.map(toolName) : ["<unreadable>"];
};

/**
 * A stream-json run that called no tool must show no tool_use and no permission denial. Names only.
 * @returns {{ toolUses: string[], denials: string[], clean: boolean }}
 */
export function streamViolations(streamJsonText) {
  const toolUses = [];
  const denials = [];
  for (const line of isStr(streamJsonText) ? streamJsonText.split("\n") : []) {
    const e = parseJson(line.trim());
    if (!isObj(e)) continue;
    if (e.type === "assistant" && isObj(e.message) && Array.isArray(e.message.content)) {
      for (const part of e.message.content) {
        if (isObj(part) && part.type === "tool_use") toolUses.push(isStr(part.name) && part.name !== "" ? part.name.slice(0, 120) : "<unnamed>");
      }
    }
    denials.push(...denialsOf(e));
  }
  return { toolUses, denials, clean: toolUses.length === 0 && denials.length === 0 };
}

/** @returns {SourceResult} */
export function parseSourceResult(source, stdout, links, prev = null) {
  const asked = linksFor(source, links);
  const fail = (denied = []) => {
    const before = isObj(prev?.links) ? prev.links : {};
    const kept = [];
    for (const { ref } of asked) {
      const old = Object.hasOwn(before, ref) ? before[ref] : null;
      if (!isObj(old) || !isStr(old.state)) continue;
      kept.push([ref, withAsOf(old, prev)]);
    }
    return { source, state: "fail", links: Object.fromEntries(kept), ...(denied.length > 0 ? { denied } : {}) };
  };
  if (!Object.hasOwn(VOCAB, source) || !SOURCES.includes(source)) return fail();
  const wrapper = parseJson(isStr(stdout) ? stdout : "");
  const denied = denialsOf(wrapper);
  if (denied.length > 0) return fail(denied);
  if (!isObj(wrapper) || !isStr(wrapper.result) || wrapper.is_error === true) return fail();
  if (wrapper.subtype !== undefined && wrapper.subtype !== "success") return fail();
  const inner = parseJson((FENCE.exec(wrapper.result)?.[1] ?? wrapper.result).trim());
  if (!isObj(inner) || !Array.isArray(inner.links)) return fail();
  const answers = new Map();
  for (const a of inner.links) {
    if (isObj(a) && isStr(a.ref) && !answers.has(a.ref)) answers.set(a.ref, a.state);
  }
  const entries = asked.map(({ ref }) => {
    const s = answers.get(ref);
    return [ref, { state: isStr(s) && VOCAB[source].includes(s) ? s : "unknown" }];
  });
  // Like github: when nothing asked came back known, the source did not really answer.
  if (entries.length > 0 && entries.every(([, v]) => v.state === "unknown")) return fail();
  return { source, state: "ok", links: Object.fromEntries(entries) };
}

const isSourceState = (v) => v === "ok" || v === "off" || v === "fail";

// github is "ok" when no PR was asked or one answer is known; "fail" when every asked PR is
// missing or unknown, or when there is no usable gh result at all. Only the asked PRs are taken,
// and only a state of the PR vocabulary (anything else is "unknown"). An asked PR with no answer
// (its gh call failed) keeps its previous state with an as-of time; a failed github keeps the
// previous states of all of them.
function githubOutcome(prev, gh) {
  const before = isObj(prev?.links) ? prev.links : {};
  const keep = (ref) => (Object.hasOwn(before, ref) && isObj(before[ref]) && isStr(before[ref].state) ? [[ref, withAsOf(before[ref], prev)]] : []);
  if (!isObj(gh) || !Array.isArray(gh.asked)) return { source: "fail", links: {} };
  const asked = [...new Set(gh.asked.filter(isStr))];
  const given = isObj(gh.results) ? gh.results : {};
  const answers = asked.flatMap((ref) =>
    Object.hasOwn(given, ref) && isObj(given[ref]) ? [[ref, { state: isStr(given[ref].state) && VOCAB.github.includes(given[ref].state) ? given[ref].state : "unknown" }]] : [],
  );
  const known = answers.some(([, a]) => a.state !== "unknown");
  if (asked.length > 0 && !known) return { source: "fail", links: Object.fromEntries(asked.flatMap(keep)) };
  const answered = new Set(answers.map(([ref]) => ref));
  return { source: "ok", links: Object.fromEntries([...answers, ...asked.filter((ref) => !answered.has(ref)).flatMap(keep)]) };
}

/**
 * @param {{ asked: string[], results: Record<string, { state: string }> } | undefined} gh
 * @returns {Status}
 */
export function combineStatus(prev, results, gh, checkedAt) {
  const prevSources = isObj(prev?.sources) ? prev.sources : {};
  const byResult = new Map((Array.isArray(results) ? results : []).filter(isObj).map((r) => [r.source, r]));
  const github = githubOutcome(prev, gh);
  const sources = Object.fromEntries(
    ALL_SOURCES.map((s) => {
      if (s === "github") return [s, github.source];
      const fromPrev = Object.hasOwn(prevSources, s) && isSourceState(prevSources[s]) ? prevSources[s] : "off";
      const r = byResult.get(s);
      return [s, r && isSourceState(r.state) ? r.state : fromPrev];
    }),
  );
  let links = isObj(prev?.links) ? { ...prev.links } : {};
  for (const r of byResult.values()) if (isObj(r.links)) links = { ...links, ...r.links };
  return { checkedAt, sources, links: { ...links, ...github.links } };
}


export const shouldRefresh = (now, lastCheckedAt, hidden) =>
  !hidden && (!Number.isFinite(lastCheckedAt) || lastCheckedAt > now || now - lastCheckedAt > REFRESH_MS);

export function isStale(now, checkedAt) {
  const t = isStr(checkedAt) ? Date.parse(checkedAt) : Number.NaN;
  return !Number.isFinite(t) || t > now || now - t > STALE_MS;
}
