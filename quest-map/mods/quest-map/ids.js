// Pure: a mission's id is its first stable key, never its rank or name, so marks, `after` links,
// carry-over counts and XP events survive across days.

const GH_PR = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

export function parseGhUrl(href) {
  if (typeof href !== "string") return null;
  const m = GH_PR.exec(href);
  return m ? `gh:${m[1]}/${m[2]}#${m[3]}`.toLowerCase() : null;
}

const nonEmpty = (v) => (typeof v === "string" && v !== "" ? v : null);

// Link kind -> how to read an id from it, in priority order.
const BY_KIND = [
  ["linear", (l) => nonEmpty(l.key)],
  ["pr", (l) => parseGhUrl(l.href)],
  ["slack", (l) => nonEmpty(l.href)],
  ["email", (l) => (nonEmpty(l.thread) ? `mail:${l.thread}` : null)],
  ["notion", (l) => nonEmpty(l.page)],
];

export function missionId(item, newId = () => globalThis.crypto.randomUUID()) {
  const own = nonEmpty(item?.id);
  if (own) return own;
  const links = Array.isArray(item?.links) ? item.links : [];
  for (const [kind, read] of BY_KIND) {
    for (const link of links) {
      if (link?.t !== kind) continue;
      const id = read(link);
      if (id) return id;
    }
  }
  return newId();
}
