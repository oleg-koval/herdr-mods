import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, run, theme } from "herdr";

// A separate mod on purpose: `lid-sleep.<command>` reaches every shown lid-sleep copy, and a
// popup that was itself a lid-sleep copy received the pick and closed before acting on it.
export default class LidSleepMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme();
    const { hours = [], disabled = null, left = null, overlay } = props() ?? {};
    const status = disabled === null ? "Sleep setting unknown"
      : !disabled ? "Sleep allowed" : left ? `Awake, ${left} left` : "Awake, no time limit";
    const items = [
      ...hours.map(h => ({ id: `lid-sleep-${h}h`, label: `For ${h} hour${h === 1 ? "" : "s"}`, command: `awake-${h}h` })),
      { id: "lid-sleep-toggle", label: disabled ? "Allow sleep now" : "Until I turn it off", command: "toggle" },
    ];
    const pick = ({ command }) => {
      run(`lid-sleep.${command}`);
      closeOverlay(overlay);
    };
    return v_flex().id("lid-sleep-menu").track_focus(this.handle).w_full().p(5).bg(t.popover).text_size(12.8)
      .on_key_down((event, cx) => {
        if (event.key === "down") this.at = (this.at + 1) % items.length;
        else if (event.key === "up") this.at = (this.at - 1 + items.length) % items.length;
        else if (event.key === "enter") return pick(items[this.at]);
        else if (event.key === "escape") return closeOverlay(overlay);
        else return;
        cx.notify();
      })
      .child(div().px(8).pt(4).text_color(disabled ? t.working : t.foreground).child(status))
      .child(div().px(8).pt(6).pb(4).text_size(11).text_color(t.muted).child("Keep this Mac awake"))
      .children(items.map((item, i) => h_flex().id(item.id).role("button").h(28).px(8).rounded(6).items_center()
        .text_color(t.foreground).cursor_pointer().when(i === this.at, el => el.bg(t.selected)).hover(el => el.bg(t.hover))
        .on_click(() => pick(item)).child(item.label)));
  }
}
