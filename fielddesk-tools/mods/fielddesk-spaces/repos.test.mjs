import { test } from "node:test";
import assert from "node:assert/strict";
import {
  activeOwners, agentTiles, composeTask, connectedTailnet, expandHome, fuzzyScore, isStale, listCommands, ownerRepoOf, parseLocalIndex, parseRepoList,
  pushRecent, rankRepos, repoConfigFrom, repoFolder, scanScript, spaceArgs, spaceName, tilde, TERMINAL, RECENT_MAX,
  REPO_TTL_MS,
} from "./repos.js";

const repo = (full, extra = {}) => {
  const [owner, name] = full.split("/");
  return { full, owner, name, description: "", pushedAt: "", ...extra };
};
const repos = [
  repo("acme-co/web-integrations", { pushedAt: "2026-11-20" }),
  repo("acme-co/web-live", { pushedAt: "2026-11-25" }),
  repo("acme-co/cobweb-tools", { pushedAt: "2026-01-01" }),
  repo("oleg-koval/herdr-mods", { pushedAt: "2026-11-26" }),
  repo("oleg-koval/ai-dotfiles", { pushedAt: "2026-11-24" }),
];

test("parseRepoList drops archived and malformed rows", () => {
  const got = parseRepoList([
    { nameWithOwner: "o/a", description: "d", pushedAt: "x", isArchived: false },
    { nameWithOwner: "o/old", isArchived: true },
    { description: "no name" },
    null,
  ]);
  assert.deepEqual(got, [{ full: "o/a", owner: "o", name: "a", description: "d", pushedAt: "x" }]);
  assert.deepEqual(parseRepoList(null), []);
});

test("isStale: missing or older than the TTL", () => {
  assert.equal(isStale(undefined, 10), true);
  assert.equal(isStale(0, REPO_TTL_MS), false);
  assert.equal(isStale(0, REPO_TTL_MS + 1), true);
});

test("ownerRepoOf reads https, ssh and scp-style remotes", () => {
  assert.equal(ownerRepoOf("https://github.com/acme-co/web-live.git"), "acme-co/web-live");
  assert.equal(ownerRepoOf("git@github.com:oleg-koval/herdr-mods.git"), "oleg-koval/herdr-mods");
  assert.equal(ownerRepoOf("ssh://git@github.com/oleg-koval/x/"), "oleg-koval/x");
  assert.equal(ownerRepoOf(""), null);
});

test("parseLocalIndex picks the checkout named like the repo, then a main checkout", () => {
  const out = [
    "/h/work/web-live-1247\thttps://github.com/acme-co/web-live.git\td",
    "/h/work/web-live/\tgit@github.com:acme-co/web-live.git\td",
    "/h/work/web-1488-pr891\thttps://github.com/acme-co/web-integrations\tf",
    "/h/work/web-int-main\thttps://github.com/acme-co/web-integrations\td",
    "/h/scratch\t",
    "",
  ].join("\n");
  assert.deepEqual(parseLocalIndex(out), {
    "acme-co/web-live": "/h/work/web-live",
    "acme-co/web-integrations": "/h/work/web-int-main",
  });
});

test("parseLocalIndex reads two-column lines as main checkouts", () => {
  assert.deepEqual(parseLocalIndex("/h/code/x\thttps://github.com/o/x.git"), { "o/x": "/h/code/x" });
});

const config = repoConfigFrom(JSON.stringify({
  fielddesk_repos: { owners: ["acme-co", "oleg-koval"], cloneDir: "~/src", roots: { "acme-co": "~/work/" } },
}), "/h");

test("repoConfigFrom reads fielddesk_repos and falls back to ~/code", () => {
  assert.deepEqual(config, {
    owners: ["acme-co", "oleg-koval"], scan: ["/h/src"], cloneDir: "/h/src", roots: { "acme-co": "/h/work/" }, tailnets: {},
  });
  const fallback = { owners: [], scan: ["/h/code"], cloneDir: "/h/code", roots: {}, tailnets: {} };
  assert.deepEqual(repoConfigFrom("not json", "/h"), fallback);
  assert.deepEqual(repoConfigFrom(JSON.stringify({ fielddesk_repos: { owners: "x", scan: [1, " ", "/abs"], roots: { a: 3 } } }), "/h"),
    { owners: [], scan: ["/abs"], cloneDir: "/h/code", roots: {}, tailnets: {} });
});

test("repoConfigFrom reads tailnets by lowercased name and drops empty or malformed ones", () => {
  const got = repoConfigFrom(JSON.stringify({
    fielddesk_repos: { tailnets: { "Example.com": ["acme-co", " ", 3], "other.net": [], "bad.net": "acme-co" } },
  }), "/h");
  assert.deepEqual(got.tailnets, { "example.com": ["acme-co"] });
});

test("connectedTailnet: the tailnet name only while Tailscale runs", () => {
  const status = (state, name) => JSON.stringify({ BackendState: state, CurrentTailnet: name ? { Name: name } : null });
  assert.equal(connectedTailnet(status("Running", "Example.com")), "example.com");
  assert.equal(connectedTailnet(status("Stopped", "example.com")), null);
  assert.equal(connectedTailnet(status("NeedsLogin", "example.com")), null);
  assert.equal(connectedTailnet(status("Running", null)), null);
  assert.equal(connectedTailnet("not json"), null);
});

test("activeOwners adds the connected tailnet's owners and keeps your own repos", () => {
  const cfg = { owners: [], tailnets: { "example.com": ["acme-co"] } };
  assert.deepEqual(activeOwners(cfg, null), []);
  assert.deepEqual(activeOwners(cfg, "other.net"), []);
  assert.deepEqual(activeOwners(cfg, "Example.com"), ["", "acme-co"]);
  assert.deepEqual(activeOwners({ ...cfg, owners: ["me", "acme-co"] }, "example.com"), ["me", "acme-co"]);
  assert.deepEqual(listCommands(activeOwners(cfg, "example.com")).map((args) => args.slice(0, 3)),
    [["repo", "list", "--limit"], ["repo", "list", "acme-co"]]);
});

test("expandHome only rewrites a leading ~", () => {
  assert.equal(expandHome("~", "/h"), "/h");
  assert.equal(expandHome("~/x", "/h"), "/h/x");
  assert.equal(expandHome("/a/~/b", "/h"), "/a/~/b");
});

test("repoFolder: the local checkout, else a clone target by owner, else cloneDir", () => {
  const index = { "acme-co/web-live": "/h/work/web-live" };
  assert.deepEqual(repoFolder(repos[1], index, config), { folder: "/h/work/web-live", cloned: true });
  assert.deepEqual(repoFolder(repos[0], index, config), { folder: "/h/work/web-integrations", cloned: false });
  assert.deepEqual(repoFolder(repos[3], {}, config), { folder: "/h/src/herdr-mods", cloned: false });
});

test("listCommands: one per owner, or your own repos", () => {
  assert.deepEqual(listCommands(["a", "b"]).map((args) => args.slice(0, 3)), [["repo", "list", "a"], ["repo", "list", "b"]]);
  assert.deepEqual(listCommands([])[0].slice(0, 3), ["repo", "list", "--limit"]);
});

test("scanScript quotes each folder and keeps the glob outside the quotes", () => {
  const script = scanScript(["/h/my code/", "/h/it's"]);
  assert.match(script, / '\/h\/my code'\/\*\/\.git\/config /);
  assert.match(script, / '\/h\/it'\\''s'\/\*\/\.git\/config /);
  assert.match(script, /; true$/);
});

test("tilde shortens only folders under home", () => {
  assert.equal(tilde("/h/code/x", "/h"), "~/code/x");
  assert.equal(tilde("/hx/code", "/h"), "/hx/code");
});

test("fuzzyScore: subsequence only, prefix and word starts win", () => {
  assert.equal(fuzzyScore("xyz", "web-live"), -1);
  assert.equal(fuzzyScore("", "anything"), 0);
  assert.ok(fuzzyScore("wl", "web-live") > 0);
  assert.ok(fuzzyScore("web", "web-live") > fuzzyScore("web", "cobweb-tools"));
  assert.ok(fuzzyScore("hm", "herdr-mods") > fuzzyScore("hm", "the-machine"));
});

test("rankRepos: typed query ranks by name, owner as a fallback", () => {
  assert.deepEqual(rankRepos(repos, "web").map((r) => r.name).slice(0, 2).sort(), ["web-integrations", "web-live"]);
  assert.equal(rankRepos(repos, "web").at(-1).name, "cobweb-tools");
  assert.deepEqual(rankRepos(repos, "oleg").map((r) => r.owner), ["oleg-koval", "oleg-koval"]);
  assert.deepEqual(rankRepos(repos, "qqq"), []);
});

test("rankRepos: empty query lists recent picks, then latest pushed", () => {
  const got = rankRepos(repos, "  ", ["acme-co/cobweb-tools"], 3).map((r) => r.name);
  assert.deepEqual(got, ["cobweb-tools", "herdr-mods", "web-live"]);
});

test("rankRepos: a recent pick breaks a close tie", () => {
  const got = rankRepos(repos, "web", ["acme-co/web-integrations"]).map((r) => r.name);
  assert.equal(got[0], "web-integrations");
});

test("pushRecent moves to front, dedupes, caps, and leaves the input alone", () => {
  const before = ["a", "b"];
  assert.deepEqual(pushRecent(before, "b"), ["b", "a"]);
  assert.deepEqual(before, ["a", "b"]);
  const many = Array.from({ length: RECENT_MAX }, (_, i) => String(i));
  assert.equal(pushRecent(many, "new").length, RECENT_MAX);
  assert.deepEqual(pushRecent(undefined, "x"), ["x"]);
});

test("agentTiles: installed only, claude/codex/pi first, Terminal last", () => {
  const agents = [
    { key: "opencode", installed: true },
    { key: "pi", installed: true },
    { key: "amp", installed: false },
    { key: "claude", installed: true },
    { key: "codex", installed: true },
  ];
  assert.deepEqual(agentTiles(agents).map((a) => a.key), ["claude", "codex", "pi", "opencode", "terminal"]);
  assert.deepEqual(agentTiles(undefined), [TERMINAL]);
});

test("spaceName: typed, else repo name, else blank", () => {
  assert.equal(spaceName("  mine ", repos[0]), "mine");
  assert.equal(spaceName("", repos[0]), "web-integrations");
  assert.equal(spaceName("", null), "");
});

test("composeTask: text, files, both, neither", () => {
  assert.equal(composeTask("  fix it ", []), "fix it");
  assert.equal(composeTask("", []), "");
  assert.equal(composeTask("", [{ path: "/a.png" }]), "See the attached files.\n\nAttached files (read them, images included):\n- /a.png");
  assert.match(composeTask("look", [{ path: "/a" }, { path: "/b" }]), /^look\n\n.*\n- \/a\n- \/b$/);
});

test("spaceArgs: target this machine for both agents and terminals", () => {
  const claude = { key: "claude", run: ["claude"] };
  assert.deepEqual(spaceArgs({ name: "n", folder: "/f", agent: claude, task: "t" }), { machine: "", name: "n", folder: "/f", argv: ["claude"], task: "t" });
  assert.deepEqual(spaceArgs({ name: "", folder: "/f", agent: claude, task: "" }), { machine: "", folder: "/f", argv: ["claude"] });
  assert.deepEqual(spaceArgs({ name: "n", folder: "/f", agent: TERMINAL, task: "t" }), { machine: "", name: "n", folder: "/f" });
});

test("spaceArgs starts the selected model and keeps the first message", () => {
  const agent = { key: "codex", run: ["codex", "--no-daemon"] };
  const args = spaceArgs({ agent, task: "hello", model: { id: "codex-model", provider: "" } });
  assert.deepEqual(args.argv, ["codex", "--no-daemon", "--model", "codex-model"]);
  assert.equal(args.task, "hello");
  assert.deepEqual(agent.run, ["codex", "--no-daemon"]);
  const hermes = { key: "hermes", run: ["hermes"] };
  assert.deepEqual(spaceArgs({ agent: hermes, model: { id: "vendor/model", provider: "custom:local" } }).argv,
    ["hermes", "chat", "--provider", "custom:local", "--model", "vendor/model"]);
});

test("spaceArgs starts supported agents in their native plan mode when selected", () => {
  const agent = { key: "codex", run: ["codex", "--no-daemon"] };
  const task = "First line\n\n- /path/to/attachment.png";
  const model = { id: "codex-model", provider: "" };
  const codexPlanScript = "/herdr/mods/fielddesk-spaces/codex-plan.py";
  assert.deepEqual(spaceArgs({ agent, task, model, startInPlan: true, codexPlanScript }), {
    machine: "",
    argv: ["python3", "-B", codexPlanScript, task, "codex", "--no-daemon", "--model", "codex-model"],
  });
  assert.deepEqual(spaceArgs({ agent, task: "", startInPlan: true, codexPlanScript }).argv,
    ["python3", "-B", codexPlanScript, "", "codex", "--no-daemon"]);
  assert.deepEqual(spaceArgs({ agent, task, startInPlan: false }), { machine: "", argv: agent.run, task });
  for (const [key, flags] of [
    ["claude", ["--permission-mode", "plan"]],
    ["gemini", ["--approval-mode", "plan"]],
    ["pi", []],
  ]) {
    assert.deepEqual(spaceArgs({ agent: { key, run: [key] }, task, startInPlan: true }),
      { machine: "", argv: [key, ...flags], task });
  }
});

test("spaceArgs passes the Plan starter through OpenCode and Copilot's interactive flags", () => {
  for (const [key, flags, promptFlag] of [
    ["opencode", ["--agent", "plan"], "--prompt"],
    ["copilot", ["--plan"], "--interactive"],
  ]) {
    const agent = { key, run: [key] };
    const task = "Plan the fix";
    assert.deepEqual(spaceArgs({ agent, task, startInPlan: true }),
      { machine: "", argv: [key, ...flags, promptFlag, task] });
    assert.deepEqual(spaceArgs({ agent, task: "", startInPlan: true }),
      { machine: "", argv: [key, ...flags] });
    assert.deepEqual(spaceArgs({ agent, task, startInPlan: false }),
      { machine: "", argv: [key], task });
  }
});
