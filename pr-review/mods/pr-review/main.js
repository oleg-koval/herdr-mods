// pr-review: the PR-autoreview board, a tab of its own (Ctrl-Cmd-R).
//
// Role "board" is the tab: views, filter, pages, a button row per PR. The always-on guard (chord and Dock
// badge) is the separate mod pr-review-guard.
// The data is `pr-autoreview panel --json`; every decision about it lives in rules.js.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { checking, closeOverlay, exec, home, nextCommand, openOverlay, props, settings, shared, theme } from "herdr";
import {
  APPROVE_ALL_VIEWS, BUILTIN_SETTING, PR_ID_RE, approveLabel, approveOutcome, approveQuestion, approveTargets, REPO_RE, boardRows, SCOPE_RE, VIEWS, VIEW_LABEL, actionsFor, actionIcon, age, slotActions, clampIndex, cli, countdown, describeSetting, failedCount,
  miniStatus, money, nextView, pageOf, paginate, prUrl,
  prSubtitle, pullsUrl, queueReport, queuedCount, rerunnableOf, reviewPathOk, shortRepo, statusMeta, viewCount,
} from "./rules.js";
import { engineBin, makeEngine } from "./engine.js";
import { SetupPane, WhyPane } from "./dialogs.js";

const SHORTCUT = { review: "Ctrl-O", retry: "Ctrl-R", why: "Ctrl-W", design: "Ctrl-D" };
const ICON_SIZE = 24;


const ROW_H = 52;
const REFRESH_MS = 30000;

export default class PrReview extends View {
  init(_props, cx) {
    const role = props()?.role;
    if (role === "setup" || role === "why") {
      this.pane = role === "setup" ? new SetupPane() : new WhyPane();
      this.pane.init(cx);
    } else if (role === "board") this.initBoard(cx);
    // The guard used to live here as a kept window recorded with this mod and no role; close it once.
    else if (props()?.overlay) closeOverlay(props().overlay);
  }

  // ---------- board ----------

  initBoard(cx) {
    this.engine = makeEngine(engineBin());
    // props.view / props.query open the board already filtered (a deep link, and how the screenshots are taken).
    this.view = VIEWS.includes(props()?.view) ? props().view : "needs";
    this.query = typeof props()?.query === "string" ? props().query : "";
    this.sel = 0;
    this.pageSize = 8;
    this.snap = null;
    this.okAt = 0;
    this.error = null;
    this.note = null;
    // What `pr-autoreview add` said about each pasted PR: [{ ref, outcome, tone }]; stays until Esc or the next write.
    this.results = [];
    this.armed = null;
    // Approvals: { [prId]: { state: "pending" | "failed", message } }; a PR that was approved drops out (its row now says so).
    this.approvals = {};
    this.armedAll = false;
    // After a failed approve the engine says can be answered: { id, ask }; shown as a question with Yes and No.
    this.confirm = null;
    this.busy = false;
    this.acting = false;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Filter, or paste PR links to review…" });
    if (this.query) this.input.set_value(this.query);
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.sel = 0;
      this.disarmAll();
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.act(this.current(), null, cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.input.focus();
      }
    });
    this.refresh(cx, true);
    cx.timer.every(REFRESH_MS, (cx) => this.refresh(cx, false));
  }

  rows() {
    return this.snap ? boardRows(this.snap, this.view, this.query) : [];
  }

  current() {
    const rows = this.rows();
    return rows[clampIndex(this.sel, rows.length)] ?? null;
  }

  // Overlapping fetches never stack: a second call while one runs does nothing.
  refresh(cx, force) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      const seq = this.startRead();
      const r = await this.engine.read(force);
      this.busy = false;
      this.take(r, seq);
      cx.notify();
    });
  }

  // A refresh and a write can read at the same time; numbering reads by when they started lets
  // take() drop one that started before the snapshot already on screen.
  startRead() {
    this.readSeq = (this.readSeq ?? 0) + 1;
    return this.readSeq;
  }

  take(r, seq) {
    if (seq < (this.takenSeq ?? 0)) return;
    this.takenSeq = seq;
    if (r.snap) {
      this.snap = r.snap;
      this.okAt = Date.now();
      this.error = null;
    } else {
      this.error = r.error;
    }
  }

  // Writes: perform one engine action, then show the fresh document. One at a time.
  write(label, argv, printsJson, cx) {
    if (this.acting) return;
    this.acting = true;
    this.results = [];
    this.note = { text: `${label}…`, tone: "dim" };
    cx.notify();
    cx.spawn(async (cx) => {
      let seq = this.startRead();
      let r = printsJson ? await this.engine.panel(argv) : await this.engine.command(argv);
      if (r.ok) {
        seq = this.startRead();
        r = await this.engine.read();
      }
      this.acting = false;
      if (r.snap) {
        this.take(r, seq);
        this.note = { text: `${label}: done`, tone: "done" };
      } else {
        this.note = { text: `${label}: ${r.error}`, tone: "blocked" };
      }
      cx.notify();
    });
  }

  // Pasted PR links go to `pr-autoreview add`: the same queue and review cycle as any other PR, one answer per link.
  queue(refs, cx) {
    const todo = refs.filter((ref) => PR_ID_RE.test(ref));
    if (this.acting || !todo.length) return;
    this.acting = true;
    this.results = [];
    this.note = { text: todo.length === 1 ? `Queueing ${todo[0]}…` : `Queueing ${todo.length} PRs…`, tone: "working" };
    this.query = "";
    this.input.set_value("");
    this.sel = 0;
    cx.notify();
    cx.spawn(async (cx) => {
      const { lines, note } = queueReport(todo, await this.engine.report(cli.queue(todo)));
      this.acting = false;
      this.results = lines;
      this.note = note;
      cx.notify();
      const seq = this.startRead();
      this.take(await this.engine.read(), seq);
      cx.notify();
    });
  }

  // Sends one `approve` for these PRs; every row shows its own result and the status line sums them up.
  approve(ids, cx, { discardDraft = false } = {}) {
    this.confirm = null;
    const todo = ids.filter((id) => PR_ID_RE.test(id) && this.approvals[id]?.state !== "pending");
    if (!todo.length) return;
    for (const id of todo) this.approvals[id] = { state: "pending", message: "" };
    this.note = { text: todo.length === 1 ? `Approving ${shortRepo(todo[0].split("#")[0])}#${todo[0].split("#")[1]}…` : `Approving ${todo.length} PRs…`, tone: "working" };
    cx.notify();
    cx.spawn(async (cx) => {
      const { states, note } = approveOutcome(todo, await this.engine.json(cli.approve(todo, { discardDraft })));
      for (const [id, st] of Object.entries(states)) {
        if (st.state === "failed") this.approvals[id] = st;
        else delete this.approvals[id];
      }
      this.note = note;
      const asked = todo.length === 1 ? states[todo[0]] : null;
      this.confirm = asked?.ask ? { id: todo[0], ask: asked.ask, text: approveQuestion(todo[0], asked) } : null;
      const seq = this.startRead();
      this.take(await this.engine.read(), seq);
      cx.notify();
    });
  }

  // Yes tries again (and, when the question was about your draft, deletes it first); No leaves the row's reason as it is.
  answer(yes, cx) {
    const c = this.confirm;
    this.confirm = null;
    if (yes && c) this.approve([c.id], cx, { discardDraft: c.ask === "discard_draft" });
    else cx.notify();
  }

  disarmAll() {
    if (!this.armedAll) return;
    this.armedAll = false;
    this.note = null;
  }

  // First press arms and says what will happen; the second approves every PR the list shows now.
  approveAll(cx) {
    const ids = approveTargets(this.rows(), this.approvals);
    if (!ids.length) return;
    if (!this.armedAll) {
      this.armedAll = true;
      this.note = { text: `Approve all: press again to approve these ${ids.length} PRs on GitHub (Esc cancels)`, tone: "blocked" };
      cx.notify();
      return;
    }
    this.armedAll = false;
    this.approve(ids, cx);
  }

  openUrl(url, cx) {
    if (!url) {
      this.note = { text: "refused to open: not a github.com link", tone: "blocked" };
      cx.notify();
      return;
    }
    cx.spawn(async () => {
      await exec("open", [url]).catch(() => null);
    });
  }

  openReview(file, cx) {
    cx.spawn(async (cx) => {
      let path = null;
      try {
        const r = await exec("realpath", [String(file)]);
        if (r.code === 0) path = r.stdout.trim();
      } catch {}
      if (reviewPathOk(path, home())) {
        await exec("open", [path]).catch(() => null);
      } else {
        this.note = { text: "review file missing or outside the reviews folder", tone: "blocked" };
        cx.notify();
      }
    });
  }

  // id null: the row's primary action (Enter).
  act(row, id, cx) {
    if (!row) return;
    const options = actionsFor(row, { armed: this.armed, rerunnable: rerunnableOf(this.snap), approvals: this.approvals });
    const action = id ? options.find((a) => a.id === id) : options.find((a) => a.primary);
    if (!action || action.disabled) return;
    if (action.id !== "rerun") this.armed = null;
    this.disarmAll();
    if (row.kind === "pr" || row.kind === "run") {
      const subject = row.kind === "pr" ? row.pr : row.run;
      if (action.id === "open") this.openUrl(prUrl(subject.url), cx);
      else if (action.id === "review") this.openReview(row.pr.review_file, cx);
      else if (action.id === "why") {
        const prId = row.kind === "pr" ? row.pr.id : row.run.pr_id;
        if (PR_ID_RE.test(prId)) openOverlay({ mod: "pr-review", kind: "dialog", width: 640, height: 520, props: { role: "why", prId, bin: props()?.bin } });
      }
      else if (action.id === "approve") this.approve([row.pr.id], cx);
      else if (action.id === "design" && PR_ID_RE.test(row.pr.id)) this.write("Design check", cli.design(row.pr.id), false, cx);
      else if (action.id === "retry" && PR_ID_RE.test(row.pr.id)) this.write(`Retry ${shortRepo(row.pr.repo)}#${row.pr.number}`, cli.retry(row.pr.id), false, cx);
      else if (action.id === "rerun" && PR_ID_RE.test(row.pr.id)) {
        const name = `${shortRepo(row.pr.repo)}#${row.pr.number}`;
        if (this.armed !== row.pr.id) {
          this.armed = row.pr.id;
          this.note = { text: `Re-run ${name}: press again to delete the auto-reviewer's unsubmitted draft and review it again with the current setup (Esc cancels)`, tone: "blocked" };
        } else {
          this.armed = null;
          this.write(`Re-run ${name}`, cli.rerun(row.pr.id), false, cx);
        }
      }
    } else if (row.kind === "scope") {
      if (!SCOPE_RE.test(row.scope)) return;
      if (action.id === "edit") openOverlay({ mod: "pr-review", kind: "dialog", width: 700, height: 640, props: { role: "setup", scope: row.scope, bin: props()?.bin } });
      else if (action.id === "reset") this.write(`Reset ${row.scope}`, cli.clearReview(row.scope), false, cx);
    } else if (row.kind === "queue") {
      this.queue(row.refs, cx);
    } else if (row.kind === "add") {
      if (REPO_RE.test(row.repo)) this.write(`Add ${row.repo}`, cli.addRepo(row.repo), false, cx);
    } else if (row.kind === "repo") {
      if (action.id === "pulls") this.openUrl(pullsUrl(row.repo.repo), cx);
      else if (action.id === "remove" && REPO_RE.test(row.repo.repo)) this.write(`Remove ${row.repo.repo}`, cli.removeRepo(row.repo.repo), false, cx);
      else if (action.id === "toggle" && REPO_RE.test(row.repo.repo)) {
        this.write(`${row.repo.off ? "Watch" : "Ignore"} ${shortRepo(row.repo.repo)}`, cli.repo(row.repo.repo, !row.repo.off), false, cx);
      }
    }
  }

  setView(view, cx) {
    this.view = view;
    this.confirm = null;
    this.disarmAll();
    this.sel = 0;
    this.input.focus();
    cx.notify();
  }

  cycleView(step, cx) {
    this.setView(nextView(this.view, step), cx);
  }

  key(e, cx) {
    const k = e.key;
    const total = this.rows().length;
    if (k === "escape") {
      if (this.confirm) { this.confirm = null; cx.notify(); return; }
      if (this.armed || this.armedAll) { this.armed = null; this.armedAll = false; this.note = null; cx.notify(); return; }
      if (this.results.length && !this.acting) { this.results = []; this.note = null; cx.notify(); return; }
      if (!this.query) return;
      this.query = "";
      this.input.set_value("");
      this.sel = 0;
    } else if (k === "down") this.sel = clampIndex(this.sel + 1, total);
    else if (k === "up") this.sel = clampIndex(this.sel - 1, total);
    else if (k === "pagedown") this.sel = clampIndex(this.sel + this.pageSize, total);
    else if (k === "pageup") this.sel = clampIndex(this.sel - this.pageSize, total);
    else if (k === "tab") this.cycleView(e.modifiers.shift ? -1 : 1, cx);
    else if (k === "o" && e.modifiers.control) this.act(this.current(), "review", cx);
    else if (k === "r" && e.modifiers.control) this.act(this.current(), "retry", cx);
    else if (k === "w" && e.modifiers.control) this.act(this.current(), "why", cx);
    else if (k === "d" && e.modifiers.control) this.act(this.current(), "design", cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // ---------- drawing ----------

  button(t, id, label, onClick, { primary = false, disabled = false, tone = null } = {}) {
    return div()
      .id(id)
      .flex_none()
      .px(8)
      .py(3)
      .rounded(5)
      .border_1()
      .border_color(tone && !disabled ? tone : t.border)
      .text_size(11)
      .text_color(disabled ? t.dim : tone ?? (primary ? t.foreground : t.muted))
      .when(!disabled, (el) =>
        el.cursor_pointer().hover((s) => s.bg(t.raised).text_color(t.foreground)).on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
          this.input.focus();
        }),
      )
      .child(label);
  }

  // Fixed size in every state, so an armed re-run never pushes the other columns; its warning text is the status note.
  // Tab reaches each icon (Enter or Space presses it); after a press the keyboard goes back to the filter, where the
  // board's shortcuts and Escape live.
  // A disabled action (the Design button while a check runs or its questions are open) is dim, takes no hover, click,
  // Tab stop or key, and its tooltip says why. A glowing one (a design check is suggested) has the accent colour and
  // pulses its opacity natively (`loop`).
  iconButton(t, id, a, onClick) {
    const armed = a.id === "rerun" && a.label !== "Re-run";
    const off = a.disabled === true;
    // A settled action (Approve on a PR you already approved) is off too, but drawn in the done colour so it reads
    // as "already done", not as "unavailable".
    const settled = off && a.settled === true;
    const glow = !off && a.glow === true;
    const key = a.primary ? "Enter" : SHORTCUT[a.id];
    const hint = off ? `${a.label}${a.reason ? `: ${a.reason}` : ""}` : `${a.label}${key ? ` (${key})` : ""}${a.reason ? `: ${a.reason}` : ""}`;
    const press = (cx) => {
      onClick(cx);
      this.input.focus();
    };
    return h_flex()
      .id(id)
      .size(ICON_SIZE)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .border_1()
      .border_color(armed ? t.blocked : glow ? t.accent : settled ? t.done : t.border)
      .when(armed, (el) => el.bg(t.raised))
      .text_color(settled ? t.done : off ? t.dim : armed ? t.blocked : glow ? t.accent : a.primary ? t.foreground : t.muted)
      .role("button")
      .accessibility_label(hint)
      .tooltip(hint)
      .when(glow, (el) => el.loop("opacity", { from: 0.45, to: 1, period: 1400 }))
      .when(!off, (el) =>
        el
          .tab_index(0)
          .focus((s) => s.border_color(t.accent).text_color(t.foreground))
          .cursor_pointer()
          .hover((s) => s.bg(t.raised).text_color(armed ? t.blocked : t.foreground))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            press(cx);
          })
          .on_key_down((e, cx) => {
            if (e.key !== "enter" && e.key !== "space") return;
            cx.stop_propagation();
            press(cx);
          }),
      )
      .child(svg(`mods/pr-review/icons/${actionIcon(a)}.svg`).size(14));
  }

  rowButtons(t, row, i) {
    return h_flex()
      .gap(4)
      .flex_none()
      .children(slotActions(row, actionsFor(row, { armed: this.armed, rerunnable: rerunnableOf(this.snap), approvals: this.approvals })).map((a, n) => {
        return a
          ? this.iconButton(t, `a-${row.key}-${a.id}`, a, (cx) => { this.sel = i; this.act(row, a.id, cx); cx.notify(); })
          : div().id(`a-${row.key}-slot${n}`).w(ICON_SIZE).h(ICON_SIZE).flex_none();
      }));
  }

  line(t, row, i, on) {
    const base = h_flex()
      .id(`row-${row.key}`)
      .h(ROW_H)
      .mx(6)
      .px(10)
      .gap(10)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(on, (el) => el.bg(t.selected ?? t.hover))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.sel = i; this.input.focus(); cx.notify(); });
    const now = Date.now();
    const text = (top, bottom, tone = t.muted) =>
      v_flex().flex_1().min_w(0).gap(2).justify_center().child(top).child(div().truncate().text_size(11).text_color(tone).child(bottom));

    if (row.kind === "pr") {
      const p = row.pr;
      const meta = statusMeta(p.status);
      const top = h_flex().gap(6).items_center().min_w(0)
        .child(div().flex_none().text_size(12).text_color(t.muted).child(`${shortRepo(p.repo)} #${p.number}`))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(p.title ?? ""));
      const approval = this.approvals[p.id];
      const lead = approveLabel(approval);
      const tone = approval?.state === "failed" ? t.blocked : approval ? t.working ?? t.muted : t.muted;
      return base.child(div().w(14).flex_none().text_color(t[meta.tone] ?? t.dim).child(meta.glyph))
        .child(text(top, lead ? `${lead} · ${prSubtitle(p, now)}` : prSubtitle(p, now), tone)).child(this.rowButtons(t, row, i));
    }
    if (row.kind === "scope") {
      const fallback = this.snap?.review?.default ?? BUILTIN_SETTING;
      const own = Boolean(row.setting);
      const top = div().truncate().text_size(13).text_color(t.foreground).child(row.label);
      const bottom = own ? describeSetting(row.setting) : `uses ${this.snap?.review?.default ? "the default" : "the built-in"}: ${describeSetting(fallback)}`;
      return base.child(div().w(14).flex_none().text_color(own ? t.working ?? t.done : t.dim).child(own ? "◆" : "○")).child(text(top, bottom)).child(this.rowButtons(t, row, i));
    }
    if (row.kind === "repo") {
      const r = row.repo;
      const n = (v) => (v == null ? "?" : String(v));
      const top = div().truncate().text_size(13).text_color(r.off ? t.dim : t.foreground).child(r.repo);
      const bottom = `${n(r.open)} open · ${n(r.prod)} prod · ${n(r.merged)} merged today${r.added ? " · added by you: every PR reviewed" : ""}${r.off ? " · ignored" : ""}`;
      const knob = div().size(10).rounded(5).bg(t.foreground).when(!r.off, (el) => el.ml(12));
      const sw = h_flex().w(26).h(14).flex_none().px(2).items_center().rounded(7).bg(r.off ? t.border : t.done).child(knob);
      return base.child(sw).child(text(top, bottom)).child(this.rowButtons(t, row, i));
    }
    if (row.kind === "queue") {
      const one = row.refs.length === 1;
      const top = div().truncate().text_size(13).text_color(t.foreground).child(one ? `Review ${row.refs[0]}` : `Review these ${row.refs.length} PRs`);
      const plus = h_flex().w(26).h(14).flex_none().items_center().justify_center().text_color(t.accent).child("+");
      const bottom = `${one ? "" : `${row.refs.join(" · ")} · `}Press Enter to queue ${one ? "it" : "them"} for the usual review`;
      return base.child(plus).child(text(top, bottom)).child(this.rowButtons(t, row, i));
    }
    if (row.kind === "add") {
      const top = div().truncate().text_size(13).text_color(t.foreground).child(`Add ${row.repo}`);
      const plus = h_flex().w(26).h(14).flex_none().items_center().justify_center().text_color(t.accent).child("+");
      return base.child(plus).child(text(top, "Press Enter to review every open PR in it, even ones you are not asked to review")).child(this.rowButtons(t, row, i));
    }
    const r = row.run;
    const top = div().truncate().text_size(13).text_color(t.foreground).child(`${shortRepo(r.pr_id.split("#")[0])} #${r.pr_id.split("#")[1]} · attempt ${r.attempt}`);
    const bottom = [money(r.cost), r.minutes == null ? "" : `${Math.round(r.minutes)} min`, age(r.at, now), r.error ? "error" : ""].filter(Boolean).join(" · ");
    return base
      .child(div().w(14).flex_none().text_color(r.error ? t.blocked : t.done).child(r.error ? "✕" : "✓"))
      .child(text(top, r.pr_id.split("#")[0] + " · " + bottom))
      .child(this.rowButtons(t, row, i));
  }

  rail(t) {
    const snap = this.snap;
    const item = (v) =>
      h_flex()
        .id(`view-${v}`)
        .h(30)
        .px(10)
        .items_center()
        .rounded(7)
        .text_size(13)
        .cursor_pointer()
        .text_color(this.view === v ? t.foreground : t.muted)
        .when(this.view === v, (el) => el.bg(t.selected ?? t.hover).font_semibold())
        .when(this.view !== v, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.setView(v, cx))
        .child(div().flex_1().child(VIEW_LABEL[v]))
        .child(div().text_size(11).text_color(t.muted).child(snap ? String(viewCount(snap, v)) : ""));
    const small = (text, color) => div().text_size(11).truncate().text_color(color ?? t.muted).child(text);
    const warn = t.ansi3 ?? t.blocked;

    const status = [];
    if (snap) {
      status.push(small(snap.live ? "● live" : "❚❚ paused", snap.live ? t.done : warn));
      if (snap.stale) status.push(small("heartbeat STALE", t.blocked));
      const running = `${snap.running}/${snap.max_concurrent} running · ${queuedCount(snap)} queued`;
      status.push(snap.running > 0
        ? div().id("pr-review-running").text_size(11).truncate().cursor_pointer()
          .text_color(this.view === "running" ? t.foreground : t.working ?? t.muted)
          .hover((s) => s.text_color(t.foreground)).tooltip("Show the PRs being reviewed now")
          .on_click((_e, cx) => this.setView("running", cx)).child(running)
        : small(running));
      status.push(small(`${money(snap.cost_today)} today · ${snap.runs_today} runs`));
      if (snap.denials_today > 0) status.push(small(`${snap.denials_today} guard denials`, warn));
      for (const m of [miniStatus("DM", snap.dm), miniStatus("Team", snap.team)]) status.push(small(m.text, t[m.tone] ?? t.muted));
    }
    const failed = snap ? failedCount(snap) : 0;
    const act = (id, label, argv) =>
      this.button(t, id, label, (cx) => this.write(label, argv, true, cx), { disabled: this.acting || !this.snap });

    return v_flex()
      .w(190)
      .flex_none()
      .h_full()
      .p(12)
      .gap(2)
      .bg(t.chrome)
      .border_r(1)
      .border_color(t.border)
      .child(div().px(10).pb(8).text_size(15).font_semibold().text_color(t.foreground).child("PR review"))
      .children(VIEWS.map(item))
      .child(v_flex().flex_1().gap(3).px(10).pt(14).children(status))
      .child(
        v_flex()
          .gap(6)
          .when(snap, (el) => el.child(act("pause", snap.live ? "Pause" : "Resume", cli.pause())))
          .when(failed > 0, (el) => el.child(act("retry-failed", `Retry failed (${failed})`, cli.retryFailed())))
          // Refresh asks GitHub (a sync), so a PR assigned a moment ago shows up; before the first
          // snapshot it can only re-read, since a sync needs a working engine.
          .child(
            snap
              ? act("refresh", this.acting ? "Refreshing…" : "Refresh", cli.sync())
              : this.button(t, "refresh", this.busy ? "Refreshing…" : "Refresh", (cx) => this.refresh(cx, true), { disabled: this.busy }),
          ),
      );
  }

  banner(t) {
    const now = Date.now();
    const notes = [];
    // Before any good data the body shows the reason; the banner is for stale data only.
    if (this.error && this.snap) {
      const mins = Math.floor((now - this.okAt) / 60000);
      notes.push({ text: `couldn't refresh: ${this.error} · data from ${mins < 1 ? "under a minute" : `${mins}m`} ago`, color: t.ansi3 ?? t.blocked });
    }
    if (this.note) notes.push({ text: this.note.text, color: t[this.note.tone] ?? t.muted });
    for (const r of this.results) notes.push({ text: `${r.ref}: ${r.outcome}`, color: t[r.tone] ?? t.muted });
    const lines = notes.map((n, i) => div().id(`note-${i}`).px(14).py(5).text_size(11).truncate().text_color(n.color).child(n.text));
    if (this.confirm) {
      lines.push(h_flex().id("approve-confirm").px(14).py(5).gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(11).truncate().text_color(t.blocked).child(this.confirm.text))
        .child(this.button(t, "approve-yes", "Yes", (cx) => this.answer(true, cx), { tone: t.blocked }))
        .child(this.button(t, "approve-no", "No", (cx) => this.answer(false, cx))));
    }
    return lines;
  }

  main(t) {
    const rows = this.rows();
    this.sel = clampIndex(this.sel, rows.length);
    const page = paginate(rows, pageOf(this.sel, this.pageSize), this.pageSize);
    const snap = this.snap;

    let body;
    if (!snap) {
      body = div().p(24).text_size(13).text_color(this.error ? t.blocked : t.muted).child(this.error ?? "Loading…");
    } else if (!rows.length) {
      const empty = this.query.trim()
        ? `No match for "${this.query.trim()}"`
        : this.view === "setup" ? "No repos known yet"
        : this.view === "needs" ? "Nothing needs you" : this.view === "running" ? "Nothing is being reviewed now" : `No ${VIEW_LABEL[this.view].toLowerCase()} yet`;
      body = div().p(24).text_size(13).text_color(t.muted).child(empty);
    } else {
      body = v_flex().children(page.slice.map((row, i) => this.line(t, row, page.page * this.pageSize + i, page.page * this.pageSize + i === this.sel)));
    }

    const elapsed = snap ? Math.round((Date.now() - this.okAt) / 1000) : 0;
    const next = snap && snap.live && snap.next_tick_s != null ? `next ${countdown(Math.max(0, snap.next_tick_s - elapsed))}` : "";
    const targets = snap && APPROVE_ALL_VIEWS.has(this.view) ? approveTargets(rows, this.approvals) : [];
    const inFlight = Object.values(this.approvals).filter((a) => a.state === "pending").length;
    const approveAll = !snap || !APPROVE_ALL_VIEWS.has(this.view) ? null
      : inFlight && !targets.length ? this.button(t, "approve-all", `Approving ${inFlight}…`, () => {}, { disabled: true })
      : targets.length ? this.button(t, "approve-all", this.armedAll ? `Confirm: approve ${targets.length}` : `Approve all (${targets.length})`,
        (cx) => this.approveAll(cx), { tone: this.armedAll ? t.blocked : t.foreground })
      : null;
    const pager = h_flex()
      .px(14)
      .py(8)
      .gap(8)
      .items_center()
      .border_t(1)
      .border_color(t.border)
      .child(div().flex_1().text_size(11).text_color(t.muted).child(
        `${page.total ? `${page.from}-${page.to} of ${page.total}` : ""}${this.view === "repos" && snap ? `${page.total ? " · " : ""}type owner/repo in the filter to add a repo` : ""}`,
      ))
      .when(page.pages > 1, (el) =>
        el
          .child(this.button(t, "prev", "‹ Prev", (cx) => { this.sel = (page.page - 1) * this.pageSize; cx.notify(); }, { disabled: page.page === 0 }))
          .child(this.button(t, "next", "Next ›", (cx) => { this.sel = (page.page + 1) * this.pageSize; cx.notify(); }, { disabled: page.page >= page.pages - 1 })),
      );

    return v_flex()
      .flex_1()
      .min_w(0)
      .h_full()
      .child(
        h_flex().px(14).pt(12).pb(8).gap(12).items_center()
          .child(h_flex().flex_1().h(32).px(10).items_center().rounded(8).border_1().border_color(t.accent).bg(t.background)
            .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
          .when(approveAll, (el) => el.child(approveAll))
          .child(div().text_size(11).text_color(t.muted).child(next)),
      )
      .children(this.banner(t))
      .child(
        v_flex()
          .id("pr-list")
          .flex_1()
          .min_h(0)
          .overflow_hidden()
          .on_size_change((size, cx) => {
            const next = Math.max(3, Math.floor(size.height / settings().zoom / ROW_H));
            if (next !== this.pageSize) {
              this.pageSize = next;
              cx.notify();
            }
          })
          .child(body),
      )
      .child(pager);
  }

  render(cx) {
    if (this.pane) return this.pane.render(theme(), cx);
    if (props()?.role !== "board") return div().size_full();
    const t = theme();
    // A dialog saved something or retried a PR: read again instead of waiting for the next 30 s tick.
    const stamp = shared("pr-review.changed");
    if (this.changeStamp === undefined) this.changeStamp = stamp;
    else if (stamp !== this.changeStamp) {
      this.changeStamp = stamp;
      cx.timer.after(50, (cx) => this.refresh(cx, true));
    }
    return h_flex()
      .id("pr-review")
      .size_full()
      .bg(t.surface)
      .text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size) => { this.size = size; })
      .child(this.rail(t))
      .child(this.main(t));
  }
}
