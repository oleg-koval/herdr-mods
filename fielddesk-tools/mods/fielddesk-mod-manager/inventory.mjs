import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { packRows, readPacks } from "./packs.mjs";

const [app, command, argument, live = "{}"] = process.argv.slice(2);
const marketplace = join(homedir(), ".herdr", "marketplace");
const parking = join(app, "data", "mod-manager", "disabled");
const self = "fielddesk-mod-manager";
const folder = (kind) => kind === "mod" ? "mods" : "layouts";
const entries = (path) => existsSync(path) ? readdirSync(path, { withFileTypes: true }) : [];
const disabledCatalog = join(marketplace, "disabled");
const read = (path) => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
const json = (value) => console.log(JSON.stringify(value));
const safeName = (name) => /^[\w.-]+$/.test(name) && !name.startsWith(".");
const installed = new Set(["on", "update", "edited"]);

function call(program, args, timeout = 20_000) {
  const result = spawnSync(program, args, {
    encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, HERDR_APP_HOME: app, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.status !== 0) {
    throw new Error(result.error?.message || result.stderr.trim().split("\n").at(-1) || `${program} exited ${result.status}`);
  }
  return result.stdout.trim();
}

const catalogCommand = (...args) =>
  JSON.parse(call(process.execPath, [join(app, "mods", "marketplace", "mp.mjs"), ...args],
    args[0] === "status" ? 45_000 : 150_000));

function catalogStatus() {
  const catalog = catalogCommand("status");
  if (catalog.ok === false) throw new Error(catalog.message);
  return catalog;
}

const names = (dir, kind) => entries(dir)
  .filter((entry) => kind === "mod" ? entry.isDirectory() || entry.isSymbolicLink() : entry.name.endsWith(".json"))
  .map((entry) => kind === "mod" ? entry.name : entry.name.slice(0, -5))
  .filter(safeName)
  .filter((name) => kind === "layout" || ["mod.json", "main.js", "link.js"]
    .some((file) => existsSync(join(dir, name, file))));

function matching(value, name) {
  if (typeof value === "string")
    return value === name || value === `mod.open:${name}` || value.startsWith(`${name}.`);
  return Boolean(value && typeof value === "object" && Object.values(value).some((item) => matching(item, name)));
}

function diskEntry(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function managedFiles() {
  const files = read(join(app, ".managed.json")).files ?? {};
  const byItem = new Map();
  for (const [key, hash] of Object.entries(files)) {
    const parts = key.split("/");
    const config = parts.lastIndexOf("herdr-app");
    const [dir, entry, ...inside] = parts.slice(config + 1);
    if (config < 0 || !["mods", "layouts"].includes(dir) || !safeName(entry ?? "") ||
        !inside.every(safeName) || (dir === "layouts" && (!entry.endsWith(".json") || inside.length))) continue;
    const id = dir === "mods" ? `mod:${entry}` : `layout:${entry.slice(0, -5)}`;
    if (!byItem.has(id)) byItem.set(id, []);
    byItem.get(id).push({ path: join(app, dir, entry, ...inside), hash });
  }
  return byItem;
}

function managedStatus(files, root) {
  let unknown = false;
  for (const { path, hash } of files) {
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      unknown = true;
      continue;
    }
    try {
      const location = relative(root, realpathSync(path));
      if (location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location) ||
          !lstatSync(path).isFile() || createHash("sha256").update(readFileSync(path)).digest("hex") !== hash) {
        return "drift";
      }
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return "drift";
      unknown = true;
    }
  }
  return unknown ? "unknown" : "matches";
}

function inventory(catalog) {
  const shipped = read(join(app, "installed.json"));
  const managed = managedFiles();
  const root = realpathSync(app);
  const layouts = names(join(app, "layouts"), "layout");
  const layoutFiles = layouts.map((name) => {
    try {
      return [name, read(join(app, "layouts", `${name}.json`))];
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return [name, null];
    }
  });
  const invalidLayouts = new Set(layoutFiles.filter(([, layout]) => layout === null).map(([name]) => name));
  const keys = read(join(app, "keys.json"));
  const catalogLayouts = read(join(marketplace, "state.json")).layouts ?? {};
  const catalogAliases = Object.values(catalogLayouts).flatMap((record) => Object.values(record.files ?? {}));
  function filePolicy(kind, name) {
    const dir = folder(kind);
    const file = kind === "mod" ? name : `${name}.json`;
    const path = join(app, dir, file);
    const bundled = Object.hasOwn(shipped, kind === "mod" ? name : `layout:${name}`);
    const syncFiles = managed.get(`${kind}:${name}`);
    const disk = diskEntry(path);
    const protection = bundled ? "Built into Herdr" : syncFiles ? "Harness sync"
      : name === self || name === "marketplace" ? "Protected" : null;
    return { path, file, disk, linked: Boolean(disk?.isSymbolicLink()), protection, syncFiles };
  }
  const windows = read(join(app, "windows.json")).kept;
  const { active, mods = [], panes = [] } = JSON.parse(live);
  const inactiveLayouts = entries(disabledCatalog).flatMap((entry) => {
    const id = /^layout-(.+)-\d{4}-\d{2}-\d{2}T/.exec(entry.name)?.[1];
    if (!id) return [];
    return names(join(disabledCatalog, entry.name, "layouts"), "layout").map((name) => [name, id]);
  });
  const modInUse = (name) => mods.includes(name) || panes.includes(name) || matching(windows, name);
  const rows = ["mod", "layout"].flatMap((kind) => {
    const dir = folder(kind);
    const here = names(join(app, dir), kind);
    const parked = names(join(parking, dir), kind);
    const records = catalog[dir] ?? [];
    const remoteNames = kind === "mod" ? records.filter((row) => row.disabled).map((row) => row.id)
      : inactiveLayouts.filter(([, id]) => records.some((row) => row.id === id && row.state === "off"))
        .map(([name]) => name);
    const managedNames = [...managed.keys()].filter((id) => id.startsWith(`${kind}:`)).map((id) => id.slice(kind.length + 1));
    const bundledNames = Object.keys(shipped)
      .filter((id) => kind === "layout" ? id.startsWith("layout:") : !id.includes(":"))
      .map((id) => id.replace(/^layout:/, ""));
    return [...new Set([...here, ...parked, ...remoteNames, ...managedNames, ...bundledNames])].filter(safeName).map((name) => {
      const { path, file, disk, linked, protection, syncFiles } = filePolicy(kind, name);
      const saved = join(parking, dir, file);
      const present = here.includes(name);
      const enabled = present ? true : parked.includes(name) || remoteNames.includes(name) ? false : null;
      const record = records.find((row) => kind === "mod" ? row.id === name && (present || row.disabled)
        : Object.values(row.installedAs ?? {}).includes(name) || (!present && row.state === "off" && inactiveLayouts.some(([alias, id]) => alias === name && id === row.id)));
      const marker = kind === "mod" ? existsSync(join(path, ".marketplace")) : catalogAliases.includes(name);
      const hasCatalog = Boolean(record && (kind === "layout" || record.disabled || installed.has(record.state)));
      const source = protection ?? (marker || hasCatalog ? "Marketplace" : "Local");
      const aliases = Object.values(record?.installedAs ?? {});
      const bundle = kind === "layout"
        ? [...new Set([...(record?.mods ?? []), ...(catalogLayouts[record?.id]?.mods ?? [])])] : [];
      const inUse = kind === "mod" ? modInUse(name) : active === name || aliases.includes(active);
      const externalUse = kind === "mod" && (layoutFiles.some(([, layout]) => matching(layout, name)) || matching(keys, name));
      const bundleInUse = bundle.some((mod) => modInUse(mod) || matching(keys, mod)
        || layoutFiles.some(([layoutName, layout]) => !aliases.includes(layoutName) && matching(layout, mod)));
      const bundleProtected = [...aliases.map((name) => filePolicy("layout", name)), ...bundle.map((name) => filePolicy("mod", name))]
        .some((item) => item.linked || item.protection);
      const dependenciesReadable = (kind === "layout" && !hasCatalog) || invalidLayouts.size === 0;
      const changesAllowed = !protection && !linked && !bundleProtected;
      const canMove = changesAllowed && !inUse && dependenciesReadable && !externalUse && !bundleInUse
        && (source === "Local" || hasCatalog);
      const reason = kind === "layout" && invalidLayouts.has(name) ? "Invalid JSON"
        : linked ? "Linked on disk" : inUse ? null
        : externalUse || bundleInUse ? "Used by a layout, pane or shortcut"
        : bundleProtected ? "Bundle contains protected files"
        : marker && !hasCatalog ? "Managed by its layout or source" : null;
      return {
        id: `${kind}:${name}`, kind, name, title: record?.title ?? name, present, enabled, inUse, source,
        state: record?.state, reason, path, saved, remote: hasCatalog && record.id,
        freshness: syncFiles ? managedStatus(syncFiles, root) : null,
        canEnable: changesAllowed && !disk && (parked.includes(name) || (hasCatalog && record.state === "off")),
        canDisable: present && canMove,
        canUpdate: changesAllowed && present && source === "Marketplace" && hasCatalog && record.state === "update"
          && !record.problems?.length && (kind === "mod" || (dependenciesReadable && !inUse && !bundleInUse)),
      };
    });
  });
  const plugins = (catalog.plugins ?? []).filter((plugin) => typeof plugin.id === "string").map((plugin) => ({
    id: `plugin:${plugin.id}`, kind: "plugin", name: plugin.id, title: plugin.name ?? plugin.id,
    enabled: typeof plugin.on === "boolean" ? plugin.on : null,
    source: "Marketplace", reason: plugin.description,
  }));
  const { packs, warnings } = readPacks(app);
  return { rows: [...packRows(rows, packs, warnings), ...plugins], warnings };
}

// The Claude plugin marketplace that carries the catalog: settings.json's fielddesk_marketplace.
function marketplaceName() {
  try {
    const name = read(join(app, "settings.json")).fielddesk_marketplace;
    return typeof name === "string" && safeName(name) ? name : null;
  } catch {
    return null;
  }
}

function checkCatalog(catalog) {
  // Marketplace reports an absolute source path when configured to use a local checkout.
  if (typeof catalog.repo === "string" && isAbsolute(catalog.repo)) {
    if (catalog.cloned === false) throw new Error("The configured local checkout is unavailable.");
    const revision = catalog.commit ? ` (${catalog.commit})` : "";
    return { catalog, checkState: "local", message: `Checked the local Marketplace catalog${revision}. Sync its checkout to see newer revisions.` };
  }
  const name = marketplaceName();
  if (!name) {
    return { catalog, checkState: "local", message: "Checked the installed Marketplace catalog. Set fielddesk_marketplace in settings.json to refresh it first." };
  }
  call("claude", ["plugin", "marketplace", "update", name], 120_000);
  const refreshed = catalogStatus();
  if (refreshed.cloned === false) throw new Error("The Marketplace checkout is unavailable after refresh.");
  return { catalog: refreshed, checkState: "remote", message: "Marketplace catalog refreshed." };
}

function move(catalog, enable) {
  const lock = join(parking, ".lock");
  mkdirSync(parking, { recursive: true });
  mkdirSync(lock);
  try {
    const row = inventory(catalog).rows.find((row) => row.id === argument);
    if (!row || row.remote || !(enable ? row.canEnable : row.canDisable)) {
      throw new Error("The item changed. Refresh the list.");
    }
    mkdirSync(join(parking, folder(row.kind)), { recursive: true });
    const [from, to] = enable ? [row.saved, row.path] : [row.path, row.saved];
    if (!diskEntry(from) || diskEntry(to)) throw new Error(`${row.name} changed. Refresh the list.`);
    renameSync(from, to);
  } finally {
    rmdirSync(lock);
  }
}

function apply(row, catalog) {
  const allowed = { enable: row?.canEnable, disable: row?.canDisable, update: row?.canUpdate };
  if (!Object.hasOwn(allowed, command) || !allowed[command]) throw new Error("This action is unavailable. Refresh to see the current state.");
  if (!row.remote) {
    move(catalog, command === "enable");
    return `${row.name} ${command}d`;
  }
  const result = catalogCommand(command === "update" ? "enable" : command, row.kind, row.remote);
  if (!result.ok) throw new Error(result.message);
  return result.message;
}

function readCatalog() {
  if (!existsSync(join(app, "mods", "marketplace", "mp.mjs"))) {
    return { catalog: {}, checkState: "unavailable" };
  }
  try {
    const catalog = catalogStatus();
    return command === "check" ? checkCatalog(catalog) : { catalog };
  } catch (error) {
    return { catalog: {}, checkState: "failed", warning: `Marketplace unavailable. ${error.message}` };
  }
}

try {
  const { catalog, ...status } = readCatalog();
  const { rows, warnings } = inventory(catalog);
  if (command === "list" || command === "check") {
    json({ rows, ...status, manifestWarnings: warnings });
  }
  else json({ message: apply(rows.find((row) => row.id === argument), catalog) });
} catch (error) {
  json({ error: error.message });
  process.exitCode = 1;
}
