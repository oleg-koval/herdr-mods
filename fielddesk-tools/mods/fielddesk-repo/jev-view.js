import { div, svg } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, props, readTextFile, setShared, shared, theme } from "herdr";
import {
  KEY_SHARED, KEY_SOURCES, KEY_STATES, checkJevKey, codexLaunch, jevBin, keyRecord, loadJevRouting, saveJevKey,
} from "./jev.js";
import { loadRequests, searchRequests } from "./jev-requests.js";

const utc = (seconds) => new Date(seconds * 1000).toISOString();
const shortTime = (seconds) => utc(seconds).slice(11, 19);
const dateTime = (seconds) => utc(seconds).slice(0, 16).replace("T", " ");

function section(t, title) {
  return v_flex().gap(5).pt(10).border_t(1).border_color(t.border)
    .child(div().font_semibold().child(title));
}

function modesText(modes) {
  if (!modes) return "Profile modes unavailable";
  const active = [["On", modes.on], ["Shadow", modes.shadow], ["Off", modes.off], ["Unknown", modes.unknown]]
    .filter(([, count]) => count > 0);
  return active.length ? `Profiles   ${active.map(([name, count]) => `${name} ${count}`).join("   ·   ")}`
    : "No profiles reported";
}

const SAVE_MESSAGES = {
  invalid: "That does not look like a TypeSafe key.",
  saved: "Key saved to the Keychain.",
  "store-failed": "TypeSafe accepted the key, but the Keychain did not save it.",
};

function keyStatus(record) {
  if (!record) return "Checking the key…";
  const [label] = KEY_STATES[record.state] ?? KEY_STATES.unknown;
  return [label, record.latency == null ? null : `${Math.round(record.latency)} ms`,
    KEY_SOURCES[record.source] ? `from ${KEY_SOURCES[record.source]}` : null].filter(Boolean).join(" · ");
}

function button(t, id, label, click) {
  return div().id(id).role("button").flex_none().px(10).py(6).rounded(5).bg(t.surface)
    .when(Boolean(click), (el) => el.hover((s) => s.bg(t.hover)).cursor_pointer().on_click(click))
    .text_color(click ? t.foreground : t.dim).child(label);
}

function latencyRow(t, label, values) {
  return h_flex().gap(10).items_center()
    .child(div().flex_1().min_w(0).text_color(t.muted).child(label))
    .children([values.median, values.p95].map((value) =>
      div().w(76).text_right().child(value === null ? "—" : `${Math.round(value)} ms`)))
    .child(div().w(44).text_right().text_color(t.muted).child(String(values.n)));
}

const ROW_LIMIT = 200;
const STATE_COLORS = { ok: "foreground", fallback: "muted", error: "blocked" };

function tabButton(t, id, label, active, click) {
  return div().id(id).role("button").accessibility_label(`${label} tab`).px(10).py(5).rounded(5).cursor_pointer()
    .bg(active ? t.surface : t.popover).text_color(active ? t.foreground : t.muted)
    .hover((s) => s.bg(t.hover)).on_click(click).child(label);
}

function requestRow(t, row, id) {
  const tip = [row.detail, row.model, row.cost === null ? null : `$${row.cost.toFixed(6)}`, row.error].filter(Boolean).join(" · ");
  return h_flex().id(id).gap(10).items_center().when(Boolean(tip), (el) => el.tooltip(tip))
    .child(div().w(84).flex_none().text_color(t.muted).child(dateTime(row.ts).slice(5)))
    .child(div().flex_1().min_w(0).truncate().child(row.title))
    .child(div().w(96).flex_none().truncate().text_color(t[STATE_COLORS[row.state]]).child(row.result))
    .child(div().w(80).flex_none().text_right().text_color(t.muted).child(row.latency === null ? "—" : `${Math.round(row.latency)} ms`));
}

function requestList(t, prefix, rows, total, unreadable) {
  return v_flex().gap(3)
    .children(rows.slice(0, ROW_LIMIT).map((row, index) => requestRow(t, row, `${prefix}-${index}`)))
    .when(rows.length > ROW_LIMIT, (el) => el.child(div().text_color(t.muted)
      .child(`Showing ${ROW_LIMIT} of ${rows.length}. Search to narrow the list.`)))
    .when(total > 0 && rows.length === 0, (el) => el.child(div().text_color(t.muted).child("Nothing matches the search.")))
    .when(unreadable > 0, (el) => el.child(div().text_color(t.blocked).child(`${unreadable} log lines could not be read.`)));
}

const countText = (shown, total) => (shown === total ? String(total) : `${shown} of ${total}`);

function modelRow(t, model, count, first, index) {
  const width = 144;
  return h_flex().id(`jev-model-${index}`).gap(10).items_center().tooltip(`${model} · ${count}/${first} first requests`)
    .child(div().flex_1().min_w(0).truncate().child(model))
    .child(div().w(width).h(4).flex_none().rounded(2).overflow_hidden().bg(t.border)
      .child(div().w(width * count / first).h(4).bg(t.accent)))
    .child(div().w(32).text_right().child(String(count)));
}

export class JevRouting {
  init(cx) {
    this.error = null;
    this.sample = null;
    this.modes = null;
    this.launch = null;
    this.updated = null;
    this.busy = false;
    this.keyBusy = false;
    this.keyMessage = null;
    this.keyInput = InputState.new({ placeholder: "Paste a TypeSafe API key" });
    this.keyInput.set_masked(true);
    this.keyInput.on("submit", (_e, cx) => this.saveKey(cx));
    this.tab = props()?.tab === "requests" ? "requests" : "status";
    this.requests = null;
    this.requestsBusy = false;
    this.search = InputState.new({ placeholder: "Search requests: feature, model, result, text" });
    this.search.on("change", (_e, cx) => cx.notify());
    if (checking()) return;
    if (this.tab === "requests") this.loadRequests(cx);
    if (!keyRecord(shared(KEY_SHARED), Date.now() / 1000)) this.testKey(cx);
    this.refresh(cx);
    cx.timer.every(10_000, (cx) => this.refresh(cx));
  }

  refresh(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      const launch = await readTextFile(`${appHome()}/data/fielddesk-repo/codex-launch.json`).catch(() => null);
      this.launch = codexLaunch(launch);
      cx.notify();
      const { sample, modes, error } = await loadJevRouting(exec);
      this.error = error;
      this.modes = modes;
      if (sample) {
        this.sample = sample;
        this.updated = Date.now() / 1000;
      }
      this.busy = false;
      cx.notify();
    });
  }

  showTab(tab, cx) {
    this.tab = tab;
    if (tab === "requests") this.loadRequests(cx);
    cx.notify();
  }

  loadRequests(cx) {
    if (this.requestsBusy) return;
    this.requestsBusy = true;
    cx.spawn(async (cx) => {
      this.requests = await loadRequests(exec, home());
      this.requestsBusy = false;
      cx.notify();
    });
  }

  renderRequests(t) {
    const data = this.requests;
    const body = v_flex().gap(10)
      .child(h_flex().gap(8).items_center()
        .child(Input.new(this.search).flex_1().min_w(0).h(30).px(8).rounded(5).border(1).border_color(t.input).bg(t.background))
        .child(button(t, "fielddesk-jev-requests-refresh", "Refresh", this.requestsBusy ? null : (_e, cx) => this.loadRequests(cx))));
    if (!data) return body.child(div().text_color(t.muted).child("Reading the Jev logs…"));
    const query = this.search.value();
    const current = searchRequests(data.current.rows, query);
    const older = searchRequests(data.older.rows, query);
    const lastOlder = data.older.rows[0];
    return body.child(v_flex().id("fielddesk-jev-requests-scroll").max_h(460).gap(10).overflow_y_scrollbar()
      .child(section(t, `Requests · ${countText(current.length, data.current.rows.length)}`)
        .child(div().text_color(t.muted).child("Each jev call adds one line: what it was for, the result and its latency, never the question. Hover a row for the policy, model, cost and error."))
        .when(data.current.rows.length === 0, (el) => el.child(div().text_color(t.muted)
          .child("No Jev requests logged yet (~/.hermes/logs/jev-ledger.jsonl).")))
        .child(requestList(t, "jev-request", current, data.current.rows.length, data.current.unreadable)))
      .when(Boolean(lastOlder), (el) => el.child(section(t, `Older shadow logs · until ${dateTime(lastOlder.ts).slice(0, 10)} · ${countText(older.length, data.older.rows.length)}`)
        .child(div().text_color(t.muted).child("Claude subagent and Codex picks Jev suggested in shadow mode. Codex prompt text stays on this Mac."))
        .child(requestList(t, "jev-older", older, data.older.rows.length, data.older.unreadable)))));
  }

  testKey(cx) {
    if (this.keyBusy) return;
    this.keyBusy = true;
    this.keyMessage = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const health = await checkJevKey(exec, jevBin(home()));
      this.keyBusy = false;
      setShared(KEY_SHARED, { ...health, ts: Date.now() / 1000 });
      cx.notify();
    });
  }

  saveKey(cx) {
    const value = this.keyInput.value();
    if (this.keyBusy || !value.trim()) return;
    this.keyBusy = true;
    this.keyMessage = "Testing the key with TypeSafe…";
    cx.notify();
    cx.spawn(async (cx) => {
      const result = await saveJevKey(exec, jevBin(home()), value);
      this.keyBusy = false;
      if (result.state === "saved") this.keyInput.set_value("");
      this.keyMessage = SAVE_MESSAGES[result.state] ?? `Not saved: ${(KEY_STATES[result.state] ?? KEY_STATES.unknown)[0]}.`;
      cx.notify();
      if (result.state === "saved") this.testKey(cx);
    });
  }

  render() {
    const t = theme();
    const key = shared(KEY_SHARED);
    const keyOk = key?.state === "connected";
    const sample = this.sample;
    const activity = sample
      ? `${sample.events} recent events${sample.events ? ` · ${dateTime(sample.start)} → ${dateTime(sample.end)} UTC` : ""}`
      : this.error ?? "Reading local routing events…";
    const time = this.updated === null ? "" : `${this.error ? "Last read" : "Updated"} ${shortTime(this.updated)} UTC`;
    const launch = this.launch;
    const root = v_flex().id("fielddesk-jev-routing").w_full().min_w(0).p(18).gap(10)
      .bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().items_center().gap(9)
        .child(div().flex_1().text_size(17).font_semibold().child("Jev routing"))
        .child(h_flex().id("fielddesk-jev-close").role("button").accessibility_label("Close Jev routing")
          .tooltip("Close").size(26).rounded(4).items_center().justify_center().cursor_pointer()
          .hover((s) => s.bg(t.hover)).text_color(t.muted).child(svg("mods/workspace-chrome/x.svg").size(14))
          .on_click(() => closeOverlay(props().overlay))))
      .child(h_flex().gap(4)
        .child(tabButton(t, "fielddesk-jev-tab-status", "Status", this.tab === "status", (_e, cx) => this.showTab("status", cx)))
        .child(tabButton(t, "fielddesk-jev-tab-requests", "Requests", this.tab === "requests", (_e, cx) => this.showTab("requests", cx))));
    if (this.tab === "requests") return root.child(this.renderRequests(t));
    const status = root
      .child(section(t, h_flex().gap(10).items_center()
        .child(div().flex_1().child("TypeSafe API key"))
        .child(div().font_normal().text_color(t.muted).child(key?.ts ? `Tested ${shortTime(key.ts)} UTC` : "")))
        .child(div().text_color(this.keyBusy || !key ? t.muted : keyOk ? t.foreground : t.blocked)
          .child(this.keyBusy && !this.keyMessage ? "Testing the connection…" : keyStatus(key)))
        .when(key?.source === "environment", (el) => el.child(div().text_color(t.muted)
          .child("The environment variable is used before a key saved here.")))
        .child(h_flex().gap(8).items_center()
          .child(Input.new(this.keyInput).flex_1().min_w(0).h(30).px(8).rounded(5).border(1).border_color(t.input).bg(t.background))
          .child(button(t, "fielddesk-jev-key-save", "Save", this.keyBusy ? null : (_e, cx) => this.saveKey(cx)))
          .child(button(t, "fielddesk-jev-key-test", "Test connection", this.keyBusy ? null : (_e, cx) => this.testKey(cx))))
        .when(Boolean(this.keyMessage), (el) => el.child(div().text_color(t.muted).child(this.keyMessage))))
      .child(section(t, "Codex · latest launch decision")
        .child(h_flex().gap(10).items_center()
          .child(div().flex_1().min_w(0).truncate().child(launch
            ? launch.model ? `${launch.model} · ${launch.effort}` : "Kept Codex defaults"
            : "Run codex-jev to record a launch decision."))
          .when(Boolean(launch), (row) => row.child(div().flex_none().text_color(t.muted)
            .child(`${dateTime(launch.ts)} UTC`)))))
      .child(section(t, h_flex().gap(10).items_center()
        .child(div().flex_1().child("Hermes"))
        .child(div().font_normal().text_color(t.muted).child(time)))
        .child(div().text_color(t.muted).child("On lets Jev switch models. Shadow records suggestions and keeps the current model."))
        .child(div().text_color(t.muted).child(modesText(this.modes)))
        .child(div().text_color(this.error && !sample ? t.blocked : t.muted).child(activity)))
      .when(Boolean(sample && this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .when(Boolean(sample && !sample.plugin), (el) => el.child(div().text_color(t.muted).child("The Jev routing plugin is not installed.")));
    if (!sample) return status;
    return status
      .child(section(t, "First requests")
        .child(div().text_color(t.muted).child(sample.first
          ? `${sample.applied}/${sample.first} switched by Jev · ${sample.first - sample.applied} kept · tool-loop requests excluded`
          : "No first requests recorded in this sample."))
        .when(sample.first > 0, (el) => el.child(h_flex().mt(3).text_color(t.muted)
          .child(div().flex_1().child("Requested model"))
          .child(div().text_right().child("Count"))))
        .children(sample.models.map(([model, count], index) => modelRow(t, model, count, sample.first, index))))
      .child(section(t, "Jev classifier latency")
        .child(h_flex().gap(10).text_color(t.muted)
          .child(div().flex_1().child("Classifier call"))
          .child(div().w(76).text_right().child("Median"))
          .child(div().w(76).text_right().child("p95"))
          .child(div().w(44).text_right().child("n")))
        .child(latencyRow(t, "Routing only", sample.direct))
        .child(latencyRow(t, "Routing + skill selection", sample.shared))
        .child(div().text_color(t.muted).child("Classifier time only · n counts calls with a recorded duration.")))
      .when(sample.recent.length > 0, (el) => el.child(section(t, "Latest first requests")
        .children(sample.recent.map(({ time, outcome, reason }, index) =>
          h_flex().id(`jev-first-${index}`).gap(10).when(Boolean(reason), (row) => row.tooltip(reason))
            .child(div().w(60).flex_none().text_color(t.muted).child(shortTime(time)))
            .child(div().w(86).flex_none().child(outcome))
            .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(reason || "—"))))));
  }
}
