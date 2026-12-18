// Pure rules for the pr-review board. No herdr imports: node can test this file.
//
// Input is the document `pr-autoreview panel --json` prints (see snapshot() in the dotfiles repo's
// pr_autoreview/panel.py). Nothing here reads the clock, the disk or the app.

export const VIEWS = ["needs", "all", "repos", "runs", "setup"];
// "running" is not in the sidebar: it opens from the "running" status line, so a review in
// progress can be found without scanning All PRs.
export const VIEW_LABEL = { needs: "Needs you", all: "All PRs", repos: "Repos", runs: "Runs", setup: "Review setup", running: "Reviewing now" };

// Tab / Shift-Tab order. From a view outside the sidebar (Reviewing now), Tab goes to the first
// sidebar view and Shift-Tab to the last, as if it sat just past the end of the list.
export function nextView(view, step) {
  const at = VIEWS.indexOf(view);
  const from = at >= 0 ? at : step > 0 ? -1 : VIEWS.length;
  return VIEWS[(from + step + VIEWS.length) % VIEWS.length];
}

// What the old panel's "Needs you" card counted: a person has to act.
export const NEEDS_YOU = new Set(["HUMAN_NEEDED", "FAILED", "COLLISION", "NEW_COMMITS_SINCE_YOUR_REVIEW"]);

// A per-PR retry only works on FAILED (runner.retry); HUMAN_NEEDED needs a person, never a retry.
export const RETRYABLE = new Set(["FAILED"]);

// Re-run reviews a finished PR again at the same head (runner.rerun), e.g. after the review setup changed. It deletes
// the auto-reviewer's own unsubmitted draft, so the first press only arms it.
// The engine lists the statuses its `rerun` accepts (a newer one adds NEW_COMMITS_SINCE_YOUR_REVIEW: a push without a
// re-request never queues a review); an engine without that list gets the set every engine with `rerun` accepts.
export const RERUNNABLE = new Set(["READY", "HUMAN_NEEDED", "COLLISION", "DONE"]);
export const rerunnableOf = (snap) =>
  Array.isArray(snap?.rerunnable) ? new Set(snap.rerunnable.filter((s) => typeof s === "string")) : RERUNNABLE;

// "Why" explains a PR that failed or needs a person; it is a read, so any of these can use it.
export const WHYABLE = new Set(["FAILED", "HUMAN_NEEDED", "COLLISION"]);

const STATUS = {
  HUMAN_NEEDED: { glyph: "▲", tone: "blocked", label: "human needed" },
  FAILED: { glyph: "✕", tone: "blocked", label: "failed" },
  COLLISION: { glyph: "▲", tone: "blocked", label: "your draft exists" },
  NEW_COMMITS_SINCE_YOUR_REVIEW: { glyph: "↻", tone: "done", label: "new commits" },
  READY: { glyph: "●", tone: "done", label: "ready to submit" },
  RUNNING: { glyph: "◐", tone: "working", label: "reviewing" },
  QUEUED: { glyph: "○", tone: "idle", label: "queued" },
  DONE: { glyph: "✓", tone: "idle", label: "done" },
};
export const statusMeta = (status) => STATUS[status] ?? { glyph: "·", tone: "dim", label: String(status ?? "?").toLowerCase() };

export const needsCount = (snap) => snap.prs.filter((p) => NEEDS_YOU.has(p.status)).length;
export const failedCount = (snap) => snap.prs.filter((p) => RETRYABLE.has(p.status)).length;
export const queuedCount = (snap) => snap.counts?.QUEUED ?? 0;

export const shortRepo = (repo) => String(repo ?? "").split("/").pop();

// Rows are plain objects with a `text` blob to search and a stable `key`.
const prRow = (p) => ({
  kind: "pr", key: p.id, pr: p,
  text: [p.repo, `#${p.number}`, `${shortRepo(p.repo).replace(/[^a-z0-9]/gi, "")}${p.number}`, p.title, p.author, p.status, statusMeta(p.status).label, ...(p.reasons ?? [])].join(" "),
});
const repoRow = (r) => ({ kind: "repo", key: r.repo, repo: r, text: `${r.repo} ${r.off ? "ignored" : "watched"}${r.added ? " added" : ""}` });
const runRow = (r) => ({ kind: "run", key: `${r.pr_id}/${r.attempt}`, run: r, text: `${r.pr_id} attempt ${r.attempt} ${r.error ? "error" : "ok"}` });

// ---- Review setup: which skill the engine runs, per repo

export const BUILTIN_SETTING = { skill: "olko-github-pr:lekker-review", model: "sonnet", params: {} };
export const shortSkill = (command) => String(command ?? "").split(":").pop();
export const SCOPE_RE = /^(default|[\w.-]+\/[\w.-]+)$/;

// A pinned skill source as "plugins#104@0123456" (the repo name, the PR, the commit).
export const sourceLabel = (source) => {
  const m = /^[\w.-]+\/([\w.-]+)#(\d+)$/.exec(String(source?.pr ?? ""));
  return m && /^[0-9a-f]{40}$/.test(String(source.sha)) ? `${m[1]}#${m[2]}@${source.sha.slice(0, 7)}` : "";
};

// "lekker-review · opus · pos0=deep · crossvendor · from plugins#104@0123456"
export function describeSetting(setting) {
  if (!setting) return "";
  const params = Object.entries(setting.params ?? {}).map(([k, v]) => (v === true ? k : `${k}=${v}`));
  const pin = sourceLabel(setting.source);
  return [shortSkill(setting.skill), setting.model, ...params, setting.extra, setting.prefix && "prefix prompt", setting.suffix && "suffix prompt", pin && `from ${pin}`].filter(Boolean).join(" · ");
}

// A PR link or owner/repo#n as owner/repo#n, a GitHub stack link as that link (the engine pins its top PR), else null.
// Only github.com links pass.
export function parsePrRef(text) {
  const t = String(text ?? "").trim();
  const stack = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/stack\/(\d+)(?:[/?#].*)?$/.exec(t);
  if (stack) return `https://github.com/${stack[1]}/stack/${stack[2]}`;
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(t) ?? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
  return m ? `${m[1]}#${m[2]}` : null;
}
export const prRefUrl = (ref) => {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(String(ref ?? ""));
  return m ? `https://github.com/${m[1]}/pull/${m[2]}` : "";
};

// The engine's preview-source answer as the lines the Setup dialog confirms before Save.
export function pinLines(p) {
  const stack = (p.stack ?? []).map((s) => `#${s.number}`).join(" → ");
  const lines = [
    ...(p.from_stack ? [`From stack ${p.from_stack.number} (${(p.from_stack.prs ?? []).length} PRs): pinned its top PR`] : []),
    `${p.pr} @ ${p.short} · ${p.title}${p.state && p.state !== "OPEN" ? ` (${p.state.toLowerCase()})` : ""}`,
    `Stack: ${p.trunk ?? "?"} → ${stack || `#${p.pr.split("#")[1]}`}  (this commit includes every PR below it)`,
    `Skill found at ${String(p.skill_dir ?? "").split("/").slice(-4).join("/")}`,
  ];
  const above = p.stacked_on_top ?? [];
  if (above.length) lines.push(`Not included: ${above.map((s) => `#${s.number}`).join(", ")} ${above.length > 1 ? "are" : "is"} stacked on top; pin the top PR to include ${above.length > 1 ? "them" : "it"}.`);
  return lines;
}

const scopeRow = (scope, label, setting, fallback) => ({
  kind: "scope", key: `scope:${scope}`, scope, label, setting,
  text: `${label} ${describeSetting(setting ?? fallback)} ${setting ? "override" : "inherited"}`,
});

export function setupRows(snap) {
  const review = snap.review ?? { default: null, repos: {} };
  const own = (repo) => review.repos?.[repo] ?? null;
  const repos = snap.repos
    .map((r) => scopeRow(r.repo, r.repo, own(r.repo), review.default ?? BUILTIN_SETTING))
    .sort((a, b) => (!a.setting - !b.setting) || a.scope.localeCompare(b.scope));
  return [scopeRow("default", "Default for every repo", review.default, BUILTIN_SETTING), ...repos];
}

export const overrideCount = (snap) => Object.keys(snap.review?.repos ?? {}).length + (snap.review?.default ? 1 : 0);

// The form state for one scope: its saved setting, else what it inherits (so Save changes only what was touched).
export function formFor(setting, inherited) {
  const from = setting ?? inherited ?? BUILTIN_SETTING;
  return { skill: from.skill, model: from.model ?? BUILTIN_SETTING.model, params: { ...(from.params ?? {}) }, extra: from.extra ?? "", source: from.source ?? null,
    prefix: from.prefix ?? "", suffix: from.suffix ?? "" };
}
// A pin was resolved for one skill: choosing another drops it.
export const chooseSkill = (form, command) => (form.skill === command ? form : { ...form, skill: command, params: {}, extra: "", source: null });
export const setSource = (form, source) => ({ ...form, source: source ? { pr: source.pr, sha: source.sha } : null });
export const setExtra = (form, value) => ({ ...form, extra: String(value ?? "").trim() });
// Your own instructions around the skill run (they belong to you, not the skill, so a new skill keeps them).
export const PROMPT_MAX = 2000;
export const PROMPT_KEYS = ["prefix", "suffix"];
export const setPrompt = (form, key, value) => ({ ...form, [key]: String(value ?? "").trim() });
export const setModel = (form, model) => ({ ...form, model });
export function setParam(form, id, value) {
  const params = { ...form.params };
  if (value === "" || value === false || value == null) delete params[id];
  else params[id] = value;
  return { ...form, params };
}
// The slot the PR link fills: the hint's first free-text positional (e.g. [issue-id]), unless the hint names its own
// <target>. Only that one is hidden; later positionals stay. Bracket groups are dropped first: [--base <ref>] is no target.
function prSlot(fields, hint) {
  let top = String(hint ?? "");
  for (let prev = null; prev !== top;) [prev, top] = [top, top.replace(/\[[^[\]]*\]/g, "")];
  return top.includes("<") ? null : fields.find((f) => f.kind === "text" && !f.flag)?.id ?? null;
}
// `pinned` is { params, hint } the engine read from a pinned version, or null while unknown.
export const fieldsKnown = (form, pinned) => !form?.source || Array.isArray(pinned?.params);
// The fields the form offers: a pinned version's own when known (its argument-hint can list flags the installed copy
// lacks), else the installed skill's, minus the PR link's slot.
export function formFields(form, skill, pinned) {
  const from = form?.source && Array.isArray(pinned?.params) ? pinned : skill ?? {};
  const fields = from.params ?? [];
  const slot = prSlot(fields, from.hint);
  return fields.filter((f) => f.id !== slot);
}
// A saved value the field still offers: a choice must be one of its current options, a flag must be on.
const stillOffered = (f, v) => (f.kind === "choice" ? f.options.includes(v) : f.kind === "flag" ? v === true : true);
// Drops params the offered fields no longer have, so Save never sends one the engine rejects. Call it only when the
// fields are known (fieldsKnown), or a pinned setting loses the values only its pinned version offers.
export function keepParams(form, fields) {
  const byId = new Map(fields.map((f) => [f.id, f]));
  return { ...form, params: Object.fromEntries(Object.entries(form.params).filter(([id, v]) => byId.has(id) && stillOffered(byId.get(id), v))) };
}
// Flags take no value, so they share one row and any number can be on; choices and text keep a row each.
export const splitFields = (fields) => ({ flags: fields.filter((f) => f.kind === "flag"), values: fields.filter((f) => f.kind !== "flag") });
export const toPayload = (form) => ({
  skill: form.skill, model: form.model, params: { ...form.params }, ...(form.extra ? { extra: form.extra } : {}),
  ...Object.fromEntries(PROMPT_KEYS.filter((k) => form[k]).map((k) => [k, form[k]])), ...(form.source ? { source: { ...form.source } } : {}),
});

// The words the saved params add after the PR link, in the skill's own order (mirrors the engine).
export function commandPreview(form, skill) {
  const words = [];
  for (const f of skill?.params ?? []) {
    const v = form.params[f.id];
    if (!v) continue;
    if (f.kind === "flag") words.push(f.flag);
    else words.push(...(f.flag ? [f.flag, v] : [v]));
  }
  if (form.extra) words.push(form.extra);
  const pin = sourceLabel(form.source);
  return `/${form.skill} <PR link>${words.length ? ` ${words.join(" ")}` : ""}${pin ? `  ·  from ${pin}` : ""}`;
}

// Skills an auto-review can feed a PR (their argument-hint takes one) unless `all`; a search looks at every skill, and
// the chosen one is always kept. An engine that does not report `takes_pr` shows everything.
export function filterSkills(skills, query, { all = false, keep = null } = {}) {
  if (query.trim()) return skills.filter((s) => matches(query, `${s.command} ${s.source} ${s.description}`));
  return all ? skills : skills.filter((s) => s.takes_pr !== false || s.command === keep);
}
export const hiddenSkills = (skills, keep = null) => skills.filter((s) => s.takes_pr === false && s.command !== keep).length;

// ---- Why: the engine's diagnosis as lines to draw

const ago = (iso, nowMs) => age(iso, nowMs);
export function whySections(d, nowMs = Date.now()) {
  const out = [];
  const pin = sourceLabel(d.source);
  const ran = `${shortSkill(d.skill)} · ${d.model}${d.args?.length ? ` · ${d.args.join(" ")}` : ""}${pin ? ` · from ${pin}` : ""}`;
  out.push({ title: `${statusMeta(d.status).label} · attempt ${d.attempts || 0}`, tone: statusMeta(d.status).tone, lines: [`Ran ${ran}${d.last_run_at ? ` · ${ago(d.last_run_at, nowMs)} ago` : ""}`] });
  for (const r of d.reasons ?? []) {
    out.push({ title: r.reason, tone: "blocked", lines: [r.meaning, ...r.causes.map((c) => `Could be: ${c}`), ...r.next.map((n) => `Do: ${n}`)] });
  }
  for (const r of d.other_reasons ?? []) out.push({ title: r, tone: "dim", lines: ["No explanation known for this reason yet."] });
  if (d.guard_denials > 0) out.push({ title: `${d.guard_denials} guard denial(s)`, tone: "blocked", lines: ["The safety hook refused tool calls. A skill other than lekker-review often needs tools the guard does not allow."] });
  const byLabel = new Map();
  for (const e of d.evidence ?? []) byLabel.set(e.label, [...(byLabel.get(e.label) ?? []), e.text]);
  for (const [label, lines] of byLabel) out.push({ title: `From the log: ${label}`, tone: "dim", lines });
  if (!d.run_dir) out.push({ title: "No run log", tone: "dim", lines: ["The run never started, so there is no log."] });
  else if (d.log_missing) out.push({ title: "Log missing", tone: "dim", lines: [`Expected at ${d.log_path}`] });
  return out;
}

const byUpdated = (a, b) => String(b.pr.updated_at ?? "").localeCompare(String(a.pr.updated_at ?? ""));

export function viewRows(snap, view) {
  if (view === "needs") return snap.prs.filter((p) => NEEDS_YOU.has(p.status)).map(prRow).sort(byUpdated);
  if (view === "all") return snap.prs.map(prRow).sort(byUpdated);
  if (view === "running") return snap.prs.filter((p) => p.status === "RUNNING").map(prRow).sort(byUpdated);
  if (view === "repos") {
    // watched first, then ignored; alphabetical inside each group
    return snap.repos.map(repoRow).sort((a, b) => (a.repo.off - b.repo.off) || a.repo.repo.localeCompare(b.repo.repo));
  }
  if (view === "runs") return snap.runs.map(runRow);
  if (view === "setup") return setupRows(snap);
  return [];
}

// The filter doubles as the way to add a repo: an owner/repo (or its GitHub link) that is not listed yet becomes an
// "add" row on top of the Repos view. Anything else is only a filter.
const GH_LINK = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i;
export function repoFromInput(text) {
  const typed = String(text ?? "").trim();
  const link = GH_LINK.exec(typed);
  const repo = link ? `${link[1]}/${link[2]}` : typed;
  return REPO_RE.test(repo) ? repo : null;
}
export function addRow(snap, query) {
  const repo = repoFromInput(query);
  if (!repo || snap.repos.some((r) => String(r.repo).toLowerCase() === repo.toLowerCase())) return null;
  return { kind: "add", key: `add:${repo}`, repo, text: repo };
}
// PR links pasted into the filter, first mention first. Only full links count: typing "web#12" filters, it never
// starts a paid review.
const PR_LINK = /https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/gi;
export function pastedPrRefs(text) {
  return [...new Set([...String(text ?? "").matchAll(PR_LINK)].map((m) => `${m[1]}#${m[2]}`))].filter((ref) => PR_ID_RE.test(ref));
}
export function queueRow(query) {
  const refs = pastedPrRefs(query);
  return refs.length ? { kind: "queue", key: `queue:${refs.join(" ")}`, refs, text: refs.join(" ") } : null;
}
// What the list shows: the view's rows matching the filter, led by the queue row when PR links were pasted (on any
// view), else by the add row on Repos.
export function boardRows(snap, view, query) {
  const rows = filterRows(viewRows(snap, view), query);
  const lead = queueRow(query) ?? (view === "repos" ? addRow(snap, query) : null);
  return lead ? [lead, ...rows] : rows;
}

// `pr-autoreview add` answers "<ref>: <outcome>" per PR. Queued or already in progress is fine, already reviewed
// needs no action, anything else (merged, closed, no access) is a refusal to read.
const OUTCOME_TONE = [
  [/^accepted, but/, "working"],
  [/^(queued|reviewing now|already queued|already running|accepted)/, "done"],
  [/^already reviewed/, "dim"],
];
export const outcomeTone = (outcome) => (OUTCOME_TONE.find(([re]) => re.test(outcome)) ?? [null, "blocked"])[1];
export function queueReport(refs, r) {
  const what = refs.length === 1 ? refs[0] : `${refs.length} PRs`;
  if (r.error) return { lines: [], note: { text: `Review ${what}: ${r.error}`, tone: "blocked" } };
  const sent = new Set(refs.map((ref) => ref.toLowerCase()));
  const lines = (r.lines ?? []).map((line) => [line.slice(0, line.indexOf(": ")), line.slice(line.indexOf(": ") + 2)])
    .filter(([ref]) => sent.has(ref.toLowerCase()))
    .map(([ref, outcome]) => ({ ref, outcome, tone: outcomeTone(outcome) }));
  if (!lines.length) return { lines, note: { text: `Review ${what}: the engine gave no answer per PR`, tone: "blocked" } };
  const fine = lines.filter((l) => l.tone === "done" || l.tone === "working").length;
  return { lines, note: { text: `Review ${what}: ${fine} of ${lines.length} queued or already in progress`, tone: fine === lines.length ? "done" : "blocked" } };
}

export const viewCount = (snap, view) => (view === "needs" ? needsCount(snap) : view === "setup" ? overrideCount(snap) : viewRows(snap, view).length);

// Every word of the query must match the row. A word matches when it is a substring, or when its letters
// appear in order inside one token of the row (so "apps2053" or a dropped letter still finds the PR).
const inOrder = (word, token) => {
  let i = 0;
  for (const ch of token) if (ch === word[i]) i += 1;
  return i === word.length;
};
export function matches(query, text) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = text.toLowerCase();
  const tokens = hay.split(/[^a-z0-9#]+/).filter(Boolean);
  return words.every((w) => hay.includes(w) || (w.length >= 3 && tokens.some((t) => inOrder(w, t))));
}
export const filterRows = (rows, query) => (query.trim() ? rows.filter((r) => matches(query, r.text)) : rows);

export function paginate(rows, page, size) {
  const per = Math.max(1, size);
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const at = Math.min(Math.max(0, page), pages - 1);
  const from = rows.length ? at * per : 0;
  const slice = rows.slice(from, from + per);
  return { slice, page: at, pages, from: rows.length ? from + 1 : 0, to: from + slice.length, total: rows.length };
}

// Selection is an index into the whole filtered list; the page follows it.
export const pageOf = (index, size) => Math.floor(Math.max(0, index) / Math.max(1, size));
export const clampIndex = (index, length) => (length ? Math.min(Math.max(0, index), length - 1) : 0);

export function age(iso, nowMs) {
  const t = Date.parse(iso ?? "");
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((nowMs - t) / 1000));
  if (s < 90) return "now";
  if (s < 5400) return `${Math.round(s / 60)}m`;
  if (s < 129600) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
}

// A PR row's second line puts the status and its reasons first, so a narrow row cuts the author and age, not why
// the PR needs you. What the last design check found sits right after them: a check that posts nothing would
// otherwise leave no trace once its notification is gone.
export const prSubtitle = (p, nowMs) => {
  const pin = sourceLabel(p.review_source);
  const design = typeof p.design_state?.result === "string" ? p.design_state.result : "";
  return [statusMeta(p.status).label, ...(p.reasons ?? []), design, pin && `skill from ${pin}`, `@${p.author ?? "?"}`, age(p.updated_at, nowMs)]
    .filter(Boolean).join(" · ");
};

export const countdown = (secs) => (secs == null ? "?" : `${Math.floor(secs / 60)}:${String(Math.abs(secs) % 60).padStart(2, "0")}`);
export const money = (v) => (v == null ? "?" : `$${v.toFixed(2)}`);

// The engine decides whether a design check may run (`enabled`) and whether to nudge it (`glow`); an older engine
// sends no design_state, and then the board shows no Design button at all. A disabled action never fires.
const designAction = (ds) => {
  if (!ds || typeof ds !== "object") return [];
  const disabled = ds.enabled !== true;
  return [{
    id: "design", label: ds.state === "suggested" ? "Design check (suggested)" : "Design check",
    disabled, glow: !disabled && ds.glow === true, reason: typeof ds.reason === "string" ? ds.reason : "",
  }];
};

// ---- Approve: one APPROVE review on GitHub per PR, from a row or for every PR the Needs you list shows

// While a review is queued or running the engine refuses: its draft would land after the approval.
export const UNAPPROVABLE = new Set(["QUEUED", "RUNNING"]);
// `approved` (engine): your approval stands on the PR's current commit, so another one would only repeat it.
const approveAction = (pr, approvals) => {
  if (UNAPPROVABLE.has(pr.status)) return [];
  if (pr.approved === true) return [{ id: "approve", label: "Approved", disabled: true, settled: true, reason: "you already approved this commit" }];
  const last = approvals?.[pr.id];
  const busy = last?.state === "pending";
  const reason = busy ? "waiting for GitHub" : last?.state === "failed" ? `last try failed: ${last.message}` : "";
  return [{ id: "approve", label: busy ? "Approving…" : "Approve on GitHub", disabled: busy, reason }];
};
// The PR ids "Approve all" would send: approvable PR rows of the list as shown, minus ones already being approved.
export const approveTargets = (rows, approvals = {}) =>
  rows.filter((r) => r.kind === "pr" && !UNAPPROVABLE.has(r.pr.status) && r.pr.approved !== true && approvals[r.pr.id]?.state !== "pending")
    .map((r) => r.pr.id);
// Approve all sits on Needs you only: on All PRs it would reach hundreds of finished PRs.
export const APPROVE_ALL_VIEWS = new Set(["needs"]);

const prName = (id) => {
  const [repo, n] = String(id).split("#");
  return `${shortRepo(repo)}#${n}`;
};
// A failed approve the engine says you can answer: "discard_draft" (your unsent draft review is on the PR) or "retry"
// (GitHub rate limit or server error). The board asks yes/no instead of leaving a dead end.
export const APPROVE_ASKS = new Set(["discard_draft", "retry"]);
export const approveQuestion = (id, state) =>
  state?.ask === "discard_draft" ? `Approve ${prName(id)} and discard your unsent draft review? Its comments are deleted.`
  : state?.ask === "retry" ? `Approving ${prName(id)} failed (${state.message}). Try again?`
  : null;
// The engine's `approve --json` answer as per-PR states and one line for the status bar.
export function approveOutcome(ids, reply) {
  const results = reply?.data?.results;
  if (!results || typeof results !== "object") {
    const why = reply?.error ?? "the engine gave no answer";
    return { states: Object.fromEntries(ids.map((id) => [id, { state: "failed", message: why }])),
      note: { text: `Not approved: ${why}. Refresh to check GitHub before trying again.`, tone: "blocked" } };
  }
  const states = Object.fromEntries(ids.map((id) => {
    const r = results[id];
    return [id, r?.ok === true ? { state: "ok", message: String(r.message ?? "approved") }
      : { state: "failed", message: String(r?.message ?? "no answer for this PR"), ...(APPROVE_ASKS.has(r?.ask) ? { ask: r.ask } : {}) }];
  }));
  const ok = ids.filter((id) => states[id].state === "ok");
  const failed = ids.filter((id) => states[id].state === "failed");
  // One PR: the whole reason fits here. Several: each reason sits on its own row, which stays in the list.
  const text = ids.length === 1
    ? (ok.length ? `Approved ${prName(ids[0])}` : `Not approved ${prName(ids[0])}: ${states[ids[0]].message}`)
    : `Approved ${ok.length} of ${ids.length}${failed.length ? ` · ${failed.length} not approved, reason on ${failed.length === 1 ? "its row" : "their rows"}` : ""}`;
  return { states, note: { text, tone: failed.length ? "blocked" : "done" } };
}
// What the row's second line leads with while an approval is in flight or after one failed.
export const approveLabel = (a) => (a?.state === "pending" ? "approving…" : a?.state === "failed" ? `not approved: ${a.message}` : "");

// What a row's buttons can do. `primary` is what Enter does.
export function actionsFor(row, { armed = null, rerunnable = RERUNNABLE, approvals = null } = {}) {
  if (row.kind === "pr") {
    const { pr } = row;
    return [
      ...designAction(pr.design_state),
      { id: "open", label: "Open", primary: true },
      ...(WHYABLE.has(pr.status) ? [{ id: "why", label: "Why" }] : []),
      ...(pr.review_file ? [{ id: "review", label: "Review" }] : []),
      ...(RETRYABLE.has(pr.status) ? [{ id: "retry", label: "Retry" }] : []),
      ...(rerunnable.has(pr.status) ? [{ id: "rerun", label: armed === pr.id ? "Confirm re-run" : "Re-run" }] : []),
      ...approveAction(pr, approvals),
    ];
  }
  if (row.kind === "repo") {
    // Enter only reads: Watch/Ignore changes the engine's repo list, so it stays a click.
    return [
      { id: "pulls", label: "PRs", primary: true }, { id: "toggle", label: row.repo.off ? "Watch" : "Ignore" },
      ...(row.repo.added ? [{ id: "remove", label: "Remove (stop reviewing PRs you are not asked on)" }] : []),
    ];
  }
  // Typing a full owner/repo and pressing Enter is the request itself.
  if (row.kind === "add") return [{ id: "add", label: "Add repo: review every open PR in it", primary: true }];
  if (row.kind === "queue") return [{ id: "queue", label: "Review: queue these PRs for the usual review", primary: true }];
  if (row.kind === "run") return [{ id: "open", label: "Open", primary: true }, ...(row.run.error ? [{ id: "why", label: "Why" }] : [])];
  if (row.kind === "scope") return [{ id: "edit", label: "Edit", primary: true }, ...(row.setting ? [{ id: "reset", label: row.scope === "default" ? "Use built-in" : "Use default" }] : [])];
  return [];
}

// Row actions are icons. Each kind of row has fixed slots, so an icon stays in one column down the list even when a
// row lacks some actions (retry and re-run share a slot: a PR never offers both). null = an empty slot.
const ROW_SLOTS = {
  pr: [["design"], ["retry", "rerun"], ["review"], ["why"], ["approve"], ["open"]],
  run: [["why"], ["open"]],
  repo: [["remove"], ["toggle"], ["pulls"]],
  add: [["add"]],
  queue: [["queue"]],
  scope: [["reset"], ["edit"]],
};
export const slotActions = (row, actions) =>
  (ROW_SLOTS[row.kind] ?? actions.map((a) => [a.id])).map((ids) => actions.find((a) => ids.includes(a.id)) ?? null);
export const actionIcon = (a) => (a.id === "toggle" ? (a.label === "Watch" ? "watch" : "ignore") : a.id === "queue" ? "add" : a.id);

// argv for the engine CLI, so the view never builds a command string by hand.
export const cli = {
  read: () => ["panel", "--json"],
  pause: () => ["panel", "--toggle-pause", "--json"],
  retryFailed: () => ["panel", "--retry-failed", "--json"],
  sync: () => ["panel", "--sync", "--json"],
  retry: (prId) => ["retry", prId],
  rerun: (prId) => ["rerun", prId],
  repo: (repo, off) => ["repos", off ? "disable" : "enable", repo],
  addRepo: (repo) => ["repos", "add", repo],
  queue: (refs) => ["add", ...refs],
  removeRepo: (repo) => ["repos", "remove", repo],
  reviewConfig: () => ["review-config"],
  saveReview: (scope, setting) => ["review-config", "set", scope, JSON.stringify(setting)],
  previewSource: (skill, ref) => ["review-config", "preview-source", skill, ref],
  sourceStatus: (scope) => ["review-config", "source-status", scope],
  clearReview: (scope) => ["review-config", "clear", scope],
  why: (prId) => ["why", prId],
  design: (prId) => ["design", prId],
  approve: (prIds, { discardDraft = false } = {}) => ["approve", "--json", ...(discardDraft ? ["--discard-draft"] : []), ...prIds],
};

// Refresh searches GitHub for every watched PR; under load that outlasted the 20 s every call used to get.
export const EXEC_MS = 20000;
export const SYNC_MS = 120000;
// A preview fetches the PR commit on first use, which can outlast the normal limit.
// Approve makes three GitHub calls per PR, one PR after another.
export const APPROVE_MS_PER_PR = 10000;
export function execTimeout(argv) {
  if (argv[0] === "approve") return EXEC_MS + APPROVE_MS_PER_PR * argv.slice(1).filter((a) => !a.startsWith("--")).length;
  return argv[0] === "add" || argv.includes("--sync") || argv.includes("preview-source") ? SYNC_MS : EXEC_MS;
}

// What the board shows when the engine call itself threw. herdr.exec's timeout reads "...took too long".
export function execFailure(err, ms) {
  return /took too long/i.test(String(err)) ? `engine took longer than ${ms / 1000}s; try again` : `could not run engine: ${err}`;
}

// The repo name goes into a URL and a CLI argument: only owner/name shapes pass.
export const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
export const PR_ID_RE = /^[\w.-]+\/[\w.-]+#\d+$/;
export const pullsUrl = (repo) => (REPO_RE.test(repo) ? `https://github.com/${repo}/pulls` : null);
export const prUrl = (url) => (typeof url === "string" && /^https:\/\/github\.com\//.test(url) ? url : null);

// A snapshot is usable only when it has the fields the board reads; an older engine prints a path instead.
export function parseSnapshot(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "engine did not print JSON: update dotfiles (panel --json)" };
  }
  const ok = data && Array.isArray(data.prs) && Array.isArray(data.repos) && Array.isArray(data.runs) && typeof data.counts === "object";
  return ok ? { snap: data } : { error: "engine JSON is missing prs, repos, runs or counts" };
}

// The engine is usable only when its panel module knows `--json`. An older one would ignore the flag,
// write an HTML page and start a web server, so the board checks this text before any call.
export const ENGINE_MARK = "snapshot_json";

// Where the engine's panel.py is, from the bin path and what `readlink` printed for it ("" when not a link).
export function panelPath(bin, linkTarget) {
  const dirOf = (p) => p.slice(0, p.lastIndexOf("/"));
  const real = linkTarget ? (linkTarget.startsWith("/") ? linkTarget : `${dirOf(bin)}/${linkTarget}`) : bin;
  return `${dirOf(real)}/pr_autoreview/panel.py`;
}

// A saved review is only opened from the engine's own folder (pass a realpath).
export const reviewPathOk = (path, home) =>
  typeof path === "string" && path.startsWith(`${home}/.local/state/pr-autoreview/reviews/`) && !path.split("/").includes("..") && path.endsWith(".md");

// A run's log is only opened from the engine's own logs folder (pass a realpath).
export const logPathOk = (path, home) =>
  typeof path === "string" && path.startsWith(`${home}/.local/state/pr-autoreview/logs/`) && !path.split("/").includes("..") && path.endsWith(".log");

export const findTab = (spaceList, name) => spaceList.flatMap((s) => s.tabs).find((t) => t.name === name) ?? null;

// One line each for the DM intake and the team load, from the snapshot's `dm` and `team` blocks.
export function miniStatus(label, block) {
  if (!block || block.error) return { text: `${label} ${block?.error ?? "unknown"}`, tone: "blocked" };
  if (block.intake_error) return { text: `${label} ${block.intake_error}`, tone: "blocked" };
  return block.live ? { text: `${label} ok`, tone: "done" } : { text: `${label} paused`, tone: "dim" };
}
