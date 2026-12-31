import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  appHome, checking, exec, focused, home, layout, nextCommand, notify, openOverlay, panes, props, readTextFile, run, setShared, shared, spaces, theme,
} from "herdr";
import { Consolidation } from "./consolidation-view.js";
import { KEY_SHARED, checkJevDashboard, checkJevKey, jevBin, jevIcon, keyRecord } from "./jev.js";
import { JevRouting } from "./jev-view.js";
import { findNode, hasPanel, panelShows } from "./panel.js";
import { sendWrapUp, wrapUpTarget } from "./wrap-up.js";

// The tab bar only has Files and Changes buttons, so these side-panel blocks (children of the
// "panel-body" stack) get their buttons here, each shown only when the layout has that block.
// `mod` marks a panel whose mod is installed separately: no button until it is there.
const PANEL_BUTTONS = [
  { child: "prs", mod: "gh-prs", icon: "git-compare", label: "Pull requests" },
  { child: "review", icon: "circle-check", label: "Review queue" },
];

function togglePanel(child) {
  if (panelShows(layout(), child)) return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child });
  run("layout.show", { id: "panel" });
}

function action(t, id, icon, label, click, on = false) {
  return h_flex().id(`fielddesk-${id}`).role("button").accessibility_label(label).tooltip(label)
    .size(28).items_center().justify_center().rounded(4).flex_none()
    .text_color(on ? t.foreground : click ? t.muted : t.dim).when(on, (el) => el.bg(t.selected))
    .when(Boolean(click), (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer().on_click(click)
      .tab_index(0).focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
      .on_key_down((event, cx) => {
        if (event.key !== "enter" && event.key !== "space") return;
        cx.stop_propagation();
        click(event, cx);
      }))
    .child(svg(`mods/workspace-chrome/${icon}.svg`).size(16));
}

function deskToggle(t, rail) {
  const label = rail.hidden ? "Show Desk" : "Hide Desk";
  const toggle = () => run("layout.toggle", { id: rail.id });
  return h_flex().id("fielddesk-rail-toggle").role("button").tab_index(0).accessibility_label(label)
    .tooltip(`${label} (Session tree and Handoff)`).h(26).px(6).flex_none().items_center()
    .rounded(4).text_size(11).text_color(t.muted).cursor_pointer()
    .focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_key_down((event, cx) => {
      if (event.key !== "enter" && event.key !== "space") return;
      cx.stop_propagation();
      toggle();
    })
    .on_click(toggle).child(label);
}

export default class RepositoryStrip extends View {
  init(_props, cx) {
    if (props()?.view === "jev") {
      this.jev = new JevRouting();
      return this.jev.init(cx);
    }
    if (props()?.view === "consolidate") {
      this.consolidation = new Consolidation();
      return this.consolidation.start(cx);
    }
    this.jevStatus = "checking";
    this.missingPanels = new Set(PANEL_BUTTONS.filter((entry) => entry.mod).map((entry) => entry.child));
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "new-task") this.openTask();
        else if (command === "jev") this.openJev();
        else if (command === "consolidate") this.openConsolidation();
      }
    });
    this.refreshJev(cx);
    this.refreshPanels(cx);
    cx.timer.every(15_000, (cx) => { this.refreshJev(cx); this.refreshPanels(cx); });
  }

  refreshPanels(cx) {
    cx.spawn(async (cx) => {
      for (const { child, mod } of PANEL_BUTTONS.filter((entry) => entry.mod)) {
        const missing = !(await readTextFile(`${appHome()}/mods/${mod}/mod.json`).catch(() => null));
        if (missing === this.missingPanels.has(child)) continue;
        this.missingPanels = new Set(missing ? [...this.missingPanels, child] : [...this.missingPanels].filter((id) => id !== child));
        cx.notify();
      }
    });
  }

  refreshJev(cx) {
    cx.spawn(async (cx) => {
      const status = await checkJevDashboard(exec);
      if (status === this.jevStatus) return;
      this.jevStatus = status;
      cx.notify();
    });
    if (this.keyBusy || keyRecord(shared(KEY_SHARED), Date.now() / 1000)) return;
    this.keyBusy = true;
    cx.spawn(async () => {
      const health = await checkJevKey(exec, jevBin(home()));
      this.keyBusy = false;
      setShared(KEY_SHARED, { ...health, ts: Date.now() / 1000 });
    });
  }

  openJev() {
    openOverlay({ mod: "fielddesk-repo", kind: "dialog", width: 560, props: { view: "jev" } });
  }

  openConsolidation() {
    const space = focused()?.space ?? spaces().find((entry) => entry.active)?.id;
    if (!space) return;
    openOverlay({ mod: "fielddesk-repo", kind: "dialog", width: 430, props: { view: "consolidate", space } });
  }

  openTask() {
    const focus = focused();
    const space = spaces().find((entry) => entry.id === focus?.space);
    const folder = space?.folder || focus?.cwd;
    if (!space || !folder) return;
    openOverlay({
      mod: "fielddesk-task", kind: "dialog", width: 420,
      props: { space: space.id, folder, machine: space.machine },
    });
  }

  wrapUp(expected, cx) {
    const current = wrapUpTarget(focused(), panes());
    if (this.wrapping || current?.address !== expected.address || current?.command !== expected.command || !current.idle) return;
    this.wrapping = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await sendWrapUp(exec, current);
      } catch {
        notify({ title: "Wrap up could not be sent", level: "error", timeout: 3500 });
      } finally {
        this.wrapping = false;
        cx.notify();
      }
    });
  }

  render() {
    if (this.jev) return this.jev.render();
    if (this.consolidation) return this.consolidation.render();
    const t = theme();
    const root = layout();
    const rail = findNode(root, "fielddesk-rail");
    const focus = focused();
    const space = spaces().find((entry) => entry.id === focus?.space);
    const allPanes = panes();
    const pane = allPanes.find((entry) => entry.pane === focus?.pane);
    const wrapUp = wrapUpTarget(focus, allPanes);
    const folder = focus?.cwd || space?.folder || "";
    const project = folder.split(/[\\/]/).filter(Boolean).at(-1) ?? space?.name ?? "No workspace";
    const key = shared(KEY_SHARED);
    const icon = jevIcon(this.keyBusy && !key ? "checking" : key?.state, this.jevStatus);
    const color = (name) => t[name] ?? name;
    return h_flex().size_full().min_w(0).overflow_hidden().px(12).gap(9).items_center().bg(t.chrome).border_b(1).border_color(t.border).text_size(12)
      .child(rail ? deskToggle(t, rail) : div().flex_none().text_color(t.accent).child("Fielddesk"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted)
        .child([project, pane?.branch, space?.machine ?? (space ? "Local" : null)].filter(Boolean).join("  /  ")))
      .when(Boolean(space && folder), (el) => el.child(action(t, "new-task", "folder-plus", "New task", () => this.openTask())))
      .when(Boolean(space?.tabs.length > 1), (el) => el.child(action(t, "consolidate", "layers", "Consolidate space", () => this.openConsolidation())))
      .when(Boolean(folder), (el) => el.child(action(t, "copy-folder", "files", "Copy path", (_e, cx) => {
        cx.write_to_clipboard(folder);
        notify({ title: "Folder path copied", level: "info", timeout: 2200 });
      })))
      .children(PANEL_BUTTONS.filter(({ child }) => hasPanel(root, child) && !this.missingPanels.has(child))
        .map(({ child, icon, label }) => action(t, child, icon, label, () => togglePanel(child), panelShows(root, child))))
      .when(Boolean(wrapUp), (el) => el.child(action(t, "wrap-up", "archive",
        this.wrapping ? "Sending wrap up…" : wrapUp.idle ? `Wrap up (${wrapUp.command})` : "Wrap up when the session is idle",
        wrapUp.idle && !this.wrapping ? (_e, cx) => this.wrapUp(wrapUp, cx) : null)))
      .child(action(t, "mod-manager", "settings", "Mods and Layouts",
        () => run("mod.open", { name: "fielddesk-mod-manager" })))
      .child(h_flex().id("fielddesk-jev-status").role("button").accessibility_label(icon.tooltip).tooltip(icon.tooltip)
        .size(24).flex_none().items_center().justify_center().rounded(4)
        .hover((s) => s.bg(t.hover)).cursor_pointer().on_click(() => this.openJev())
        .tab_index(0).focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
        .on_key_down((event, cx) => {
          if (event.key !== "enter" && event.key !== "space") return;
          cx.stop_propagation();
          this.openJev();
        })
        .child(icon.merged ? div().size(12).rounded_full().bg(color(icon.ring))
          : h_flex().size(12).rounded_full().border(2).border_color(color(icon.ring)).items_center().justify_center()
            .child(div().size(4).rounded_full().bg(color(icon.dot)))));
  }
}
