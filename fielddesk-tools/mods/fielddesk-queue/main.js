import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, appHome, layout, machines, panes, props, readTextFile, run, setAgentOrder, setShared, shared, spaces, terminals, theme } from "herdr";
import { cacheDot, queueRowName, rowDetail } from "./row.js";
import { DEFAULT_CONTEXT_LABEL, contextLabelFrom } from "./label.js";
import { blockedRecords, liveCount, navigationOrder, queueAgentName, queueGroups, queueHelpers, queueOwners, sections, urgentBlock, urgentHeight, URGENT_ROW_HEIGHT } from "./priority.js";

// The second line names the space and, when the session keeps one, its context label. The dot
// before the name is Cache Expiry's cooling colour (hover for the idle time); without that mod
// installed there is no dot.
const DISCLOSURES = "fielddesk-queue.disclosures";

function queueButton(el, t, label, activate) {
  return el.role("button").tab_index(0).accessibility_label(label)
    .focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
    .hover((s) => s.bg(t.hover)).cursor_pointer()
    .on_key_down((event, cx) => {
      if (event.key !== "enter" && event.key !== "space") return;
      cx.stop_propagation();
      activate(cx);
    })
    .on_click((_event, cx) => activate(cx));
}

function agentRow(t, agent, context, heat, urgent) {
  const name = urgent ? agent.name : queueRowName(agent.name, agent.space_name);
  const dot = cacheDot(heat, agent.status);
  const status = sections.find(([key]) => key === agent.status)?.[1];
  const open = () => agent.pane ? run("pane.focus", { pane: agent.pane }) : run("terminal.peek", { terminal: agent.address });
  return v_flex().id(`fielddesk-agent-${agent.key ?? agent.address}`).gap(2).px(9).py(3).rounded(5)
    .when(urgent, (el) => el.h(URGENT_ROW_HEIGHT).flex_none().text_size(13))
    .when(agent.focused, (el) => el.bg(t.selected))
    .when(Boolean(agent.pane) || agent.status !== "stopped", (el) =>
      queueButton(el, t, [name, status, agent.space_name].filter(Boolean).join(", "), open))
    .child(h_flex().gap(6).items_center()
      .when(urgent, (el) => el.flex_none())
      .when(Boolean(dot), (el) => el.child(div().id(`fielddesk-cache-${agent.address}`).size(6).rounded_full().flex_none()
        .bg(dot.color).tooltip(dot.tooltip)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground)
        .when(urgent, (el) => el.line_height("16px")).child(name)))
    .child(div().truncate().text_color(t.muted).text_size(11)
      .when(urgent, (el) => el.flex_none().line_height("14px"))
      .child(rowDetail(agent.space_name, context)));
}

function syncUrgent(block, count) {
  const px = urgentHeight(count);
  if (!px) {
    if (!block.hidden) run("layout.hide", { id: block.id });
    return;
  }
  if (block.size?.px !== px) run("layout.resize", { id: block.id, px });
  if (block.hidden) run("layout.show", { id: block.id });
}

function urgentPanel(t, rows, renderRow) {
  return v_flex().id("fielddesk-needs-input").size_full().bg(t.chrome).px(12).pb(4)
    .child(h_flex().h(28).flex_none().items_center().px(2).gap(6)
      .child(div().text_size(13).text_color(t.blocked).child("Needs input"))
      .child(div().text_size(11).text_color(t.muted).child(String(rows.length))))
    .child(v_flex().id("fielddesk-needs-input-list").flex_1().min_h(0).overflow_y_scrollbar()
      .children(rows.map(renderRow)));
}

export default class Attention extends View {
  init(_props, cx) {
    this.previous = new Map();
    this.stopped = new Map();
    this.contextLabel = DEFAULT_CONTEXT_LABEL;
    cx.spawn(async (cx) => {
      this.contextLabel = contextLabelFrom(await readTextFile(`${appHome()}/settings.json`).catch(() => null));
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const urgent = props()?.urgent === true;
    const contextLabel = this.contextLabel;
    const heat = shared("cache-expiry.heat") ?? {};
    const projects = new Map(spaces().map((space) => [space.id, space]));
    const tabs = new Map([...projects.values()].flatMap((space) => space.tabs.map((tab) => [tab.id, tab])));
    const ready = new Set(machines().filter((machine) => machine.layout === "ready").map((machine) => machine.name));
    const all = new Map(terminals().map((term) => [term.address, term]));
    const live = [...agents()].sort((a, b) => b.seq - a.seq).map((agent) => ({
      ...agent,
      name: queueAgentName(agent, tabs.get(agent.tab)?.named, urgent),
    }));
    const owners = queueOwners([...projects.values()], panes(), live);
    const helpers = queueHelpers(all, owners);
    const visible = [...live, ...helpers.filter((helper) => sections.some(([key]) => key === helper.status))];
    const records = blockedRecords(all, [...owners.values(), ...helpers]);
    const blocked = [...visible.filter((agent) => agent.status === "blocked"), ...records];
    const renderRow = (agent) => agentRow(t, agent, all.get(agent.address)?.labels?.[contextLabel], heat[agent.address], urgent);
    if (urgent) return urgentPanel(t, blocked, renderRow);

    const block = urgentBlock(layout());
    if (block) syncUrgent(block, blocked.length);
    const current = new Map(visible.map((entry) => [entry.address, entry]));
    for (const [address, entry] of this.previous) {
      const space = projects.get(entry.space);
      // A disconnected machine, hidden space, or agent that still has a live terminal
      // is not evidence of a stop. Herdr can remove a finished terminal from its view.
      if (current.has(address) || all.get(address)?.state === "live" || !space || (space.machine && !ready.has(space.machine))) continue;
      this.stopped.set(address, { ...entry, pane: null, focused: false, status: "stopped" });
    }
    for (const [address, entry] of this.stopped) {
      if (current.has(address) || !projects.has(entry.space)) this.stopped.delete(address);
    }
    this.previous = current;
    const recent = [...this.stopped].slice(-8);
    this.stopped = new Map(recent);
    const queue = queueGroups([...visible, ...records, ...recent.reverse().map(([, entry]) => entry)]);
    if (block) setAgentOrder(navigationOrder(queue));
    const groups = block ? queue.filter(({ status }) => status !== "blocked") : queue;
    const count = liveCount(groups);
    const disclosures = shared(DISCLOSURES) ?? {};
    return v_flex().id("fielddesk-attention").size_full().bg(t.chrome).p(12).gap(8).text_size(13)
      .child(h_flex().flex_none().justify_between().items_center().px(2)
        .child(div().text_color(t.foreground).text_size(15).child("Attention"))
        .child(div().text_color(t.muted).text_size(11).child(`${count} ${count === 1 ? "agent" : "agents"}`)))
      .when(!groups.length, (el) => el.child(div().text_color(t.muted).child(blocked.length ? "No other agents reporting status" : "No agents reporting status")))
      .child(v_flex().id("fielddesk-queue-list").flex_1().min_h(0).gap(4).overflow_y_scrollbar()
        .children(groups.map(({ status, label, rows }) => {
          const expanded = status === "blocked" || (disclosures[status] ?? status === "working");
          const heading = h_flex().id(`fielddesk-queue-${status}`).h(28).px(8).gap(6).flex_none()
            .items_center().rounded(5).text_size(11).text_color(status === "idle" ? t.muted : t[status] ?? t.muted)
            .when(status !== "blocked", (el) => el.child(div().w(10).child(expanded ? "▾" : "›")))
            .child(div().flex_1().child(label))
            .child(div().child(String(rows.length)));
          const header = status === "blocked" ? heading : queueButton(heading, t,
            `${label}, ${rows.length}, ${expanded ? "expanded" : "collapsed"}`, (cx) => {
              setShared(DISCLOSURES, { ...shared(DISCLOSURES), [status]: !expanded });
              cx.notify();
            });
          return v_flex().flex_none().child(header)
            .when(expanded, (el) => el.children(rows.map(renderRow)));
        })));
  }
}
