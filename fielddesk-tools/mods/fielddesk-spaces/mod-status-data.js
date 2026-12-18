const oid = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const modPath = /^fielddesk-tools\/(mods\/fielddesk-[a-z0-9-]+\/(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)+)$/;

export function fielddeskFiles(tree) {
  if (tree?.truncated !== false || !Array.isArray(tree.tree)) throw new Error("Incomplete Fielddesk file list");
  const files = tree.tree.flatMap(({ path, type, sha }) => {
    const relative = typeof path === "string" && path.match(modPath)?.[1];
    return type === "blob" && relative && !/\.test\.mjs$|\.d\.ts$|\/jsconfig\.json$/.test(relative)
      ? [[relative, sha]] : [];
  });
  if (!files.length || !files.every(([, sha]) => oid(sha))) throw new Error("Invalid Fielddesk file list");
  return Object.fromEntries(files);
}

export function revision(value) {
  if (!oid(value)) throw new Error("Invalid revision");
  return value;
}

// The machine's scheduled config updater (`codex-harness-sync status`) against the source's main.
export function syncSummary(stdout, code) {
  if (code === 127) return { enrolled: false };
  let status;
  try {
    status = JSON.parse(stdout);
  } catch {
    return null;
  }
  const installed = status?.sources?.dotfiles;
  if (!status || typeof status !== "object" || !(installed === undefined || oid(installed))) return null;
  return { enrolled: true, installed: installed ?? null, failure: typeof status.failure === "string" ? status.failure : null,
    drift: Object.keys(status.drift ?? {}).sort() };
}

export function configStatus(sync, main) {
  if (!sync) return "Unchecked";
  if (!sync.enrolled) return "Not enrolled";
  if (sync.failure) return "Sync failed";
  if (sync.drift.length) return "Config drift";
  if (!main || !sync.installed) return "Unchecked";
  return sync.installed === main ? "Current" : "Outdated";
}

// The badge shows the config state when it needs action; otherwise the Fielddesk pin state.
export function machineStatus(mods, config) {
  return ["Current", "No mods", "Unchecked"].includes(mods) && ["Outdated", "Config drift", "Sync failed"].includes(config)
    ? config : mods;
}

export function modStatus(connection, reference, check) {
  if (connection) return connection;
  const last = check?.last;
  if (!check?.verified || !reference?.approved || last?.approved !== reference.approved) return "Unchecked";
  if (!last.present) return "No mods";
  return last.different ? "Drift" : "Current";
}
