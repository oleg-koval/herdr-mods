// Pure: selection, expansion, rename, merge plan and confirm text for the spaces list.
// Nothing here reads Herdr or runs a command; main.js and move.js do that.

const machineOf = (space) => space.machine ?? null;
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Local first, then machines by name; each machine keeps its space order. */
export function machineGroups(spaces, machineNames = []) {
  const entries = [...new Set(machineNames)].map((machine) => ({ machine, space: null }))
    .concat(spaces.map((space) => ({ machine: machineOf(space), space })));
  return entries.reduce((groups, { machine, space }) => {
    const id = machine ? `machine:${machine}` : "local";
    const existing = groups.find((group) => group.id === id);
    if (existing) return groups.map((group) => group.id === id ? { ...group, spaces: [...group.spaces, space] } : group);
    const added = { id, name: machine ?? "This computer", spaces: space ? [space] : [] };
    const at = groups.findIndex((group) => group.id !== "local" && (id === "local" || group.name.localeCompare(added.name) > 0));
    return at < 0 ? [...groups, added] : [...groups.slice(0, at), added, ...groups.slice(at)];
  }, []);
}

export function groupConnection(group, machines) {
  if (group.id === "local") return null;
  const state = machines.get(group.name);
  if (state === "ready") return null;
  return state === "loading" ? "Connecting" : "Offline";
}

export function spacesSize(available, rowCount, selected, queueWeight) {
  const content = Math.max(96, 44 + rowCount * 31 + (selected ? 36 : 0));
  // Preserve the standard split when Spaces needs its share.
  return content < Math.floor(available * 2 / (2 + queueWeight)) ? { px: content } : { weight: 2 };
}

export function groupAttention(spaces) {
  return ["blocked", "done"].find((status) => spaces.some((space) => space.status === status)) ?? null;
}

export function isMachineExpanded(collapsed, id) {
  return collapsed?.[id] !== true;
}

export function toggleMachineExpanded(collapsed, id) {
  return isMachineExpanded(collapsed, id)
    ? { ...collapsed, [id]: true }
    : Object.fromEntries(Object.entries(collapsed ?? {}).filter(([key]) => key !== id));
}

/** The list-item index to reveal for the active space, or its machine row when that group is closed. */
export function activeRowIndex(groups, expanded, collapsed, agentsByTab = {}) {
  const spaceRows = (space) => 1 + (isExpanded(expanded, space.id) ? space.tabs.reduce((total, tab) => total + 1 + (agentsByTab[tab.id] ?? 0), 0) : 0);
  const activeGroupIndex = groups.findIndex((group) => group.spaces.some((space) => space.active));
  if (activeGroupIndex < 0) return -1;
  const preceding = groups.slice(0, activeGroupIndex).reduce((sum, group) => sum + 1 + (
    isMachineExpanded(collapsed, group.id) ? group.spaces.reduce((total, space) => total + spaceRows(space), 0) : 0
  ), 0);
  const activeGroup = groups[activeGroupIndex];
  if (!isMachineExpanded(collapsed, activeGroup.id)) return preceding;
  const activeSpaceIndex = activeGroup.spaces.findIndex((space) => space.active);
  return preceding + 1 + activeGroup.spaces.slice(0, activeSpaceIndex).reduce((sum, space) => sum + spaceRows(space), 0);
}

/** Ids with `id` added, or removed when already there. */
export function toggleSelected(selected, id) {
  return selected.includes(id) ? selected.filter((entry) => entry !== id) : [...selected, id];
}

/** The selected ids that still exist, in list order (stored ids can outlive their space). */
export function liveSelection(selected, spaces) {
  return spaces.filter((space) => selected.includes(space.id)).map((space) => space.id);
}

/** "none", "some" or "all" of the listed spaces are selected. */
export function selectState(selected, spaces) {
  const live = liveSelection(selected, spaces).length;
  if (live === 0) return "none";
  return live === spaces.length ? "all" : "some";
}

/** Everything selected, unless it already is: then nothing. */
export function toggleAllSelected(selected, spaces) {
  return selectState(selected, spaces) === "all" ? [] : spaces.map((space) => space.id);
}

/** Expansion by space id; only expanded spaces are stored, so a closed space leaves no entry. */
export function isExpanded(expanded, id) {
  return expanded?.[id] === true;
}

export function toggleExpanded(expanded, id) {
  const { [id]: was, ...rest } = expanded ?? {};
  return was === true ? rest : { ...rest, [id]: true };
}

export function expandAll(spaces) {
  return Object.fromEntries(spaces.map((space) => [space.id, true]));
}

/** Keep one-click tab expansion available; a collapsed tab list is the expandable state. */
export function allToggleLabel(groups, expanded = {}) {
  return groups.some((group) => group.spaces.some((space) => isExpanded(expanded, space.id))) ? "Collapse all" : "Expand all";
}

export function renamed(name, prefix, suffix) {
  return `${prefix}${name}${suffix}`;
}

/** What each selected space becomes; spaces whose name would not change are left out. */
export function renamePlan(spaces, ids, prefix, suffix) {
  return spaces
    .filter((space) => ids.includes(space.id))
    .map((space) => ({ id: space.id, from: space.name, name: renamed(space.name, prefix, suffix) }))
    .filter((item) => item.name !== item.from);
}

/**
 * Merge the selected spaces into the first one in list order. A terminal moves by
 * its own address, so only tabs with terminal panes can move; mod-only tabs stay.
 * A space on another machine can't give its terminals to this one.
 */
export function planMerge(spaces, panes, ids) {
  const [target, ...rest] = spaces.filter((space) => ids.includes(space.id));
  if (!target) return { target: null, sources: [], moves: [], skipped: [], stranded: 0 };
  const sources = rest.filter((space) => machineOf(space) === machineOf(target));
  const skipped = rest.filter((space) => machineOf(space) !== machineOf(target));
  const tabsOf = sources.flatMap((space) => space.tabs.map((tab) => ({ space: space.id, tab })));
  const withTerminals = tabsOf.map(({ space, tab }) => ({
    space,
    tab,
    terminals: panes.filter((pane) => pane.tab === tab.id && pane.terminal).map((pane) => pane.terminal),
  }));
  return {
    target,
    sources,
    skipped,
    moves: withTerminals
      .filter((entry) => entry.terminals.length)
      .map(({ space, tab, terminals }) => ({ space, tabName: tab.named ? tab.name : null, terminals })),
    stranded: withTerminals.filter((entry) => !entry.terminals.length).length,
  };
}

/** The confirmation facts that must still match when a merge is applied. */
export function mergeSnapshot(plan, t) {
  return {
    target: plan.target.id,
    sources: plan.sources.map((space) => space.id),
    skipped: plan.skipped.map((space) => space.id),
    moves: plan.moves.map(({ space, tabName, terminals }) => ({ space, tabName, terminals })),
    stranded: plan.stranded,
    tally: t,
  };
}

/** Counts for confirm text: spaces, tabs, terminals with a pane, live agents (and how many work). */
export function tally(spaces, panes, agents, ids) {
  const chosen = spaces.filter((space) => ids.includes(space.id));
  const tabIds = new Set(chosen.flatMap((space) => space.tabs.map((tab) => tab.id)));
  const mine = agents.filter((agent) => ids.includes(agent.space));
  return {
    spaces: chosen.length,
    tabs: tabIds.size,
    terminals: panes.filter((pane) => pane.terminal && tabIds.has(pane.tab)).length,
    agents: mine.length,
    working: mine.filter((agent) => agent.status === "working").length,
  };
}

function agentsText(t, verb) {
  if (!t.agents) return "No live agents.";
  const working = t.working ? ` (${t.working} working)` : "";
  return `${count(t.agents, "live agent")}${working} ${verb}.`;
}

function namesText(spaces) {
  const names = spaces.map((space) => `“${space.name}”`);
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
}

/** `plan`: from planMerge; `t`: the tally of its source spaces. */
export function mergeConfirm(plan, t) {
  const terminals = plan.moves.reduce((sum, move) => sum + move.terminals.length, 0);
  const notes = [
    plan.stranded ? `${count(plan.stranded, "tab")} with no terminal stays and goes with its space.` : "",
    plan.skipped.length ? `${count(plan.skipped.length, "space")} on another machine ${plan.skipped.length === 1 ? "isn't" : "aren't"} merged.` : "",
  ];
  return {
    title: `Merge ${count(plan.sources.length, "space")} into “${plan.target.name}”?`,
    detail: [
      `Moves ${count(plan.moves.length, "tab")} (${count(terminals, "terminal")}) from ${namesText(plan.sources)}.`,
      `${agentsText(t, "move")} Programs keep running; split layouts are not kept.`,
      ...notes,
    ].filter(Boolean).join(" "),
  };
}

export function closeConfirm(t, spaces = []) {
  const shown = spaces.slice(0, 4).map((space) => {
    const name = space.name.length > 36 ? `${space.name.slice(0, 35)}…` : space.name;
    return `“${name}” on ${machineOf(space) ?? "This computer"}`;
  });
  const hidden = spaces.slice(4);
  const machines = [...new Set(hidden.map((space) => machineOf(space) ?? "This computer"))];
  if (hidden.length) shown.push(`${count(hidden.length, "more space")} on ${machines.join(", ")}`);
  const names = shown.join(", ");
  return {
    title: `Close ${count(t.spaces, "space")}?`,
    detail: [`Ends ${count(t.tabs, "tab")} and ${count(t.terminals, "terminal")}. ${agentsText(t, "stop")} This can't be undone.`, names && `Selected: ${names}.`]
      .filter(Boolean).join(" "),
  };
}

/** The toast after a merge: `result` is move.js's { moved, failed, tabs }, `remaining` the source spaces still listed. */
export function mergeSummary(plan, result, remaining) {
  const total = plan.moves.reduce((sum, move) => sum + move.terminals.length, 0);
  const clean = !result.failed.length && !remaining.length;
  const lines = [
    `Moved ${result.moved} of ${count(total, "terminal")} into “${plan.target.name}”.`,
    result.failed.length ? `Not moved: ${result.failed.map((f) => `${f.terminal} (${f.step})`).join(", ")}. They still run; see \`hc ls\`.` : "",
    remaining.length ? `Still open: ${remaining.map((space) => `“${space.name}”`).join(", ")}.` : "",
  ];
  return {
    title: clean ? "Spaces merged" : "Merge finished with problems",
    body: lines.filter(Boolean).join(" "),
    level: clean ? "success" : "warning",
  };
}

/** A row suffix: the machine when ungrouped, else its non-default branch. */
export function rowTail(space, grouped = false) {
  if (grouped) {
    const branch = space.branch ?? "";
    return branch === "main" || branch === "master" ? "" : branch;
  }
  if (space.machine) return space.machine;
  const branch = space.branch ?? "";
  return branch === "main" || branch === "master" ? "" : branch;
}

/** Only a space or tab that needs you gets a mark. */
export function needsYou(status) {
  return status === "blocked" || status === "done";
}

const EMOJI_START = /^\p{Extended_Pictographic}️?/u;

/** The avatar's letter: a leading emoji whole, else the first character in capitals. */
export function avatarLetter(name) {
  return EMOJI_START.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}

const linear = (channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

/** Letter colour with the higher contrast on a mark's fill; fills are pastel in dark themes. */
export function avatarInk(fill) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(fill);
  if (!hex) return "#ffffff";
  const [r, g, b] = hex.slice(1).map((part) => linear(parseInt(part, 16) / 255));
  // 0.179 is where black and white text contrast equally.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#101114" : "#ffffff";
}

const PALETTE = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];

/** A stored colour (a theme name or hex), else one by position so neighbours differ. */
export function avatarColor(stored, index, colors) {
  const pick = stored ?? PALETTE[index % PALETTE.length];
  return pick.startsWith("#") ? pick : (colors[pick] ?? colors.accent);
}
