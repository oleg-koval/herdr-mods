import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, run, theme } from "herdr";

// A separate mod on purpose: `lid-sleep.<command>` reaches every shown lid-sleep copy, and a
// popup that was itself a lid-sleep copy received the pick and closed before acting on it.
export default class LidSleepMenu extends View {
  render() {
    const t = theme();
    const { hours = [], disabled = null, left = null, overlay } = props() ?? {};
    const status = disabled === null ? "Sleep setting unknown"
      : !disabled ? "Sleep allowed" : left ? `Awake, ${left} left` : "Awake, no time limit";
    const pick = command => () => {
      run(`lid-sleep.${command}`);
      closeOverlay(overlay);
    };
    const item = (id, label, command) => h_flex().id(id).h(28).px(8).rounded(6).items_center()
      .text_color(t.foreground).cursor_pointer().hover(el => el.bg(t.hover))
      .on_click(pick(command)).child(label);
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).text_color(disabled ? t.working : t.foreground).child(status))
      .child(div().px(8).pt(6).pb(4).text_size(11).text_color(t.dim).child("Keep this Mac awake"))
      .children(hours.map(h => item(`lid-sleep-${h}h`, `For ${h} hour${h === 1 ? "" : "s"}`, `awake-${h}h`)))
      .child(item("lid-sleep-toggle", disabled ? "Allow sleep now" : "Until I turn it off", "toggle"));
  }
}
