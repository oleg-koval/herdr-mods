const agentName = (agent) => agent.pane_name || agent.title || agent.program?.name || "Agent";
const statusOf = (status) => status === "error" ? "blocked" : status ?? "unknown";

function ownerOf(address, agents, terms, seen = []) {
  if (!address || seen.includes(address)) return null;
  return agents.get(address) ?? ownerOf(terms.get(address)?.parent, agents, terms, [...seen, address]);
}

function terminalRows(term, owners, byTerm) {
  if (term.state !== "live") return [];
  const owner = ownerOf(term.address, owners, byTerm);
  if (!owner) return [];
  const attached = owners.get(term.address);
  const context = {
    space: owner.space, tab: owner.tab, target: term.address,
    command: attached?.command ?? "terminal.peek",
  };
  const worker = !attached && (term.program?.agent || term.status)
    ? [{ ...context, id: JSON.stringify([term.address]), name: term.title || term.name || term.program?.name || "Worker", status: statusOf(term.status) }]
    : [];
  const reports = Object.entries(term.records ?? {}).flatMap(([id, record]) => record?.state ? [{
    ...context, id: JSON.stringify([term.address, id]), name: record.title || id.split("/").at(-1) || id,
    status: statusOf(record.state),
  }] : []);
  return [...worker, ...reports];
}

export function connectedAgents(agents, terminals, panes = [], spaces = []) {
  const spacesByTab = new Map(spaces.flatMap((space) => space.tabs.map((tab) => [tab.id, space.id])));
  const owners = new Map([
    ...panes.flatMap((pane) => pane.terminal && spacesByTab.has(pane.tab)
      ? [[pane.terminal, { space: spacesByTab.get(pane.tab), tab: pane.tab, command: "pane.focus" }]] : []),
    ...agents.map((agent) => [agent.address, { ...agent, command: "agent.focus" }]),
  ]);
  const byTerm = new Map(terminals.map((term) => [term.address, term]));
  return [
    ...agents.map((agent) => ({
      id: JSON.stringify([agent.address]), target: agent.address, command: "agent.focus",
      name: agentName(agent), space: agent.space, tab: agent.tab, status: statusOf(agent.status), focused: agent.focused,
    })),
    ...terminals.flatMap((term) => terminalRows(term, owners, byTerm)),
  ];
}
