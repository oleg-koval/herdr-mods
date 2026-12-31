import { View, div } from "gpui-kit";
import { Button, Checkbox, h_flex, v_flex, Input, InputState } from "gpui-base";
import { appHome, checking, closeOverlay, exec, layout, openOverlay, panes, props, run, shared, setShared, theme } from "herdr";

import { inventoryKinds, visibleRows } from "./inventory-view.js";

const requiredKey = "mod-manager.required";
const operationKey = "mod-manager.operation";
const timeout = 330_000;
const packWidth = 104;
const sourceWidth = 104;
const statusWidth = 122;
const checklistWidth = 70;

function button(t, id, label, action, selected = false, primary = false) {
  return Button.new(id).accessibility_label(label).tab_index(0)
    .h(28).px(9).flex_none().items_center().rounded(6).cursor_pointer()
    .bg(primary ? t.accent : selected ? t.selected : t.surface)
    .text_color(primary ? t.accent_foreground : t.foreground)
    .hover((s) => s.bg(primary ? t.accent : t.hover))
    .focus((s) => s.border_1().border_color(t.accent))
    .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
    .child(label);
}

function activeMods(node) {
  if (!node || typeof node !== "object" || node.hidden) return [];
  return [node.content?.mod, ...Object.values(node).flatMap(activeMods)].filter(Boolean);
}

export default class ModManager extends View {
  init(_props, cx) {
    this.rows = null;
    this.filter = "All";
    this.sort = "title";
    this.descending = false;
    this.kind = "mod";
    this.search = InputState.new({ placeholder: "Find an item…" });
    this.search.on("change", (_event, cx) => cx.notify());
    if (!checking()) this.perform(cx, "list");
  }

  close() {
    this.search.release();
  }

  dismiss() {
    closeOverlay(props().overlay);
  }

  async request(command, id = "") {
    const home = appHome();
    const active = shared("layout");
    const result = await exec("node", [`${home}/mods/fielddesk-mod-manager/inventory.mjs`, home, command, id,
      JSON.stringify({ active, mods: activeMods(layout()), panes: panes().map((pane) => pane.mod).filter(Boolean) })], { timeout });
    const data = JSON.parse(result.stdout || "{}");
    if (result.code !== 0) throw new Error(data.error ?? result.stderr.trim());
    return data;
  }

  perform(cx, command, id) {
    if (this.busy) return;
    const lease = Date.now() + timeout + 5000;
    if (command !== "list" && Number(shared(operationKey)) > Date.now()) {
      this.notice = "Another change is in progress";
      cx.notify();
      return;
    }
    if (command !== "list") setShared(operationKey, lease);
    this.busy = command === "check" ? "Checking for updates…" : "Reloading inventory…";
    this.notice = null;
    this.failed = false;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await this.request(command, id);
        this.notice = command === "check" ? null : result.message || null;
        const snapshot = result.rows ? result : await this.request("list");
        this.rows = snapshot.rows;
        this.catalogWarning = snapshot.warning;
        if (command === "check" || command === "list") this.checkState = snapshot.checkState;
        if (command === "check") this.checkedAt = new Date();
        const warnings = [snapshot.warning, ...(snapshot.manifestWarnings ?? [])].filter(Boolean);
        if (warnings.length) {
          this.notice = [this.notice, ...warnings].filter(Boolean).join(" · ");
          this.failed = true;
        }
      } catch (error) {
        if (command === "check") this.checkState = "failed";
        this.notice = [this.notice, error.message].filter(Boolean).join(" · ");
        this.failed = true;
      } finally {
        if (command !== "list" && shared(operationKey) === lease) setShared(operationKey, null);
        this.busy = null;
        cx.notify();
      }
    });
  }

  fielddesk() {
    run("fielddesk-spaces.check-mod-status", {});
    openOverlay({
      mod: "fielddesk-spaces", kind: "dialog", width: 365,
      props: { modDetails: { id: "local", name: "This computer" } },
    });
  }

  row(t, row, active, running, required, actionWidth) {
    const key = row.id;
    const pinned = required.includes(key);
    const inUse = row.kind === "layout" ? active === row.name : running.has(row.name) || row.inUse;
    const enable = row.canEnable && !row.present;
    const action = (label, command) => button(t, `${key}-${command}`, label, (cx) => this.perform(cx, command, key));
    const status = inUse ? row.kind === "layout" ? "Active layout" : "In use"
      : row.enabled === true ? "Enabled" : row.enabled === false ? "Disabled"
        : row.uncertain || row.kind === "plugin" ? "Unknown" : "Missing";
    const issue = row.freshness === "drift" ? "Differs from synced files"
      : row.freshness === "unknown" ? "Files unchecked"
      : row.state === "update" ? "Update available"
      : row.state === "edited" ? "Local changes"
      : row.freshness === "matches" ? "Matches synced files" : null;
    return h_flex().id(key).min_h(38).px(12).gap(8).items_center()
      .border_b_1().border_color(t.border)
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().font_semibold().child(row.title))
        .when(Boolean(row.reason), (el) => el.child(
          div().truncate().text_size(11).text_color(t.muted).tooltip(row.reason).child(row.reason))))
      .child(div().w(packWidth).flex_none().truncate().text_size(12).text_color(t.muted)
        .tooltip(row.packId ?? "No pack manifest").child(row.pack ?? ""))
      .child(div().w(sourceWidth).flex_none().truncate().text_size(12).text_color(t.muted)
        .tooltip(row.sourceDetails ?? row.source ?? "").child(row.source ?? ""))
      .child(v_flex().w(statusWidth).flex_none()
        .child(div().text_size(12).text_color(row.enabled !== true && pinned ? t.blocked : t.foreground).child(status))
        .when(Boolean(issue), (el) => el.child(div().text_size(11)
          .text_color(row.freshness === "drift" ? t.blocked : t.muted).child(issue))))
      .child(h_flex().w(checklistWidth).flex_none().justify_center()
        .child(Checkbox.new(`${key}-required`).checked(pinned).tab_index(0)
          .accessibility_label(`Keep ${row.title} on my required list`)
          .tooltip(pinned ? "Remove from my required list" : "Add to my required list")
          .size(26).flex().items_center().justify_center().rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover)).focus((s) => s.border_1().border_color(t.accent))
          .on_change((selected, cx) => {
            const saved = required.filter((item) => item !== key);
            setShared(requiredKey, selected ? [...saved, key] : saved);
            cx.notify();
          })
          .child(div().size(14).rounded(3).border_1().border_color(pinned ? t.accent : t.muted)
            .when(pinned, (el) => el.bg(t.accent).text_color(t.accent_foreground)
              .text_size(10).flex().items_center().justify_center().child("✓")))))
      .when(actionWidth > 0, (el) => el.child(h_flex().w(actionWidth).flex_none().gap(4).justify_end()
        .when(!this.busy && row.present && row.kind === "layout" && !inUse && !row.dependencyBlocked, (el) => el.child(
          button(t, `${key}-switch`, "Switch", () => { this.dismiss(); run("layout.switch", { name: row.name }); })))
        .when(!this.busy && enable, (el) => el.child(action("Enable", "enable")))
        .when(!this.busy && row.canUpdate, (el) => el.child(action("Update", "update")))
        .when(!this.busy && row.canDisable && !inUse, (el) => el.child(action("Disable", "disable")))));
  }

  summary(t, observed) {
    const managed = observed.filter((row) => row.source === "Harness sync");
    const matches = managed.filter((row) => row.freshness === "matches").length;
    const drift = managed.filter((row) => row.freshness === "drift").length;
    const unchecked = managed.length - matches - drift;
    const builtIn = observed.filter((row) => row.source === "Built into Herdr");
    const missing = builtIn.filter((row) => !row.present).length;
    const marketplaceRows = observed.filter((row) => row.source === "Marketplace" && row.kind !== "plugin");
    const count = marketplaceRows.filter((row) => row.enabled).length;
    const updates = marketplaceRows.filter((row) => row.state === "update").length;
    const local = observed.filter((row) => row.source === "Local" || row.source === "Protected").length;
    const availability = this.checkState === "unavailable" ? "No source"
      : this.checkState === "failed" ? "Updates unknown"
      : this.checkState === "local" ? `${updates} updates in local catalog`
      : this.checkState === "remote" ? `${updates} updates` : `${updates} cached updates`;
    const marketplace = `${count} enabled · ${availability}`;
    const sourceStatus = (source, message) => v_flex().flex_1().min_w(0)
      .child(div().font_semibold().child(source))
      .child(div().text_color(t.muted).child(message));
    return v_flex().gap(4).p(9).rounded(6).border_1().border_color(t.border).text_size(12)
      .when(!this.rows, (el) => el.child(this.failed ? "Inventory unavailable" : "Reading installed files…"))
      .when(Boolean(this.rows), (el) => el.child(h_flex().gap(12)
        .child(sourceStatus("Harness sync", managed.length
          ? [`${matches} match synced files`, drift ? `${drift} differ` : null, unchecked ? `${unchecked} unchecked` : null]
            .filter(Boolean).join(" · ")
          : "No managed files"))
        .child(sourceStatus("Built into Herdr", missing ? `${missing} missing · Updated with Herdr` : `${builtIn.length} follow Herdr updates`))
        .child(sourceStatus("Marketplace", marketplace))
        .when(local > 0, (summary) => summary.child(sourceStatus("Other items", `${local} without an update source`)))))
      .when(Boolean(this.checkedAt), (el) => el.child(div().text_color(t.muted).child(
        `Checked at ${this.checkedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`)));
  }

  emptyMessage(query) {
    if (this.busy) return this.busy;
    if (!this.rows && this.failed) return "Inventory unavailable. Reload the list to retry.";
    if (query) return "No items match your search.";
    const items = inventoryKinds[this.kind].toLowerCase();
    if (this.filter === "Required") return `No required ${items}. Mark the ones you rely on in All.`;
    if (this.filter === "Updates") return `No ${items} flagged by the checks above.`;
    if (this.filter !== "All") return `No ${this.filter.toLowerCase()} ${items} found.`;
    if (this.kind === "pack") return "No installed pack manifests found.";
    if (this.kind === "plugin") return "No Marketplace plugins reported.";
    return `No ${items} found.`;
  }

  render() {
    const t = theme();
    const active = shared("layout");
    const mods = activeMods(layout());
    const running = new Set([...mods, ...panes().map((pane) => pane.mod)]);
    const saved = shared(requiredKey);
    const required = Array.isArray(saved) ? saved.filter((id) => typeof id === "string" && /^(mod|layout|pack|plugin):[^:]+$/.test(id)) : [];
    const observed = this.rows ?? [];
    const known = new Set(observed.map((row) => row.id));
    const missing = required.filter((id) => !known.has(id)).map((id) => {
      const [kind, name] = id.split(":");
      return { id, kind, name, title: name, present: false, uncertain: !this.rows || Boolean(this.catalogWarning) };
    });
    const query = this.search.value().trim().toLowerCase();
    const rows = visibleRows([...observed, ...missing], {
      kind: this.kind, filter: this.filter, required, query, sort: this.sort, descending: this.descending,
    });
    const sortHeader = (key, label) => button(t, `sort-${key}`,
      this.sort === key ? `${label} ${this.descending ? "↓" : "↑"}` : label, (cx) => {
        this.descending = this.sort === key && !this.descending;
        this.sort = key;
        cx.notify();
      }).px(0).justify_start();
    const actionWidth = rows.some((row) => row.canEnable || row.canUpdate || row.canDisable)
      ? 192 : this.kind === "layout" ? 64 : 0;
    return v_flex().size_full().p(16).gap(10).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(20).font_semibold().child("Mods and Layouts"))
        .child(button(t, "close", "Done", () => this.dismiss())))
      .child(this.summary(t, observed))
      .child(h_flex().gap(6).items_center()
        .children(Object.entries(inventoryKinds).map(([key, label]) =>
          button(t, key, label, (cx) => { this.kind = key; cx.notify(); }, this.kind === key)))
        .child(div().flex_1())
        .child(button(t, "check-updates", this.busy ?? "Check updates", (cx) => this.perform(cx, "check"), false, true)))
      .child(h_flex().gap(6).items_center()
        .children(["All", "Enabled", "Disabled", "Required", "Updates"].map((filter) =>
          button(t, filter, filter, (cx) => { this.filter = filter; cx.notify(); }, this.filter === filter)))
        .child(h_flex().flex_1().h(28).min_w(0).px(8).items_center().rounded(6).border_1().border_color(t.border)
          .child(Input.new(this.search).accessibility_label("Find an item").flex_1().h_full().min_w(0))))
      .when(Boolean(this.notice), (el) => el.child(div().p(8).rounded(6).bg(t.surface)
        .text_size(12).text_color(this.failed ? t.blocked : t.muted).child(this.notice)))
      .when(rows.length > 0, (el) => el.child(h_flex().px(12).gap(8).items_center().text_size(11).text_color(t.muted)
        .child(div().flex_1().min_w(0).child(sortHeader("title", "Name")))
        .child(div().w(packWidth).flex_none().child(sortHeader("pack", "Pack")))
        .child(div().w(sourceWidth).flex_none().child(sortHeader("source", "Source")))
        .child(div().w(statusWidth).flex_none().child(sortHeader("enabled", "Status")))
        .child(div().w(checklistWidth).flex_none().text_center().child("Required"))
        .when(actionWidth > 0, (el) => el.child(div().w(actionWidth).flex_none()))))
      .child(v_flex().id("mod-manager-list").flex_1().min_h(0).overflow_y_scrollbar()
        .when(rows.length === 0, (el) => el.child(div().p(12).text_color(t.muted).child(this.emptyMessage(query))))
        .children(rows.map((row) => this.row(t, row, active, running, required, actionWidth))))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(11).text_color(t.muted).child("Mark items you rely on as required."))
        .when(mods.includes("fielddesk-spaces"), (el) => el.child(button(t, "fielddesk-status", "Fielddesk status", () => this.fielddesk())))
        .child(button(t, "refresh", "Reload list", (cx) => this.perform(cx, "list"))));
  }
}
