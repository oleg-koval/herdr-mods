export const inventoryKinds = {
  mod: "Mods", layout: "Layouts", pack: "Packs", plugin: "Plugins",
};

const stateRank = (enabled) => enabled === true ? 0 : enabled === false ? 1 : 2;
const compare = {
  title: (a, b) => a.title.localeCompare(b.title),
  pack: (a, b) => (a.pack ?? "").localeCompare(b.pack ?? ""),
  source: (a, b) => (a.source ?? "").localeCompare(b.source ?? ""),
  enabled: (a, b) => stateRank(a.enabled) - stateRank(b.enabled),
};
const flags = {
  All: () => true,
  Enabled: (row) => row.enabled === true,
  Disabled: (row) => row.enabled === false,
  Required: (row, required) => required.includes(row.id),
  Updates: (row) => row.state === "update" || row.freshness === "drift" ||
    (row.source === "Built into Herdr" && !row.present),
};

export function visibleRows(rows, { kind, filter, required, query, sort, descending }) {
  const match = flags[filter] ?? flags.All;
  const order = compare[sort] ?? compare.title;
  return rows.filter((row) => row.kind === kind && match(row, required) &&
    [row.name, row.title, row.pack, row.packId, row.source].filter(Boolean).join(" ").toLowerCase().includes(query))
    .sort((a, b) => (descending ? -1 : 1) * order(a, b) || compare.title(a, b) || a.id.localeCompare(b.id));
}
