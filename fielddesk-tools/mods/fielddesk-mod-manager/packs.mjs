import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const name = /^[a-z0-9][a-z0-9-]*$/;
const version = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const directories = (path) => readdirSync(path, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && name.test(entry.name) && entry.name.trim() === entry.name)
  .map((entry) => entry.name);

function readPack(path, id) {
  if (!lstatSync(path).isFile()) throw new Error("expected a regular file");
  const pack = JSON.parse(readFileSync(path, "utf8"));
  if (pack?.schemaVersion !== 1 || pack.id !== id || typeof pack.name !== "string" || !pack.name.trim()) {
    throw new Error("invalid manifest version, ID or name");
  }
  const { type, url, ref } = pack.source ?? {};
  if (type !== "git" || typeof url !== "string" || !/^https:\/\/[a-zA-Z0-9.-]+(\/[a-zA-Z0-9_.-]+)+$(?![\s\S])/.test(url) ||
      typeof ref !== "string" || !/^refs\/(heads|tags)\/[a-zA-Z0-9][a-zA-Z0-9_./-]*$(?![\s\S])/.test(ref)) {
    throw new Error("invalid Git update source");
  }
  const members = [["mod", "mods"], ["layout", "layouts"]].flatMap(([kind, key]) => {
    const ids = pack.provides?.[key];
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
        !ids.every((asset) => typeof asset === "string" && name.test(asset) && asset.trim() === asset)) {
      throw new Error(`invalid ${key} list`);
    }
    return ids.map((asset) => `${kind}:${asset}`);
  });
  if (pack.version !== undefined && (typeof pack.version !== "string" ||
      pack.version.trim() !== pack.version || !version.test(pack.version))) throw new Error("invalid pack version");
  const requires = pack.requires?.packs === undefined ? {} : pack.requires.packs;
  if (!members.length || !requires || typeof requires !== "object" || Array.isArray(requires) ||
      !Object.entries(requires).every(([key, bounds]) => key.trim() === key &&
        key.split("/").length === 2 && key.split("/").every((part) => name.test(part)) &&
        bounds && typeof bounds === "object" && !Array.isArray(bounds) &&
        Object.entries(bounds).every(([bound, value]) => ["minimum", "before"].includes(bound) &&
          typeof value === "string" && value.trim() === value && version.test(value)))) {
    throw new Error("invalid pack members or dependencies");
  }
  return { id, title: pack.name, version: pack.version, members, requires, sourceDetails: `${url} · ${ref}` };
}

function publisherPacks(root, publisher) {
  try {
    return directories(join(root, publisher)).map((pack) => {
      const id = `${publisher}/${pack}`;
      try {
        return { pack: readPack(join(root, id, "herdr.json"), id) };
      } catch (error) {
        return { warning: `${id}: ${error.message}` };
      }
    });
  } catch (error) {
    return [{ warning: `${publisher}: ${error.message}` }];
  }
}

export function readPacks(app) {
  const root = join(app, "packs");
  try {
    if (!lstatSync(root).isDirectory()) throw new Error("expected a real packs directory");
    const results = directories(root).flatMap((publisher) => publisherPacks(root, publisher));
    return { packs: results.flatMap(({ pack }) => pack ? [pack] : []),
      warnings: results.flatMap(({ warning }) => warning ? [warning] : []) };
  } catch (error) {
    return { packs: [], warnings: error.code === "ENOENT" ? [] : [`Pack manifests: ${error.message}`] };
  }
}

function compare(a, b) {
  const left = a.split(".").map(BigInt);
  const right = b.split(".").map(BigInt);
  const first = left.findIndex((part, index) => part !== right[index]);
  return first === -1 ? 0 : left[first] > right[first] ? 1 : -1;
}

function satisfies(pack, { minimum, before }) {
  if (!minimum && !before) return true;
  return typeof pack.version === "string" && version.test(pack.version) && pack.version.trim() === pack.version &&
    (!minimum || compare(pack.version, minimum) >= 0) && (!before || compare(pack.version, before) < 0);
}

export function packRows(rows, packs, warnings) {
  const active = (pack) => rows.some((row) => row.enabled && pack.members.includes(row.id));
  const owners = (id) => packs.filter((pack) => pack.members.includes(id));
  const byId = Object.fromEntries(packs.map((pack) => [pack.id, pack]));
  const enabled = new Set(rows.filter((row) => row.enabled).map((row) => row.id));
  const ready = (pack) => pack.members.every((id) => enabled.has(id) && owners(id).length === 1);
  function unmet(pack, trail = [pack.id]) {
    return Object.entries(pack.requires).flatMap(([id, bounds]) => {
      const other = byId[id];
      return other && !trail.includes(id) && ready(other) && satisfies(other, bounds) &&
        !unmet(other, [...trail, id]).length ? [] : [id];
    });
  }
  const known = new Set(rows.map(({ id }) => id));
  const missing = [...new Set(packs.flatMap(({ members }) => members))]
    .filter((id) => !known.has(id)).map((id) => {
      const [kind, name] = id.split(":");
      return { id, kind, name, title: name, present: false, enabled: null, source: "herdr.json" };
    });
  const items = [...rows, ...missing].map((row) => {
    const matches = owners(row.id);
    if (!matches.length) return row;
    if (matches.length > 1) return { ...row, reason: "Multiple packs declare this item", canEnable: false, canDisable: false, canUpdate: false };
    const [pack] = matches;
    const dependent = packs.find((other) => Object.hasOwn(other.requires, pack.id) && active(other));
    const needed = unmet(pack);
    const dependencyBlocked = Boolean(needed.length || warnings.length);
    return { ...row, pack: pack.title, packId: pack.id, sourceDetails: pack.sourceDetails, dependencyBlocked,
      canEnable: row.canEnable && !dependencyBlocked, canUpdate: row.canUpdate && !dependencyBlocked,
      canDisable: row.canDisable && !dependent && !warnings.length,
      reason: dependent && row.canDisable ? `Required by ${dependent.title}`
        : needed.length ? `Needs ${needed.join(", ")}`
          : warnings.length ? "Pack dependencies unchecked" : row.reason };
  });
  return [...items, ...packs.map((pack) => {
    const members = items.filter((row) => pack.members.includes(row.id));
    const enabled = members.filter((row) => row.enabled).length;
    const absent = members.filter((row) => !row.present && row.enabled !== false).length;
    const needed = unmet(pack);
    const details = [`${enabled} of ${pack.members.length} enabled`,
      absent ? `${absent} missing` : null,
      needed.length ? `Needs ${needed.join(", ")}` : null];
    return { id: `pack:${pack.id}`, kind: "pack", name: pack.id, title: pack.title,
      present: members.some((row) => row.present),
      enabled: enabled ? true : members.every((row) => row.enabled === false) ? false : null,
      source: "herdr.json", sourceDetails: pack.sourceDetails,
      state: members.some((row) => row.state === "update") ? "update" : null,
      freshness: members.some((row) => row.freshness === "drift") ? "drift" : null,
      reason: details.filter(Boolean).join(" · ") };
  })];
}
