// Pure: the right-click menu for one tab. No herdr imports, so node can test it.

/** The shared key the tab strip and this menu both read: ids of pinned tabs. */
export const PINNED_KEY = "fielddesk.pinned-tabs";

const SESSION_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SESSION_LABEL = { "claude-code": "claude.session", codex: "codex.cache.session" };
const isSessionId = (value) => typeof value === "string" && SESSION_ID.test(value);

/** Choose the focused supported agent in this tab, or its most recently changed one. */
export function tabSessions(tabId, agents, terminals = []) {
  const inTab = agents.filter((a) => a.tab === tabId)
    .sort((a, b) => Number(Boolean(b.focused)) - Number(Boolean(a.focused)) || (b.seq ?? 0) - (a.seq ?? 0));
  const agent = inTab.find((a) => Object.hasOwn(SESSION_LABEL, a.app));
  const labelled = terminals.filter((t) => t.labels?.["herdr.tab"] === tabId);
  const terminal = agent ? terminals.find((t) => t.address === agent.address)
    : labelled.find((t) => Object.values(SESSION_LABEL).some((key) => isSessionId(t.labels[key])));
  const labels = terminal?.labels ?? {};
  const recorded = Object.keys(SESSION_LABEL).filter((app) => isSessionId(labels[SESSION_LABEL[app]]));
  const app = agent?.app ?? (recorded.length === 1 ? recorded[0] : null);
  const value = labels[SESSION_LABEL[app]];
  const session = isSessionId(value) ? value : null;
  return {
    app, session,
    herdr: agent?.address ?? terminal?.address ?? inTab[0]?.address ?? labelled[0]?.address ?? null,
    profile: app === "claude-code" ? labels["claude.profile"] : null,
  };
}

function forkArgs(target, { app, session, profile, herdr }, panes) {
  if (!session) return null;
  const folder = panes.find((pane) => pane.terminal === herdr)?.cwd;
  const argv = app === "codex" ? ["codex", "fork", session]
    : ["claude", "--resume", session, "--fork-session"];
  if (app === "claude-code" && typeof profile === "string" && profile) argv.unshift("env", `CLAUDE_CONFIG_DIR=${profile}`);
  return { space: target.space, argv, ...(folder ? { folder } : {}) };
}

/** Tabs a bulk close may end: the ones on the chosen side of `id`, never a pinned one, never `id`. */
export function closeTargets(kind, tabIds, pinned, id) {
  const at = tabIds.indexOf(id);
  if (at < 0) return [];
  const side = kind === "others" ? tabIds.filter((t) => t !== id)
    : kind === "right" ? tabIds.slice(at + 1)
    : tabIds.slice(0, at);
  return side.filter((t) => !pinned.includes(t));
}

/** Pinned tabs sit first in their space. Pinning moves the tab to the end of that group; unpinning
 *  moves it to the start of the rest. `moveTo` is a 1-based position for `tab.move`. `known` is
 *  every tab id that still exists, so ids of closed tabs drop out of the saved set. */
export function pinPlan(tabIds, pinned, id, known = tabIds) {
  const live = pinned.filter((t) => known.includes(t));
  if (live.includes(id)) {
    const rest = live.filter((t) => t !== id);
    return { pinned: rest, moveTo: tabIds.filter((t) => rest.includes(t)).length + 1 };
  }
  return { pinned: [...live, id], moveTo: tabIds.filter((t) => live.includes(t)).length + 1 };
}

export function tabMenuItems(target, agents, ctx = {}) {
  const tabIds = ctx.tabIds ?? [target.id];
  const pinned = ctx.pinned ?? [];
  const known = ctx.known ?? tabIds;
  const isPinned = pinned.includes(target.id);
  const plan = pinPlan(tabIds, pinned, target.id, known);
  const sessions = tabSessions(target.id, agents, ctx.terminals ?? []);
  const bulk = (kind, label, icon) => {
    const ids = closeTargets(kind, tabIds, pinned, target.id);
    return { label, icon, closes: ids, disabled: ids.length === 0 };
  };
  return [
    { label: "Rename", icon: "square-pen", command: "tab.rename", args: { id: target.id } },
    { label: "New tab", icon: "plus", command: "tab.new", args: { space: target.space } },
    ...(sessions.app ? [{
      label: "Fork session", icon: "git-branch", command: "tab.new",
      args: forkArgs(target, sessions, ctx.panes ?? []), disabled: !sessions.session,
      ...(sessions.session ? {} : { tooltip: "The agent hasn’t reported a session ID" }),
    }] : []),
    { label: "Copy session id", icon: "files", copy: sessions.session, disabled: !sessions.session },
    { label: "Copy herdr session id", icon: "terminal", copy: sessions.herdr, disabled: !sessions.herdr },
    { label: isPinned ? "Unpin tab" : "Pin tab", icon: isPinned ? "pin-off" : "pin", pin: { value: plan.pinned, moveTo: plan.moveTo, id: target.id }, separated: true },
    { label: "Close", icon: "x", command: "tab.close", args: { id: target.id }, separated: true },
    bulk("others", "Close others", "x"),
    bulk("right", "Close to the right", "chevron-right"),
    bulk("left", "Close to the left", "chevron-left"),
  ];
}

/** The key bound to a command in keys.json, or "" (Herdr's own pseudo-key "command" is not a key). */
const MODIFIERS = [["ctrl", "⌃", "Ctrl"], ["alt", "⌥", "Alt"], ["shift", "⇧", "Shift"], ["cmd", "⌘", "Super"]];

/** "cmd-shift-t" as people read it: ⇧⌘T on a Mac, Shift+Super+T elsewhere. */
export function shortcutLabel(keys, mac) {
  if (!keys) return "";
  const parts = keys.split("-");
  const key = parts.at(-1) || "-";
  const held = MODIFIERS.filter(([name]) => parts.slice(0, -1).includes(name)).map(([, symbol, word]) => mac ? symbol : word);
  return [...held, key[0].toUpperCase() + key.slice(1)].join(mac ? "" : "+");
}

export function shortcutFor(bindings, command) {
  return bindings.find((b) => b.action === command && b.keys !== "command")?.keys ?? "";
}
