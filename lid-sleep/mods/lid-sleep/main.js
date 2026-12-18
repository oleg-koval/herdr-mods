import { View, div, svg } from "gpui-kit";
import { Button, h_flex } from "gpui-base";
import { checking, exec, nextCommand, openOverlay, theme, window as appWindow } from "herdr";
import { AWAKE_HOURS, awakeFor, badge, readState, remaining, toggleSleep } from "./power.js";

const hoursOf = command => {
  const match = /^awake-(\d+)h$/.exec(command);
  return match ? Number(match[1]) : null;
};

export default class LidSleep extends View {
  init(_props, cx) {
    this.state = { disabled: null, until: null, busy: false, error: null, pending: null };
    if (checking()) return;
    this.update(cx);
    cx.timer.every(30000, (cx) => {
      if (appWindow()?.visible) this.update(cx);
    });
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        const change = command === "toggle" ? "toggle" : hoursOf(command);
        if (!change) continue;
        // A pick made while a read or change is in flight runs when it finishes, not never.
        if (this.state.busy) this.swap(s => ({ ...s, pending: change }), cx);
        else this.update(cx, change);
      }
    });
  }

  swap(change, cx) {
    this.state = change(this.state);
    cx.notify();
  }

  // change: undefined reads, "toggle" flips, a number of hours starts a timer.
  update(cx, change) {
    if (this.state.busy || appWindow()?.platform !== "macos") return;
    const operation = change === undefined ? "read" : change === "toggle" ? "toggle" : "timer";
    this.swap(s => ({ ...s, busy: operation === "read" ? "read" : "change", error: operation === "read" ? s.error : null }), cx);
    cx.spawn(async (cx) => {
      try {
        const next = await (operation === "read" ? readState(exec)
          : operation === "toggle" ? toggleSleep(exec) : awakeFor(exec, change, Date.now()));
        this.swap(s => ({ ...s, ...next, error: null }), cx);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Sleep setting unavailable. Try again.";
        console.warn(JSON.stringify({ event: "lid_sleep_failed", operation, count: 1, message }));
        this.swap(s => ({ ...s, disabled: null, until: null, error: message }), cx);
      } finally {
        const next = this.state.pending;
        this.swap(s => ({ ...s, busy: false, pending: null }), cx);
        if (next) this.update(cx, next);
      }
    });
  }

  openMenu(event, disabled, left) {
    openOverlay({ mod: "lid-sleep-menu", kind: "popup", width: 220, at: event.position, props: { hours: AWAKE_HOURS, disabled, left } });
  }

  render() {
    const t = theme();
    const { disabled, until, busy, error } = this.state;
    const supported = appWindow()?.platform === "macos";
    const now = Date.now();
    const left = until ? remaining(until, now) : null;
    const value = busy === "change" ? "Changing…" : busy ? "Checking…" : disabled === null ? "Retry"
      : disabled ? (left ? `Off for ${left}` : "Off") : "On";
    const label = supported ? `Lid sleep: ${value}` : "Lid sleep: macOS only";
    const icon = !supported ? "unavailable" : busy ? "pending" : error ? "error" : disabled === null ? "unknown" : disabled ? "awake" : "asleep";
    const detail = !disabled ? "System sleep allowed. External display or other apps may still keep this Mac awake."
      : left ? `System sleep disabled, including with lid closed, for ${left} more; then sleep turns back on by itself.`
      : "System sleep disabled, including with lid closed, on battery and charger. Enable sleep before putting this Mac in a bag.";
    const tip = error ?? (disabled === null ? "Sleep setting unknown. Click to read this Mac's current setting."
      : `${detail} Click to ${disabled ? "enable" : "disable"} system sleep; right-click to stay awake for a set time. macOS will ask for administrator authorization.`);
    const color = error ? t.blocked : disabled ? t.working : t.muted;
    return h_flex().size_full().items_center().justify_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(Button.new("lid-sleep-toggle").h(28).px(8).rounded(5).tab_index(0)
        .disabled(Boolean(busy) || !supported).accessibility_label(label).tooltip(tip)
        .text_color(color).cursor_pointer()
        .hover(s => s.bg(t.hover)).focus(s => s.bg(t.hover).border(1).border_color(t.accent))
        .on_click((_event, cx) => this.update(cx, disabled === null ? undefined : "toggle"))
        .on_mouse_down("right", (event) => { if (!busy && supported) this.openMenu(event, disabled, left); })
        .child(div().relative().size(24)
          .child(svg(`mods/lid-sleep/${icon}.svg`).size(24))
          .when(Boolean(until && disabled && !busy && !error), el => el.child(h_flex().absolute().right(-5).bottom(-3).h(11).px(2).rounded(3)
            .items_center().justify_center().bg(t.working).text_color(t.chrome).text_size(8.5)
            .child(badge(until, now))))));
  }
}
