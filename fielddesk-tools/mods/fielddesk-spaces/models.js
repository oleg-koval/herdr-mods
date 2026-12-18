import { appHome, exec, shared, setShared } from "herdr";

const CACHE_KEY = "fielddesk-spaces.model-cache-v1";
const CACHE_LIMIT = 24;
const SUPPORTED = new Set(["codex", "claude", "pi", "cursor", "opencode", "gemini", "hermes"]);

export const canListModels = (agent) => SUPPORTED.has(agent?.key) && Boolean(agent?.run?.[0]);

const isModel = (row) => typeof row?.id === "string" && Boolean(row.id)
  && typeof row.label === "string" && typeof row.provider === "string";

export const modelScope = (agent, repo) => JSON.stringify([agent?.key, agent?.run?.[0], repo?.full]);

function cacheEntries() {
  const saved = shared(CACHE_KEY);
  return Array.isArray(saved) ? saved : [];
}

export function cachedModels(scope) {
  const entry = cacheEntries().find((row) => row?.scope === scope);
  return {
    requestedAt: entry?.requestedAt ?? 0,
    models: Array.isArray(entry?.models) ? entry.models.filter(isModel) : null,
    selected: isModel(entry?.selected) ? entry.selected : null,
  };
}

export function rememberModels(scope, update) {
  const remaining = cacheEntries().filter((row) => row?.scope !== scope);
  setShared(CACHE_KEY, [{ scope, ...cachedModels(scope), ...update }, ...remaining].slice(0, CACHE_LIMIT));
}

export function cacheCatalog(scope, models, requestedAt) {
  const prior = cachedModels(scope);
  if (prior.requestedAt > requestedAt && prior.models) return prior.models;
  const selected = models.find((row) => sameModel(row, prior.selected)) ?? null;
  rememberModels(scope, { models, requestedAt, selected });
  return models;
}

export async function listModels(agent, cwd) {
  const script = `${appHome()}/mods/fielddesk-spaces/models.py`;
  const result = await exec("python3", ["-B", script, agent.key, agent.run[0]], { cwd, timeout: 12_000 });
  if (result.code !== 0) throw new Error(`Model lookup exited with code ${result.code}`);
  const models = JSON.parse(result.stdout);
  if (!Array.isArray(models) || !models.every(isModel)) {
    throw new Error("Invalid model catalog");
  }
  return models;
}

export const sameModel = (a, b) => a?.id === b?.id && a?.provider === b?.provider;
