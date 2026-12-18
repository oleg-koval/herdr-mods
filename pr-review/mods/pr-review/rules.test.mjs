import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import {
  NEEDS_YOU, actionsFor, slotActions, actionIcon, age, clampIndex, cli, countdown, failedCount, filterRows, matches, money, needsCount,
  pageOf, paginate, parseSnapshot, prUrl, pullsUrl, shortRepo, statusMeta, viewCount, viewRows,
  findTab, miniStatus, execFailure, execTimeout, EXEC_MS, SYNC_MS, panelPath, reviewPathOk, VIEWS, VIEW_LABEL, nextView,
  BUILTIN_SETTING, chooseSkill, commandPreview, describeSetting, filterSkills, formFor, hiddenSkills, logPathOk, overrideCount, setExtra, setModel, setParam,
  APPROVE_ALL_VIEWS, APPROVE_MS_PER_PR, approveLabel, approveOutcome, approveQuestion, approveTargets,
  setupRows, toPayload, addRow, boardRows, pastedPrRefs, queueRow, outcomeTone, queueReport, repoFromInput, whySections, sourceLabel, prSubtitle, rerunnableOf, parsePrRef, prRefUrl, pinLines, setSource, setPrompt, PROMPT_KEYS, fieldsKnown, formFields, keepParams, splitFields,
} from "./rules.js";

const pr = (n, status, extra = {}) => ({
  id: `example-org/app#${n}`, repo: "example-org/app", number: n, url: `https://github.com/example-org/app/pull/${n}`,
  title: `change ${n}`, author: "sam", status, reasons: [], review_file: null, updated_at: `2026-11-19T${10 + n}:00:00+00:00`, ...extra,
});
const design = (state, extra = {}) => ({ state, enabled: state === "available" || state === "suggested", glow: state === "suggested", reason: `reason for ${state}`, ...extra });
const snap = () => ({
  counts: { DONE: 2, HUMAN_NEEDED: 1, FAILED: 1, QUEUED: 3 },
  prs: [pr(1, "DONE"), pr(2, "HUMAN_NEEDED", { reasons: ["CI red", "large: 1334 lines"], review_file: "/tmp/r.md" }), pr(3, "FAILED"), pr(4, "DONE")],
  repos: [
    { repo: "example-org/zeta", off: false, open: 3 }, { repo: "example-org/helm", off: true }, { repo: "example-org/alpha", off: false },
  ],
  runs: [{ pr_id: "example-org/app#2", attempt: 1, url: "https://github.com/example-org/app/pull/2", error: false }],
});

test("needs-you counts what the old card counted", () => {
  assert.equal(needsCount(snap()), 2);
  assert.equal(failedCount(snap()), 1);
  assert.ok(NEEDS_YOU.has("COLLISION") && NEEDS_YOU.has("NEW_COMMITS_SINCE_YOUR_REVIEW") && !NEEDS_YOU.has("DONE"));
});

test("views: needs shows only attention rows, newest first; all shows everything", () => {
  assert.deepEqual(viewRows(snap(), "needs").map((r) => r.pr.number), [3, 2]);
  assert.equal(viewRows(snap(), "all").length, 4);
  assert.equal(viewCount(snap(), "needs"), 2);
  assert.equal(viewCount(snap(), "repos"), 3);
});

test("repos: watched first, alphabetical, ignored last", () => {
  assert.deepEqual(viewRows(snap(), "repos").map((r) => shortRepo(r.repo.repo)), ["alpha", "zeta", "helm"]);
});

test("filter: every word must match; reasons and repo are searchable", () => {
  const rows = viewRows(snap(), "all");
  assert.deepEqual(filterRows(rows, "ci red").map((r) => r.pr.number), [2]);
  assert.deepEqual(filterRows(rows, "app #3").map((r) => r.pr.number), [3]);
  assert.deepEqual(filterRows(rows, "failed sam").map((r) => r.pr.number), [3]);
  assert.equal(filterRows(rows, "   ").length, 4);
  assert.equal(filterRows(rows, "nonexistent").length, 0);
});

test("filter tolerates a dropped letter but not a different word", () => {
  assert.ok(matches("sttlement", "SAP settlement preview"));
  assert.ok(!matches("xyz", "SAP settlement preview"));
  assert.ok(!matches("ab", "alpha"));  // two letters: substring only, no in-order guessing
});

test("paginate: slices, clamps and reports 1-based ranges", () => {
  const rows = Array.from({ length: 53 }, (_, i) => ({ key: i }));
  const p0 = paginate(rows, 0, 20);
  assert.deepEqual([p0.slice.length, p0.pages, p0.from, p0.to, p0.total], [20, 3, 1, 20, 53]);
  const last = paginate(rows, 99, 20);
  assert.deepEqual([last.page, last.slice.length, last.from, last.to], [2, 13, 41, 53]);
  const none = paginate([], 0, 20);
  assert.deepEqual([none.pages, none.from, none.to, none.total], [1, 0, 0, 0]);
});

test("selection index maps to a page and clamps", () => {
  assert.equal(pageOf(0, 20), 0);
  assert.equal(pageOf(39, 20), 1);
  assert.equal(pageOf(40, 20), 2);
  assert.equal(clampIndex(9, 3), 2);
  assert.equal(clampIndex(-4, 3), 0);
  assert.equal(clampIndex(5, 0), 0);
});

test("actions: retry only on FAILED, review only with a file, repo toggle names the next state", () => {
  const rows = viewRows(snap(), "all");
  const ids = (n) => actionsFor(rows.find((r) => r.pr.number === n)).map((a) => a.id);
  assert.deepEqual(ids(3), ["open", "why", "retry", "approve"]);
  assert.deepEqual(ids(2), ["open", "why", "review", "rerun", "approve"]);
  assert.deepEqual(ids(1), ["open", "rerun", "approve"]);
  const repoRows = viewRows(snap(), "repos");
  assert.equal(actionsFor(repoRows[0])[1].label, "Ignore");
  assert.equal(actionsFor(repoRows[2])[1].label, "Watch");
  // Enter (the primary action) never mutates: it opens the repo's PR list.
  assert.deepEqual(repoRows.map((r) => actionsFor(r).find((a) => a.primary).id), ["pulls", "pulls", "pulls"]);
  assert.ok(actionsFor(viewRows(snap(), "runs")[0]).every((a) => a.id === "open"));
  const failedRun = { kind: "run", run: { pr_id: "example-org/app#3", error: true } };
  assert.deepEqual(actionsFor(failedRun).map((a) => a.id), ["open", "why"]);
});

test("re-run: offered on finished PRs, and the armed PR asks for confirmation", () => {
  const rows = viewRows({ ...snap(), prs: ["READY", "HUMAN_NEEDED", "COLLISION", "DONE", "NEW_COMMITS_SINCE_YOUR_REVIEW", "FAILED", "QUEUED", "RUNNING"].map((s, i) => pr(i + 1, s)) }, "all");
  const rerun = (r, armed) => actionsFor(r, { armed }).find((a) => a.id === "rerun");
  assert.deepEqual(rows.filter((r) => rerun(r)).map((r) => r.pr.status).sort(), ["COLLISION", "DONE", "HUMAN_NEEDED", "READY"]);
  const ready = rows.find((r) => r.pr.status === "READY");
  assert.equal(rerun(ready).label, "Re-run");
  assert.equal(rerun(ready, ready.pr.id).label, "Confirm re-run");
  assert.equal(rerun(ready, "example-org/app#99").label, "Re-run");
  assert.ok(!actionsFor(ready).find((a) => a.primary && a.id === "rerun"));
  assert.deepEqual(cli.rerun("example-org/app#1"), ["rerun", "example-org/app#1"]);
});

test("status meta has a fallback for an unknown status", () => {
  assert.equal(statusMeta("HUMAN_NEEDED").tone, "blocked");
  assert.deepEqual(statusMeta("WEIRD"), { glyph: "·", tone: "dim", label: "weird" });
});

test("age and countdown", () => {
  const now = Date.parse("2026-11-19T22:00:00Z");
  assert.equal(age("2026-11-19T21:59:30Z", now), "now");
  assert.equal(age("2026-11-19T21:30:00Z", now), "30m");
  assert.equal(age("2026-11-19T16:00:00Z", now), "6h");
  assert.equal(age("2026-11-16T22:00:00Z", now), "3d");
  assert.equal(age(null, now), "");
  assert.equal(countdown(252), "4:12");
  assert.equal(countdown(null), "?");
  assert.equal(money(3.1), "$3.10");
  assert.equal(money(null), "?");
});

test("cli argv: actions are fixed arrays, repos switch on the flag", () => {
  assert.deepEqual(cli.pause(), ["panel", "--toggle-pause", "--json"]);
  assert.deepEqual(cli.retry("o/r#1"), ["retry", "o/r#1"]);
  assert.deepEqual(cli.repo("o/r", true), ["repos", "disable", "o/r"]);
  assert.deepEqual(cli.repo("o/r", false), ["repos", "enable", "o/r"]);
});

test("urls: only owner/name repos and github.com PR links pass", () => {
  assert.equal(pullsUrl("example-org/app"), "https://github.com/example-org/app/pulls");
  assert.equal(pullsUrl("a/b; rm -rf /"), null);
  assert.equal(pullsUrl("nope"), null);
  assert.equal(prUrl("https://github.com/o/r/pull/1"), "https://github.com/o/r/pull/1");
  assert.equal(prUrl("file:///etc/passwd"), null);
  assert.equal(prUrl("https://evil.example/o/r/pull/1"), null);
});

test("parseSnapshot rejects non-JSON and incomplete documents with a reason, never a zero", () => {
  assert.match(parseSnapshot("/Users/x/.cache/pr-autoreview.html").error, /update dotfiles/);
  assert.match(parseSnapshot('{"prs":[]}').error, /missing/);
  assert.equal(parseSnapshot(JSON.stringify(snap())).snap.prs.length, 4);
});

test("panelPath follows the bin symlink to the engine checkout", () => {
  assert.equal(panelPath("/h/bin/pr-autoreview", "/g/dotfiles/home/bin/pr-autoreview"), "/g/dotfiles/home/bin/pr_autoreview/panel.py");
  assert.equal(panelPath("/h/bin/pr-autoreview", "../g/pr-autoreview"), "/h/bin/../g/pr_autoreview/panel.py");
  assert.equal(panelPath("/x/bin/pr-autoreview", ""), "/x/bin/pr_autoreview/panel.py");
});

test("reviewPathOk accepts only .md files under the engine's reviews folder", () => {
  const home = "/Users/o";
  const ok = `${home}/.local/state/pr-autoreview/reviews/a-1.md`;
  assert.equal(reviewPathOk(ok, home), true);
  assert.equal(reviewPathOk(`${home}/.local/state/pr-autoreview/reviews/../../x.md`, home), false);
  assert.equal(reviewPathOk(`${home}/.ssh/id_rsa`, home), false);
  assert.equal(reviewPathOk(`${home}/.local/state/pr-autoreview/reviews/a.sh`, home), false);
  assert.equal(reviewPathOk(null, home), false);
});

test("findTab matches by name across spaces; miniStatus never turns an error into ok", () => {
  const spaces = [{ tabs: [{ id: "a", name: "x" }] }, { tabs: [{ id: "b", name: "PR review" }] }];
  assert.equal(findTab(spaces, "PR review").id, "b");
  assert.equal(findTab(spaces, "nope"), null);
  assert.deepEqual(miniStatus("DM", { live: true }), { text: "DM ok", tone: "done" });
  assert.deepEqual(miniStatus("DM", { live: false }), { text: "DM paused", tone: "dim" });
  assert.equal(miniStatus("DM", { live: true, intake_error: "intake run rc 1" }).tone, "blocked");
  assert.equal(miniStatus("Team", { error: "boom" }).text, "Team boom");
  assert.equal(miniStatus("Team", undefined).tone, "blocked");
});

test("a typed repo prefix plus number finds the PR (apps2053)", () => {
  const rows = viewRows({ prs: [{ ...pr(2053, "DONE"), repo: "example-org/fixture-apps" }, pr(7, "DONE")], repos: [], runs: [], counts: {} }, "all");
  assert.deepEqual(filterRows(rows, "apps2053").map((r) => r.pr.number), [2053]);
});

test("the guard mod carries identical copies of engine.js and rules.js, and a mod.json that opens its own window", () => {
  const read = (dir, file) => readFileSync(new URL(`../${dir}/${file}`, import.meta.url), "utf8");
  for (const file of ["engine.js", "rules.js"]) assert.equal(read("pr-review-guard", file), read("pr-review", file), file);
  const guard = JSON.parse(read("pr-review-guard", "mod.json"));
  assert.equal(guard.place, "none");
  assert.equal(guard.focusable, undefined);
  assert.deepEqual(guard.overlay, { kind: "window", key: "pr-review-guard", keep: true, frame: "none", width: 1, height: 1, at: { x: 0, y: 0 } });
  const board = JSON.parse(read("pr-review", "mod.json"));
  assert.equal(board.focusable, true);
  assert.equal(board.overlay, undefined);
});

test("running view lists only reviews in progress, outside the sidebar views", () => {
  const withRun = { ...snap(), prs: [...snap().prs, pr(5, "RUNNING")] };
  assert.deepEqual(viewRows(withRun, "running").map((r) => r.pr.number), [5]);
  assert.equal(viewRows(snap(), "running").length, 0);
  assert.equal(VIEWS.includes("running"), false);
  assert.equal(VIEW_LABEL.running, "Reviewing now");
});

test("nextView cycles the sidebar, and leaves Reviewing now at the list's ends", () => {
  assert.equal(nextView("needs", 1), "all");
  assert.equal(nextView("needs", -1), "setup");
  assert.equal(nextView("setup", 1), "needs");
  assert.equal(nextView("running", 1), "needs");
  assert.equal(nextView("running", -1), "setup");
});

test("Refresh (sync) gets a longer exec timeout than a plain read", () => {
  assert.equal(execTimeout(cli.read()), EXEC_MS);
  assert.equal(execTimeout(cli.pause()), EXEC_MS);
  assert.equal(execTimeout(cli.sync()), SYNC_MS);
  assert.ok(SYNC_MS > EXEC_MS);
});

test("an exec timeout is shown as a plain sentence, any other throw keeps its text", () => {
  const timeout = new Error("`herdr.exec`: /Users/me/bin/pr-autoreview took too long");
  assert.equal(execFailure(timeout, 120000), "engine took longer than 120s; try again");
  assert.match(execFailure(new Error("spawn ENOENT"), 20000), /^could not run engine: .*spawn ENOENT/);
});

const withReview = (review) => ({ ...snap(), review });
const lekker = { command: "olko-github-pr:lekker-review", source: "plugin olko-github-pr", description: "FAANG-quality PR review", tested: true,
  params: [{ id: "pos0", kind: "choice", flag: null, options: ["scan", "deep"] }, { id: "base", kind: "text", flag: "--base" }, { id: "crossvendor", kind: "flag", flag: "--crossvendor" }] };

test("setup rows: default first, then repos with their own setting, then the rest alphabetically", () => {
  const rows = viewRows(withReview({ default: null, repos: { "example-org/zeta": { skill: "x:other", model: "opus", params: { deep: true } } } }), "setup");
  assert.deepEqual(rows.map((r) => r.scope), ["default", "example-org/zeta", "example-org/alpha", "example-org/helm"]);
  assert.equal(describeSetting(rows[1].setting), "other · opus · deep");
  assert.deepEqual(actionsFor(rows[0]).map((a) => a.id), ["edit"]);
  assert.deepEqual(actionsFor(rows[1]).map((a) => [a.id, a.label]), [["edit", "Edit"], ["reset", "Use default"]]);
  assert.equal(viewCount(withReview({ default: BUILTIN_SETTING, repos: { a: {} } }), "setup"), 2);
  assert.equal(overrideCount(snap()), 0);
  assert.equal(actionsFor(setupRows(withReview({ default: BUILTIN_SETTING, repos: {} }))[0])[1].label, "Use built-in");
});

test("setup rows are searchable by skill and by whether they override", () => {
  const rows = viewRows(withReview({ default: null, repos: { "example-org/zeta": { skill: "x:other", model: "opus" } } }), "setup");
  assert.deepEqual(filterRows(rows, "other").map((r) => r.scope), ["example-org/zeta"]);
  assert.deepEqual(filterRows(rows, "override").map((r) => r.scope), ["example-org/zeta"]);
});

test("the form starts from the saved setting, else what the scope inherits, else the built-in", () => {
  assert.deepEqual(formFor(null, null), { skill: BUILTIN_SETTING.skill, model: "sonnet", params: {}, extra: "", source: null, prefix: "", suffix: "" });
  assert.deepEqual(formFor(null, { skill: "x:a", model: "haiku", params: { p: 1 } }), { skill: "x:a", model: "haiku", params: { p: 1 }, extra: "", source: null, prefix: "", suffix: "" });
  const own = { skill: "x:b", params: { q: "v" } };
  assert.deepEqual(formFor(own, { skill: "x:a" }), { skill: "x:b", model: "sonnet", params: { q: "v" }, extra: "", source: null, prefix: "", suffix: "" });
});

test("extra arguments: trimmed, cleared by a new skill, sent only when set, shown in the preview and the summary", () => {
  const form = setExtra(formFor(null, null), "  --comment hi ");
  assert.equal(form.extra, "--comment hi");
  assert.equal(chooseSkill(form, "x:other").extra, "");
  assert.equal(chooseSkill(form, form.skill).extra, "--comment hi");
  assert.deepEqual(toPayload(form), { skill: form.skill, model: "sonnet", params: {}, extra: "--comment hi" });
  assert.equal("extra" in toPayload(setExtra(form, "")), false);
  assert.equal(commandPreview(setParam(form, "pos0", "deep"), lekker), "/olko-github-pr:lekker-review <PR link> deep --comment hi");
  assert.equal(describeSetting({ skill: "a:b", model: "opus", params: {}, extra: "--comment hi" }), "b · opus · --comment hi");
  assert.equal(formFor({ skill: "x:b", extra: "--tone kind" }, null).extra, "--tone kind");
});

test("form edits return new values: a new skill drops the old params, empty values are removed", () => {
  const form = formFor(null, null);
  const withParams = setParam(setParam(form, "pos0", "deep"), "crossvendor", true);
  assert.deepEqual(withParams.params, { pos0: "deep", crossvendor: true });
  assert.deepEqual(form.params, {});
  assert.deepEqual(setParam(withParams, "pos0", "").params, { crossvendor: true });
  assert.deepEqual(setParam(withParams, "crossvendor", false).params, { pos0: "deep" });
  assert.equal(chooseSkill(withParams, form.skill), withParams);
  assert.deepEqual(chooseSkill(withParams, "x:other").params, {});
  assert.equal(setModel(form, "opus").model, "opus");
  assert.deepEqual(toPayload(withParams), { skill: form.skill, model: "sonnet", params: { pos0: "deep", crossvendor: true } });
});

test("a pinned version offers its own fields; flags are split out so several can be on at once", () => {
  const installed = { hint: "[ticket] [a|b]", params: [{ id: "pos0", kind: "text", flag: null, label: "ticket" }, { id: "pos1", kind: "choice", flag: null, label: "mode", options: ["a", "b"] }] };
  const pinnedFields = [
    { id: "pos0", kind: "text", flag: null, label: "ticket" },
    { id: "base", kind: "text", flag: "--base", label: "--base", hint: "<ref>" },
    { id: "quick", kind: "flag", flag: "--quick", label: "--quick" },
    { id: "strict", kind: "flag", flag: "--strict", label: "--strict" },
  ];
  const pinned = { params: pinnedFields, hint: "[ticket] [--base <ref>] [--quick] [--strict]" };
  const source = { pr: "example-org/plugins#104", sha: "0".repeat(40) };
  const form = { ...formFor(null, null), skill: "acme:code-review", source };
  // the first free-text positional is the PR link's slot, so it is never offered; a positional choice still is
  assert.deepEqual(formFields(form, installed, pinned).map((f) => f.id), ["base", "quick", "strict"]);
  assert.deepEqual(formFields(form, installed, null).map((f) => f.id), ["pos1"]); // engine did not say: installed copy
  assert.deepEqual(formFields({ ...form, source: null }, installed, pinned).map((f) => f.id), ["pos1"]); // unpinned ignores a stale pin
  assert.deepEqual(formFields(form, null, null), []);

  const { flags, values } = splitFields(formFields(form, installed, pinned));
  assert.deepEqual(flags.map((f) => f.id), ["quick", "strict"]);
  assert.deepEqual(values.map((f) => f.id), ["base"]);

  const both = setParam(setParam(setParam(form, "quick", true), "strict", true), "base", "main");
  assert.equal(commandPreview(both, { params: pinnedFields }), "/acme:code-review <PR link> --base main --quick --strict  ·  from plugins#104@0000000");
  // back to the installed copy: params it does not offer are dropped, so Save cannot send them
  assert.deepEqual(keepParams(setParam(both, "pos1", "a"), formFields({ ...both, source: null }, installed, pinned)).params, { pos1: "a" });
  assert.deepEqual(both.params, { quick: true, strict: true, base: "main" });
});

test("only the PR link's slot is hidden: later positionals stay, and a hint with its own <target> hides none", () => {
  const text = (id) => ({ id, kind: "text", flag: null, label: id });
  const two = { hint: "[ticket] [note]", params: [text("pos0"), text("pos1")] };
  assert.deepEqual(formFields(formFor(null, null), two, null).map((f) => f.id), ["pos1"]);
  const targeted = { hint: "<pr-url | branch [ref]> [note] [--base <ref>]", params: [text("pos1")] };
  assert.deepEqual(formFields(formFor(null, null), targeted, null).map((f) => f.id), ["pos1"]);
});

test("saved params wait until a pin's fields are known, and a choice keeps only an offered value", () => {
  const source = { pr: "example-org/plugins#104", sha: "0".repeat(40) };
  const form = { ...formFor(null, null), source };
  assert.equal(fieldsKnown(form, null), false); // pinned, engine not answered yet: do not prune
  assert.equal(fieldsKnown(form, { params: [] }), true);
  assert.equal(fieldsKnown({ ...form, source: null }, null), true);

  const mode = { id: "mode", kind: "choice", flag: "--mode", label: "--mode", options: ["fast"] };
  const quick = { id: "quick", kind: "flag", flag: "--quick", label: "--quick" };
  const saved = { ...form, params: { mode: "deep", quick: true } };
  assert.deepEqual(keepParams(saved, [mode, quick]).params, { quick: true }); // "deep" is no longer an option
  assert.deepEqual(keepParams({ ...saved, params: { mode: "fast" } }, [mode]).params, { mode: "fast" });
});

test("prefix and suffix prompts: trimmed, kept across a skill change, sent only when set, named in the summary", () => {
  const form = setPrompt(setPrompt(formFor(null, null), "prefix", "  Read the ticket first. \n"), "suffix", "Rate each fix P0-P4.\nAdd a Why.");
  assert.deepEqual(PROMPT_KEYS, ["prefix", "suffix"]);
  assert.equal(form.prefix, "Read the ticket first.");
  assert.equal(chooseSkill(form, "acme:other").suffix, "Rate each fix P0-P4.\nAdd a Why."); // yours, not the skill's
  assert.deepEqual(toPayload(form), { skill: form.skill, model: "sonnet", params: {}, prefix: "Read the ticket first.", suffix: "Rate each fix P0-P4.\nAdd a Why." });
  assert.equal("prefix" in toPayload(setPrompt(form, "prefix", "  ")), false);
  assert.equal(formFor({ skill: "acme:x", suffix: "s" }, null).suffix, "s");
  assert.equal(formFor(null, null).prefix, "");
  assert.match(describeSetting(toPayload(form)), /prefix prompt · suffix prompt/);
  assert.equal(commandPreview(form, lekker), "/olko-github-pr:lekker-review <PR link>"); // never typed after the skill
});

test("the command preview lists params in the skill's order, like the engine will", () => {
  const form = setParam(setParam(setParam(formFor(null, null), "crossvendor", true), "base", "main"), "pos0", "deep");
  assert.equal(commandPreview(form, lekker), "/olko-github-pr:lekker-review <PR link> deep --base main --crossvendor");
  assert.equal(commandPreview(formFor(null, null), lekker), "/olko-github-pr:lekker-review <PR link>");
});

test("skill search matches name, source and description", () => {
  const skills = [lekker, { command: "my-review", source: "user", description: "style checker", params: [] }];
  assert.deepEqual(filterSkills(skills, "style").map((s) => s.command), ["my-review"]);
  assert.deepEqual(filterSkills(skills, "faang").map((s) => s.command), [lekker.command]);
  assert.equal(filterSkills(skills, " ").length, 2);
});

test("the skill list shows only skills that take a PR, until all are asked for or searched; the chosen one stays", () => {
  const pr = { command: "a:pr", takes_pr: true }, local = { command: "a:local", takes_pr: false }, old = { command: "a:old" };
  const skills = [pr, local, old];
  assert.deepEqual(filterSkills(skills, "").map((s) => s.command), ["a:pr", "a:old"]);
  assert.deepEqual(filterSkills(skills, "", { keep: "a:local" }).map((s) => s.command), ["a:pr", "a:local", "a:old"]);
  assert.equal(filterSkills(skills, "", { all: true }).length, 3);
  assert.deepEqual(filterSkills(skills, "local").map((s) => s.command), ["a:local"]);
  assert.equal(hiddenSkills(skills), 1);
  assert.equal(hiddenSkills(skills, "a:local"), 0);
});

test("why sections: reasons with causes and next steps, then guard denials, then log evidence", () => {
  const sections = whySections({
    status: "FAILED", attempts: 2, skill: "x:other-review", model: "sonnet", args: ["deep"], last_run_at: null,
    reasons: [{ reason: "exit 1", meaning: "Process ended.", causes: ["bad arg"], next: ["fix it"] }], other_reasons: ["odd"],
    guard_denials: 2, evidence: [{ label: "guard denied", text: "curl" }, { label: "guard denied", text: "wget" }],
    run_dir: "/r", log_path: "/l", log_missing: false,
  });
  assert.deepEqual(sections.map((s) => s.title), ["failed · attempt 2", "exit 1", "odd", "2 guard denial(s)", "From the log: guard denied"]);
  assert.deepEqual(sections[0].lines, ["Ran other-review · sonnet · deep"]);
  assert.deepEqual(sections[1].lines, ["Process ended.", "Could be: bad arg", "Do: fix it"]);
  assert.deepEqual(sections[4].lines, ["curl", "wget"]);
});

test("why says so when there is no log, and when the log file is gone", () => {
  const base = { status: "FAILED", attempts: 1, skill: "s", model: "m", reasons: [], evidence: [] };
  assert.equal(whySections({ ...base, run_dir: null }).at(-1).title, "No run log");
  assert.equal(whySections({ ...base, run_dir: "/r", log_missing: true, log_path: "/l" }).at(-1).title, "Log missing");
});

test("a log is opened only from the engine's logs folder", () => {
  const home = "/Users/me";
  assert.equal(logPathOk(`${home}/.local/state/pr-autoreview/logs/o+r-1-abc-1.log`, home), true);
  assert.equal(logPathOk(`${home}/.local/state/pr-autoreview/logs/../state.json`, home), false);
  assert.equal(logPathOk(`${home}/.local/state/pr-autoreview/logs/x.md`, home), false);
  assert.equal(logPathOk("/etc/passwd", home), false);
  assert.equal(logPathOk(null, home), false);
});

test("engine argv for the new commands never goes through a shell string", () => {
  assert.deepEqual(cli.reviewConfig(), ["review-config"]);
  assert.deepEqual(cli.saveReview("o/r", { skill: "s", params: { a: "x y" } }), ["review-config", "set", "o/r", '{"skill":"s","params":{"a":"x y"}}']);
  assert.deepEqual(cli.clearReview("default"), ["review-config", "clear", "default"]);
  assert.deepEqual(cli.why("o/r#1"), ["why", "o/r#1"]);
});

test("pinned skill source: labels, links, form round trip and the confirmation lines", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const source = { pr: "example-org/plugins#104", sha };
  assert.equal(sourceLabel(source), "plugins#104@0123456");
  assert.equal(sourceLabel({ pr: "x", sha }), "");
  assert.equal(sourceLabel(null), "");
  assert.equal(parsePrRef("https://github.com/example-org/plugins/pull/104"), "example-org/plugins#104");
  assert.equal(parsePrRef(" https://github.com/o/r/pull/7/files "), "o/r#7");
  assert.equal(parsePrRef("o/r#7"), "o/r#7");
  assert.equal(parsePrRef("https://evil.example/o/r/pull/7"), null);
  assert.equal(parsePrRef("o/r 7"), null);
  assert.equal(parsePrRef("https://github.com/example-org/plugins/stack/7"), "https://github.com/example-org/plugins/stack/7");
  assert.equal(parsePrRef("https://github.com/o/r/stack/9?x=1"), "https://github.com/o/r/stack/9");
  assert.equal(prRefUrl("o/r#7"), "https://github.com/o/r/pull/7");

  const saved = { skill: "acme:code-review", model: "opus", params: {}, source };
  const form = formFor(saved, null);
  assert.deepEqual(form.source, source);
  assert.deepEqual(formFor(null, saved).source, source, "an inherited pin is kept, so Save does not silently drop it");
  assert.deepEqual(toPayload(form).source, source);
  assert.equal(toPayload(setSource(form, null)).source, undefined);
  assert.equal(chooseSkill(form, "other:review").source, null, "a pin was resolved for one skill");
  assert.equal(chooseSkill(form, form.skill).source, source);
  assert.equal(describeSetting(saved), "code-review · opus · from plugins#104@0123456");
  assert.match(commandPreview(form, null), /from plugins#104@0123456$/);
  assert.match(whySections({ status: "FAILED", skill: "acme:code-review", model: "opus", source })[0].lines[0], /from plugins#104@0123456/);

  const preview = {
    pr: source.pr, sha, short: "0123456", title: "add a scorer step", state: "OPEN", trunk: "main",
    stack: [{ number: 101 }, { number: 102 }, { number: 103 }, { number: 104 }], stacked_on_top: [{ number: 105 }, { number: 106 }],
    skill_dir: "/c/sources/x/sha/plugins/acme/skills/code-review",
  };
  assert.deepEqual(pinLines(preview), [
    "example-org/plugins#104 @ 0123456 · add a scorer step",
    "Stack: main → #101 → #102 → #103 → #104  (this commit includes every PR below it)",
    "Skill found at plugins/acme/skills/code-review",
    "Not included: #105, #106 are stacked on top; pin the top PR to include them.",
  ]);
  assert.equal(pinLines({ ...preview, stacked_on_top: [] }).length, 3);
  assert.equal(pinLines({ ...preview, from_stack: { number: 7, prs: [1, 2, 3] } })[0], "From stack 7 (3 PRs): pinned its top PR");
  assert.deepEqual(setSource(form, preview).source, source, "only pr and sha are saved");
  assert.deepEqual(cli.previewSource("acme:code-review", "o/r#1"), ["review-config", "preview-source", "acme:code-review", "o/r#1"]);
  assert.equal(execTimeout(cli.previewSource("a:b", "o/r#1")), SYNC_MS);
});

test("design: the action exists only with design_state, and maps enabled, glow and reason", () => {
  const row = (ds) => ({ kind: "pr", key: "k", pr: pr(1, "DONE", ds === undefined ? {} : { design_state: ds }) });
  const find = (r) => actionsFor(r).find((a) => a.id === "design");
  assert.equal(find(row(undefined)), undefined);
  assert.equal(find(row(null)), undefined);
  assert.deepEqual(find(row(design("suggested"))), { id: "design", label: "Design check (suggested)", disabled: false, glow: true, reason: "reason for suggested" });
  assert.deepEqual(find(row(design("available"))), { id: "design", label: "Design check", disabled: false, glow: false, reason: "reason for available" });
  for (const state of ["queued", "running", "review-running", "locked-draft", "locked-open", "locked-no-change", "failed"]) {
    const a = find(row(design(state)));
    assert.deepEqual([a.disabled, a.glow, a.reason], [true, false, `reason for ${state}`], state);
  }
  // the engine's flags win over the state name; a glow on a blocked button is never drawn
  assert.equal(find(row(design("available", { enabled: false }))).disabled, true);
  assert.equal(find(row(design("suggested", { enabled: false }))).glow, false);
  assert.equal(find(row(design("available", { glow: true }))).glow, true);
  assert.equal(find(row({ state: "available" })).disabled, true);  // no `enabled`: blocked, not guessed open
  assert.equal(find(row({ state: "available", enabled: true })).reason, "");
  // Enter stays on Open; the Design button is never the primary action
  assert.equal(actionsFor(row(design("suggested"))).find((a) => a.primary).id, "open");
});

test("design: leftmost slot, its own icon, no action on rows that are not PRs", () => {
  const withDesign = { kind: "pr", key: "k", pr: pr(1, "FAILED", { design_state: design("suggested") }) };
  const slots = slotActions(withDesign, actionsFor(withDesign));
  assert.deepEqual(slots.map((a) => a?.id ?? null), ["design", "retry", null, "why", "approve", "open"]);
  const without = { kind: "pr", key: "k", pr: pr(1, "FAILED") };
  assert.deepEqual(slotActions(without, actionsFor(without)).map((a) => a?.id ?? null), [null, "retry", null, "why", "approve", "open"]);
  assert.equal(actionIcon({ id: "design", label: "Design check" }), "design");
  assert.ok(existsSync(new URL("./icons/design.svg", import.meta.url)));
  const others = [...viewRows(snap(), "repos"), ...viewRows(snap(), "runs"), ...setupRows(snap()), addRow(snap(), "example-org/brand-new")];
  for (const r of others) assert.ok(!actionsFor({ ...r, pr: { design_state: design("suggested") } }).some((a) => a.id === "design"), r.kind);
  assert.deepEqual(cli.design("example-org/app#7"), ["design", "example-org/app#7"]);
});

test("row icons: every action a row offers lands in a slot with an icon file, and slots line up across rows", () => {
  const statuses = ["READY", "HUMAN_NEEDED", "COLLISION", "DONE", "FAILED", "QUEUED", "RUNNING", "NEW_COMMITS_SINCE_YOUR_REVIEW"];
  const rows = [
    ...viewRows({ ...snap(), prs: statuses.map((st, i) => pr(i + 1, st, { review_file: i % 2 ? "/tmp/r.md" : null, ...(i % 3 ? { design_state: design("available") } : {}) })) }, "all"),
    ...viewRows({ ...snap(), repos: [...snap().repos, { repo: "example-org/new", off: false, added: true }] }, "repos"),
    addRow(snap(), "example-org/brand-new"), { kind: "run", run: { pr_id: "example-org/app#3", error: true } }, { kind: "run", run: { pr_id: "x/y#1" } },
    ...setupRows({ ...snap(), review: { default: BUILTIN_SETTING, repos: { "example-org/zeta": BUILTIN_SETTING } } }),
  ];
  for (const row of rows) {
    for (const armed of [null, row.pr?.id]) {
      const actions = actionsFor(row, { armed });
      const slots = slotActions(row, actions);
      assert.deepEqual(slots.filter(Boolean).map((a) => a.id).sort(), actions.map((a) => a.id).sort(), `${row.kind} ${row.pr?.status ?? ""}`);
      for (const a of actions) assert.ok(existsSync(new URL(`./icons/${actionIcon(a)}.svg`, import.meta.url)), actionIcon(a));
    }
  }
  const prRows = rows.filter((r) => r.kind === "pr");
  assert.ok(prRows.every((r) => slotActions(r, actionsFor(r)).length === 6));
  const column = { design: 0, retry: 1, rerun: 1, review: 2, why: 3, approve: 4, open: 5 };
  for (const r of prRows) {
    for (const armed of [null, r.pr.id]) {
      slotActions(r, actionsFor(r, { armed })).forEach((a, n) => { if (a) assert.equal(n, column[a.id], `${r.pr.status} ${a.id}`); });
    }
  }
  assert.equal(actionIcon({ id: "toggle", label: "Watch" }), "watch");
  assert.equal(actionIcon({ id: "toggle", label: "Ignore" }), "ignore");
});

test("PR subtitle: status and reasons come before the author and age, so truncation keeps why", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const failed = { status: "FAILED", reasons: ["pinned skill source did not load"], review_source: { pr: "o/plugins#9", sha }, author: "a", updated_at: "2026-12-01T11:53:00Z" };
  assert.equal(prSubtitle(failed, now), "failed · pinned skill source did not load · skill from plugins#9@0123456 · @a · 7m");
  assert.equal(prSubtitle({ status: "NEW_COMMITS_SINCE_YOUR_REVIEW", author: "b", updated_at: "2026-12-01T11:53:00Z" }, now), "new commits · @b · 7m");
  assert.equal(prSubtitle({ status: "QUEUED" }, now), "queued · @?");
  const checked = { status: "DONE", author: "b", reasons: ["r"], design_state: { result: "design check ran: not a shared package, nothing to post" } };
  assert.equal(prSubtitle(checked, now), "done · r · design check ran: not a shared package, nothing to post · @b");
  assert.equal(prSubtitle({ ...checked, design_state: { state: "available" } }, now), "done · r · @b");
  assert.equal(prSubtitle({ ...checked, design_state: { result: 7 } }, now), "done · r · @b");
});

test("re-run: the engine's own list decides, an engine without one gets the finished statuses", () => {
  const row = viewRows({ ...snap(), prs: [pr(1, "NEW_COMMITS_SINCE_YOUR_REVIEW")] }, "all")[0];
  const offers = (s) => actionsFor(row, { rerunnable: rerunnableOf(s) }).some((a) => a.id === "rerun");
  assert.equal(offers({ ...snap() }), false);
  assert.equal(offers({ ...snap(), rerunnable: ["DONE", "NEW_COMMITS_SINCE_YOUR_REVIEW"] }), true);
  assert.equal(offers({ ...snap(), rerunnable: "NEW_COMMITS_SINCE_YOUR_REVIEW" }), false);
  assert.equal(offers(null), false);
});

test("repos: a full owner/repo or GitHub link in the filter offers to add it, unless it is listed", () => {
  for (const typed of ["example-org/new-svc", " example-org/new-svc ", "https://github.com/example-org/new-svc",
    "github.com/example-org/new-svc.git", "https://github.com/example-org/new-svc/pulls?q=1"]) {
    assert.equal(repoFromInput(typed), "example-org/new-svc", typed);
  }
  for (const typed of ["", "new-svc", "example-org/", "a/b/c", "example-org/new svc", "https://gitlab.com/a/b"]) {
    assert.equal(repoFromInput(typed), null, typed);
  }
  assert.equal(addRow(snap(), "example-org/ZETA"), null, "already listed, any case");
  const rows = boardRows(snap(), "repos", "example-org/new-svc");
  assert.deepEqual(rows.map((r) => r.kind), ["add"]);
  assert.deepEqual(actionsFor(rows[0]).map((a) => [a.id, Boolean(a.primary)]), [["add", true]]);
  assert.deepEqual(boardRows(snap(), "repos", "example-org/zeta").map((r) => r.kind), ["repo"]);
  assert.deepEqual(boardRows(snap(), "all", "example-org/new-svc"), [], "only the Repos view adds");
  assert.deepEqual(cli.addRepo("o/r"), ["repos", "add", "o/r"]);
  assert.deepEqual(cli.removeRepo("o/r"), ["repos", "remove", "o/r"]);
});

test("repos: only a repo added by hand can be removed, and Enter still only opens its PRs", () => {
  const added = viewRows({ ...snap(), repos: [{ repo: "example-org/new", off: false, added: true }] }, "repos")[0];
  assert.deepEqual(actionsFor(added).map((a) => a.id), ["pulls", "toggle", "remove"]);
  assert.equal(actionsFor(added).find((a) => a.primary).id, "pulls");
  assert.ok(!actionsFor(viewRows(snap(), "repos")[0]).some((a) => a.id === "remove"));
});

test("approve: on every PR not queued or running, never Enter, dimmed while it is in flight", () => {
  const statuses = ["READY", "HUMAN_NEEDED", "COLLISION", "DONE", "FAILED", "NEW_COMMITS_SINCE_YOUR_REVIEW", "QUEUED", "RUNNING"];
  const rows = viewRows({ ...snap(), prs: statuses.map((st, i) => pr(i + 1, st)) }, "all");
  const find = (r, approvals) => actionsFor(r, { approvals }).find((a) => a.id === "approve");
  assert.deepEqual(rows.filter((r) => find(r)).map((r) => r.pr.status).sort(), statuses.slice(0, 6).sort());
  const row = rows.find((r) => r.pr.status === "DONE");
  assert.deepEqual([find(row).disabled, find(row).label], [false, "Approve on GitHub"]);
  const busy = find(row, { [row.pr.id]: { state: "pending", message: "" } });
  assert.deepEqual([busy.disabled, busy.label], [true, "Approving…"]);
  const failed = find(row, { [row.pr.id]: { state: "failed", message: "it is merged" } });
  assert.deepEqual([failed.disabled, failed.reason], [false, "last try failed: it is merged"]);
  assert.equal(actionsFor(row).find((a) => a.primary).id, "open");
  assert.equal(actionIcon({ id: "approve" }), "approve");
  assert.ok(existsSync(new URL("./icons/approve.svg", import.meta.url)));
  for (const r of [...viewRows(snap(), "repos"), ...viewRows(snap(), "runs"), ...setupRows(snap())]) assert.ok(!actionsFor(r).some((a) => a.id === "approve"), r.kind);
});

test("approve all: the list as shown, minus busy PRs and ones in flight; Needs you only", () => {
  const rows = viewRows({ ...snap(), prs: [pr(1, "NEW_COMMITS_SINCE_YOUR_REVIEW"), pr(2, "RUNNING"), pr(3, "HUMAN_NEEDED"), pr(4, "FAILED")] }, "all");
  const ids = rows.map((r) => r.pr.id);
  const busy = rows.find((r) => r.pr.status === "RUNNING").pr.id;
  assert.deepEqual(approveTargets(rows).sort(), ids.filter((id) => id !== busy).sort());
  const inFlight = ids.find((id) => id !== busy);
  assert.ok(!approveTargets(rows, { [inFlight]: { state: "pending" } }).includes(inFlight));
  assert.ok(approveTargets(rows, { [inFlight]: { state: "failed", message: "x" } }).includes(inFlight));
  assert.deepEqual(approveTargets([...viewRows(snap(), "repos"), addRow(snap(), "example-org/brand-new")]), []);
  assert.deepEqual([...APPROVE_ALL_VIEWS], ["needs"]);
});

test("approve: the engine's answer becomes a state per PR and one status line", () => {
  const a = "example-org/app#1", b = "example-org/web#2";
  const one = approveOutcome([a], { data: { results: { [a]: { ok: true, message: "approved at 1234abc" } } } });
  assert.deepEqual(one, { states: { [a]: { state: "ok", message: "approved at 1234abc" } }, note: { text: "Approved app#1", tone: "done" } });
  const mixed = approveOutcome([a, b], { data: { results: { [a]: { ok: true, message: "approved" }, [b]: { ok: false, message: "you have an unsent draft review on it" } } } });
  assert.deepEqual(mixed.states[b], { state: "failed", message: "you have an unsent draft review on it" });
  assert.deepEqual(mixed.note, { text: "Approved 1 of 2 · 1 not approved, reason on its row", tone: "blocked" });
  assert.deepEqual(approveOutcome([b], { data: { results: { [b]: { ok: false, message: "it is merged" } } } }).note, { text: "Not approved web#2: it is merged", tone: "blocked" });
  // a PR the engine did not answer for is a failure, never a silent success
  assert.deepEqual(approveOutcome([a, b], { data: { results: { [a]: { ok: true } } } }).states[b], { state: "failed", message: "no answer for this PR" });
  // the call itself failed (timeout, old engine): every PR failed, and the line says to check GitHub before retrying
  const broken = approveOutcome([a, b], { error: "engine took longer than 40s; try again" });
  assert.deepEqual(Object.values(broken.states).map((s) => s.state), ["failed", "failed"]);
  assert.match(broken.note.text, /^Not approved: engine took longer than 40s; try again\. Refresh to check GitHub/);
  assert.equal(approveLabel({ state: "pending" }), "approving…");
  assert.equal(approveLabel({ state: "failed", message: "it is merged" }), "not approved: it is merged");
  assert.equal(approveLabel(undefined), "");
});

test("approve: a failure the engine says you can answer becomes a yes/no question", () => {
  const a = "example-org/app#1";
  const draft = approveOutcome([a], { data: { results: { [a]: { ok: false, message: "your unsent draft review is on it; send or delete that draft first", ask: "discard_draft" } } } });
  assert.equal(draft.states[a].ask, "discard_draft");
  assert.equal(approveQuestion(a, draft.states[a]), "Approve app#1 and discard your unsent draft review? Its comments are deleted.");
  const limit = approveOutcome([a], { data: { results: { [a]: { ok: false, message: "gh: API rate limit exceeded", ask: "retry" } } } });
  assert.equal(approveQuestion(a, limit.states[a]), "Approving app#1 failed (gh: API rate limit exceeded). Try again?");
  const plain = approveOutcome([a], { data: { results: { [a]: { ok: false, message: "it is merged" } } } });
  assert.deepEqual(plain.states[a], { state: "failed", message: "it is merged" });
  assert.equal(approveQuestion(a, plain.states[a]), null);
  assert.equal(approveOutcome([a], { data: { results: { [a]: { ok: false, message: "x", ask: "rm -rf" } } } }).states[a].ask, undefined);
  assert.deepEqual(cli.approve([a], { discardDraft: true }), ["approve", "--json", "--discard-draft", a]);
  assert.equal(execTimeout(cli.approve([a], { discardDraft: true })), EXEC_MS + APPROVE_MS_PER_PR);
});

test("approve: argv and a time limit that grows with the number of PRs", () => {
  assert.deepEqual(cli.approve(["o/r#1", "o/r#2"]), ["approve", "--json", "o/r#1", "o/r#2"]);
  assert.equal(execTimeout(cli.approve(["o/r#1"])), EXEC_MS + APPROVE_MS_PER_PR);
  assert.equal(execTimeout(cli.approve(["o/r#1", "o/r#2", "o/r#3"])), EXEC_MS + 3 * APPROVE_MS_PER_PR);
});

test("approve: a PR you already approved at its current commit shows a dimmed button and is left out of Approve all", () => {
  const rows = viewRows({ ...snap(), prs: [pr(1, "DONE", { approved: true }), pr(2, "NEW_COMMITS_SINCE_YOUR_REVIEW", { approved: false }), pr(3, "DONE")] }, "all");
  const byNum = (n) => rows.find((r) => r.pr.number === n);
  const a = actionsFor(byNum(1)).find((x) => x.id === "approve");
  assert.deepEqual([a.disabled, a.settled, a.label, a.reason], [true, true, "Approved", "you already approved this commit"]);
  assert.equal(actionsFor(byNum(2)).find((x) => x.id === "approve").disabled, false);
  assert.equal(actionsFor(byNum(3)).find((x) => x.id === "approve").disabled, false);  // an older engine sends no field
  assert.deepEqual(approveTargets(rows).sort(), [byNum(2).pr.id, byNum(3).pr.id].sort());
});

test("paste: full PR links become refs in order without repeats; bare refs and other links do not", () => {
  const text = "please look at https://github.com/example-org/web/pull/12, and\nhttps://www.github.com/example-org/api/pull/7/files and https://github.com/example-org/web/pull/12#discussion_r1";
  assert.deepEqual(pastedPrRefs(text), ["example-org/web#12", "example-org/api#7"]);
  assert.deepEqual(pastedPrRefs("example-org/web#12"), []);
  assert.deepEqual(pastedPrRefs("https://github.com/example-org/web/issues/3 https://github.com/example-org/web"), []);
  assert.equal(queueRow("web#12"), null);
  assert.deepEqual(queueRow("https://github.com/example-org/web/pull/12").refs, ["example-org/web#12"]);
});

test("paste: the queue row leads every view and replaces the add-repo row", () => {
  const q = "https://github.com/example-org/web/pull/12 https://github.com/example-org/api/pull/7";
  for (const view of VIEWS) {
    const rows = boardRows(snap(), view, q);
    assert.equal(rows[0].kind, "queue", view);
    assert.ok(!rows.some((r) => r.kind === "add"), view);
  }
  assert.equal(boardRows(snap(), "repos", "https://github.com/example-org/web/pull/12")[0].kind, "queue");
  assert.equal(boardRows(snap(), "repos", "https://github.com/example-org/web")[0].kind, "add");
  const row = boardRows(snap(), "needs", q)[0];
  assert.deepEqual(actionsFor(row, {}).map((a) => [a.id, a.primary]), [["queue", true]]);
  assert.deepEqual(slotActions(row, actionsFor(row, {})).map((a) => a.id), ["queue"]);
  assert.equal(actionIcon(actionsFor(row, {})[0]), "add");
  assert.ok(existsSync(new URL("./icons/add.svg", import.meta.url)));
});

test("paste: the queue command is `add` with the refs, on the sync timeout", () => {
  assert.deepEqual(cli.queue(["example-org/web#12", "example-org/api#7"]), ["add", "example-org/web#12", "example-org/api#7"]);
  assert.equal(execTimeout(cli.queue(["example-org/web#12"])), SYNC_MS);
});

test("paste: each answer gets a tone; the note counts what is queued or in progress", () => {
  assert.equal(outcomeTone("queued"), "done");
  assert.equal(outcomeTone("reviewing now"), "done");
  assert.equal(outcomeTone("already queued (since 10:02)"), "done");
  assert.equal(outcomeTone("already running"), "done");
  assert.equal(outcomeTone("accepted; the next tick queues it"), "done");
  assert.equal(outcomeTone("accepted, but the sync did not queue it (DONE)"), "working");
  assert.equal(outcomeTone("already reviewed at abc1234; use `pr-autoreview rerun example-org/web#12`"), "dim");
  assert.equal(outcomeTone("rejected: merged"), "blocked");
  assert.equal(outcomeTone("something new"), "blocked");

  const refs = ["example-org/web#12", "example-org/api#7"];
  const r = queueReport(refs, { lines: ["syncing…", "example-org/web#12: queued", "Example-Org/API#7: rejected: closed"] });
  assert.deepEqual(r.lines.map((l) => [l.ref, l.outcome, l.tone]), [["example-org/web#12", "queued", "done"], ["Example-Org/API#7", "rejected: closed", "blocked"]]);
  assert.deepEqual(r.note, { text: "Review 2 PRs: 1 of 2 queued or already in progress", tone: "blocked" });
  assert.equal(queueReport(["example-org/web#12"], { lines: ["example-org/web#12: queued"] }).note.tone, "done");
  assert.deepEqual(queueReport(refs, { error: "engine too old: update dotfiles (needs `pr-autoreview add`)" }),
    { lines: [], note: { text: "Review 2 PRs: engine too old: update dotfiles (needs `pr-autoreview add`)", tone: "blocked" } });
  assert.equal(queueReport(refs, { lines: ["unrelated"] }).note.text, "Review 2 PRs: the engine gave no answer per PR");
});
