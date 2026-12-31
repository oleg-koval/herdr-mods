import { View, div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, nextCommand, openOverlay, props, theme, window as appWindow } from "herdr";
import { cpuUsage, diskUsage, localTime, memoryPressure, metricLevel } from "./metrics.js";
import { healthPrompt } from "./prompt.js";

const MAC_METRICS = [
  { id: "cpu", label: "CPU", name: "CPU use over 1 second", command: "/usr/sbin/iostat",
    args: ["-C", "-n", "0", "-c", "2", "-w", "1"], parse: cpuUsage },
  { id: "memory", label: "Mem", name: "Memory pressure", command: "/usr/sbin/sysctl",
    args: ["-n", "kern.memorystatus_vm_pressure_level"], parse: memoryPressure },
  { id: "disk", label: "Disk", name: "Startup data volume used", command: "/bin/df",
    args: ["-Pk", "/System/Volumes/Data"], parse: diskUsage },
];

async function readMetric({ command, args, parse }) {
  try {
    const result = await exec(command, args, { timeout: 4000 });
    return result.code === 0 ? parse(result.stdout) : null;
  } catch {
    return null;
  }
}

// The window is still null when Herdr starts this mod at launch, so wait for it before deciding.
async function onMac(cx) {
  while (!appWindow()) await cx.sleep(250);
  return appWindow().platform === "macos";
}

const reading = (value) => typeof value === "number" ? `${value}%` : value ?? null;

function openHealthPrompt(id, value) {
  const diagnostic = healthPrompt(id, reading(value));
  if (diagnostic) openOverlay({ mod: "fielddesk-machine-status", kind: "dialog", width: 470, props: { diagnostic } });
}

function metric({ id, label, name }, value, t) {
  const color = t[metricLevel(id, value)];
  const tip = `This Mac · ${name} · ${reading(value) ?? "Unavailable"} · Troubleshoot`;
  return Button.new(id).h(22).rounded(4).flex_none().tab_index(0).cursor_pointer().tooltip(tip).accessibility_label(tip)
    .hover((s) => s.bg(t.hover)).focus((s) => s.bg(t.hover).border_1().border_color(t.accent))
    .on_click(() => openHealthPrompt(id, value))
    .child(h_flex().gap(3).items_center()
      .child(div().text_color(t.muted).child(label))
      .child(div().text_color(color).child(reading(value) ?? "—")));
}

export default class FielddeskMachineStatus extends View {
  init(_props, cx) {
    if (props()?.diagnostic) return;
    this.samples = [];
    this.clock = localTime(new Date());
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const now = localTime(new Date());
        if (appWindow()?.visible && now !== this.clock) {
          this.clock = now;
          cx.notify();
        }
        await cx.sleep(1000);
      }
    });
    cx.spawn(async (cx) => {
      if (!(await onMac(cx))) return;
      for (;;) {
        const id = await nextCommand();
        const index = MAC_METRICS.findIndex((entry) => entry.id === id);
        if (index >= 0) openHealthPrompt(id, this.samples[index]);
      }
    });
    cx.spawn(async (cx) => {
      if (!(await onMac(cx))) return;
      for (;;) {
        if (appWindow()?.visible) {
          this.samples = await Promise.all(MAC_METRICS.map(readMetric));
          cx.notify();
          await cx.sleep(15_000);
        } else {
          await cx.sleep(1000);
        }
      }
    });
  }

  renderPrompt({ diagnostic, overlay }, t) {
    return v_flex().w_full().min_w(0).p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(div().font_semibold().text_size(16).child(diagnostic.title))
      .child(div().p(10).rounded(6).border_1().border_color(t.border).bg(t.background).child(diagnostic.text))
      .child(h_flex().justify_end().gap(8)
        .child(Button.new("close-health-prompt").h(30).px(11).rounded(5).cursor_pointer()
          .hover((s) => s.bg(t.hover)).focus((s) => s.bg(t.hover))
          .on_click(() => closeOverlay(overlay)).child("Close"))
        .child(Button.new("copy-health-prompt").h(30).px(11).rounded(5).cursor_pointer()
          .bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.88)).focus((s) => s.opacity(0.88))
          .on_click((_, cx) => {
            cx.write_to_clipboard(diagnostic.text);
            this.copied = true;
            cx.notify();
          }).child(this.copied ? "Copied" : "Copy prompt")));
  }

  render() {
    const t = theme();
    const p = props();
    if (p?.diagnostic) return this.renderPrompt(p, t);
    const mac = appWindow()?.platform === "macos";
    const clock = `Local time · ${new Date().toDateString()} · ${this.clock}`;
    return h_flex().size_full().px(6).gap(6).justify_end().items_center().overflow_hidden()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .when(mac, (el) => el
        .children(MAC_METRICS.map((entry, index) => metric(entry, this.samples[index], t)))
        .child(div().h(12).w(1).flex_none().bg(t.border)))
      .child(div().id("clock").flex_none().tooltip(clock).accessibility_label(clock).child(this.clock));
  }
}
