import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import {
  agents, checking, closeOverlay, exec, hc, layout, machines, nextCommand, notify, openOverlay, panes, props, run,
  setShared, settings, shared, spaces, terminals, theme, window as appWindow,
} from "herdr";
import {
  activeRowIndex, allToggleLabel, avatarColor, avatarInk, avatarLetter, closeConfirm, expandAll, groupAttention, groupConnection, isExpanded, isMachineExpanded, liveSelection, machineGroups, mergeConfirm,
  mergeSnapshot, mergeSummary, needsYou, planMerge, renamePlan, rowTail, selectState, spacesSize, tally, toggleAllSelected,
  toggleExpanded, toggleMachineExpanded, toggleSelected,
} from "./plan.js";
import { connectedAgents } from "./connected-agents.js";
import { tabLead, tabTitle } from "./tab-title.js";
import { moveTerminals, stillOpen } from "./move.js";
import { CreateSpace } from "./create.js";
import {
  applyModVersion, configBusy, machineModBadge, recoverConfigSync, modApplyBusy, recoverModApply, refreshModStatus, renderModDetails, savedModStatus,
  statusButton, updateConfig,
} from "./mod-status.js";

const SELECTED = "fielddesk-spaces.selected";
const SPACE_SHORTCUTS = "1234567890";
const EXPANDED = "fielddesk-spaces.expanded";
const COLLAPSED_MACHINES = "fielddesk-spaces.collapsedMachines";
const AUTO_SPACES_HEIGHT = "autoSpacesHeight";
// Merge and Close ask first through Herdr's confirm mod, which runs exactly one command. That
// command is ours, "fielddesk-spaces.<kind>"; the chosen spaces wait here until it arrives.
const PENDING = "fielddesk-spaces.pending";
const PENDING_MAX_MS = 10 * 60 * 1000;

const statusLabels = { blocked: "Needs input", working: "Running", idle: "Idle", done: "Done", unknown: "No status reported" };
const icon = (name) => svg(`mods/workspace-chrome/${name}.svg`);
const orderedSpaces = () => machineGroups(spaces()).flatMap((group) => group.spaces);
// The New space dialog sizes itself to its content; only the width is fixed.
export const openCreate = () => openOverlay({ mod: "fielddesk-spaces", kind: "dialog", width: 560, props: { view: "create" } });
const io = {
  run, hc, panes, spaces,
  sleep: (ms) => exec("sleep", [String(ms / 1000)]),
};

function fitSpaces(rowCount, selected) {
  const sidebar = layout()?.children?.find((node) => node.id === "sidebar");
  const lists = sidebar?.children?.find((node) => node.id === "sidebar-lists");
  const block = lists?.children?.find((node) => node.id === "spaces" && node.content?.mod === "fielddesk-spaces");
  const queue = lists?.children?.find((node) => node.id === "agent-queue" && node.content?.mod === "fielddesk-queue");
  if (!block) return;
  const storageKey = `${AUTO_SPACES_HEIGHT}:${shared("layout")}`;
  const current = block.size?.px;
  const tracked = (localStorage.getItem(storageKey) ?? "").split(",").filter(Boolean);
  const auto = current != null && tracked.includes(String(current));
  if (!auto && tracked.length) localStorage.removeItem(storageKey);
  if (auto && tracked.length > 1 && tracked.at(-1) === String(current)) localStorage.setItem(storageKey, String(current));
  if (!auto && block.size?.weight !== 2) return;
  const queueWeight = queue && !queue.hidden && queue.size?.weight;
  if (!queueWeight && !auto) return;
  const fixed = [...sidebar.children, ...lists.children]
    .filter((node) => node !== block && !node.hidden)
    .reduce((height, node) => height + (node.size?.px ?? 0), 0);
  const available = window.viewport_size().height / (settings().zoom || 1) - fixed;
  const size = queueWeight ? spacesSize(available, rowCount, selected, queueWeight) : { weight: 2 };
  if (size.px === block.size?.px && size.weight === block.size?.weight) return;
  // A resize applies after render. Retain the previous height until the layout applies it.
  if (size.px != null) localStorage.setItem(storageKey, [current, size.px].filter((px) => px != null).join(","));
  run("layout.resize", { id: block.id, ...size });
}

function checkbox(t, state) {
  const on = state !== "none";
  return h_flex().size(14).flex_none().items_center().justify_center().rounded(3).border_1()
    .border_color(on ? t.accent : t.dim).when(on, (el) => el.bg(t.accent))
    .when(on, (el) => el.child(icon(state === "all" ? "check" : "minus").size(10).text_color(t.accent_foreground)));
}

function textButton(t, id, label, click, { disabled = false, danger = false } = {}) {
  return h_flex().id(id).role("button").accessibility_label(label).h(24).px(7).flex_none().items_center().rounded(5)
    .text_size(11.5).text_color(t.muted)
    .when(disabled, (el) => el.opacity(0.4))
    .when(!disabled, (el) => el.cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(danger ? t.blocked : t.foreground)).on_click(click))
    .child(label);
}

export default class FielddeskSpaces extends View {
  init(_props, cx) {
    if (props()?.view === "create") {
      this.create = new CreateSpace();
      return this.create.init(_props, cx);
    }
    this.modDetails = props()?.modDetails;
    if (this.modDetails) return;
    this.rename = props()?.view === "rename";
    this.hover = null;
    this.busy = null;
    this.scroll = ScrollHandle.new();
    this.revealed = null;
    this.quickSwitch = false;
    if (this.rename) return this.initRename(cx);
    if (checking()) return;
    setShared(SELECTED, []);
    cx.spawn(() => recoverModApply(true));
    cx.spawn(() => recoverConfigSync());
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "new") openCreate();
        else if (command === "check-mod-status") cx.spawn((cx) => this.checkModStatus(cx));
        else if (command === "apply-mod-version") {
          const pending = this.takePending("apply");
          if (pending && this.checkingMods) notify({ title: "Check mod status is running", body: "Apply after it finishes.", level: "warning" });
          else if (pending?.details?.config) cx.spawn(() => updateConfig(pending.details));
          else if (pending) cx.spawn(() => applyModVersion(pending.details));
        } else if (command === "merge") await this.applyMerge(cx);
        else if (command === "close") this.applyClose(cx);
        else if (command === "jump-start" || command === "jump-stop") {
          this.quickSwitch = command === "jump-start" && Boolean(appWindow()?.active);
          cx.notify();
        } else if (this.quickSwitch && appWindow()?.active && /^jump-[0-9]$/.test(command)) {
          const target = orderedSpaces()[SPACE_SHORTCUTS.indexOf(command.at(-1))];
          if (target) run("space.select", { id: target.id });
        }
      }
    });
  }

  async close() {
    this.create?.closing();
    this.prefix?.release();
    this.suffix?.release();
  }

  selection() {
    return liveSelection(shared(SELECTED) ?? [], orderedSpaces());
  }

  // Merge and Close: remember what was chosen, then let the confirm mod run our command.
  ask(kind, { title, detail }, snapshot = {}) {
    setShared(PENDING, { kind, ids: this.selection(), ...snapshot, at: Date.now() });
    openOverlay({
      mod: "confirm", kind: "dialog", width: 420, height: 200,
      props: { title, detail, command: { name: `fielddesk-spaces.${kind}`, args: {} } },
    });
  }

  // A copy takes the plan once, so a second copy of this mod hearing the command does nothing.
  takePending(kind) {
    const pending = shared(PENDING);
    if (!pending || pending.kind !== kind || Date.now() - pending.at > PENDING_MAX_MS) return null;
    setShared(PENDING, null);
    return pending;
  }

  askMerge() {
    const all = orderedSpaces();
    const ids = this.selection();
    const paneRows = panes();
    const plan = planMerge(all, paneRows, ids);
    if (!plan.sources.length) return false;
    const t = tally(all, paneRows, agents(), plan.sources.map((space) => space.id));
    this.ask("merge", mergeConfirm(plan, t), { ids, snapshot: mergeSnapshot(plan, t) });
    return true;
  }

  askClose() {
    const ids = this.selection();
    if (ids.length) {
      const all = orderedSpaces();
      this.ask("close", closeConfirm(tally(all, panes(), agents(), ids), all.filter((space) => ids.includes(space.id))));
    }
  }

  async applyMerge(cx) {
    const pending = this.takePending("merge");
    if (!pending || this.busy) return;
    const all = orderedSpaces();
    const selected = pending.ids.map((id) => all.find((space) => space.id === id)).filter(Boolean);
    const paneRows = panes();
    const plan = selected.length === pending.ids.length ? planMerge(selected, paneRows, pending.ids) : null;
    const t = plan ? tally(all, paneRows, agents(), plan.sources.map((space) => space.id)) : null;
    const stillConfirmed = plan && JSON.stringify(mergeSnapshot(plan, t)) === JSON.stringify(pending.snapshot);
    if (!stillConfirmed) {
      setShared(SELECTED, liveSelection(pending.ids, all));
      if (!this.askMerge()) notify({ title: "Merge changed", body: "The selected spaces changed. Select them and confirm again.", level: "warning" });
      cx.notify();
      return;
    }
    this.busy = "Merging…";
    cx.notify();
    try {
      const result = await moveTerminals(plan, io);
      const remaining = await stillOpen(plan, io);
      notify(mergeSummary(plan, result, remaining));
      run("space.select", { id: plan.target.id });
    } catch (error) {
      notify({ title: "Merge failed", body: String(error?.message ?? error), level: "error" });
    }
    this.busy = null;
    setShared(SELECTED, []);
    cx.notify();
  }

  applyClose(cx) {
    const pending = this.takePending("close");
    if (!pending) return;
    for (const id of liveSelection(pending.ids, spaces())) run("space.close", { id, confirmed: true });
    setShared(SELECTED, []);
    cx.notify();
  }

  openRename() {
    openOverlay({ mod: "fielddesk-spaces", kind: "dialog", width: 380, props: { view: "rename", ids: this.selection() } });
  }

  async checkModStatus(cx) {
    if (this.checkingMods) return;
    this.animateModStatus = false;
    this.checkingMods = true;
    cx.notify();
    try {
      const motion = await exec("defaults", ["read", "com.apple.universalaccess", "reduceMotion"], { timeout: 1000 })
        .catch(() => null);
      this.animateModStatus = motion?.code === 0
        ? motion.stdout.trim() === "0"
        : Boolean(motion?.stderr.includes("Could not find key 'reduceMotion'"));
      cx.notify();
      await recoverModApply();
      if (modApplyBusy() || configBusy()) return;
      const connected = machines();
      const groups = machineGroups(spaces(), [null, ...connected.map((machine) => machine.name)]);
      await refreshModStatus(groups, new Map(connected.map((machine) => [machine.name, machine.layout])));
    } catch {
      notify({ title: "Could not save the Fielddesk mod check", level: "warning" });
    } finally {
      this.checkingMods = false;
      cx.notify();
    }
  }

  header(t, all, groups, expanded, collapsed, picked, quickSwitch) {
    const label = allToggleLabel(groups, expanded);
    return h_flex().h(31).px(10).gap(4).items_center().flex_none().text_size(11.5).text_color(t.muted)
      .child(h_flex().id("fielddesk-spaces-all").role("check_box").accessibility_label("Select all spaces").size(20).flex_none()
        .items_center().justify_center().cursor_pointer()
        .on_click((_e, cx) => { setShared(SELECTED, toggleAllSelected(picked, all)); cx.notify(); })
        .child(checkbox(t, selectState(picked, all))))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child("Spaces"))
      .when(!quickSwitch, (el) => el.child(statusButton(t, "fielddesk-check-mod-status",
        this.checkingMods ? "Checking mod status" : "Check mod status", this.checkingMods ? "…" : "↻",
        (cx) => cx.spawn((cx) => this.checkModStatus(cx))).text_size(13).w(20).px(0).justify_center()))
      .child(textButton(t, "fielddesk-spaces-toggle", label, (_e, cx) => {
        if (label === "Collapse all") {
          setShared(EXPANDED, {});
          setShared(COLLAPSED_MACHINES, Object.fromEntries(groups.map((group) => [group.id, true])));
        } else {
          setShared(EXPANDED, expandAll(all));
          setShared(COLLAPSED_MACHINES, {});
        }
        cx.notify();
      }, { disabled: quickSwitch }))
      .child(h_flex().id("fielddesk-spaces-new").role("button").accessibility_label("New space").tooltip("New space (right-click: blank)").size(24).flex_none()
        .items_center().justify_center().rounded(5).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => openCreate())
        .on_mouse_down("right", () => run("space.new"))
        .child(icon("plus").size(14)));
  }

  machineRow(t, group, collapsed, quickSwitch, connection, snapshot) {
    const expanded = isMachineExpanded(collapsed, group.id);
    const active = group.spaces.some((space) => space.active);
    const attention = connection ? null : groupAttention(group.spaces);
    const label = [`${expanded ? "Collapse" : "Expand"} ${group.name} spaces`, connection,
      connection && "Showing cached Spaces"].filter(Boolean).join(", ");
    const toggle = (cx) => {
      setShared(COLLAPSED_MACHINES, toggleMachineExpanded(collapsed, group.id));
      this.skipScrollOnce = true;
      cx.notify();
    };
    const toggleRow = h_flex().id(`fielddesk-machine-${group.id}`).min_w(0).flex_1().h(25).pl(8).gap(6).items_center().rounded(6)
      .when(active && !expanded, (el) => el.bg(t.selected).text_color(t.foreground))
      .when(!quickSwitch, (el) => el.role("button").accessibility_label(label)
        .tab_index(0).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_key_down((event, cx) => {
          if (event.key !== "enter" && event.key !== "space") return;
          cx.stop_propagation();
          toggle(cx);
        })
        .on_click((_event, cx) => toggle(cx)))
      .child(icon(expanded ? "chevron-down" : "chevron-right").size(11).text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).font_semibold().text_color(t.muted).child(group.name))
      .child(div().flex_none().min_w(14).text_size(10).text_color(t.muted).child(String(group.spaces.length)))
      .when(Boolean(attention), (el) => el.child(div().flex_none().text_color(t[attention]).child("●")));
    return h_flex().h(25).pr(4).gap(3).items_center().flex_none().child(toggleRow)
      .when(!quickSwitch, (el) => el.child(machineModBadge(t, group, connection, snapshot, this.checkingMods, this.animateModStatus)))
      .when(quickSwitch && Boolean(connection), (el) => el.child(div().flex_none().text_size(10)
        .text_color(connection === "Offline" ? t.blocked : t.muted).child(connection)));
  }

  batchBar(t, all, picked) {
    const plan = planMerge(all, panes(), picked);
    const idle = !this.busy;
    return h_flex().id("fielddesk-spaces-batch").mx(8).mb(4).h(32).px(8).gap(2).items_center().flex_none().rounded(7).bg(t.raised)
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(this.busy ?? `${picked.length} selected`))
      .child(textButton(t, "fielddesk-spaces-rename", "Rename", () => this.openRename(), { disabled: !idle }))
      .child(textButton(t, "fielddesk-spaces-merge", "Merge", () => this.askMerge(), { disabled: !idle || !plan.sources.length }))
      .child(textButton(t, "fielddesk-spaces-close", "Close", () => this.askClose(), { disabled: !idle, danger: true }))
      .child(h_flex().id("fielddesk-spaces-clear").role("button").accessibility_label("Clear selection").tooltip("Clear selection")
        .size(22).flex_none().items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { setShared(SELECTED, []); cx.notify(); })
        .child(icon("x").size(12)));
  }

  spaceRow(t, space, index, state, count, cached) {
    const { picked, expanded, colors, anySelected } = state;
    const open = isExpanded(expanded, space.id);
    const chosen = picked.includes(space.id);
    const shortcut = this.quickSwitch ? SPACE_SHORTCUTS[index] : undefined;
    const showCheck = !shortcut && (chosen || anySelected || this.hover === space.id);
    const tail = rowTail(space, true);
    const fill = avatarColor(colors[space.id], index, t);
    const toggle = (_event, cx) => {
      cx.stop_propagation();
      setShared(EXPANDED, toggleExpanded(expanded, space.id));
      cx.notify();
    };
    return h_flex().id(`fielddesk-space-${space.id}`).h(30).pl(4).pr(8).gap(4).items_center().flex_none().rounded(7).cursor_pointer()
      .when(space.active, (el) => el.bg(t.selected))
      .when(!space.active && chosen, (el) => el.bg(t.hover))
      .when(!space.active && !chosen, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover((hovered, cx) => {
        const next = hovered ? space.id : (this.hover === space.id ? null : this.hover);
        if (next !== this.hover) { this.hover = next; cx.notify(); }
      })
      .on_click(() => run("space.select", { id: space.id }))
      .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: space.id } } }))
      .child(h_flex().id(`fielddesk-space-chevron-${space.id}`).role("button").tab_index(0).accessibility_label(`${open ? "Collapse" : "Expand"} ${space.name}, ${count} ${count === 1 ? "agent" : "agents"}`)
        .size(18).flex_none().items_center().justify_center().rounded(4).text_color(t.dim)
        .hover((s) => s.text_color(t.foreground))
        .focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
        .on_key_down((event, cx) => { if (event.key === "enter" || event.key === "space") toggle(event, cx); })
        .on_click(toggle)
        .child(icon(open ? "chevron-down" : "chevron-right").size(12)))
      .child(h_flex().id(`fielddesk-space-pick-${space.id}`).role(shortcut ? "button" : "check_box").accessibility_label(shortcut ? `Open ${space.name} with ${shortcut}` : `Select ${space.name}`)
        .size(18).flex_none().items_center().justify_center().rounded(5)
        .when(shortcut, (el) => el.bg(t.accent).text_size(11).font_bold().text_color(t.accent_foreground).child(shortcut))
        .when(!shortcut && !showCheck, (el) => el.bg(fill).text_size(10.5).font_bold().text_color(avatarInk(fill)).child(avatarLetter(space.name)))
        .when(showCheck, (el) => el.child(checkbox(t, chosen ? "all" : "none")))
        .on_click((_e, cx) => {
          if (shortcut) return;
          cx.stop_propagation();
          setShared(SELECTED, toggleSelected(picked, space.id));
          cx.notify();
        }))
      .child(div().flex_1().min_w(0).truncate().ml(5).tooltip(cached ? `${space.name} · Cached` : space.name)
        .text_color(space.active ? t.foreground : cached ? t.dim : t.muted).child(space.name))
      .when(Boolean(tail), (el) => el.child(div().flex_none().max_w(90).truncate().text_size(11).text_color(t.muted).child(tail)))
      .when(count > 0, (el) => el.child(div().flex_none().text_size(10).text_color(t.muted)
        .tooltip(`${count} ${count === 1 ? "agent" : "agents"}`).child(String(count))))
      .when(!cached && needsYou(space.status), (el) => el.child(div().flex_none().text_color(t[space.status]).child("●")));
  }

  tabRow(t, space, tab, allPanes, cached) {
    const name = tabTitle(tab, tabLead(allPanes, tab.id));
    const on = space.active && tab.active;
    return h_flex().id(`fielddesk-tab-${tab.id}`).h(26).pl(46).pr(8).gap(7).items_center().flex_none().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => {
        if (!space.active) run("space.select", { id: space.id });
        run("tab.select", { id: tab.id });
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "fielddesk-tab-menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: space.id } } });
      })
      .child(div().flex_1().min_w(0).truncate().tooltip(name).text_size(12).text_color(on ? t.foreground : t.muted)
        .child(tab.zoomed ? `${name} Z` : name))
      .when(!cached && needsYou(tab.status), (el) => el.child(div().flex_none().text_color(t[tab.status]).child("●")));
  }

  agentRow(t, agent) {
    const status = statusLabels[agent.status] ?? statusLabels.unknown;
    return h_flex().id(`fielddesk-space-agent-${agent.id}`).h(23).pl(58).pr(8).gap(6)
      .items_center().flex_none().rounded(5).cursor_pointer().role("button").tab_index(0)
      .focus((el) => el.bg(t.hover).border_1().border_color(t.accent))
      .accessibility_label(`${agent.name}, ${status}`).tooltip(`${agent.name} · ${status}`)
      .when(agent.focused, (el) => el.bg(t.selected))
      .hover((el) => el.bg(t.hover))
      .on_key_down((event, cx) => {
        if (event.key !== "enter" && event.key !== "space") return;
        cx.stop_propagation();
        run(agent.command, { terminal: agent.target });
      })
      .on_click(() => run(agent.command, { terminal: agent.target }))
      .child(div().size(5).rounded_full().flex_none().bg(t[agent.status] ?? t.muted))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.foreground).child(agent.name));
  }

  rows(t, all, groups, state) {
    const allPanes = panes();
    const connected = connectedAgents(agents(), terminals(), allPanes, all);
    const position = new Map(all.map((space, index) => [space.id, index]));
    const { connections, modSnapshot } = state;
    const available = new Set(groups.filter((group) => !groupConnection(group, connections)).flatMap((group) => group.spaces.map((space) => space.id)));
    const agentsByTab = connected.filter((agent) => available.has(agent.space))
      .reduce((counts, agent) => ({ ...counts, [agent.tab]: (counts[agent.tab] ?? 0) + 1 }), {});
    const rows = groups.flatMap((group) => {
      const connection = groupConnection(group, connections);
      const cached = Boolean(connection);
      const header = this.machineRow(t, group, state.collapsed, state.quickSwitch, connection, modSnapshot);
      if (!isMachineExpanded(state.collapsed, group.id)) return [header];
      return [header, ...group.spaces.flatMap((space) => {
        const members = cached ? [] : connected.filter((agent) => agent.space === space.id);
        const head = this.spaceRow(t, space, position.get(space.id) ?? 0, state, members.length, cached);
        return isExpanded(state.expanded, space.id) ? [head, ...space.tabs.flatMap((tab) => [
          this.tabRow(t, space, tab, allPanes, cached),
          ...members.filter((agent) => agent.tab === tab.id).map((agent) => this.agentRow(t, agent)),
        ])] : [head];
      })];
    });
    return { rows, activeAt: activeRowIndex(groups, state.expanded, state.collapsed, agentsByTab) };
  }

  initRename(cx) {
    const make = (name) => {
      const input = InputState.new({ placeholder: name });
      input.on("change", (_e, cx) => cx.notify());
      input.on("submit", () => this.submitRename());
      input.on("focus", () => { this.field = name; });
      return input;
    };
    this.prefix = make("Prefix");
    this.suffix = make("Suffix");
    this.field = "Prefix";
    this.handle = cx.focus_handle();
    this.prefix.focus();
    cx.timer.after(600, () => this.prefix.focus());
  }

  renameItems() {
    return renamePlan(spaces(), props()?.ids ?? [], this.prefix.value(), this.suffix.value());
  }

  submitRename() {
    const items = this.renameItems();
    closeOverlay(props().overlay);
    for (const item of items) run("space.rename", { id: item.id, name: item.name });
    setShared(SELECTED, []);
  }

  renderRename() {
    const t = theme();
    const items = this.renameItems();
    const chosen = (props()?.ids ?? []).length;
    const count = `${chosen} ${chosen === 1 ? "space" : "spaces"}`;
    const field = (label, input) => v_flex().gap(5)
      .child(div().text_size(11.5).text_color(t.muted).child(label))
      .child(Input.new(input).h(34).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8).text_color(t.foreground));
    const button = (id, label, primary, click, disabled = false) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5)
      .when(disabled, (el) => el.opacity(0.4))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(click))
      .child(label);
    return v_flex().id("fielddesk-spaces-rename-dialog").track_focus(this.handle).w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "tab") (this.field === "Prefix" ? this.suffix : this.prefix).focus();
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child(`Rename ${count}`))
        .child(div().text_size(11).text_color(t.muted).child("Esc")))
      .child(field("Prefix", this.prefix))
      .child(field("Suffix", this.suffix))
      .child(v_flex().gap(3).text_size(11.5).text_color(t.muted)
        .children(items.slice(0, 3).map((item) => div().truncate().child(`${item.from}  →  ${item.name}`)))
        .when(items.length > 3, (el) => el.child(div().text_color(t.muted).child(`and ${items.length - 3} more`))))
      .child(h_flex().gap(8).justify_end()
        .child(button("fielddesk-rename-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("fielddesk-rename-apply", "Rename", true, () => this.submitRename(), !items.length)));
  }

  render() {
    if (this.create) return this.create.render();
    if (this.rename) return this.renderRename();
    if (this.modDetails) {
      const setConfirm = (value, cx) => { this.confirmModApply = value; cx.notify(); };
      return renderModDetails(theme(), this.modDetails, props().overlay, this.confirmModApply, setConfirm, (details, cx) => {
        setConfirm(null, cx);
        setShared(PENDING, { kind: "apply", details, at: Date.now() });
        run("fielddesk-spaces.apply-mod-version", {});
      });
    }
    if (!appWindow()?.active) this.quickSwitch = false;
    const t = theme();
    const all = orderedSpaces();
    const connected = machines();
    const groups = machineGroups(all, [null, ...connected.map((machine) => machine.name)]);
    const picked = liveSelection(shared(SELECTED) ?? [], all);
    const expanded = shared(EXPANDED) ?? {};
    const savedCollapsed = shared(COLLAPSED_MACHINES) ?? {};
    const collapsed = this.quickSwitch ? {} : savedCollapsed;
    const state = {
      picked, expanded, collapsed, quickSwitch: this.quickSwitch, colors: shared("space.colors") ?? {}, anySelected: picked.length > 0,
      connections: new Map(connected.map((machine) => [machine.name, machine.layout])), modSnapshot: savedModStatus(),
    };
    const { rows, activeAt } = this.rows(t, all, groups, state);
    fitSpaces(rows.length, state.anySelected);
    const active = all.find((space) => space.active)?.id ?? null;
    const place = `${active}@${activeAt}`;
    const skipScroll = this.skipScrollOnce;
    this.skipScrollOnce = false;
    if (place !== this.revealed) {
      this.revealed = place;
      if (activeAt >= 0 && !skipScroll) this.scroll.scroll_to_item(activeAt);
    }
    return v_flex().id("fielddesk-spaces").size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(this.header(t, all, groups, expanded, collapsed, picked, state.quickSwitch))
      .when(picked.length > 0, (el) => el.child(this.batchBar(t, all, picked)))
      .child(v_flex().id("fielddesk-spaces-list").flex_1().min_h(0).px(8).pb(12).gap(1).overflow_y_scrollbar().track_scroll(this.scroll)
        .children(rows));
  }
}
