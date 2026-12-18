import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, home, panes, props, run, setShared, shared, spaces, terminals, theme, writeTextFile } from "herdr";
import { collectSource, completedTarget, consolidationPrompt, inspectSource, newTab, sameSource, sourceTabs, supportsGuardedDone } from "./consolidation.js";

const jobKey = (space) => `fielddesk-consolidation.${space}`;

function button(t, id, label, perform) {
  return div().id(id).role("button").tab_index(0).accessibility_label(label).px(10).py(6).rounded(5)
    .bg(t.surface).hover((s) => s.bg(t.hover)).focus((s) => s.border_1().border_color(t.accent))
    .cursor_pointer().on_click((_e, cx) => perform(cx))
    .on_key_down((e, cx) => {
      if (e.key !== "enter" && e.key !== "space") return;
      cx.stop_propagation();
      perform(cx);
    }).child(label);
}

export class Consolidation extends View {
  start(cx) {
    this.space = props()?.space;
    this.busy = false;
    this.error = "";
    this.guardedDone = null;
    if (this.project()?.machine) return;
    cx.spawn(async (cx) => {
      this.guardedDone = await supportsGuardedDone(exec);
      cx.notify();
    });
  }

  project() {
    return spaces().find((space) => space.id === this.space);
  }

  sources() {
    const pinned = shared("fielddesk.pinned-tabs");
    return sourceTabs(this.project(), panes(), terminals(), Array.isArray(pinned) ? pinned : [], this.guardedDone === true);
  }

  activate(cx, action) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await action(cx);
      } catch (error) {
        this.error = String(error.message ?? error);
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  async consolidate(cx) {
    const sources = this.sources();
    const key = jobKey(this.space);
    const existing = shared(key);
    if (existing?.phase === "opened" || (existing?.phase === "collecting" && existing.deadline > Date.now())) return;
    if (sources.length < 2 || sources.some((source) => !source.canSend)) {
      throw new Error("Wait until every source is ready and free of running helpers.");
    }
    const deadline = Date.now() + 230_000;
    const ownsJob = () => shared(key)?.deadline === deadline;
    setShared(key, { phase: "collecting", deadline });
    try {
      const before = await Promise.all(sources.map((source) => inspectSource(exec, this.space, source)));
      if (!this.guardedDone && before.some((source) => source.status === "done")) {
        throw new Error("Acknowledge the finished sessions in their tabs, then try again.");
      }
      const root = `${home()}/.local/state/herdr-consolidation`;
      if ((await exec("mkdir", ["-p", "-m", "700", root])).code !== 0) throw new Error("Could not create the handoff folder.");
      const temp = await exec("mktemp", ["-d", `${root}/run.XXXXXXXX`]);
      const folder = temp.stdout.trim();
      if (temp.code !== 0 || !folder.startsWith(`${root}/run.`)) throw new Error("Could not create a private handoff folder.");

      const results = await Promise.allSettled(sources.map((source, i) =>
        collectSource(exec, this.space, source, `${folder}/source-${i + 1}.md`, before[i])));
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      const captured = results.map((result) => result.value);
      const live = this.project();
      if (!live || live.machine) throw new Error("The original space is unavailable. The handoffs are saved.");
      const index = `${folder}/handoffs.json`;
      const digest = `${folder}/consolidation.md`;
      await writeTextFile(index, JSON.stringify(captured.map(({ name, app, session, file }) =>
        ({ tab: name, app, session, file })), null, 2) + "\n", null);
      const target = `Consolidated · ${live.name}`;
      const oldTabs = live.tabs.map((tab) => tab.id);
      if (!ownsJob()) throw new Error("The action expired. The handoffs are saved.");
      run("tab.new", { space: live.id, folder: live.folder || home(), name: target, argv: ["codex"],
        task: consolidationPrompt(index, digest) });
      const job = { phase: "opened", sources: captured, target, oldTabs, digest, finishBy: Date.now() + 240_000 };
      setShared(key, job);
      cx.notify();
      try {
        while (Date.now() < job.finishBy && shared(key)?.digest === digest) {
          const target = await this.completedTarget(job);
          if (Date.now() >= job.finishBy) break;
          if (target) {
            await this.closeSources(job, cx, job.finishBy);
            return;
          }
          await new Promise((resolve) => cx.timer.after(1000, () => resolve()));
        }
        throw new Error("The new session has not finished its summary. The original tabs are still open.");
      } finally {
        if (shared(key)?.digest === digest) setShared(key, { ...job, finishBy: 0 });
      }
    } catch (error) {
      if (ownsJob()) setShared(key, null);
      throw error;
    }
  }

  async completedTarget(job) {
    const project = this.project();
    const target = newTab(project, job.oldTabs, job.target);
    const row = sourceTabs(project, panes(), terminals()).find((source) => source.tab === target?.id);
    return await completedTarget(exec, this.space, row, job.digest) ? row : null;
  }

  async closeSources(job, cx, finishBy = Infinity) {
    const key = jobKey(this.space);
    const target = await this.completedTarget(job);
    if (!target) {
      throw new Error("Wait for the consolidated session to save its summary and become idle.");
    }
    const original = job.sources.filter((source) => this.project()?.tabs.some((tab) => tab.id === source.tab));
    const stillReady = (source) => this.sources()
      .some((row) => row.tab === source.tab && row.address === source.address && row.ready);
    const verified = await Promise.all(original.map((source) => inspectSource(exec, this.space, source)));
    if (original.some((source, i) => !sameSource(source, verified[i]) || !stillReady(source))) {
      throw new Error("A source session has changed. Start another consolidation to include its latest work.");
    }
    for (const source of original) {
      const current = await inspectSource(exec, this.space, source);
      const targetReady = sourceTabs(this.project(), panes(), terminals())
        .some((row) => row.tab === target.tab && row.address === target.address && row.ready);
      if (!sameSource(source, current) || !stillReady(source) || shared(key)?.digest !== job.digest
          || !targetReady) {
        throw new Error("A source tab or the consolidated tab changed. Remaining tabs are open.");
      }
      if (Date.now() >= finishBy) throw new Error("Automatic closure timed out. You can close the remaining originals here.");
      run("tab.close", { id: source.tab });
    }
    const remaining = () => this.project()?.tabs.some((tab) => original.some((source) => source.tab === tab.id));
    for (let i = 0; i < 30 && remaining(); i++) {
      await new Promise((resolve) => cx.timer.after(100, () => resolve()));
    }
    if (remaining()) {
      throw new Error("Some original tabs are still open. Reopen this action to check and retry.");
    }
    if (shared(key)?.digest === job.digest) setShared(key, null);
    closeOverlay(props().overlay);
  }

  render() {
    const t = theme();
    const project = this.project();
    const sources = this.sources();
    const job = shared(jobKey(this.space));
    const opened = job?.phase === "opened";
    const finishing = opened && job.finishBy > Date.now();
    const collecting = this.busy || finishing || (job?.phase === "collecting" && job.deadline > Date.now());
    const waiting = sources.filter((source) => !source.canSend);
    const acknowledge = waiting.filter((source) => source.ready && source.status === "done");
    const busy = waiting.filter((source) => !source.ready);
    const skipped = (project?.tabs.length ?? 0) - sources.length;
    const detail = project?.machine ? "Consolidation is available on this computer."
      : finishing ? `${job.sources.length} handoffs saved. Waiting for the summary before closing the original tabs.`
      : opened ? `${job.sources.length} source handoffs saved. Review the consolidated session before closing its originals.`
      : sources.length < 2 ? "Open at least two single-pane Codex or Claude tabs in this space."
      : `${waiting.length ? `${sources.length - waiting.length} of ` : ""}${sources.length} source tabs ready${skipped ? ` · ${skipped} other ${skipped === 1 ? "tab stays" : "tabs stay"} open` : ""}.`;
    return v_flex().id("fielddesk-consolidation").w_full().p(16).gap(10).bg(t.popover).text_color(t.foreground).text_size(13)
      .child(div().text_size(15).font_semibold().child("Consolidate space"))
      .child(div().text_color(t.muted).child(project?.name ?? "Space unavailable"))
      .child(div().child(detail))
      .when(!opened && sources.length >= 2 && waiting.length === 0 && !collecting,
        (el) => el.child(div().text_color(t.muted).child("Save one handoff per tab, open a new Codex session, then close the original tabs.")))
      .when(!opened && sources.length >= 2 && !collecting && acknowledge.length > 0,
        (el) => el.child(div().text_color(t.muted).child(this.guardedDone === null ? "Checking Herdr Core…"
          : `Acknowledge these finished tabs: ${acknowledge.map((source) => source.name).join(", ")}.`)))
      .when(!opened && !collecting && this.guardedDone === false && acknowledge.some((source) => source.app === "codex"),
        (el) => el.child(div().text_color(t.muted).child("In Codex, press ← at an empty prompt, then reopen this dialog.")))
      .when(!opened && sources.length >= 2 && !collecting && busy.length > 0,
        (el) => el.child(div().text_color(t.muted).child(`Waiting for: ${busy.map((source) => source.name).join(", ")}.`)))
      .when(collecting, (el) => el.child(div().text_color(t.muted).child("Working… Keep this window open.")))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().justify_end().gap(8)
        .when(!collecting, (el) => el.child(button(t, "consolidate-dismiss", "Close", () => closeOverlay(props().overlay))))
        .when(opened && !collecting, (el) => el
          .child(button(t, "consolidate-reset", "Reset action", (cx) => {
            setShared(jobKey(this.space), null);
            this.error = "";
            cx.notify();
          }))
          .child(button(t, "consolidate-close-sources", "Close original tabs", (cx) => this.activate(cx, (cx) => this.closeSources(job, cx)))))
        .when(!opened && !collecting && sources.length >= 2 && waiting.length === 0, (el) => el.child(
          button(t, "consolidate-start", "Start consolidation", (cx) => this.activate(cx, (cx) => this.consolidate(cx))))));
  }
}
