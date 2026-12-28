export const THEMES = [
  ["classic", "Classic"],
  ["arcade", "Arcade HP"],
  ["segments", "Segments"],
  ["loader", "Loader"],
];

export const BAR_SIZES = [
  ["small", "Small", 30],
  ["medium", "Medium", 42],
  ["large", "Large", 56],
  ["xlarge", "Extra Large", 70],
];

export const BAR_COLORS = [
  ["automatic", "Automatic"],
  ["sky", "Sky Blue", ["#71b8f0"]],
  ["mint", "Mint", ["#49c49a"]],
  ["amber", "Amber", ["#e6a94f"]],
  ["rose", "Rose", ["#e7849c"]],
  ["violet", "Violet", ["#a58ceb"]],
  ["ocean", "Ocean", ["#55c8ff", "#8869f2"]],
  ["aurora", "Aurora", ["#47d7ae", "#609cfa"]],
  ["sunset", "Sunset", ["#ffbf62", "#ec679a"]],
];

export const PROVIDERS = [
  ["codex", "Codex"],
  ["claude", "Claude"],
];

export function preferences(saved) {
  const color = (value) => BAR_COLORS.some(([id]) => id === value) ? value : "automatic";
  return {
    codex: saved?.codex !== false,
    claude: saved?.claude !== false,
    session: saved?.session !== false,
    theme: THEMES.some(([id]) => id === saved?.theme) ? saved.theme : "classic",
    size: BAR_SIZES.some(([id]) => id === saved?.size) ? saved.size : "medium",
    codexColor: color(saved?.codexColor),
    claudeColor: color(saved?.claudeColor),
  };
}

export function barColors(t, choice, remaining, stale = false) {
  if (stale) return [t.dim];
  return BAR_COLORS.find(([id]) => id === choice)?.[2] ??
    [remaining < 15 ? t.blocked : remaining < 35 ? t.working : t.accent];
}

export function gradientSlice(from, to, offset, length, span) {
  if (offset === 0 && length === span) return [from, to];
  const channels = [1, 3, 5].map((index) => [
    Number.parseInt(from.slice(index, index + 2), 16),
    Number.parseInt(to.slice(index, index + 2), 16),
  ]);
  return [offset / span, (offset + length) / span].map((position) =>
    "#" + channels.map(([start, end]) =>
      Math.round(start + (end - start) * position).toString(16).padStart(2, "0")).join(""));
}

export function reading(provider, snapshot, now) {
  if (snapshot?.provider !== provider) return null;
  const used = snapshot.weeklyUsedPercent;
  const observed = Date.parse(snapshot.observedAt);
  const reset = Date.parse(snapshot.resetsAt);
  if (!Number.isFinite(used) || used < 0 || used > 100 ||
      !Number.isFinite(observed) || observed > now + 60_000 ||
      !Number.isFinite(reset) || reset <= now || observed >= reset) return null;
  const sessionUsed = snapshot.sessionUsedPercent;
  const sessionReset = Date.parse(snapshot.sessionResetsAt);
  const session = provider === "claude" && Number.isFinite(sessionUsed) && sessionUsed >= 0 && sessionUsed <= 100 &&
    Number.isFinite(sessionReset) && sessionReset > now ? { remaining: 100 - sessionUsed, reset: sessionReset } : null;
  return {
    remaining: 100 - used,
    reset,
    session,
    age: Math.max(0, now - observed),
    stale: now - observed > (provider === "codex" ? 3 : 15) * 60_000,
  };
}

export function duration(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export function pace(quota, now) {
  const week = 7 * 24 * 3_600_000;
  const elapsed = week - (quota.reset - now + quota.age);
  if (quota.stale || quota.remaining === 0 || elapsed < 6 * 3_600_000) return null;
  const projected = (100 - quota.remaining) * week / elapsed;
  if (projected > 100) return "At this pace, quota runs out before reset";
  return `At this pace, ~${Math.round(100 - projected)}% left at reset`;
}

export function codexDue(now, due, lastVisible) {
  return now >= due || !lastVisible || now < lastVisible || now - lastVisible > 12_000;
}

export function nextCodexRead(now, success, previousFailure) {
  return now + (!success && !previousFailure ? 15_000 : 60_000);
}
