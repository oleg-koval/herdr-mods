const DASHBOARD = "http://127.0.0.1:8791";
const CURL = ["-q", "--noproxy", "*", "--silent", "--fail", "--max-time", "2"];
const EXEC = { timeout: 3_000 };

export function codexLaunch(text) {
  try {
    const { ts, model, effort } = JSON.parse(text);
    if (!Number.isFinite(ts) || ts <= 0 || ts >= 253_402_300_800) return null;
    if (model === null && effort === null) return { ts, model, effort };
    if (typeof model !== "string" || !/^[a-z0-9._-]{1,80}$/i.test(model)
      || !["low", "medium", "high"].includes(effort)) return null;
    return { ts, model, effort };
  } catch {
    return null;
  }
}

export async function checkJevDashboard(exec) {
  try {
    const result = await exec("/usr/bin/curl", [...CURL, `${DASHBOARD}/api/health`], EXEC);
    if (result.code === 7 || result.code === 28) return "unreachable";
    if (result.code !== 0) return "unknown";

    const health = JSON.parse(result.stdout);
    return health?.ok === true && typeof health.hermes_home === "string"
      && typeof health.auth_required === "boolean" ? "connected" : "unknown";
  } catch {
    return "unknown";
  }
}

async function getJevData(exec, endpoint) {
  try {
    const result = await exec("/usr/bin/curl", [
      ...CURL, "--max-filesize", "524288", "--write-out", "\n%{http_code}", `${DASHBOARD}/api/jev/${endpoint}`,
    ], EXEC);
    if (result.code === 7 || result.code === 28) return { error: "Dashboard unreachable" };
    const end = result.stdout?.lastIndexOf("\n") ?? -1;
    const status = result.stdout?.slice(end + 1);
    if (status === "401" && result.code === 22) return { error: "Dashboard requires authentication" };
    if (result.code !== 0 || end < 0 || status !== "200") return { error: "Dashboard data unavailable" };
    return { data: JSON.parse(result.stdout.slice(0, end)) };
  } catch {
    return { error: "Dashboard data unavailable" };
  }
}

function latency(events, kind) {
  const times = events.filter((event) => event.kind === kind)
    .map((event) => event.latency_ms)
    .filter((time) => Number.isFinite(time) && time >= 0)
    .sort((a, b) => a - b);
  const n = times.length;
  return n ? {
    n, median: (times[Math.floor((n - 1) / 2)] + times[Math.floor(n / 2)]) / 2,
    p95: times[Math.ceil(n * 0.95) - 1],
  } : { n, median: null, p95: null };
}

export function routingSample(payload) {
  if (!Array.isArray(payload?.events) || typeof payload.plugin_installed !== "boolean") return null;
  const events = payload.events.filter((event) => Number.isFinite(event?.ts) && event.ts > 0 && event.ts < 253_402_300_800)
    .sort((a, b) => b.ts - a.ts).slice(0, 200);
  const first = events.filter((event) => event.kind === "route_effective" &&
    event.first_request === true && typeof event.applied === "boolean");
  const byModel = new Map();
  for (const event of first) {
    const model = typeof event.effective_request_model === "string" && event.effective_request_model
      ? event.effective_request_model : "Model not recorded";
    byModel.set(model, (byModel.get(model) ?? 0) + 1);
  }
  const models = [...byModel].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = models.slice(0, 4);
  const other = models.slice(4).reduce((sum, [, count]) => sum + count, 0);
  if (other) top.push(["Other models", other]);
  return {
    plugin: payload.plugin_installed, events: events.length, start: events.at(-1)?.ts, end: events[0]?.ts,
    first: first.length, applied: first.filter((event) => event.applied).length, models: top,
    direct: latency(events, "route"), shared: latency(events, "merged"),
    recent: first.slice(0, 3).map((event) => ({
      time: event.ts, outcome: event.applied ? "Switched" : event.mode === "shadow" ? "Shadow · kept" : "Kept",
      reason: typeof event.reason === "string" ? event.reason.slice(0, 160) : "",
    })),
  };
}

function profileModes(payload) {
  if (!payload?.profiles || typeof payload.profiles !== "object" || Array.isArray(payload.profiles)) return null;
  const modes = { on: 0, shadow: 0, off: 0, unknown: 0 };
  for (const profile of Object.values(payload.profiles)) {
    const mode = profile?.effective?.routing;
    if (mode === "on" || mode === "shadow" || mode === "off") modes[mode]++;
    else modes.unknown++;
  }
  return modes;
}

export async function loadJevRouting(exec) {
  const [live, switches] = await Promise.all([getJevData(exec, "live"), getJevData(exec, "switches")]);
  const sample = routingSample(live.data);
  return { sample, modes: profileModes(switches.data), error: sample ? null : live.error ?? "Dashboard data unavailable" };
}

// The TypeSafe key: jev reads TYPESAFE_API_KEY, then this Keychain item, then its credentials file.
const KEYCHAIN = ["-s", "Hermes TypeSafe API", "-a", "TYPESAFE_API_KEY"];
const DOCTOR = { timeout: 20_000 };
const GREEN = "#16a34a";
export const KEY_SHARED = "fielddesk-repo.jev-key";
// `jev doctor` makes one tiny paid call, so a result is reused for this long.
export const KEY_TTL = 600;

export const KEY_STATES = {
  checking: ["Checking", "muted"],
  connected: ["Connected", GREEN],
  missing: ["No key saved", "blocked"],
  rejected: ["TypeSafe rejected the key", "blocked"],
  "no-credits": ["TypeSafe credits exhausted", "blocked"],
  unreachable: ["TypeSafe unreachable", "blocked"],
  "no-cli": ["Jev CLI not found", "blocked"],
  unknown: ["Unknown", "muted"],
};

export const ROUTING_STATES = {
  checking: ["Checking", "muted"],
  connected: ["Connected", GREEN],
  unreachable: ["Unreachable", "blocked"],
  unknown: ["Unknown", "muted"],
};

export const KEY_SOURCES = {
  environment: "TYPESAFE_API_KEY environment variable",
  "os-secret-store": "Keychain",
  "credentials-file": "Jev credentials file",
};

const AUTH_ERRORS = { auth_failed: "rejected", credits_exhausted: "no-credits" };

export const jevBin = (home) => `${home}/.local/bin/jev`;

export function looksLikeKey(value) {
  const key = typeof value === "string" ? value.trim() : "";
  return key.length >= 20 && key.length <= 512 && /^[\x21-\x7e]+$/.test(key);
}

export function keyHealth(text) {
  try {
    const { key, jev } = JSON.parse(text);
    if (typeof key?.present !== "boolean") return { state: "unknown", source: null, latency: null };
    const source = key.source in KEY_SOURCES ? key.source : null;
    if (!key.present) return { state: "missing", source, latency: null };
    if (jev?.reachable === true) {
      return { state: "connected", source, latency: Number.isFinite(jev.latency_ms) ? jev.latency_ms : null };
    }
    const state = AUTH_ERRORS[jev?.error] ?? (typeof jev?.error === "string" ? "unreachable" : "unknown");
    return { state, source, latency: null };
  } catch {
    return { state: "unknown", source: null, latency: null };
  }
}

// With `key`, tests that key instead of the stored one; env hands it to jev without a shell.
export async function checkJevKey(exec, jev, key = null) {
  try {
    const result = key
      ? await exec("/usr/bin/env", [`TYPESAFE_API_KEY=${key}`, "JEV_PROVIDER=typesafe", jev, "doctor"], DOCTOR)
      : await exec(jev, ["doctor"], DOCTOR);
    return result.code === 127 ? { state: "no-cli", source: null, latency: null } : keyHealth(result.stdout);
  } catch {
    return { state: "no-cli", source: null, latency: null };
  }
}

// Same order as `jev setup-key`: TypeSafe must accept the key before it replaces the stored one.
export async function saveJevKey(exec, jev, value) {
  if (!looksLikeKey(value)) return { state: "invalid" };
  const key = value.trim();
  const tested = await checkJevKey(exec, jev, key);
  if (tested.state !== "connected") return tested;
  try {
    const result = await exec("/usr/bin/security", ["add-generic-password", "-U", ...KEYCHAIN, "-w", key], { timeout: 15_000 });
    return { state: result.code === 0 ? "saved" : "store-failed" };
  } catch {
    return { state: "store-failed" };
  }
}

export function keyRecord(value, now) {
  if (!value || typeof value !== "object" || !(value.state in KEY_STATES) || value.state === "checking") return null;
  if (!Number.isFinite(value.ts) || value.ts > now + 60 || value.ts <= now - KEY_TTL) return null;
  return value;
}

export function jevIcon(keyState, routingState) {
  const [keyLabel, ring] = KEY_STATES[keyState] ?? KEY_STATES.unknown;
  const [routingLabel, dot] = ROUTING_STATES[routingState] ?? ROUTING_STATES.unknown;
  return {
    ring, dot, merged: keyState === "connected" && routingState === "connected",
    tooltip: `Jev key: ${keyLabel} · Routing: ${routingLabel} · click for details`,
  };
}
