// The two dialogs the board opens (role "setup" and role "why"). Not Views: pr-review's own View
// creates one and forwards init/render, so both share the board's engine.js and rules.js.
//
// Setup: pick the review skill, its model and its params for the default or one repo, then Save.
// Why: what the engine found when a PR failed or needs a person.

import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { closeOverlay, exec, home, props, setShared } from "herdr";
import {
  BUILTIN_SETTING, PROMPT_KEYS, PROMPT_MAX, PR_ID_RE, chooseSkill, cli, commandPreview, describeSetting, filterSkills, fieldsKnown, formFields, formFor, hiddenSkills, keepParams,
  logPathOk, parsePrRef, pinLines, splitFields, prRefUrl, setExtra, setModel, setParam, setPrompt, setSource, sourceLabel, toPayload, whySections,
} from "./rules.js";
import { engineBin, makeEngine } from "./engine.js";

// Tells the board (and any other copy) to read again: every mod re-renders when a shared value changes.
const changed = () => setShared("pr-review.changed", Date.now());

const chip = (t, id, label, on, onClick, { warn = false } = {}) =>
  div().id(id).px(9).py(3).rounded(6).border_1().text_size(11.5).cursor_pointer()
    .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.surface)
    .text_color(on ? t.foreground : warn ? (t.ansi3 ?? t.blocked) : t.muted)
    .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }).child(label);

const action = (t, id, label, onClick, { primary = false, disabled = false } = {}) =>
  div().id(id).px(12).py(5).rounded(6).border_1().text_size(12).border_color(primary ? t.solid : t.border)
    .bg(primary ? t.solid : t.raised).text_color(disabled ? t.dim : primary ? t.solid_foreground : t.foreground)
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
    .child(label);

const shell = (t, title, body, footer, onKey, handle, overlay, onEscape) =>
  v_flex().id("pr-review-dialog").track_focus(handle).size_full().min_h(0).p(18).gap(10).rounded(8).bg(t.popover).text_size(13)
    .on_key_down((e, cx) => {
      if (e.key === "escape") { if (!onEscape?.(cx)) closeOverlay(overlay); cx.stop_propagation(); } else onKey?.(e, cx);
    })
    .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(title)).child(div().text_size(11).text_color(t.muted).child("Esc")))
    .child(body)
    .child(h_flex().justify_end().gap(8).child(footer));

export class SetupPane {
  init(cx) {
    // Read once: after an await, props() can resolve to the board's copy of this mod (role "board", no overlay)
    // and the close would do nothing.
    this.overlay = props()?.overlay ?? null;
    this.engine = makeEngine(engineBin());
    this.scope = props()?.scope ?? "default";
    this.data = null;
    this.error = null;
    this.busy = false;
    this.form = null;
    this.inputs = {};
    this.handle = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search review skills…" });
    this.search.on("change", (_e, cx) => cx.notify());
    // The skill picker is a dropdown: closed it shows the chosen skill, open it adds the search box and the list.
    this.open = false;
    this.showAll = false;
    // Free text for any flag the skill's own argument-hint does not list (the engine refuses the ones it controls).
    this.extra = InputState.new({ placeholder: "anything not listed above, as typed after the PR link" });
    this.extra.on("change", (_e, cx) => {
      if (this.form) this.form = setExtra(this.form, this.extra.value());
      cx.notify();
    });
    // Prefix and suffix: your own instructions around the skill, sent beside it (never as its arguments).
    const hints = {
      prefix: "Before the review, e.g. context the reviewer should know",
      suffix: "For what it writes, e.g. rate each fix P0-P4 and add a plain-language Why",
    };
    this.prompts = {};
    for (const key of PROMPT_KEYS) {
      const state = TextareaState.new({ placeholder: hints[key] });
      state.set_auto_grow(2, 6);
      state.on("change", (_e, cx) => {
        if (this.form) this.form = setPrompt(this.form, key, state.value());
        cx.notify();
      });
      this.prompts[key] = state;
    }
    // An unpublished skill version: a PR link, resolved by the engine to one commit before Save.
    this.sourceIn = InputState.new({ placeholder: "PR or stack link of an unpublished version, e.g. https://github.com/org/plugins/stack/12" });
    this.sourceIn.on("change", (_e, cx) => cx.notify());
    this.sourceIn.on("submit", (_e, cx) => this.pinSource(cx));
    this.pin = null;
    // The pinned version's { params, hint }, from the engine; null while unknown (the installed skill's are shown).
    this.pinned = null;
    this.pinError = null;
    this.pinning = false;
    this.status = null;
    this.search.on("submit", (_e, cx) => {
      const first = this.data && filterSkills(this.data.skills, this.search.value())[0];
      if (first) this.pick(first.command, cx);
    });
    this.handle.focus();
    cx.timer.after(600, () => { if (!this.open) this.handle.focus(); });
    cx.spawn(async (cx) => {
      const r = await this.engine.json(cli.reviewConfig());
      if (r.data) {
        this.data = r.data;
        const own = this.scope === "default" ? r.data.config.default : r.data.config.repos[this.scope] ?? null;
        this.form = formFor(own, this.scope === "default" ? null : r.data.config.default);
        this.hasOwn = Boolean(own);
        this.extra.set_value(this.form.extra);
        for (const key of PROMPT_KEYS) this.prompts[key].set_value(this.form[key]);
        this.rebuildInputs();
        if (this.form.source) {
          this.sourceIn.set_value(prRefUrl(this.form.source.pr));
          const s = await this.engine.json(cli.sourceStatus(own?.source ? this.scope : "default"));
          if (s.data?.pinned === this.form.source.sha) {
            this.status = s.data;
            this.pinned = s.data.params ? { params: s.data.params, hint: s.data.hint } : null;
            this.rebuildInputs();
          }
        }
      } else this.error = r.error;
      cx.notify();
    });
  }

  // True while the box names a PR the form is not pinned to: Save waits for Pin, so it never saves an unconfirmed version.
  sourceDirty() {
    const text = this.sourceIn.value().trim();
    // A stack link pins its top PR, so the box can name the stack rather than the pinned PR.
    return Boolean(text) && parsePrRef(text) !== this.form?.source?.pr && !(this.pinnedText === text && this.form?.source);
  }

  pinSource(cx) {
    const ref = parsePrRef(this.sourceIn.value());
    if (this.pinning) return;
    if (!ref) { this.pinError = "Paste a github.com pull request or stack link (or owner/repo#123)"; cx.notify(); return; }
    this.pinning = true;
    this.pinError = null;
    cx.notify();
    const skill = this.form.skill;
    cx.spawn(async (cx) => {
      const r = await this.engine.json(cli.previewSource(skill, ref));
      this.pinning = false;
      // The skill changed while the preview ran: this pin and its fields belong to the old one.
      if (this.form.skill !== skill) { cx.notify(); return; }
      if (r.data) {
        this.pin = r.data;
        this.pinnedText = this.sourceIn.value().trim();
        this.form = setSource(this.form, r.data);
        this.status = null;
        this.pinned = r.data.params ? { params: r.data.params, hint: r.data.hint } : null;
        this.rebuildInputs();
      } else this.pinError = r.error;
      cx.notify();
    });
  }

  unpin(cx) {
    this.form = setSource(this.form, null);
    this.sourceIn.set_value("");
    this.pin = null;
    this.pinned = null;
    this.rebuildInputs();
    this.pinError = null;
    this.status = null;
    cx.notify();
  }

  sourceSection(t, info) {
    const label = div().w(110).flex_none().text_size(11.5).text_color(t.muted).child("Version");
    const row = h_flex().gap(10).items_center().child(label)
      .child(h_flex().flex_1().min_w(0).gap(6).items_center()
        .child(h_flex().flex_1().min_w(0).h(28).px(8).items_center().rounded(6).border_1().border_color(this.sourceDirty() ? t.accent : t.border).bg(t.background)
          .child(Input.new(this.sourceIn).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(chip(t, "pin", this.pinning ? "Pinning…" : "Pin", false, (cx) => this.pinSource(cx)))
        .when(Boolean(this.form.source), (el) => el.child(chip(t, "unpin", "Use installed", false, (cx) => this.unpin(cx)))));
    const line = (text, tone = "muted") => div().text_size(11.5).text_color(t[tone] ?? t.muted).child(text);
    let lines;
    if (this.pin && this.form.source?.sha === this.pin.sha) {
      lines = [line("New reviews will run this exact commit after Save:", "done"), ...pinLines(this.pin).map((l) => line(l, l.startsWith("Not included") ? "blocked" : "muted"))];
    } else if (this.form.source) {
      lines = [line(`New reviews run ${sourceLabel(this.form.source)} (pinned commit; later pushes to the PR are not used).`, "done")];
      if (this.status?.moved) lines.push(line(`The PR has new commits (head ${String(this.status.head).slice(0, 7)}). Press Pin to move to them.`, "blocked"));
      else if (this.status) lines.push(line("Same as the PR's current head."));
    } else {
      lines = [line(`Installed version (${info?.source ?? "installed"}). Paste a PR link and press Pin to review with an unpublished version.`, "dim")];
    }
    if (this.sourceDirty() && !this.pinning) lines.push(line("Press Pin to confirm this PR before saving, or clear the box.", "blocked"));
    if (this.pinError) lines.push(line(this.pinError, "blocked"));
    return v_flex().gap(4).child(row).child(v_flex().pl(120).gap(2).children(lines));
  }

  skillInfo() {
    return this.data?.skills.find((s) => s.command === this.form?.skill) ?? null;
  }

  setOpen(open, cx) {
    this.open = open;
    if (open) this.search.focus();
    else {
      this.search.set_value("");
      this.handle.focus();
    }
    cx.notify();
  }

  pick(command, cx) {
    this.form = chooseSkill(this.form, command);
    if (!this.form.source) { this.pin = null; this.status = null; this.pinned = null; }
    this.extra.set_value(this.form.extra);
    this.rebuildInputs();
    this.setOpen(false, cx);
  }

  fields() {
    return formFields(this.form, this.skillInfo(), this.pinned);
  }

  // Also drops params the offered fields lost (a new pin, or back to the installed copy), once those fields are known.
  rebuildInputs() {
    if (fieldsKnown(this.form, this.pinned)) this.form = keepParams(this.form, this.fields());
    this.inputs = {};
    for (const f of this.fields()) {
      if (f.kind !== "text") continue;
      const state = InputState.new({ placeholder: f.hint ?? f.label });
      state.set_value(String(this.form.params[f.id] ?? ""));
      state.on("change", (_e, cx) => { this.form = setParam(this.form, f.id, state.value().trim()); cx.notify(); });
      this.inputs[f.id] = state;
    }
  }

  send(argv, cx) {
    if (this.busy) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.engine.json(argv);
      this.busy = false;
      if (r.data) {
        closeOverlay(this.overlay);
        changed();
        return;
      }
      this.error = r.error;
      cx.notify();
    });
  }

  field(t, f, cx) {
    const value = this.form.params[f.id];
    const label = div().w(110).flex_none().text_size(11.5).text_color(t.muted).child(f.label);
    let control;
    if (f.kind === "choice") {
      control = h_flex().gap(5).flex_wrap().children([
        chip(t, `p-${f.id}-none`, "default", !value, (cx) => { this.form = setParam(this.form, f.id, ""); cx.notify(); }),
        ...f.options.map((o) => chip(t, `p-${f.id}-${o}`, o, value === o, (cx) => { this.form = setParam(this.form, f.id, o); cx.notify(); })),
      ]);
    } else {
      control = h_flex().flex_1().h(28).px(8).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
        .child(Input.new(this.inputs[f.id]).flex_1().h_full().text_size(12).text_color(t.foreground));
    }
    return h_flex().gap(10).items_center().child(label).child(div().flex_1().min_w(0).child(control));
  }

  promptRow(t, key, label) {
    const n = this.prompts[key].value().trim().length;
    const over = n > PROMPT_MAX;
    return h_flex().gap(10).items_start()
      .child(div().w(110).flex_none().pt(6).text_size(11.5).text_color(t.muted).child(label))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().px(8).py(4).rounded(6).border_1().border_color(over ? t.blocked : t.border).bg(t.background)
          .child(Textarea.new(this.prompts[key]).px(0).py(0).border_0().bg(t.background).text_size(12).text_color(t.foreground)))
        .when(n > 0, (el) => el.child(div().text_size(10.5).text_color(over ? t.blocked : t.muted).child(`${n} / ${PROMPT_MAX}`))));
  }

  render(t, cx) {
    const title = this.scope === "default" ? "Review setup · default for every repo" : `Review setup · ${this.scope}`;
    if (!this.data || !this.form) {
      return shell(t, title, div().p(8).text_color(this.error ? t.blocked : t.muted).child(this.error ?? "Loading skills…"),
        action(t, "close", "Close", () => closeOverlay(this.overlay)), null, this.handle, this.overlay);
    }
    const info = this.skillInfo();
    const query = this.search.value();
    const skills = filterSkills(this.data.skills, query, { all: this.showAll, keep: this.form.skill });
    const hidden = hiddenSkills(this.data.skills, this.form.skill);
    const inherited = this.scope === "default" ? BUILTIN_SETTING : this.data.config.default ?? BUILTIN_SETTING;

    const list = v_flex().id("skill-list").h(190).flex_none().overflow_y_scrollbar().rounded(6).border_1().border_color(t.border)
      .children(skills.length ? skills.map((s) => {
        const on = s.command === this.form.skill;
        return v_flex().id(`skill-${s.command}`).px(10).py(5).gap(1).cursor_pointer().bg(on ? t.selected : t.popover)
          .hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => this.pick(s.command, cx))
          .child(h_flex().gap(8).items_center()
            .child(div().text_size(12.5).text_color(t.foreground).child(s.command))
            .child(div().text_size(10.5).text_color(t.muted).child(s.source))
            .child(div().flex_1())
            .child(div().text_size(10.5).text_color(s.tested ? t.done : (t.ansi3 ?? t.blocked)).child(s.tested ? "tested" : "untested")))
          .child(div().truncate().text_size(11).text_color(t.muted).child(s.description || "no description"));
      }) : [div().p(10).text_size(12).text_color(t.muted).child("No review skill matches")]);

    const model = h_flex().gap(10).items_center().child(div().w(110).flex_none().text_size(11.5).text_color(t.muted).child("Model"))
      .child(h_flex().gap(5).children(this.data.models.map((m) => chip(t, `m-${m}`, m, this.form.model === m, (cx) => { this.form = setModel(this.form, m); cx.notify(); }))));

    const fields = this.fields();
    const { flags, values } = splitFields(fields);
    const flagRow = h_flex().gap(10).items_center().child(div().w(110).flex_none().text_size(11.5).text_color(t.muted).child("Flags"))
      .child(h_flex().flex_1().min_w(0).gap(5).flex_wrap().children(flags.map((f) => {
        const on = Boolean(this.form.params[f.id]);
        return chip(t, `p-${f.id}`, f.label, on, (cx) => { this.form = setParam(this.form, f.id, !on); cx.notify(); });
      })));
    const params = fields.length
      ? v_flex().gap(7).children(values.map((f) => this.field(t, f, cx))).when(flags.length > 0, (el) => el.child(flagRow))
      : div().text_size(11.5).text_color(t.muted).child(info?.hint ? "This skill's argument hint has no optional parameters." : "This skill declares no parameters (no argument-hint).");

    const trigger = h_flex().id("skill-trigger").h(48).flex_none().px(10).gap(10).items_center().rounded(6).border_1()
      .border_color(this.open ? t.accent : t.border).bg(t.background).cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); this.setOpen(!this.open, cx); })
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(12.5).text_color(t.foreground).child(info?.command ?? "Choose a review skill"))
          .child(div().text_size(10.5).text_color(t.muted).child(info?.source ?? "")))
        .child(div().truncate().text_size(11).text_color(t.muted).child(info?.description || "no description")))
      .child(div().text_size(10.5).text_color(info?.tested ? t.done : (t.ansi3 ?? t.blocked)).child(info ? (info.tested ? "tested" : "untested") : ""))
      .child(div().text_size(12).text_color(t.muted).child(this.open ? "▴" : "▾"));

    // Scrolls, so a skill with many params plus the open list never pushes Save out of the dialog.
    const body = v_flex().id("setup-body").flex_1().min_h(0).overflow_y_scrollbar().gap(10)
      .child(trigger)
      .when(this.open, (el) => el
        .child(h_flex().h(30).px(10).items_center().rounded(6).border_1().border_color(t.accent).bg(t.background)
          .child(Input.new(this.search).flex_1().h_full().text_size(12.5).text_color(t.foreground)))
        .when((hidden > 0 || this.showAll) && !query.trim(), (el2) => el2.child(h_flex().gap(8).items_center()
          .child(div().flex_1().text_size(11).text_color(t.muted).child(this.showAll ? "Showing every review skill" : `Showing skills that take a PR · ${hidden} hidden`))
          .child(chip(t, "show-all", this.showAll ? "only PR skills" : "show all", false, (cx) => { this.showAll = !this.showAll; cx.notify(); }))))
        .child(list))
      .child(model)
      .child(this.sourceSection(t, info))
      .child(params)
      .child(h_flex().gap(10).items_center().child(div().w(110).flex_none().text_size(11.5).text_color(t.muted).child("Extra"))
        .child(h_flex().flex_1().h(28).px(8).items_center().rounded(6).border_1().border_color(t.border).bg(t.background)
          .child(Input.new(this.extra).flex_1().h_full().text_size(12).text_color(t.foreground))))
      .child(this.promptRow(t, "prefix", "Prefix prompt"))
      .child(this.promptRow(t, "suffix", "Suffix prompt"))
      .child(div().text_size(11).text_color(t.muted).child(`Runs: ${commandPreview(this.form, { params: fields })}  ·  inherits ${describeSetting(inherited)}`))
      .when(PROMPT_KEYS.some((k) => this.form[k]), (el) => el.child(div().text_size(11).text_color(t.muted)
        .child("Prefix and suffix reach the run as instructions beside the skill, not as its arguments; the run's own rules still win.")))
      .when(info && !info.tested, (el) => el.child(div().text_size(11.5).text_color(t.ansi3 ?? t.blocked)
        .child("Untested under the unattended guard. It can fail with guard denials or \"no review file saved\"; the Why button on a failed PR shows what blocked it.")))
      .when(this.error, (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.error)));

    const footer = h_flex().gap(8)
      .when(this.hasOwn, (el) => el.child(action(t, "clear", this.scope === "default" ? "Use built-in" : "Use default", (cx) => this.send(cli.clearReview(this.scope), cx), { disabled: this.busy })))
      .child(action(t, "cancel", "Cancel", () => closeOverlay(this.overlay)))
      .child(action(t, "save", this.busy ? "Saving…" : "Save", (cx) => this.send(cli.saveReview(this.scope, toPayload(this.form)), cx),
        { primary: true, disabled: this.busy || this.pinning || this.sourceDirty() || PROMPT_KEYS.some((k) => this.form[k].length > PROMPT_MAX) }));
    return shell(t, title, body, footer, null, this.handle, this.overlay, (cx) => {
      if (!this.open) return false;
      this.setOpen(false, cx);
      return true;
    });
  }
}

export class WhyPane {
  init(cx) {
    this.overlay = props()?.overlay ?? null;
    this.engine = makeEngine(engineBin());
    this.prId = String(props()?.prId ?? "");
    this.diag = null;
    this.error = null;
    this.note = null;
    this.handle = cx.focus_handle();
    if (!PR_ID_RE.test(this.prId)) { this.error = "not a PR id"; return; }
    cx.spawn(async (cx) => {
      const r = await this.engine.json(cli.why(this.prId));
      if (r.data) this.diag = r.data;
      else this.error = r.error;
      cx.notify();
    });
  }

  openLog(cx) {
    cx.spawn(async (cx) => {
      let path = null;
      try {
        const r = await exec("realpath", [String(this.diag.log_path)]);
        if (r.code === 0) path = r.stdout.trim();
      } catch {}
      if (logPathOk(path, home())) await exec("open", ["-t", path]).catch(() => null);
      else { this.note = "log file missing or outside the logs folder"; cx.notify(); }
    });
  }

  retry(cx) {
    cx.spawn(async (cx) => {
      const r = await this.engine.command(cli.retry(this.prId));
      if (r.ok) { closeOverlay(this.overlay); changed(); return; }
      this.note = r.error;
      cx.notify();
    });
  }

  render(t, cx) {
    const title = `Why · ${this.prId}`;
    if (!this.diag) {
      return shell(t, title, div().p(8).text_color(this.error ? t.blocked : t.muted).child(this.error ?? "Reading the run…"),
        action(t, "close", "Close", () => closeOverlay(this.overlay)), null, this.handle, this.overlay);
    }
    const d = this.diag;
    const sections = whySections(d);
    const body = v_flex().id("why-body").flex_1().min_h(0).overflow_y_scrollbar().gap(10)
      .children(sections.map((s, i) => v_flex().id(`why-${i}`).gap(2)
        .child(div().text_size(12.5).font_semibold().text_color(t[s.tone] ?? t.foreground).child(s.title))
        .children(s.lines.map((line) => div().text_size(12).text_color(t.muted).child(line)))))
      .when(this.note, (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.note)));
    const footer = h_flex().gap(8)
      .when(Boolean(d.log_path) && !d.log_missing, (el) => el.child(action(t, "log", "Open log", (cx) => this.openLog(cx))))
      .when(d.status === "FAILED", (el) => el.child(action(t, "retry", "Retry", (cx) => this.retry(cx))))
      .child(action(t, "close", "Close", () => closeOverlay(this.overlay), { primary: true }));
    return shell(t, title, body, footer, null, this.handle, this.overlay);
  }
}

