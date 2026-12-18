import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, machines, notify, openOverlay, readTextFile, setShared, shared } from "herdr";
import { configStatus, fielddeskFiles, machineStatus, modStatus, revision, syncSummary } from "./mod-status-data.js";

const key = "fielddesk-mod-status";
const applyKey = "fielddesk-spaces.mod-apply";
const configKey = "fielddesk-spaces.config-sync";
const applyTimeout = 45000;
const applyDeadline = 75000;
const syncTimeout = 300000;
const approvedFiles = (pin) => github(`repos/oleg-koval/herdr-mods/git/trees/${pin}?recursive=1`).then(fielddeskFiles);
const approvedPath = "repos/oleg-koval/dotfiles/contents/herdr/vendor/mods?ref=main";
const upstreamPath = "repos/oleg-koval/herdr-mods/commits/main";
const configPath = "repos/oleg-koval/dotfiles/commits/main";
// The scheduled updater installed by dotfiles' harness sync; exit 127 means the machine is not enrolled.
const harnessSync = (command, on, timeout) =>
  exec("sh", ["-c", 'f="$HOME/.local/bin/codex-harness-sync"; [ -x "$f" ] || exit 127; exec "$f" "$@"',
    "codex-harness-sync", command], { on, timeout });
const readSync = (on) => harnessSync("status", on, 60000)
  .then((result) => syncSummary(result.stdout, result.code)).catch(() => null);
const reachable = (group, connections) => group.id === "local" || connections.get(group.name) === "ready";

export function savedModStatus() {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

async function readJson(command, args, options) {
  const result = await exec(command, args, options);
  if (result.code !== 0) throw new Error("Read failed");
  return JSON.parse(result.stdout);
}

const github = (path) => readJson("gh", ["api", path], { timeout: 8000 });

async function references() {
  const [approved, upstream, config] = await Promise.all([
    github(approvedPath).then((pin) => revision(pin.sha)).catch(() => null),
    github(upstreamPath).then((commit) => revision(commit.sha)).catch(() => null),
    github(configPath).then((commit) => revision(commit.sha)).catch(() => null),
  ]);
  return { approved, upstream, config };
}

async function observe(machine, approved, files, script) {
  const on = machine.id === "local" ? null : machine.name;
  const result = await readJson("python3", ["-IB", "-c", script, files, on ? "" : appHome()], { on, timeout: 6000 });
  if (![result.present, result.different].every((count) => Number.isInteger(count) && count >= 0)) throw new Error("Invalid file check");
  return { ...result, approved, at: Date.now() };
}

export async function refreshModStatus(groups, connections) {
  const reference = await references();
  if (shared(configKey)?.phase === "failed") setShared(configKey, null);
  const managed = reference.approved && await approvedFiles(reference.approved).catch(() => null);
  const files = managed && JSON.stringify(managed);
  const script = files && await readTextFile(`${appHome()}/mods/fielddesk-spaces/mod-status.py`).catch(() => null);
  const observed = await Promise.all(groups.map(async (group) => {
    const [last, sync] = await Promise.all([
      canCheck(group, connections, script) ? observe(group, reference.approved, files, script).catch(() => null) : null,
      reachable(group, connections) ? readSync(group.id === "local" ? null : group.name) : null,
    ]);
    return [group.id, last, sync];
  }));
  const previous = savedModStatus();
  const checks = observed.map(([id, last, sync]) => {
    const saved = previous.checks?.[id];
    return [id, { verified: Boolean(last), last: last ?? saved?.last, sync }];
  });
  const retained = Object.entries(previous.checks ?? {}).map(([id, check]) => [id, { ...check, verified: false }]);
  saveStatus({
    reference: { ...reference, applyAvailable: Boolean(managed?.["mods/fielddesk-spaces/mod-apply.py"]) },
    checks: Object.fromEntries([...retained, ...checks]),
  });
}

function saveStatus(snapshot) {
  localStorage.setItem(key, JSON.stringify(snapshot));
  setShared(key, snapshot);
}

function canCheck(group, connections, script) {
  return script && (group.id === "local" || connections.get(group.name) === "ready");
}

const connected = (name) => machines().some((machine) => machine.name === name && machine.layout === "ready");
const expired = (job) => Date.now() >= job.deadline;
export const modApplyBusy = () => {
  const job = shared(applyKey);
  return job?.phase === "applying" && !expired(job);
};

function stillApplying(job) {
  const active = shared(applyKey);
  return active?.phase === "applying" && active.operation === job.operation;
}

function finishApply(job, receipt) {
  if (!stillApplying(job)) return;
  const verified = receipt?.operation === job.operation && receipt.approved === job.approved
    && receipt.root === job.root && receipt.present === job.count && receipt.different === 0;
  if (!verified) throw new Error("Could not verify the applied files. Run Check mod status.");
  const snapshot = savedModStatus();
  const last = { ...receipt, at: Date.now() };
  if (snapshot.reference?.approved === job.approved) {
    saveStatus({ ...snapshot, checks: { ...snapshot.checks, [job.id]: { ...snapshot.checks?.[job.id], verified: true, last } } });
  }
  setShared(applyKey, null);
  notify({ title: `Fielddesk verified on ${job.name}`, body: receipt.backup ? `Backup saved at ${receipt.backup}` : "Managed files match." });
}

function failApply(job, error) {
  if (!stillApplying(job)) return;
  const message = error?.message || "Run Check mod status and try again.";
  setShared(applyKey, { ...job, phase: "failed", message });
  notify({ title: `Could not apply on ${job.name}`, body: message, level: "warning" });
}

async function findReceipt(job) {
  const on = job.id === "local" ? null : job.name;
  const receipt = await readTextFile(`${job.root}/.portable-backups/.fielddesk-apply-receipt.json`, { on })
    .then(JSON.parse).catch(() => null);
  return receipt?.operation === job.operation ? receipt : null;
}

async function receiptAfterReload(job) {
  await exec("sleep", ["1"], { timeout: 3000 });
  const receipt = await findReceipt(job);
  if (receipt || !stillApplying(job) || expired(job)) return receipt;
  const remaining = job.deadline - Date.now();
  await exec("sleep", [String(Math.max(0, remaining) / 1000)], { timeout: applyDeadline + 2000 });
  return stillApplying(job) ? findReceipt(job) : null;
}

export async function recoverModApply(afterReload = false) {
  const job = shared(applyKey);
  if (job?.phase !== "applying") return;
  try {
    const receipt = job.count ? await findReceipt(job) : null;
    const verified = receipt ?? (afterReload && job.count && !expired(job) ? await receiptAfterReload(job) : null);
    if (verified) finishApply(job, verified);
    else if (expired(job)) throw new Error("Apply was interrupted. Run Check mod status to verify the files.");
  } catch (error) {
    failApply(job, error);
  }
}

async function installPinned(job, on, files, script) {
  try {
    return await readJson("python3", ["-IB", "-c", script, JSON.stringify(files), on ? "" : appHome(),
      job.approved, job.root, job.operation], { on, timeout: applyTimeout });
  } catch {
    const receipt = await findReceipt(job);
    if (receipt) return receipt;
    throw new Error("Could not install and verify the managed files. Run Check mod status.");
  }
}

export async function applyModVersion(details) {
  if (modApplyBusy()) return;
  const { id, name } = details;
  const local = id === "local";
  const on = local ? null : name;
  const snapshot = savedModStatus();
  const check = snapshot.checks?.[id];
  const approved = snapshot.reference?.approved;
  if (modStatus(null, snapshot.reference, check) !== "Drift" || !details.last?.root
      || check.last.root !== details.last.root || approved !== details.reference?.approved
      || (!local && (!on || id !== `machine:${on}` || !connected(on)))) {
    notify({ title: "Fielddesk status changed", body: "Run Check mod status before applying.", level: "warning" });
    return;
  }
  const started = Date.now();
  const job = {
    id, name, approved, root: check.last.root, started, operation: `${started}:${id}`,
    phase: "applying", deadline: started + applyDeadline,
  };
  setShared(applyKey, job);
  try {
    if ((await github(approvedPath)).sha !== approved) throw new Error("The managed pin changed. Run Check mod status.");
    const files = await approvedFiles(approved);
    if (!files["mods/fielddesk-spaces/mod-apply.py"]) throw new Error("The managed pin predates in-app apply.");
    const script = await readTextFile(`${appHome()}/mods/fielddesk-spaces/mod-apply.py`);
    if (!stillApplying(job)) return;
    if (expired(job)) throw new Error("Apply timed out. Run Check mod status.");
    if (on && !connected(on)) throw new Error("The machine disconnected. Run Check mod status after it reconnects.");
    const applying = { ...job, count: Object.keys(files).length, deadline: Date.now() + applyTimeout + 5000 };
    setShared(applyKey, applying);
    const receipt = await installPinned(applying, on, files, script);
    finishApply(applying, receipt);
  } catch (error) {
    failApply(job, error);
  }
}

export const configBusy = () => {
  const job = shared(configKey);
  return job?.phase === "updating" && Date.now() < job.started + syncTimeout + 5000;
};

// Runs the machine's own updater, which installs dotfiles main (config and the pinned mods), then re-reads it.
export async function updateConfig({ id, name }) {
  if (configBusy() || modApplyBusy()) return;
  const on = id === "local" ? null : name;
  if (on && (id !== `machine:${on}` || !connected(on))) {
    notify({ title: "Fielddesk status changed", body: "Run Check mod status before updating.", level: "warning" });
    return;
  }
  setShared(configKey, { id, name, phase: "updating", started: Date.now() });
  let result = null;
  try {
    result = await harnessSync("sync", on, syncTimeout).catch(() => null);
  } finally {
    await settleConfig(id, name, result);
  }
}

// Saves the machine's updater status with a fresh main, then ends the job. Also runs after a mod reload,
// because installing this computer's config replaces this mod's own files mid-update.
async function settleConfig(id, name, result) {
  const on = id === "local" ? null : name;
  const [sync, config] = await Promise.all([readSync(on),
    github(configPath).then((commit) => revision(commit.sha)).catch(() => null)]);
  const snapshot = savedModStatus();
  saveStatus({ ...snapshot, reference: { ...snapshot.reference, config: config ?? snapshot.reference?.config },
    checks: { ...snapshot.checks, [id]: { ...snapshot.checks?.[id], sync } } });
  const ok = result ? result.code === 0 && result.stdout.includes("HARNESS_SYNC_OK")
    : Boolean(sync?.enrolled && !sync.failure && !sync.drift.length);
  setShared(configKey, ok ? null : { id, name, phase: "failed", message: sync?.failure ?? "The update did not finish. Run Check mod status." });
  notify(ok ? { title: `Config updated on ${name}`, body: `Installed ${short(sync?.installed)}.` }
    : { title: `Could not update on ${name}`, body: sync?.failure ?? "Run Check mod status and try again.", level: "warning" });
}

export async function recoverConfigSync() {
  const job = shared(configKey);
  if (job?.phase === "updating" && job.id && job.name) await settleConfig(job.id, job.name, null).catch(() => null);
}

const short = (sha) => sha?.slice(0, 7) ?? "Unavailable";
const colors = { Current: "ansi2", Drift: "working", Offline: "blocked", Error: "working", Outdated: "working",
  "Config drift": "working", "Sync failed": "blocked" };
const symbols = { Current: "✓", Checking: "◌", Unchecked: "○", Drift: "△",
  Error: "⚠", Offline: "×", Connecting: "↔", "No mods": "−", Outdated: "↑", "Config drift": "△", "Sync failed": "⚠" };
const needsUpdate = (config) => ["Outdated", "Config drift", "Sync failed"].includes(config);

export function statusButton(t, id, label, text, action, color = t.muted, compact = false) {
  const activate = (cx) => { cx.stop_propagation(); action(cx); };
  return h_flex().id(id).role("button").tab_index(0).accessibility_label(label).tooltip(label)
    .h(24).when(compact, (el) => el.w(24).justify_center()).when(!compact, (el) => el.px(5))
    .flex_none().items_center().rounded(5).text_size(compact ? 13 : 10).text_color(color).cursor_pointer()
    .focus((s) => s.bg(t.hover).border_1().border_color(t.accent)).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => activate(cx))
    .on_key_down((e, cx) => { if (e.key === "enter" || e.key === "space") activate(cx); })
    .child(text);
}

const statusError = (status, reference) => status === "Unchecked" && reference
  ? reference.approved ? "Could not verify the installed Fielddesk files" : "Could not read the managed pin from GitHub"
  : null;

export function machineModBadge(t, group, connection, snapshot, checking, animate) {
  const check = snapshot.checks?.[group.id];
  const status = machineStatus(modStatus(connection, snapshot.reference, check),
    configStatus(check?.sync, snapshot.reference?.config));
  const details = { id: group.id, name: group.name, status, reference: snapshot.reference, check, last: check?.last };
  const reason = checking ? null : statusError(status, snapshot.reference);
  const visible = connection ?? (checking ? "Checking" : reason ? "Error" : status);
  const label = [`${group.name} mod status`, visible, reason].filter(Boolean).join(", ");
  const glyph = div().id(`fielddesk-mod-glyph-${group.id}`).opacity(visible === "Checking" ? 0.65 : 1)
    .when(animate && (visible === "Checking" || visible === "Current"), (el) => el.transition("opacity", 160))
    .when(animate && visible === "Checking", (el) => el.frames(["◜", "◝", "◞", "◟"], 100))
    .when(!animate || visible !== "Checking", (el) => el.child(symbols[visible] ?? "?"));
  return statusButton(t, `fielddesk-mod-status-${group.id}`, label, glyph, () =>
    openOverlay({ mod: "fielddesk-spaces", kind: "dialog", width: 365, props: { modDetails: details } }),
  t[colors[visible]] ?? t.muted, true);
}

export function renderModDetails(t, details, overlay, confirm, setConfirm, apply) {
  const { id, name } = details;
  const snapshot = shared(key);
  const reference = snapshot?.reference ?? details.reference;
  const check = snapshot ? snapshot.checks?.[id] : details.check;
  const last = check?.last ?? details.last;
  const connection = id !== "local" && !connected(name) ? "Offline" : null;
  const status = modStatus(connection, reference, check);
  const job = shared(applyKey);
  const same = job?.id === id && job.approved === reference?.approved;
  const busy = modApplyBusy();
  const canApply = status === "Drift" && Boolean(last?.root) && reference?.applyAvailable !== false && !busy;
  const confirmation = last?.root && `${reference?.approved}:${last.root}`;
  const confirmed = canApply && confirm === confirmation;
  const verified = last && `${new Date(last.at).toLocaleString()} · ${short(last.approved)}`;
  const result = { Current: "Files match", Drift: `${last?.different} managed files differ or are missing`,
    "No mods": "Fielddesk files were not found" }[status];
  const unavailable = statusError(status, reference);
  const visible = unavailable ? "Error" : status;
  const sync = check?.sync;
  const config = configStatus(sync, reference?.config);
  const configJob = shared(configKey)?.id === id ? shared(configKey) : null;
  const updating = configBusy();
  const configLine = sync?.enrolled
    ? `Config · ${config} · installed ${short(sync.installed)} · main ${short(reference?.config)}` : `Config · ${config}`;
  return v_flex().p(16).gap(8).bg(t.popover).text_color(t.foreground).text_size(12)
    .child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(name))
      .child(statusButton(t, "fielddesk-mod-status-close", "Close mod status", "Close", () => closeOverlay(overlay))))
    .child(div().text_color(t[colors[visible]] ?? t.muted).child(result ? `${visible} · ${result}` : visible))
    .child(div().child(`Managed pin · ${short(reference?.approved)}`))
    .child(div().child(`Upstream · ${short(reference?.upstream)}`))
    .child(div().text_color(t.muted).child(`Last verified · ${verified ?? "Never"}`))
    .when(Boolean(unavailable), (el) => el.child(div().text_color(t.muted).child(unavailable)))
    .when(Boolean(last) && !result, (el) => el.child(div().text_color(t.muted)
      .child(last.present ? (last.different ? `Last result · ${last.different} files differ or are missing` : "Last result · Files matched") : "Last result · No Fielddesk files")))
    .when(status === "Drift" && !last?.root && !busy, (el) => el.child(div().text_color(t.muted).child("Check mod status to confirm the install directory.")))
    .when(status === "Drift" && reference?.applyAvailable === false, (el) => el.child(div().text_color(t.muted).child("The managed pin predates in-app apply.")))
    .when(busy && same, (el) => el.child(div().text_color(t.muted).child("Applying and verifying…")))
    .when(same && job.phase === "failed" && job.started >= (last?.at ?? 0), (el) => el.child(div().text_color(t.blocked).child(job.message)))
    .when(status === "Current" && Boolean(last?.backup), (el) => el.child(div().text_color(t.muted).truncate().tooltip(last.backup).child(`Backup · ${last.backup}`)))
    .when(canApply && !confirmed, (el) => el.child(h_flex().justify_end().child(
      statusButton(t, "fielddesk-mod-apply", "Apply managed version", "Apply managed version", (cx) => setConfirm(confirmation, cx), t.accent))))
    .when(confirmed, (el) => el
      .child(div().child(`Apply ${short(reference.approved)} on ${name}? Changed files will be backed up.`))
      .child(div().text_color(t.muted).truncate().tooltip(last.root).child(last.root))
      .child(h_flex().gap(8).justify_end()
        .child(statusButton(t, "fielddesk-mod-cancel", "Cancel apply", "Cancel", (cx) => setConfirm(null, cx)))
        .child(statusButton(t, "fielddesk-mod-confirm", "Confirm apply", "Apply", (cx) => apply({ id, name, reference, last }, cx), t.accent))))
    .child(div().text_color(t[colors[config]] ?? t.muted).child(configLine))
    .when(Boolean(sync?.drift?.length), (el) => el.child(div().text_color(t.muted).child(`Differs · ${sync.drift.join(", ")}`)))
    .when(Boolean(sync?.failure), (el) => el.child(div().text_color(t.blocked).truncate().tooltip(sync.failure).child(sync.failure)))
    .when(config === "Not enrolled", (el) => el.child(div().text_color(t.muted).child("No scheduled updater. Run harness-sync setup from dotfiles.")))
    .when(updating && Boolean(configJob), (el) => el.child(div().text_color(t.muted).child("Updating from dotfiles main…")))
    .when(configJob?.phase === "failed", (el) => el.child(div().text_color(t.blocked).child(configJob.message)))
    .when(needsUpdate(config) && !connection && !updating && !busy, (el) => el.child(h_flex().justify_end().child(
      statusButton(t, "fielddesk-config-update", "Update config now", "Update now", (cx) => apply({ id, name, config: true }, cx), t.accent))));
}
