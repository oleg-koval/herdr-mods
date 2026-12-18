// Quest map, Atlas view. Draws goals as lanes of numbered steps from a start flag to a goal circle
// with a progress ring; a click on a step opens its card, and so do the arrow keys and Enter. All decisions live in the pure modules;
// this file reads and writes the quest files and turns their answers into kit elements.
import { PathBuilder, View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, closeOverlay, exec, home, props, readTextFile, settings, shared, window as hostWindow, writeTextFile } from "herdr";
import { ATLAS as A, hexToRgba } from "./theme.js";
import { merge } from "./merge.js";
import { readJsonFile, readJsonStrict } from "./store.js";
import { bigGoals, CAP_SIDE_H, CAP_SIDE_W, layoutGoals, shutCentre } from "./layout.js";
import { canonicalKey, focusables, keyAction, moveFocus } from "./keys.js";
import { blockers, nextUp, tiers } from "./order.js";
import { doneSet } from "./done.js";
import { DEFAULT_RULES, level, lifetimeXp, logFile, parseLog, weekXp } from "./xp.js";
import { isoWeekKey } from "./week.js";
import { cardModel, emptyDayList, isEmptyDay, linkText, shownInView } from "./card.js";
import { idMaker } from "./actions.js";
import { apply, banners, payIfCovered, performAction, rollupYears } from "./writes.js";
import { xpBlock } from "./rollup.js";
import { singleFlight } from "./flight.js";
import { dayXp, drawnEdges, islandOutline, markerState, metaLine, ringSegments, shortName, todayKey, viewTitle } from "./draw.js";
import { checkOutcomeText, clockText, fixtureStatusKey, freshenFixture, linkCounts, refsOf, sourceRows, statusButtonLabel } from "./sources.js";
import { wiredCheck } from "./wire.js";
import { SOURCES_W, fitButton, refreshButton, sourcesPanel, statusButton } from "./sourcesView.js";
import { drawScale, fit, panToFocus, toScreen, wheelFactor, zoomAt } from "./viewport.js";

const DISPLAY = "Georgia"; // IM Fell English SC is not installed; a missing font falls back silently
const HEADER_H = 92;
const STRIP_H = 56;
const NODE_R = 16;
const CAPTION_H = 60;
const GOAL_R = 40;
const BANNER_W = 210;
const BANNER_HANG = 60;
const RING_R = 50;
const RING_W = 7;
const FLAG_H = 34;
const FALLBACK_SIZE = { width: 1200, height: 800 };
const REFRESH_MS = 60_000;
const PREVIEW_MS = 2000; // sample data only: how often fixtures/preview.json is looked at
const EDGE_PAD = 90; // layout.js puts the goal circle 170px from its box edge; a fan of steps needs more
const PANEL_W = 380;
const HIT = 44; // minimum touch target for every clickable thing
const TOAST_MS = 2400;
const DRAG_SLOP = 4; // a press that moves less than this is a click, not a pan
const CLICK_GUARD_MS = 250; // after a pan, a release over a marker is not a click
const KEY_ZOOM = 1.25; // one + or - press
// What keyboard focus keeps on screen, in world px around the marker: its ring and a caption either side.
const FOCUS_BOX = { left: 80, up: 70, right: 80, down: 70 };
const LOD_NAME = 14; // goal name size in overview detail
const LOD_NAME_W = 260;
const CHECK_DEADLINE_MS = 8 * 60_000; // under the checker's own 10 minute cap
const logEntry = (entry) => console.warn(JSON.stringify(entry));
const LABEL = { mark: "Mark done", force: "Do it anyway", undo: "Undo" };
const PREVIEW_FILE = () => `${appHome()}/mods/quest-map/fixtures/preview.json`;
const io = { read: (path) => readTextFile(path), write: (path, text, expected) => writeTextFile(path, text, expected) };
const newId = idMaker();
const isObjectish = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const openable = (href) => typeof href === "string" && /^https?:\/\//.test(href);

const MARK = {
  done: { fill: A.ink, border: A.ink, bw: 2, text: A.bg, alpha: 1 },
  pending: { fill: A.bg2, border: A.ink, bw: 2, text: A.ink, alpha: 0.85 },
  today: { fill: A.bg, border: A.accent, bw: 3, text: A.ink, alpha: 1 },
  next: { fill: A.accent, border: A.ink, bw: 2, text: A.bg, alpha: 1 },
  ready: { fill: A.bg, border: A.ink, bw: 2, text: A.ink, alpha: 1 },
  locked: { fill: hexToRgba(A.bg, 0.6), border: hexToRgba(A.muted, 0.7), bw: 2, text: A.muted, alpha: 0.8 },
};

const ROAD = {
  done: (b, z) => b.stroke(Math.max(1, 3 * z)),
  next: (b, z) => b.stroke(Math.max(1, 2.5 * z)).dash_array([Math.max(2, 7 * z), Math.max(2, 7 * z)]),
  locked: (b, z) => b.stroke(Math.max(1, 2 * z)).dash_array([Math.max(1, 2 * z), Math.max(2, 7 * z)]),
};
const ROAD_COLOR = { done: A.ink, next: A.accent, locked: hexToRgba(A.muted, 0.65) };

const layer = (path, color) => window.paint_path(path, color).absolute().left(0).top(0).size_full();
const road = (style, build, z) => layer(build(ROAD[style](PathBuilder, z)).build(), ROAD_COLOR[style]);

function curve(a, b, z) {
  const reach = Math.max(40 * z, Math.abs(b.x - a.x) / 2);
  return (p) => p.move_to(a.x, a.y).cubic_bezier_to(b.x, b.y, a.x + reach, a.y, b.x - reach, b.y);
}
const straight = (a, b) => (p) => p.move_to(a.x, a.y).line_to(b.x, b.y);

function arcPath(cx, cy, r, from, to, w) {
  const point = (deg) => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)];
  const [x0, y0] = point(from);
  const [x1, y1] = point(to);
  return PathBuilder.stroke(w).move_to(x0, y0).arc_to(r, r, 0, to - from > 180, true, x1, y1).build();
}

function ringLayers(c, fraction, k) {
  const r = RING_R * k;
  const w = Math.max(2, RING_W * k);
  const track = layer(
    PathBuilder.stroke(w).move_to(c.x, c.y - r).arc_to(r, r, 0, false, true, c.x, c.y + r)
      .arc_to(r, r, 0, false, true, c.x, c.y - r).build(),
    hexToRgba(A.ink, 0.18),
  );
  const seg = ringSegments(fraction);
  if (seg.kind === "none") return [track];
  const arcs = seg.kind === "full" ? seg.arcs : [seg];
  return [track, ...arcs.map((a) => layer(arcPath(c.x, c.y, r, a.startAngle, a.endAngle, w), A.accent))];
}

const diamond = (c, r) => [[c.x, c.y - r], [c.x + r, c.y], [c.x, c.y + r], [c.x - r, c.y]];

const text = (t, size, color = A.ink) => div().text_size(size).text_color(color).child(t);

export default class QuestMap extends View {
  init(_props, cx) {
    this.size = null;
    this.data = null;
    this.loading = false;
    this.failing = false;
    this.busy = false;
    this.previewed = false;
    this.previewChecked = false;
    this.previewText = null;
    this.devRoot = null; // developer only: a scratch folder used instead of the real quest folder
    this.devScript = [];
    this.devRan = false;
    this.noToday = false;
    this.sel = null;
    this.openGoals = new Set(); // big any-order goals the person expanded; the rest show their circle and a count
    this.bigIds = new Set();
    this.panelH = null; // measured height of the card, so buttons are never cut off
    this.toast = null;
    this.toastN = 0;
    this.memState = null; // sample data only: marks that are not on disk
    this.checkingStatus = false;
    this.showSources = false;
    this.previewStatus = null; // sample data only: "ok" | "fail" | "off" from the preview steering
    this.handle = cx.focus_handle();
    this.overlayId = typeof props()?.overlay === "string" ? props().overlay : null;
    this.focusId = null; // the marker the keyboard is on (shows a ring); null until a key or click picks one
    this.keyErrors = new Set(); // distinct key-handler failure messages already logged
    this.nodes = []; // what the last render drew that a key can reach: { id, x, y } in map (world) px
    this.vp = null; // pan and zoom { x, y, z }; null until the first map render
    this.fitted = true; // the view follows Fit (window and card changes refit it) until the person pans or zooms
    this.follow = false; // the next map render pans the focused marker into view
    this.mapSize = null; // visible size of the map area at the last render, for zoom about its centre
    this.drag = null; // a pan in progress: { x, y, vp, moved }
    this.dragMoved = false;
    this.clickGuard = 0;
    this.previewFixture = "quest-fixture.json"; // sample data only: which fixture file is read
    this.fixture = props()?.fixture === true || shared("quest-map.useFixture") === true;
    this.view = (props()?.view ?? shared("quest-map.defaultView")) === "day" ? "day" : "week";
    this.refresh = singleFlight(() => this.refreshOnce());
    if (checking()) return;
    this.handle.focus();
    cx.timer.after(600, () => this.handle.focus());
    this.reload(cx, true); // the first load of a window also checks the sources, within the 10 minute throttle
    cx.timer.every(REFRESH_MS, (tcx) => this.reload(tcx));
    if (this.fixture) cx.timer.every(PREVIEW_MS, (tcx) => this.reload(tcx));
  }

  dir() {
    return this.devRoot ?? `${home()}/Documents/start-of-day/quests`;
  }

  reload(cx, openCheck = false) {
    if (this.loading || this.busy) return;
    this.loading = true;
    cx.spawn(async (scx) => {
      try {
        await this.refresh();
        await this.preview(scx);
        await this.devRun(scx);
      } finally {
        this.loading = false;
      }
      scx.notify();
      if (openCheck) await this.statusCheck(scx, { force: false, manual: false });
    });
  }

  // One status check (checker.js writes status.json, nobody else does). Only real data is checked:
  // the sample and the scratch-root modes never run a command or write a quest file. `force` is the
  // Retry button; `manual` is any button press, which gets a message. A running check is never doubled.
  async statusCheck(scx, { force, manual }) {
    if (this.checkingStatus || !this.data) return;
    if (this.fixture || this.devRoot !== null) {
      if (manual) this.say("Sample data: no real check is run", scx);
      return;
    }
    const { merged, me } = this.data;
    const now = new Date();
    this.checkingStatus = true;
    scx.notify();
    try {
      const result = await wiredCheck({
        exec, readFile: readTextFile, writeFile: writeTextFile, dir: this.dir(), home: home(), me, refs: refsOf(merged.missions),
        now, lastCheckedAt: merged.checkedAt, force, hidden: hostWindow()?.visible === false, logger: logEntry,
        sleep: (ms) => scx.sleep(ms), deadlineMs: CHECK_DEADLINE_MS,
      });
      if (result.ok === true) await this.refresh();
      const text = checkOutcomeText(result, { manual, lastCheckedAt: merged.checkedAt, now: now.getTime() });
      if (text !== null) this.say(text, scx);
    } catch (e) {
      logEntry({ event: "quest_map_status_wiring_failed", message: e instanceof Error ? e.message : String(e) });
    } finally {
      this.checkingStatus = false;
      scx.notify();
    }
  }

  // Developer only, never shipped: while fixtures/preview.json exists in the installed mod folder the
  // overlay either shows the sample data (a plain file), or, when the file holds { "root": "/abs/path" },
  // reads and writes the quest files under that scratch folder. Looked at once per open.
  async detectPreview() {
    if (this.fixture || this.previewChecked) return;
    this.previewChecked = true;
    const text = await readTextFile(PREVIEW_FILE()).catch(() => null);
    if (text === null) return;
    const parsed = await readJsonStrict(PREVIEW_FILE(), async () => text);
    const p = parsed.value ?? {};
    if (typeof p.root === "string" && p.root.startsWith("/")) {
      this.devRoot = p.root.replace(/\/+$/, "");
      this.devScript = Array.isArray(p.script) ? p.script : [];
      if (p.view === "day" || p.view === "week") this.view = p.view;
      if (typeof p.open === "string") this.sel = p.open;
      return;
    }
    this.fixture = true;
  }

  // With a scratch root: run the script once through the real action path, then write dev-result.json
  // (each step's status and toast, and any error) into that root, so a check can read what happened.
  async devRun(scx) {
    if (this.devRoot === null || this.devRan) return;
    this.devRan = true;
    const steps = [];
    let error = null;
    try {
      for (const s of this.devScript) {
        const ok = typeof s?.id === "string" && Object.hasOwn(LABEL, s?.action);
        const r = ok ? await this.act(s.action, s.id, scx) : null;
        steps.push({ action: s?.action ?? null, id: s?.id ?? null, status: r?.status ?? "not run", toast: r?.toast ?? null });
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const path = `${this.devRoot}/dev-result.json`;
    const text = `${JSON.stringify({ steps, error }, null, 2)}\n`;
    try {
      await writeTextFile(path, text, await readTextFile(path));
    } catch (e) {
      console.warn(JSON.stringify({ event: "quest_map_dev_result_failed", message: e instanceof Error ? e.message : String(e) }));
    }
  }

  // Sample data only, so a visual check can drive the map without a pointer. The steering is
  // { view, emptyDay, open: "<mission id>", do: "mark" | "force" | "undo" } from props.preview,
  // and, while the sample map is open, from fixtures/preview.json in the mod folder, which is
  // watched for changes. Real data never reads either.
  async preview(scx) {
    if (!this.fixture) return;
    const file = await readTextFile(PREVIEW_FILE()).catch(() => null);
    if (file === this.previewText && this.previewed) return;
    this.previewText = file;
    this.previewed = true;
    const parsed = file === null ? props()?.preview : await readJsonFile(PREVIEW_FILE(), (path) => readTextFile(path));
    const p = typeof parsed === "object" && parsed !== null ? parsed : {};
    this.noToday = p.emptyDay === true;
    this.previewStatus = typeof p.status === "string" ? p.status : null;
    this.showSources = p.sources === true;
    if (p.view === "day" || p.view === "week") this.view = p.view;
    this.memState = null;
    this.sel = typeof p.open === "string" ? p.open : null;
    this.focusId = typeof p.focus === "string" ? p.focus : null;
    this.follow = this.focusId !== null;
    this.previewFixture = p.fixture === "many" ? "quest-fixture-many.json" : "quest-fixture.json";
    // zoom: an absolute scale from the top-left corner; without it the map starts at Fit.
    this.fitted = typeof p.zoom !== "number";
    this.vp = this.fitted ? null : zoomAt({ x: 0, y: 0, z: 1 }, p.zoom, 0, 0);
    await this.refresh();
    if (this.sel !== null && Object.hasOwn(LABEL, p.do)) await this.act(p.do, this.sel, scx);
  }

  // Close finished years, load, pay what the check now confirms, and load again if that wrote
  // anything. A failed refresh keeps the map on screen; it logs once per streak of failures.
  // `now` is taken once: the rollup, the totals, the log file and the payment all use its year.
  async refreshOnce() {
    try {
      await this.detectPreview();
      const now = new Date();
      if (!this.fixture) await rollupYears({ dir: this.dir(), io, year: now.getFullYear() });
      let data = await this.read(now);
      if (!this.fixture && (await this.payChecked(data, now))) data = await this.read(now);
      this.data = data;
      // A card for a mission that is gone is not drawn; drop the selection with it.
      if (this.sel !== null && !data.merged.missions.some((m) => m.id === this.sel)) this.sel = null;
      this.failing = false;
    } catch (e) {
      if (!this.failing) {
        console.warn(JSON.stringify({ event: "quest_map_reload_failed", count: 1, message: e instanceof Error ? e.message : String(e) }));
      }
      this.failing = true;
      // Never stay on "Charting the map": with nothing loaded yet, an unreadable source is the empty map.
      this.data ??= this.summarise({}, [], null, Date.now());
    }
  }

  // A missing or corrupt file is null, never an error: the map then shows its empty state.
  async read(at = new Date()) {
    const read = (path) => readTextFile(path);
    const now = at.getTime();
    if (this.fixture) {
      const sample = await readJsonFile(`${appHome()}/mods/quest-map/fixtures/${this.previewFixture}`, read);
      const feed = this.noToday === true && Array.isArray(sample?.feed?.missions)
        ? { ...sample.feed, missions: sample.feed.missions.map((m) => ({ ...m, today: false })) }
        : sample?.feed;
      const key = fixtureStatusKey(this.previewStatus, shared("quest-map.fixtureStatus"));
      const status = freshenFixture(await readJsonFile(`${appHome()}/mods/quest-map/fixtures/status-${key}.json`, read), now) ?? sample?.status;
      return this.summarise({ feed, status, state: this.memState ?? sample?.state }, [], null, now);
    }
    const d = this.dir();
    const [feed, status, state, totals, logText] = await Promise.all([
      readJsonFile(`${d}/feed.json`, read),
      readJsonFile(`${d}/status.json`, read),
      readJsonStrict(`${d}/state.json`, read),
      readJsonStrict(`${d}/xp-totals.json`, read),
      read(`${d}/${logFile(at.getFullYear())}`).catch(() => null),
    ]);
    const out = this.summarise({ feed, status, state: state.value }, parseLog(logText), totals.value, now);
    // Totals that cannot be read, or that miss a finished year, mean the paid keys are unknown: nothing pays.
    const corrupt = totals.status === "corrupt";
    return { ...out, totalsCorrupt: corrupt, stateCorrupt: state.status === "corrupt", xpBlock: xpBlock(totals.value, corrupt, at.getFullYear()) };
  }

  summarise(input, log, totals, now) {
    const merged = merge({ ...input, now });
    const today = todayKey(now);
    const xp = lifetimeXp(totals?.years, log);
    return {
      merged,
      done: doneSet(merged.missions),
      today,
      state: input.state ?? null,
      me: isObjectish(input.feed?.me) ? input.feed.me : null,
      hints: isObjectish(input.status?.hints) ? input.status.hints : {},
      log,
      totals,
      totalsCorrupt: false,
      stateCorrupt: false,
      xpBlock: null,
      xp: { life: xp, week: weekXp(log, isoWeekKey(today)), day: dayXp(log, today) },
    };
  }


  // XP for what the checker now shows done, only while the totals cover every finished year.
  async payChecked(data, now) {
    return (await payIfCovered({ dir: this.dir(), io, now, newId, data })).wrote;
  }

  // One user action. The files are read fresh, the pure module decides, writes.js does the writes
  // (see there for the order) and this shows the toast. Sample data is changed in memory only.
  async act(kind, id, cx) {
    if (this.busy || !this.data) return null;
    this.busy = true;
    try {
      const now = new Date();
      const data = this.fixture ? this.data : await this.read(now);
      const m = data.merged.missions.find((x) => x.id === id);
      if (!m) return { status: "refused", toast: null };
      let result;
      if (this.fixture) {
        const ctx = { missions: data.merged.missions, doneIds: data.done, log: data.log, pastPaid: {}, ts: now.toISOString(), newId };
        const r = apply(kind, this.memState ?? data.state ?? {}, m, ctx);
        if (r.toast !== null) this.memState = r.state;
        result = { status: r.toast === null ? "refused" : "saved", toast: r.toast === null ? r.refusal : `${r.toast} · Sample data: not saved` };
      } else {
        result = await performAction({ kind, mission: m, data, dir: this.dir(), io, now, newId });
      }
      if (result.toast !== null) this.say(result.toast, cx);
      if (result.status === "saved") await this.refresh();
      return result;
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  say(text, cx) {
    const n = ++this.toastN;
    this.toast = text;
    cx.notify();
    cx.timer.after(TOAST_MS, (tcx) => {
      if (this.toastN !== n) return;
      this.toast = null;
      tcx.notify();
    });
  }

  toggleSources(cx) {
    this.showSources = !this.showSources;
    this.handle.focus();
    cx.notify();
  }

  sourcesView(model, size) {
    const checkedAt = model.merged.checkedAt;
    return sourcesPanel({
      rows: model.rows,
      checkedText: checkedAt === null ? "Not checked yet" : `Last check ${clockText(checkedAt, Date.now())}${model.merged.stale ? " (stale)" : ""}`,
      checking: this.checkingStatus,
      left: Math.min(24, Math.max(0, size.width - SOURCES_W)),
      top: HEADER_H + STRIP_H - 4,
      onRetry: (cx) => this.press(cx, true),
      onRefresh: (_e, cx) => this.press(cx, false),
      onClose: (_e, cx) => this.toggleSources(cx),
    });
  }

  press(cx, force) {
    cx.spawn((scx) => this.statusCheck(scx, { force, manual: true }));
  }

  pick(id, cx) {
    if (this.dragMoved || Date.now() - this.clickGuard < CLICK_GUARD_MS) return; // the end of a pan, not a click
    this.sel = this.sel === id ? null : id;
    this.focusId = id;
    this.follow = this.sel !== null;
    this.handle.focus();
    cx.notify();
  }


  cardShown() {
    return this.sel !== null && this.data !== null && this.cardOf(this.model(), this.sel) !== null;
  }

  // Arrows move the ring, Enter opens the ringed marker's card, Esc closes the card (the ring stays
  // on its marker) and then the map. Keys with ctrl, cmd or alt held belong to the app, not to us.
  // A key this does not use is left alone so the host still sees it; nothing here writes a file.
  onKey(e, cx) {
    try {
      const mods = e?.modifiers;
      if (!this.data || mods?.control === true || mods?.alt === true || mods?.platform === true) return;
      const key = canonicalKey(e?.key);
      if (key !== null && this.keyStep(key, cx, e?.is_held === true)) {
        cx.stop_propagation();
        cx.notify();
      }
    } catch (err) {
      // Logged once per distinct message, so a stuck key cannot flood the log; redraw so a
      // half-applied change is shown rather than left stale.
      const message = err instanceof Error ? err.message : String(err);
      if (!this.keyErrors.has(message)) {
        this.keyErrors.add(message);
        console.warn(JSON.stringify({ event: "quest_map_key_failed", message }));
      }
      try {
        cx.notify();
      } catch {
      }
    }
  }

  // True when the key was used. `held` is an auto-repeat: arrows may repeat, closing may not, so a
  // long Esc press closes the card and not the map as well (the repeat is swallowed, not passed on).
  keyStep(key, cx, held) {
    const reachable = this.nodes.some((n) => n.id === this.focusId);
    if (key === "Enter") {
      if (!reachable) return false;
      this.sel = this.focusId;
      this.follow = true;
      return true;
    }
    if (key.startsWith("Arrow")) {
      if (this.nodes.length === 0) return false;
      this.focusId = reachable ? (moveFocus(this.nodes, this.focusId, key) ?? this.focusId) : this.nodes[0].id;
      this.follow = true;
      return true;
    }
    const action = keyAction(key, { cardOpen: this.cardShown() || this.showSources, closeKey: shared("quest-map.closeKey") });
    if (held && (action === "close-card" || action === "close-map")) return true;
    if (action === "close-card" && this.showSources) {
      this.showSources = false; // Esc closes the sources panel before the card
      this.handle.focus();
      return true;
    }
    if (action === "close-card") {
      this.focusId = this.sel;
      this.sel = null;
      this.handle.focus();
      return true;
    }
    if (action === "close-map") {
      if (this.overlayId === null) return false; // shown as a tab: there is no overlay to close
      closeOverlay(this.overlayId);
      return true;
    }
    if (action === "week" || action === "today") {
      this.setView(action === "week" ? "week" : "day", cx);
      return true;
    }
    if (action === "open-next") {
      const next = this.model().nextId;
      if (next === null || next === undefined) return false;
      this.focusId = next;
      this.sel = next;
      this.follow = true;
      return true;
    }
    if (action === "zoom-in" || action === "zoom-out") return this.zoomBy(action === "zoom-in" ? KEY_ZOOM : 1 / KEY_ZOOM);
    if (action === "fit") return this.fitMap();
    return false;
  }

  zoomBy(factor) {
    if (this.vp === null || this.mapSize === null) return false;
    this.vp = zoomAt(this.vp, factor, this.mapSize.w / 2, this.mapSize.h / 2);
    this.fitted = false;
    return true;
  }

  fitMap() {
    if (this.vp === null) return false;
    this.fitted = true;
    return true;
  }

  open(href) {
    if (openable(href)) exec("open", [href]).catch(() => null);
  }

  setView(view, cx) {
    this.view = view;
    this.fitted = true;
    this.handle.focus();
    if (this.sel !== null && this.data) {
      const { merged, done } = this.data;
      if (!shownInView(view, merged.missions, merged.goals, done, this.sel)) this.sel = null;
    }
    cx.notify();
  }

  render(_cx) {
    // on_size_change reports window px; elements are sized in px that follow the app zoom.
    const zoom = Number(settings()?.zoom) > 0 ? Number(settings().zoom) : 1;
    const size = this.size ? { width: this.size.width / zoom, height: this.size.height / zoom } : FALLBACK_SIZE;
    const root = div().id("quest-map").relative().size_full().bg(A.bg).text_color(A.ink)
      .track_focus(this.handle)
      .on_key_down((e, kcx) => this.onKey(e, kcx))
      .on_size_change((s, scx) => {
        this.size = s;
        scx.notify();
      });
    this.nodes = [];
    if (!this.data) {
      return root.child(this.centred("Charting the map…"));
    }
    const model = this.model();
    const mapH = Math.max(120, size.height - HEADER_H - STRIP_H);
    const card = this.sel === null ? null : this.cardOf(model, this.sel);
    // An open card takes the right-hand side; the map narrows instead of hiding behind it.
    const mapW = card ? Math.max(320, size.width - PANEL_W) : size.width;
    const body = model.empty
      ? this.centredEmpty(model, size, mapH)
      : model.emptyDay
        ? this.emptyDay(model, mapW, mapH)
        : this.map(model, mapW, mapH);
    return root.child(this.header(model, size.width)).child(this.strip(model, size.width)).child(body)
      .when(card !== null, (el) => el.child(this.panel(card, this.sel, size.width, mapH)))
      .when(this.showSources, (el) => el.child(this.sourcesView(model, size)))
      .when(this.toast !== null, (el) => el.child(this.toastBar(size)));
  }

  model() {
    const { merged, done, today, xp, hints } = this.data;
    const day = this.view === "day";
    const visible = merged.missions.filter((m) => !day || m.today === true || done.has(m.id));
    const byGoal = {};
    for (const m of visible) (byGoal[m.goal] ??= []).push(m);
    const goals = merged.goals.filter((g) => (byGoal[g.id] ?? []).length > 0);
    // On a day with nothing planned the strip and the list name the same next step.
    const nextId = nextUp(merged.missions, done, day && isEmptyDay(merged.missions) ? "week" : this.view);
    const steps = merged.missions.filter((m) => !m.side);
    const rows = sourceRows({ checkedAt: merged.checkedAt, sources: merged.sources, hints, counts: linkCounts(merged.missions) });
    return {
      merged, done, today, xp, day, byGoal, goals, nextId, rows,
      empty: merged.empty,
      emptyDay: day && !merged.empty && isEmptyDay(merged.missions),
      stepsDone: steps.filter((m) => done.has(m.id)).length,
      stepsTotal: steps.length,
    };
  }


  chip(id, label, on, view) {
    return div().id(id).h(44).px(16).rounded(8).flex().items_center().justify_center().cursor_pointer()
      .border(2).border_color(A.ink).bg(on ? A.ink : hexToRgba(A.bg, 0)).text_color(on ? A.bg : A.ink)
      .text_size(14).font_semibold()
      .on_click((_e, cx) => this.setView(view, cx))
      .child(label);
  }

  header(model, width) {
    const per = DEFAULT_RULES.perLevel;
    const lvl = level(model.xp.life, per);
    const into = Math.max(0, model.xp.life - (lvl - 1) * per);
    const barW = 180;
    const title = viewTitle(this.view, model.today);
    return h_flex().absolute().left(0).top(0).w(width).h(HEADER_H).px(24).items_center().justify_between()
      .child(v_flex().gap(2)
        .child(div().font_family(DISPLAY).text_size(26).font_semibold().child(title))
        .child(text(model.empty ? "" : `${model.stepsDone} of ${model.stepsTotal} steps done`, 13, A.muted)))
      .child(h_flex().gap(24).items_center()
        .child(h_flex().gap(8)
          .child(this.chip("view-week", "This week", this.view === "week", "week"))
          .child(this.chip("view-day", "Today", this.view === "day", "day")))
        .child(v_flex().gap(4).items_end()
          .child(h_flex().gap(10).items_center()
            .child(div().font_family(DISPLAY).text_size(20).font_semibold().child(`Level ${lvl}`))
            .child(div().w(barW).h(10).rounded(5).bg(hexToRgba(A.ink, 0.18))
              .child(div().w(Math.round((barW * Math.min(into, per)) / per)).h(10).rounded(5).bg(A.accent))))
          .child(text(`${model.xp.life} XP · week ${model.xp.week} · today ${model.xp.day}`, 12, A.muted))));
  }

  strip(model, width) {
    const next = model.merged.missions.find((m) => m.id === model.nextId);
    const warn = model.merged.stale || model.rows.some((r) => r.attention);
    const notices = banners(this.data);
    const pill = (child, accent) => div().h(40).px(16).rounded(20).flex().items_center().border(2)
      .border_color(accent ? A.accent : A.line).bg(A.bg).text_size(14).font_semibold().child(child);
    return h_flex().absolute().left(0).top(HEADER_H).w(width).h(STRIP_H).px(24).gap(12).items_center()
      .child(pill(next ? `Next up: ${next.name}` : "Next up: nothing ready", next !== undefined))
      .child(statusButton(statusButtonLabel({ checkedAt: model.merged.checkedAt, stale: model.merged.stale, rows: model.rows }), {
        open: this.showSources, warn, onClick: (_e, cx) => this.toggleSources(cx),
      }))
      .child(refreshButton(this.checkingStatus, (_e, cx) => this.press(cx, false)))
      .when(model.goals.length > 0 && !model.empty && !model.emptyDay, (el) => el.child(fitButton(this.fitted, (_e, cx) => {
        this.fitMap();
        this.handle.focus();
        cx.notify();
      })))
      .when(notices.length > 0, (el) =>
        el.child(div().flex_1().min_w_0().text_size(13).font_semibold().text_color(A.accent).text_ellipsis().child(notices.join(" · "))));
  }


  centred(title) {
    return div().absolute().left(0).top(0).size_full().flex().items_center().justify_center()
      .child(div().font_family(DISPLAY).text_size(28).font_semibold().child(title));
  }

  centredEmpty(_model, size, mapH) {
    return div().absolute().left(0).top(HEADER_H + STRIP_H).w(size.width).h(mapH).flex().items_center().justify_center()
      .child(v_flex().gap(8).items_center()
        .child(div().font_family(DISPLAY).text_size(30).font_semibold().child("Nothing charted yet"))
        .child(text("Run start-of-day to chart today's map.", 15, A.muted))
        .child(text("Or add a goal by hand (coming soon).", 15, A.muted)));
  }


  cardOf(model, id) {
    const { merged, done, nextId } = model;
    const m = merged.missions.find((x) => x.id === id);
    if (!m) return null;
    const tiersByGoal = {};
    for (const g of merged.goals) {
      tiersByGoal[g.id] = tiers(merged.missions.filter((x) => x.goal === g.id && !x.side), { free: g.order === "any" });
    }
    return cardModel(m, { missions: merged.missions, goals: merged.goals, doneIds: done, nextId, tiersByGoal, sources: merged.sources });
  }

  linkRow(l, i, checkedAt) {
    const live = openable(l.href);
    const state = linkText(l, checkedAt, { stale: this.data.merged.stale, now: Date.now() });
    const row = h_flex().id(`link-${i}`).h(HIT).px(12).gap(10).items_center().rounded(8)
      .border(1).border_color(live ? A.line : hexToRgba(A.line, 0.35))
      .opacity(l.down || !live ? 0.75 : 1)
      .child(div().w(64).text_size(12).font_semibold().text_color(A.muted).child(l.source))
      .child(v_flex().flex_1().min_w_0()
        .child(div().text_size(13).font_semibold().text_color(live ? A.ink : A.muted).text_ellipsis().child(l.label))
        .when(state !== "", (el) => el.child(div().text_size(11).text_color(l.down ? A.accent : A.muted).text_ellipsis().child(state))))
      .when(live, (el) => el.child(div().text_size(14).text_color(A.muted).child("↗")));
    return live ? row.cursor_pointer().on_click(() => this.open(l.href)) : row;
  }

  button(kind, id) {
    const solid = kind === "mark";
    return div().id(`act-${kind}`).h(HIT).px(16).rounded(8).flex().items_center().justify_center().cursor_pointer()
      .border(2).border_color(A.ink).bg(solid ? A.ink : hexToRgba(A.bg, 0)).text_color(solid ? A.bg : A.ink)
      .text_size(14).font_semibold()
      .on_click((_e, cx) => cx.spawn((scx) => this.act(kind, id, scx)))
      .child(LABEL[kind]);
  }

  panel(card, id, width, mapH) {
    const checkedAt = this.data.merged.checkedAt;
    const note = (t) => div().text_size(12).text_color(A.muted).child(t);
    const pill = (t, strong) => div().px(10).py(6).rounded(8).text_size(13)
      .when(strong, (el) => el.bg(A.accent).text_color(A.bg).font_semibold())
      .when(!strong, (el) => el.bg(hexToRgba(A.line, 0.18)))
      .child(t);
    const status = { done: "done", pending: "waiting for the check", open: "open" }[card.status];
    const body = v_flex().id("qm-panel-body").gap(8).p(20)
      .on_size_change((s, scx) => {
        if (this.panelH === null || Math.abs(s.height - this.panelH) > 1) {
          this.panelH = s.height;
          scx.notify();
        }
      })
      .child(h_flex().gap(10).items_start()
        .child(v_flex().flex_1().min_w_0().gap(2)
          .child(div().font_family(DISPLAY).text_size(20).font_semibold().child(card.title))
          .child(text(`${card.goalName} · ${status}`, 13, A.muted)))
        .child(div().id("card-close").w(HIT).h(HIT).flex().items_center().justify_center().cursor_pointer()
          .text_size(24).text_color(A.muted).on_click((_e, cx) => this.pick(id, cx)).child("×")))
      .when(card.why !== null, (el) => el.child(pill(`Next up: ${card.why}`, true)))
      .child(pill(card.orderLine, false))
      .when(card.outOfOrder, (el) => el.child(note("Done out of order: an earlier step is still open.")))
      .when(card.party.length > 0, (el) => el.child(text("Party", 13, A.muted).font_semibold())
        .child(v_flex().gap(2).children(card.party.map((p) =>
          h_flex().gap(8).text_size(13).child(div().flex_1().child(`${p.you ? "You" : p.who} · ${p.part}`))
            .child(div().text_color(A.muted).child(p.done ? "done" : "open"))))))
      .child(div().text_size(13).font_semibold().text_color(A.muted).mt(6).child("Links"))
      .child(card.links.length === 0
        ? note("No links yet")
        : v_flex().gap(6).children(card.links.map((l, i) => this.linkRow(l, i, checkedAt))))
      .child(h_flex().gap(8).mt(8).items_center()
        .children((this.data.stateCorrupt ? [] : card.actions).map((kind) => this.button(kind, id)))
        .when(card.confirmedByCheck, (el) => el.child(div().text_size(13).font_semibold().child("Confirmed by the check"))))
      .when(card.locked && card.status === "open", (el) => el.child(note(`Waiting on ${card.lockedBy.join(" + ")}. You can still do it first.`)))
      .when(card.status === "pending", (el) => el.child(note("Marked. The check has not confirmed it yet.")));
    // A scroll box needs a child of known size: use the card's measured height (a generous estimate
    // until the first measurement), never shorter than the box, so wrapped text cannot hide a button.
    const estimate = 420 + card.links.length * (HIT + 6) + card.party.length * 24 + (card.locked || card.status === "pending" ? 60 : 0);
    const rows = (this.panelH ?? estimate) + 24;
    return div().id("qm-panel").absolute().left(width - PANEL_W).top(HEADER_H + STRIP_H).w(PANEL_W).h(mapH).bg(A.bg)
      .border_l(2).border_color(A.line)
      .child(div().id("qm-panel-scroll").absolute().left(0).top(0).w(PANEL_W).h(mapH).overflow_y_scrollbar()
        .child(div().id("qm-panel-content").relative().w(PANEL_W).h(Math.max(mapH, rows)).child(body)));
  }

  toastBar(size) {
    return div().absolute().left(0).top(size.height - 76).w(size.width).flex().justify_center()
      .child(div().px(18).h(44).rounded(22).flex().items_center().bg(A.ink).text_color(A.bg).text_size(14).font_semibold()
        .child(this.toast));
  }


  emptyDay(model, width, mapH) {
    const next = emptyDayList(model.merged.goals, model.merged.missions, model.done);
    this.nodes = next.map((n, i) => ({ id: n.id, x: 0, y: i * HIT }));
    // The keyboard ring is an outer ink border, so an open row keeps its accent border too.
    const row = (n) => div().p(2).rounded(10).border(2).border_color(this.focusId === n.id ? A.ink : hexToRgba(A.bg, 0))
      .child(h_flex().id(`next-${n.id}`).h(HIT).px(14).gap(14).items_center().rounded(8).border(2)
        .border_color(this.sel === n.id ? A.accent : A.line).cursor_pointer()
        .on_click((_e, cx) => this.pick(n.id, cx))
        .child(div().w(220).text_size(13).font_semibold().text_color(A.muted).text_ellipsis().child(n.goalName))
        .child(div().flex_1().min_w_0().text_size(15).font_semibold().text_ellipsis().child(n.name)));
    return div().absolute().left(0).top(HEADER_H + STRIP_H).w(width).h(mapH).flex().items_center().justify_center()
      .child(v_flex().gap(10).w(Math.min(560, width - 48))
        .child(div().font_family(DISPLAY).text_size(26).font_semibold().child("Nothing planned today. Next steps:"))
        .child(next.length === 0 ? text("Nothing is ready. Switch to This week to see every goal.", 15, A.muted) : v_flex().gap(6).children(next.map(row))));
  }


  map(full, width, mapH) {
    this.bigIds = bigGoals(full.goals, full.byGoal);
    const selGoal = full.merged.missions.find((m) => m.id === this.sel)?.goal;
    const shut = new Set([...this.bigIds].filter((id) => !this.openGoals.has(id) && id !== selGoal));
    const byGoal = Object.fromEntries(Object.entries(full.byGoal).map(([id, list]) => [id, shut.has(id) ? [] : list]));
    const model = { ...full, byGoal };
    const lanes = layoutGoals(model.goals, model.byGoal, { w: width - EDGE_PAD, h: mapH }, shut);
    this.nodes = focusables(model.goals, model.byGoal, lanes);
    if (model.goals.length === 0) {
      return div().absolute().left(0).top(HEADER_H + STRIP_H).w(width).h(mapH).flex().items_center().justify_center()
        .child(v_flex().gap(8).items_center()
          .child(div().font_family(DISPLAY).text_size(26).font_semibold().child("Nothing marked for today"))
          .child(text("Switch to This week to see every goal.", 15, A.muted)));
    }
    const vp = this.settleView(lanes, width, mapH);
    const g = { ...drawScale(vp.z), vp };
    const content = div().id("qm-scroll").absolute().left(0).top(HEADER_H + STRIP_H).w(width).h(mapH).overflow_hidden().bg(A.sea)
      .on_mouse_down("left", (e, cx) => this.dragStart(e))
      .on_window_mouse_move((e, cx) => this.dragMove(e, cx))
      .on_window_mouse_up("left", () => this.dragEnd())
      .on_scroll_wheel((e, cx) => this.wheel(e, cx))
      .on_pinch((e, cx) => this.pinch(e, cx));
    // Every island first, so no island paints over the roads or the name of another one.
    for (const goal of model.goals) this.island(content, goal, lanes.goals[goal.id], (p) => toScreen(vp, p), g);
    for (const goal of model.goals) this.lane(content, model, goal, lanes.goals[goal.id], g);
    return content;
  }

  // The view this render draws with. Fitted views are recomputed from the current window and card
  // (so they stay fitted); a panned or zoomed one is kept, and only moves to follow the keyboard
  // focus. State is set here, not in a handler, because only now are the layout and the area known.
  settleView(lanes, width, mapH) {
    this.mapSize = { w: width, h: mapH };
    if (this.fitted || this.vp === null) {
      const base = fit({ w: width, h: lanes.height + BANNER_HANG, vw: width, vh: mapH }); // the last goal's name hangs below its island
      const centred = shutCentre(lanes, width);
      this.vp = centred !== null && base.z === 1 ? { ...base, x: centred } : base;
      this.follow = false;
    } else if (this.follow) {
      const n = this.nodes.find((x) => x.id === this.focusId);
      if (n) {
        const box = { x: n.x - FOCUS_BOX.left, y: n.y - FOCUS_BOX.up, w: FOCUS_BOX.left + FOCUS_BOX.right, h: FOCUS_BOX.up + FOCUS_BOX.down };
        this.vp = panToFocus(this.vp, box, this.mapSize);
      }
      this.follow = false;
    }
    return this.vp;
  }

  dragStart(e) {
    this.handle.focus();
    this.dragMoved = false;
    if (this.vp === null) return;
    this.drag = { x: e.position.x, y: e.position.y, vp: this.vp, moved: false };
  }

  dragMove(e, cx) {
    const d = this.drag;
    if (d === null) return;
    if (e.pressed_button !== "left") {
      this.drag = null; // the release happened outside the window
      return;
    }
    const dx = e.position.x - d.x;
    const dy = e.position.y - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    d.moved = true;
    this.dragMoved = true;
    this.fitted = false;
    this.vp = { x: d.vp.x + dx, y: d.vp.y + dy, z: d.vp.z };
    cx.notify();
  }

  dragEnd() {
    if (this.drag?.moved === true) {
      this.clickGuard = Date.now();
      this.dragMoved = false;
    }
    this.drag = null;
  }

  zoomAtPointer(factor, at, cx) {
    if (this.vp === null || !at) return;
    this.vp = zoomAt(this.vp, factor, at.x, at.y);
    this.fitted = false;
    cx.stop_propagation();
    cx.notify();
  }

  wheel(e, cx) {
    this.zoomAtPointer(wheelFactor(e.delta?.y), e.local_position, cx);
  }

  pinch(e, cx) {
    if (Number.isFinite(e.delta) && e.delta > -1) this.zoomAtPointer(1 + e.delta, e.local_position, cx);
  }

  lane(content, model, goal, lane, g) {
    const all = model.merged.missions.filter((m) => m.goal === goal.id);
    const steps = all.filter((m) => !m.side);
    const shown = model.byGoal[goal.id] ?? [];
    const { tier } = tiers(steps, { free: goal.order === "any" });
    const doneCount = steps.filter((m) => model.done.has(m.id)).length;
    const P = (p) => toScreen(g.vp, p);
    const point = (id) => {
      const world = id === "start" ? { x: lane.start.x + 4, y: lane.start.y } : id === "goal" ? lane.goal : lane.pos[id];
      return world ? P(world) : null;
    };
    const nr = NODE_R * g.node;
    const rr = RING_R * g.goal;


    // Road states come from the whole goal; roads whose ends are hidden (Today view) are dropped.
    const shownIds = new Set(shown.map((m) => m.id));
    // A listed goal has no spokes: 30 lines into one circle say nothing the count in the circle does not.
    for (const e of lane.list ? [] : drawnEdges(goal, all, model.done, shownIds)) {
      const a = point(e.from);
      const b = point(e.to);
      if (!a || !b) continue;
      if (e.from === "goal") {
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        const from = { x: a.x + ux * (rr + 6 * g.z), y: a.y + uy * (rr + 6 * g.z) };
        const to = { x: b.x - ux * (nr + 3 * g.z), y: b.y - uy * (nr + 3 * g.z) };
        content.child(road(e.style, straight(from, to), g.z));
        continue;
      }
      const from = e.from === "start" ? a : { x: a.x + nr + 2 * g.z, y: a.y };
      const to = e.to === "goal" ? { x: b.x - rr - 6 * g.z, y: b.y } : { x: b.x - nr - 2 * g.z, y: b.y };
      content.child(road(e.style, curve(from, to, g.z), g.z));
    }

    if (lane.start) this.flag(content, P(lane.start), g);
    const hasNext = shown.some((m) => m.id === model.nextId);
    this.goalCircle(content, goal, P(lane.goal), doneCount, steps.length, g, hasNext, lane.island ? P({ x: 0, y: lane.island.y + lane.island.h }).y : null);
    if (this.bigIds.has(goal.id)) this.goalToggle(content, goal, P(lane.goal), lane.shut === true, steps.length, g);

    for (const m of shown) {
      const world = lane.pos[m.id];
      if (!world) continue;
      const c = P(world);
      const state = markerState(m, model.done, model.nextId);
      if (m.side) this.sideQuest(content, m, c, state, g);
      else this.node(content, m, c, state, tier, model.done, lane.list ? "list" : lane.caps?.[m.id] ?? "below", g);
    }
  }

  // The land under a goal: a ring of sand, then the island itself with a thin ink shore.
  island(content, goal, lane, P, g) {
    if (!lane.island) return;
    const shape = (grow) => islandOutline(lane.island, goal.id, grow).map(([x, y]) => {
      const s = P({ x, y });
      return [s.x, s.y];
    });
    const land = shape(0);
    content.child(layer(PathBuilder.fill().add_polygon(shape(7), true).build(), A.shore))
      .child(layer(PathBuilder.fill().add_polygon(land, true).build(), A.bg))
      .child(layer(PathBuilder.stroke(Math.max(1, 2 * g.z)).add_polygon(land, true).build(), hexToRgba(A.ink, 0.55)));
  }

  flag(content, at, g) {
    const h = FLAG_H * g.z;
    const pole = PathBuilder.stroke(Math.max(1.5, 3 * g.z)).move_to(at.x, at.y).line_to(at.x, at.y - h).build();
    const cloth = PathBuilder.fill().add_polygon([[at.x, at.y - h], [at.x + 22 * g.z, at.y - h + 8 * g.z], [at.x, at.y - h + 16 * g.z]], true).build();
    content.child(layer(pole, A.ink)).child(layer(cloth, A.accent));
    if (g.lod) return;
    content.child(div().absolute().left(at.x - 30 * g.text).top(at.y + 6 * g.z).w(60 * g.text).text_center().text_size(11 * g.text).text_color(A.muted).child("start"));
  }

  // Zoomed out the circle is drawn larger (g.goal), the name moves beside it at a fixed readable
  // size, and the goal that holds Next up gets a pulsing glow.
  goalCircle(content, goal, c, done, total, g, hasNext, shoreY) {
    const r = GOAL_R * g.goal;
    for (const l of ringLayers(c, total === 0 ? 0 : done / total, g.goal)) content.child(l);
    if (g.lod && hasNext) {
      const glow = r + 14;
      content.child(div().id(`glow-${goal.id}`).absolute().left(c.x - glow).top(c.y - glow).w(glow * 2).h(glow * 2).rounded(glow)
        .bg(hexToRgba(A.accent, 0.35)).loop("opacity", { from: 0.25, to: 1, period: 1400 }));
    }
    content.child(div().absolute().left(c.x - r).top(c.y - r).w(r * 2).h(r * 2).rounded(r)
      .bg(A.bg).border(Math.max(2, 3 * g.goal)).border_color(A.ink).flex().items_center().justify_center()
      .font_family(DISPLAY).text_size(Math.max(11, 20 * g.goal)).font_semibold().child(`${done}/${total}`));
    if (g.lod) {
      // Zoomed out the island is smaller than its name, so the banner hangs on the island's lower shore.
      const w = Math.min(LOD_NAME_W, goal.name.length * LOD_NAME * 0.62 + 24);
      const top = shoreY === null ? c.y + RING_R * g.goal + 8 : shoreY - LOD_NAME;
      content.child(div().absolute().left(c.x - w / 2).top(top).w(w).h(LOD_NAME * 2).flex().items_center().justify_center().px(10)
        .rounded(5).bg(A.bg2).border(1.5).border_color(A.ink)
        .font_family(DISPLAY).text_size(LOD_NAME).font_semibold().text_color(hasNext ? A.accent : A.ink).text_ellipsis().child(goal.name));
      return;
    }
    content.child(div().absolute().left(c.x - BANNER_W / 2 * g.text).top(c.y + RING_R * g.goal + 8 * g.z).w(BANNER_W * g.text).h(26 * g.text)
      .flex().items_center().justify_center().px(10 * g.text).rounded(5).bg(A.bg2).border(Math.max(1, 2 * g.z)).border_color(A.ink)
      .font_family(DISPLAY).text_size(16 * g.text).font_semibold().text_ellipsis().child(goal.name));
  }

  // A big goal opens and closes from its circle. The line beside it says what is hidden and how to open it.
  goalToggle(content, goal, c, shut, total, g) {
    const r = GOAL_R * g.goal;
    if (!g.lod) {
      // Collapsed: the hint sits inside the island, centred under the banner. Open: it stays beside the circle.
      const hint = shut
        ? div().absolute().left(c.x - 150 * g.text).top(c.y + RING_R * g.goal + 8 * g.z + 26 * g.text + 6 * g.z).w(300 * g.text).h(24 * g.text).flex().items_center().justify_center()
        : div().absolute().left(c.x - r - 330 * g.text).top(c.y - 12 * g.text).w(310 * g.text).h(24 * g.text).flex().items_center().justify_end();
      content.child(hint.text_size(13 * g.text).text_color(A.muted).child(shut ? `${total} missions · click the circle to open` : "click the circle to close"));
    }
    content.child(div().id(`toggle-${goal.id}`).absolute().left(c.x - r).top(c.y - r).w(r * 2).h(r * 2).rounded(r).cursor_pointer()
      .on_click((_e, cx) => {
        if (this.dragMoved || Date.now() - this.clickGuard < CLICK_GUARD_MS) return;
        if (this.openGoals.has(goal.id)) this.openGoals.delete(goal.id);
        else this.openGoals.add(goal.id);
        this.fitted = true;
        cx.notify();
      }));
  }

  node(content, m, c, state, tier, done, side, g) {
    const style = MARK[state];
    const step = tier[m.id] ?? 0;
    const blocked = blockers(m, done);
    const blockerStep = blocked.reduce((hi, id) => Math.max(hi, tier[id] ?? 0), 0);
    const r = NODE_R * g.node;
    if (state === "next") {
      const halo = r + 7 * g.node;
      content.child(div().id(`halo-${m.id}`).absolute().left(c.x - halo).top(c.y - halo)
        .w(halo * 2).h(halo * 2).rounded(halo).border(2).border_color(A.accent)
        .loop("opacity", { from: 0.2, to: 1, period: 1400 }));
    }
    content.child(div().absolute().left(c.x - r).top(c.y - r).w(r * 2).h(r * 2).rounded(r)
      .bg(style.fill).border(g.lod ? 1 : style.bw).border_color(style.border).opacity(style.alpha)
      .flex().items_center().justify_center().text_color(style.text).text_size(Math.max(10, 14 * g.node)).font_bold()
      .child(g.lod ? "" : step > 0 ? String(step) : "•"));
    if (!g.lod) {
      // A fan mission's caption goes outward from the goal (layout.js picks the side), cut short: the card has the full name.
      const sideways = side === "left" || side === "right";
      const w = (sideways ? CAP_SIDE_W : 160) * g.text;
      const capH = (sideways ? CAP_SIDE_H : CAPTION_H) * g.text;
      const gap = r + 8 * g.z;
      const box = v_flex().absolute().w(w).h(capH).gap(1);
      const caption =
        side === "list" ? v_flex().absolute().left(c.x + r + 10 * g.z).top(c.y - 16 * g.text).w(300 * g.text).items_start().justify_start().gap(1)
        : side === "left" ? box.left(c.x - gap - w).top(c.y - capH / 2).items_end().justify_center()
        : side === "right" ? box.left(c.x + gap).top(c.y - capH / 2).items_start().justify_center()
        : side === "above" ? box.left(c.x - w / 2).top(c.y - gap - capH).items_center().justify_end()
        : v_flex().absolute().left(c.x - w / 2).top(c.y + gap).w(w).h(capH).items_center().justify_start().gap(1);
      const align = (el) => (side === "left" ? el.text_right() : side === "right" || side === "list" ? el.text_left() : el.text_center());
      const name = side === "list" ? m.name : shortName(m.name, sideways ? CAP_SIDE_W : 160, sideways ? 2 : 3);
      content.child(caption
        .opacity(state === "locked" ? 0.8 : 1)
        .child(side === "list"
          ? div().w(300 * g.text).text_size(13 * g.text).font_semibold().text_ellipsis().child(name)
          : align(div().text_size(13 * g.text).font_semibold()).child(name))
        .child(align(div().text_size(11 * g.text).text_color(state === "next" || state === "today" ? A.accent : A.muted))
          .child(metaLine(state, step, blockerStep))));
    }
    this.hit(content, m, c, g);
  }

  // A tap target over a marker (44px at 1:1, never below 28); the open card's marker also gets a
  // ring, and the marker the keyboard is on gets a wider ink one so both can show at once.
  hit(content, m, c, g) {
    const r = NODE_R * g.node;
    if (this.focusId === m.id) {
      const f = r + 11 * g.node;
      content.child(div().absolute().left(c.x - f).top(c.y - f).w(f * 2).h(f * 2).rounded(f).border(2).border_color(A.ink));
    }
    if (this.sel === m.id) {
      const s = r + 6 * g.node;
      content.child(div().absolute().left(c.x - s).top(c.y - s).w(s * 2).h(s * 2).rounded(s).border(3).border_color(A.accent));
    }
    const h = Math.max(28, HIT * g.z);
    content.child(div().id(`pick-${m.id}`).absolute().left(c.x - h / 2).top(c.y - h / 2).w(h).h(h).rounded(h / 2)
      .cursor_pointer().on_click((_e, cx) => this.pick(m.id, cx)));
  }

  sideQuest(content, m, c, state, g) {
    const fill = state === "done" ? A.ink : A.side;
    const d = diamond(c, 9 * g.node);
    content.child(layer(PathBuilder.fill().add_polygon(d, true).build(), fill));
    content.child(layer(PathBuilder.stroke(1.5).add_polygon(d, true).build(), A.line));
    this.hit(content, m, c, g);
    if (g.lod) return;
    const x = c.x + 16 * g.z;
    content.child(v_flex().absolute().left(x).top(c.y - 16 * g.z).w(190 * g.text).gap(1)
      .child(div().text_size(13 * g.text).font_semibold().child(m.name))
      .child(div().text_size(11 * g.text).text_color(A.muted).child(state === "done" ? "side quest · done" : "side quest")));
    content.child(div().id(`pick-label-${m.id}`).absolute().left(x).top(c.y - HIT / 2).w(190 * g.text).h(HIT)
      .cursor_pointer().on_click((_e, cx) => this.pick(m.id, cx)));
  }
}
