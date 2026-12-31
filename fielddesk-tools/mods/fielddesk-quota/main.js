import { Background, PathBuilder, View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  appHome, checking, closeOverlay, exec, home, nextCommand, notify, openOverlay, props,
  readTextFile, setShared, shared, theme, window as appWindow,
} from "herdr";
import { BAR_COLORS, BAR_SIZES, barColors, codexDue, duration, gradientSlice, nextCodexRead, pace, preferences, PROVIDERS, reading, THEMES } from "./quota.js";

const SETTINGS = "fielddesk-quota.preferences";
const CLAUDE_SAMPLE = ".local/state/surplus/claude-usage.json";

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function bar(t, style, width, remaining, [from, to], thickness) {
  const scaled = (height) => Math.round(height * width / 42);
  const fill = Math.round(width * remaining / 100);
  const path = to && PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%")
    .line_to("100%", "100%").line_to("0%", "100%").close().build();
  const ink = (length, height, offset = 0, span = length) => {
    const el = div().flex_none().w(length).h(height);
    if (!to || length === 0) return el.bg(from);
    const [start, end] = gradientSlice(from, to, offset, length, span);
    const gradient = Background.linear_gradient(90, start, end);
    return el.relative().overflow_hidden().child(
      window.paint_path(path, gradient).absolute().left(0).top(0).size_full());
  };
  if (style === "segments") {
    const cell = Math.floor((width - 6) / 7);
    const height = scaled(5);
    const progress = remaining * 7 / 100;
    const filledCell = (index) => Math.max(0, Math.min(cell, Math.round((progress - index) * cell)));
    const last = Math.max(0, Math.ceil(progress) - 1);
    const span = last * (cell + 1) + filledCell(last);
    return h_flex().w(width).gap(1).flex_none().children(Array.from({ length: 7 }, (_, index) =>
      div().w(cell).h(height).flex_none().rounded(1).overflow_hidden().bg(t.border)
        .child(ink(filledCell(index), height, index * (cell + 1), span))));
  }
  if (style === "arcade") {
    return h_flex().w(width).h(scaled(5) + 4).flex_none().p(1).items_center().border(1)
      .border_color(t.muted).bg(t.surface).child(ink(Math.round(fill * (width - 4) / width), scaled(5))
        .child(div().w_full().h(1).bg("#ffffff36")));
  }
  if (style === "loader") {
    const filled = fill > 0;
    const dot = Math.min(fill, scaled(4));
    return h_flex().w(width).flex_none().items_center()
      .child(ink(fill - dot, scaled(2), 0, fill))
      .when(filled, (el) => el.child(ink(dot, scaled(6), fill - dot, fill).rounded(2)))
      .child(div().flex_1().h(scaled(2)).bg(t.border));
  }
  const height = thickness ?? scaled(4);
  return div().w(width).h(height).flex_none().rounded(2).overflow_hidden().bg(t.border).child(ink(fill, height));
}

export default class FielddeskQuota extends View {
  init(_props, cx) {
    this.samples = {};
    this.due = 0;
    this.loading = {};
    this.failed = {};
    if (props()?.settings) {
      this.highlight = -1;
      this.focus = cx.focus_handle();
      this.focus.focus();
      return;
    }
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "settings") this.openSettings();
      }
    });
    cx.spawn(async (cx) => {
      let lastVisible = 0;
      for (;;) {
        if (appWindow()?.visible) {
          const now = Date.now();
          const config = preferences(shared(SETTINGS));
          if (config.codex && codexDue(now, this.due, lastVisible)) this.refresh(cx, "codex");
          lastVisible = config.codex ? now : 0;
          if (config.claude) this.refresh(cx, "claude");
          cx.notify();
        } else {
          lastVisible = 0;
        }
        await cx.sleep(5000);
      }
    });
  }

  refresh(cx, provider, manual = false) {
    if (this.loading[provider]) return;
    this.loading[provider] = true;
    const codex = provider === "codex";
    cx.spawn(async (cx) => {
      let sample;
      try {
        if (codex) {
          const result = await exec("python3", ["-B", `${appHome()}/mods/fielddesk-quota/codex_quota.py`], { timeout: 12_000 });
          if (result.code === 0) sample = parse(result.stdout);
        } else {
          sample = parse(await readTextFile(`${home()}/${CLAUDE_SAMPLE}`));
        }
      } catch { /* Keep the last reading with its original timestamp. */ }
      const now = Date.now();
      const quota = reading(provider, sample, now);
      if (quota) this.samples[provider] = sample;
      if (codex) this.due = nextCodexRead(now, Boolean(quota), this.failed.codex);
      this.failed[provider] = !quota;
      this.loading[provider] = false;
      cx.notify();
      if (manual) {
        const name = codex ? "Codex" : "Claude";
        const detail = codex ? "Quota refreshed" : `Surplus sample from ${duration(quota?.age ?? 0)} ago`;
        notify({ title: `${name} · ${quota ? detail : "Refresh failed"}`, timeout: 2500 });
      }
    });
  }

  openSettings() {
    openOverlay({ mod: "fielddesk-quota", kind: "popup", width: 248, props: { settings: true } });
  }

  meter(t, provider, name, style, width, choice, showSession) {
    const now = Date.now();
    const sample = this.samples[provider];
    const quota = reading(provider, sample, now);
    const failed = this.failed[provider];
    const stale = quota && (quota.stale || failed);
    const remaining = quota?.remaining ?? 0;
    const percent = remaining > 0 && remaining < 1 ? "<1%" : `${Math.floor(remaining)}%`;
    const summary = quota ? `${name} weekly quota · ${percent} left` : `${name} weekly quota unavailable`;
    const lines = [summary];
    const session = showSession ? quota?.session : null;
    if (quota) {
      if (session) {
        const left = session.remaining > 0 && session.remaining < 1 ? "<1" : Math.floor(session.remaining);
        lines.push(`5h window · ${left}% left · resets in ${duration(session.reset - now)}`);
      }
      lines.push(`Resets in ${duration(quota.reset - now)} · ${new Date(quota.reset).toLocaleString()}`);
      const forecast = !stale && pace(quota, now);
      if (forecast) lines.push(forecast);
      const id = sample.identityHash;
      if (typeof id === "string" && /^[a-f0-9]{8,64}$/i.test(id)) lines.push(`Account · #${id.slice(0, 8)}`);
      lines.push(`${stale ? "Last known" : "Updated"} ${duration(quota.age)} ago`);
    }
    if (failed) lines.push("Refresh failed · retrying automatically");
    if (!quota && provider === "claude") lines.push("Waiting for Claude Code’s Surplus status line");
    lines.push(provider === "codex" ? "Click to refresh Codex" : "Click to reread Surplus · updated by Claude Code");
    const tooltip = lines.join("\n");
    const icon = provider === "codex" ? image("icons/codex.svg") : svg("icons/claude.svg").text_color(t.muted);
    const status = !quota ? t.dim : stale ? "#e6a94f" : "#49c49a";
    return h_flex().id(provider).role("button").flex_none().gap(5).items_center().tooltip(tooltip)
      .accessibility_label(tooltip).cursor_pointer().rounded(4)
      .tab_index(0).focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
      .on_key_down((event, cx) => {
        if (event.key !== "enter" && event.key !== "space") return;
        cx.stop_propagation();
        this.refresh(cx, provider, true);
      })
      .on_click((_event, cx) => this.refresh(cx, provider, true))
      .child(div().relative().size(13).flex_none().child(icon.size(13))
        .child(div().absolute().right(-2).bottom(-2).size(6).rounded_full().border(1).border_color(t.chrome).bg(status)))
      .child(v_flex().flex_none().gap(2)
        .child(bar(t, style, width, remaining, barColors(t, choice, remaining, stale)))
        .when(Boolean(session), (el) => el.child(
          bar(t, "classic", width, session.remaining, barColors(t, choice, session.remaining, stale), 2))))
      .child(div().w(29).text_right().text_color(quota && !stale ? t.foreground : t.muted).child(quota ? percent : "—"));
  }

  settings(t, config, width) {
    const choose = ({ change, menu }, cx) => {
      if (change) return setShared(SETTINGS, { ...preferences(shared(SETTINGS)), ...change });
      this.colorMenu = menu;
      this.highlight = -1;
      cx.notify();
    };
    const back = { id: "back", label: "‹ Weekly quota settings", menu: null };
    const provider = PROVIDERS.find(([id]) => id === this.colorMenu);
    let sections;
    if (provider) {
      const key = `${provider[0]}Color`;
      const choices = BAR_COLORS.map(([id, label, colors]) => ({
        id, label, gradient: colors?.length === 2, selected: config[key] === id, change: { [key]: id },
        preview: bar(t, config.theme, width, 100, barColors(t, id, 100)),
      }));
      sections = [
        { rows: [back] },
        { title: "Solid color", rows: choices.filter((entry) => !entry.gradient) },
        { title: "Gradient", rows: choices.filter((entry) => entry.gradient) },
      ];
    } else {
      sections = [
        { rows: [
          ...PROVIDERS.map(([id, name]) => ({ id, label: `Show ${name}`, selected: config[id], change: { [id]: !config[id] } })),
          { id: "session", label: "Show Claude 5h window", selected: config.session, change: { session: !config.session } },
        ] },
        { rows: THEMES.map(([id, label]) => ({ id, label, selected: config.theme === id, change: { theme: id },
          preview: bar(t, id, width, 68, [t.accent]) })) },
        { title: "Bar size", rows: BAR_SIZES.map(([id, label, previewWidth]) => ({ id, label, selected: config.size === id,
          change: { size: id }, preview: bar(t, config.theme, previewWidth, 68, [t.accent]) })) },
        { title: "Bar color", rows: PROVIDERS.map(([id, label]) => ({ id: `${id}-color`, label, menu: id,
          preview: bar(t, config.theme, width, 100, barColors(t, config[`${id}Color`], 100)) })) },
      ];
    }
    const options = sections.flatMap(({ rows }) => rows);
    const option = (entry, index) => {
      const { id, label, selected, preview, menu } = entry;
      return h_flex().id(id).role("button").accessibility_label(selected === undefined ? label : `${label}, ${selected ? "selected" : "unselected"}`)
        .h(28).gap(8).px(7).rounded(5).items_center().cursor_pointer()
        .when(selected, (el) => el.bg(t.selected))
        .when(index === this.highlight, (el) => el.bg(t.hover)).hover((el) => el.bg(t.hover))
        .on_click((_event, cx) => choose(entry, cx))
        .child(div().w(13).text_color(t.accent).child(selected ? "✓" : ""))
        .child(div().flex_1().child(label))
        .when(Boolean(preview), (el) => el.child(preview))
        .when(Boolean(menu), (el) => el.child(div().text_color(t.muted).child("›")));
    };
    let index = 0;
    return v_flex().id("weekly-quota-settings").track_focus(this.focus).w_full().p(8).gap(3)
      .bg(t.popover).text_color(t.foreground).text_size(12)
      .on_key_down((event, cx) => {
        if (event.key === "escape") return provider ? choose(back, cx) : closeOverlay(props().overlay);
        if (event.key === "enter" || event.key === "space") {
          if (this.highlight >= 0) choose(options[this.highlight], cx);
        } else if (event.key === "up" || event.key === "down") {
          const step = event.key === "down" ? 1 : -1;
          const start = this.highlight < 0 && step < 0 ? 0 : this.highlight;
          this.highlight = (start + step + options.length) % options.length;
          cx.notify();
        }
      })
      .child(div().px(7).py(4).font_semibold().child(provider ? `${provider[1]} color` : "Weekly quota"))
      .children(sections.flatMap(({ title, rows }, section) => [
        ...(section ? [div().mx(7).my(3).h(1).bg(t.border)] : []),
        ...(title ? [div().px(7).py(3).font_semibold().child(title)] : []),
        ...rows.map((row) => option(row, index++)),
      ]));
  }

  render() {
    const t = theme();
    const config = preferences(shared(SETTINGS));
    const width = BAR_SIZES.find(([id]) => id === config.size)[2];
    if (props()?.settings) return this.settings(t, config, width);
    return h_flex().size_full().px(8).gap(10).justify_end().items_center().overflow_hidden()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11)
      .children(PROVIDERS.filter(([id]) => config[id])
        .map(([id, name]) => this.meter(t, id, name, config.theme, width, config[`${id}Color`], config.session)))
      .child(div().id("quota-settings").role("button").size(18).flex_none().rounded(4)
        .flex().justify_center().items_center().text_color(t.muted).hover((el) => el.bg(t.hover).text_color(t.foreground))
        .tooltip("Weekly quota settings").accessibility_label("Weekly quota settings").cursor_pointer()
        .tab_index(0).focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
        .on_key_down((event, cx) => {
          if (event.key !== "enter" && event.key !== "space") return;
          cx.stop_propagation();
          this.openSettings();
        })
        .on_click(() => this.openSettings()).child(svg("mods/workspace-chrome/settings.svg").size(13)));
  }
}
