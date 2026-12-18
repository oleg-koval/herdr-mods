// The sources panel and the two strip buttons as kit elements. All wording and decisions come from
// sources.js; this only lays them out. Every clickable thing is at least 44px.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { ATLAS as A, hexToRgba } from "./theme.js";

const HIT = 44;
export const SOURCES_W = 480;

// Colour per row state, as data.
const STATE_COLOR = { ok: A.muted, none: A.muted, unchecked: A.muted, fail: A.accent, connect: A.accent };

const pillButton = (id, label, { on = false, warn = false, disabled = false } = {}) =>
  div().id(id).h(HIT).px(14).rounded(22).flex().items_center().justify_center()
    .border(2).border_color(warn ? A.accent : A.line)
    .bg(on ? A.ink : A.bg).text_color(on ? A.bg : warn ? A.accent : A.ink)
    .text_size(13).font_semibold().opacity(disabled ? 0.6 : 1)
    .when(!disabled, (el) => el.cursor_pointer())
    .child(label);

/** "Sources · Checked 11:22 · 1 needs attention": opens the panel. */
export const statusButton = (label, { open, warn, onClick }) => pillButton("status-btn", label, { on: open, warn }).on_click(onClick);

/** Fit: show the whole map again. Filled while the view is already fitted. */
export const fitButton = (on, onClick) => pillButton("fit-btn", "Fit", { on }).on_click(onClick);

/** The refresh button; while a check runs it says so and does nothing. */
export const refreshButton = (checking, onClick) => {
  const b = pillButton("refresh-btn", checking ? "Checking…" : "↻ Refresh", { disabled: checking });
  return checking ? b : b.on_click(onClick);
};

function row(r, { checking, onRetry }) {
  const retry = r.retry
    ? div().id(`retry-${r.key}`).h(HIT).px(14).rounded(8).flex().items_center().justify_center()
      .border(2).border_color(A.ink).text_color(A.ink).text_size(13).font_semibold().opacity(checking ? 0.6 : 1)
      .when(!checking, (el) => el.cursor_pointer().on_click((_e, cx) => onRetry(cx, r.key)))
      .child("Retry")
    : null;
  return v_flex().id(`source-${r.key}`).gap(4).py(8).border_b(1).border_color(hexToRgba(A.line, 0.35))
    .child(h_flex().gap(10).items_center()
      .child(div().w(70).text_size(15).font_semibold().child(r.name))
      .child(div().flex_1().min_w_0().text_size(14).font_semibold().text_color(STATE_COLOR[r.state] ?? A.muted).child(r.label))
      .when(retry !== null, (el) => el.child(retry)))
    .when(r.hint !== "", (el) => el.child(div().text_size(12).text_color(A.muted).child(r.hint)));
}

/** The panel under the strip: one row per source, Retry where it helps, and the check time. */
export function sourcesPanel({ rows, checkedText, checking, left, top, onRetry, onRefresh, onClose }) {
  return div().id("sources-panel").absolute().left(left).top(top).w(SOURCES_W).bg(A.bg).rounded(12)
    .border(2).border_color(A.ink)
    .child(v_flex().gap(4).p(16)
      .child(h_flex().items_center().gap(10)
        .child(div().flex_1().font_semibold().text_size(18).child("Sources"))
        .child(div().id("sources-close").w(HIT).h(HIT).flex().items_center().justify_center().cursor_pointer()
          .text_size(24).text_color(A.muted).on_click(onClose).child("×")))
      .child(div().text_size(12).text_color(A.muted).child(checkedText))
      .children(rows.map((r) => row(r, { checking, onRetry })))
      .child(h_flex().mt(8).child(refreshButton(checking, onRefresh))));
}
