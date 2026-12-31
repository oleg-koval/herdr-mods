export const URGENT_BLOCK = "fielddesk-urgent";
export const URGENT_ROW_HEIGHT = 40;

export const sections = [
  ["blocked", "Needs input"], ["working", "Running"], ["idle", "Idle"],
  ["done", "Done"], ["stopped", "Stopped"],
];

export function urgentBlock(node) {
  if (node?.id === URGENT_BLOCK && node.content?.mod === "fielddesk-queue" && node.content?.props?.urgent === true) return node;
  for (const child of node?.children ?? []) {
    const match = urgentBlock(child);
    if (match) return match;
  }
  return null;
}

export function urgentHeight(count) {
  return count ? 32 + Math.min(count, 3) * URGENT_ROW_HEIGHT : 0;
}

export function queueAgentName(agent, namedTab, urgent) {
  if (urgent) return agent.pane_name || agent.title || agent.program.name;
  return (namedTab && agent.tab_name) || agent.title || agent.program.name;
}

export function queueGroups(list) {
  return sections.flatMap(([status, label]) => {
    const rows = list.filter((agent) => agent.status === status);
    return rows.length ? [{ status, label, rows }] : [];
  });
}

// Stopped agents are history: the heading counts what is still there, as the status bar does.
export function liveCount(groups) {
  return groups.reduce((sum, { status, rows }) => status === "stopped" ? sum : sum + rows.length, 0);
}

export function navigationOrder(groups) {
  return [...new Set(groups.flatMap(({ status, rows }) =>
    status === "stopped" ? [] : rows.map(({ address }) => address)))];
}

export function queueOwners(projects, panes, live) {
  const spacesByTab = new Map(projects.flatMap((space) => space.tabs.map((tab) => [tab.id, space])));
  const attached = panes.flatMap((pane) => {
    const space = spacesByTab.get(pane.tab);
    return pane.terminal && space
      ? [{ address: pane.terminal, pane: pane.pane, space: space.id, space_name: space.name }]
      : [];
  });
  return new Map([...attached, ...live].map((host) => [host.address, host]));
}

function attachedAncestor(address, terminals, owners, seen = []) {
  if (owners.has(address)) return owners.get(address);
  if (!address || seen.includes(address)) return null;
  return attachedAncestor(terminals.get(address)?.parent, terminals, owners, [...seen, address]);
}

export function queueHelpers(terminals, owners) {
  return [...terminals.values()].flatMap((term) => {
    if (owners.has(term.address) || term.state !== "live") return [];
    const root = attachedAncestor(term.parent, terminals, owners);
    if (!root) return [];
    const status = term.status === "error" ? "blocked" : term.status;
    return [{
      address: term.address, name: term.name || term.title || term.program?.name || term.address,
      space: root.space, space_name: root.space_name, status,
    }];
  });
}

export function blockedRecords(terminals, visible) {
  return visible.flatMap((agent) => {
    const term = terminals.get(agent.address);
    if (term?.state !== "live") return [];
    return Object.entries(term.records ?? {}).flatMap(([id, record]) =>
      record?.state === "blocked" || record?.state === "error"
        ? [{ ...agent, key: JSON.stringify([agent.address, id]), name: record.title || id, status: "blocked", focused: false }]
        : []);
  });
}
