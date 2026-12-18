// Pure helpers for drawing the quest map: no kit, no host calls. main.js turns their answers into
// paths and elements.
import { blockers, breakCycles } from "./order.js";
import { missionStatus } from "./done.js";
import { isoWeekKey } from "./week.js";

const TOP = -90; // 12 o'clock, in degrees clockwise from 3 o'clock
const afterOf = (m) => (Array.isArray(m?.after) ? m.after : []);
const clamp01 = (n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/**
 * @param {object | "start"} from
 * @param {object | "goal"} to
 * @param {Set<string>} done
 * @param {boolean} [allDone] every mission of the goal is done (the goal as `to`)
 * @returns {"done" | "next" | "locked"}
 */
export function edgeStyle(from, to, done, allDone = false) {
  const fromDone = from === "start" || done.has(from?.id);
  const toDone = to === "goal" ? allDone === true : done.has(to?.id);
  if (fromDone && toDone) return "done";
  // A step that still waits on another unfinished step is locked, whichever road leads to it.
  if (to !== "goal" && blockers(to, done).length > 0) return "locked";
  return fromDone ? "next" : "locked";
}

export const ringArc = (fraction) => ({ startAngle: TOP, endAngle: TOP + 360 * clamp01(fraction) });

// A single arc of 360 degrees starts where it ends and draws nothing, so a full ring is two halves.
export function ringSegments(fraction) {
  const f = clamp01(fraction);
  if (f === 0) return { kind: "none" };
  if (f === 1) {
    return { kind: "full", arcs: [{ startAngle: TOP, endAngle: TOP + 180 }, { startAngle: TOP + 180, endAngle: TOP + 360 }] };
  }
  return { kind: "arc", ...ringArc(f) };
}

const stepsOf = (missions) => (Array.isArray(missions) ? missions : []).filter((m) => m?.side !== true);

/**
 * The roads of one goal as [from, to] id pairs. "start" and "goal" stand for the flag and the goal
 * circle. An "any order" goal has a spoke from the goal to each step instead. Side missions have none.
 */
export function edgeSegments(goal, missions) {
  const steps = stepsOf(missions);
  if (goal?.order === "any") return steps.map((m) => ["goal", m.id]);
  const loose = breakCycles(steps).missions;
  const ids = new Set(steps.map((m) => m.id));
  const needed = new Set();
  const pairs = [];
  for (const m of loose) {
    const deps = afterOf(m).filter((d) => ids.has(d));
    if (deps.length === 0) pairs.push(["start", m.id]);
    for (const d of deps) {
      pairs.push([d, m.id]);
      needed.add(d);
    }
  }
  const lastSteps = steps.filter((m) => !needed.has(m.id));
  return [...pairs, ...lastSteps.map((m) => [m.id, "goal"])];
}

export function edgeList(goal, missions, done) {
  const steps = stepsOf(missions);
  const byId = new Map(steps.map((m) => [m.id, m]));
  const allDone = steps.length > 0 && steps.every((m) => done.has(m.id));
  return edgeSegments(goal, missions).map(([from, to]) => {
    if (from === "goal") return { from, to, style: done.has(to) ? "done" : "next" };
    return { from, to, style: edgeStyle(byId.get(from) ?? from, byId.get(to) ?? to, done, allDone) };
  });
}

/** @returns {"done" | "pending" | "next" | "locked" | "today" | "ready"} */
export function markerState(m, doneIds, nextId) {
  if (doneIds.has(m.id)) return "done";
  if (missionStatus(m) === "pending") return "pending";
  if (blockers(m, doneIds).length > 0) return "locked";
  if (m.id === nextId) return "next";
  return m.today === true ? "today" : "ready";
}


const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const localDate = (key) => {
  const m = typeof key === "string" ? DATE_ONLY.exec(key) : null;
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
};
const dayMonth = (d) => `${d.getDate()} ${MONTHS[d.getMonth()]}`;
const dateKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const todayKey = (now) => dateKey(now instanceof Date ? now : new Date(now));

// "Week 50 · 7 to 13 Dec" or "Today · Mon 7 Dec"; the date is a local YYYY-MM-DD.
export function viewTitle(view, key) {
  const d = localDate(key);
  if (view !== "day") {
    if (!d) return "This week";
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    const week = Number(isoWeekKey(d).slice(-2));
    const from = monday.getMonth() === sunday.getMonth() ? String(monday.getDate()) : dayMonth(monday);
    return `Week ${week} · ${from} to ${dayMonth(sunday)}`;
  }
  return d ? `Today · ${WEEKDAYS[d.getDay()]} ${dayMonth(d)}` : "Today";
}

// A date-only ts is that local date; a full timestamp is read in local time.
function eventDay(ts) {
  if (typeof ts !== "string") return null;
  if (DATE_ONLY.test(ts)) return ts;
  const t = new Date(ts);
  return Number.isNaN(t.getTime()) ? null : dateKey(t);
}

export const dayXp = (log, key) =>
  (Array.isArray(log) ? log : []).reduce((sum, e) => (Number.isFinite(e?.xp) && eventDay(e?.ts) === key ? sum + e.xp : sum), 0);


export function metaLine(state, step, blockerStep) {
  const where = step > 0 ? ` \u00b7 step ${step}` : "";
  if (state === "done") return "done";
  if (state === "pending") return "waiting for the check";
  if (state === "locked") return blockerStep > 0 ? `locked after step ${blockerStep}` : "locked";
  if (state === "next") return `next${where}`;
  if (state === "today") return `today${where}`;
  return step > 0 ? `step ${step}` : "any order";
}

export function checkedLabel(checkedAt, stale) {
  const t = typeof checkedAt === "string" ? new Date(checkedAt) : null;
  if (!t || Number.isNaN(t.getTime())) return "Never checked";
  const clock = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  return `Checked ${clock}${stale ? " \u00b7 stale" : ""}`;
}


/**
 * Roads to draw when only some missions are shown. Styles come from the whole goal (`all`), so a
 * hidden step never turns into a "next" road, and a partly done goal gets no "done" road to its
 * circle. A road is dropped when either end is a hidden step.
 */
export function drawnEdges(goal, all, done, shownIds) {
  const visible = (end) => end === "start" || end === "goal" || shownIds.has(end);
  return edgeList(goal, all, done).filter((e) => visible(e.from) && visible(e.to));
}

export const attentionLabel = (n) => `${n} ${n === 1 ? "needs" : "need"} attention`;

const WOBBLE = 7; // how far the shoreline may dip inward from its box
const CORNER_R = 70;
const ARC_POINTS = 6; // per corner
const SIDE_POINTS = 3; // between two corners

const seedOf = (text) => [...String(text)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The shoreline of an island as [x, y] points: a rounded box whose edge dips inward by a few pixels
 * here and there, so it reads as land and not as a card. The same box and seed always give the same
 * shore, and no point leaves the box (`grow` widens the box first, for the sand ring).
 */
export function islandOutline(box, seed, grow = 0) {
  if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0) return [];
  const x = box.x - grow;
  const y = box.y - grow;
  const w = box.w + 2 * grow;
  const h = box.h + 2 * grow;
  const r = Math.min(CORNER_R, w / 2, h / 2);
  const corners = [
    { cx: x + w - r, cy: y + r, from: -90 },
    { cx: x + w - r, cy: y + h - r, from: 0 },
    { cx: x + r, cy: y + h - r, from: 90 },
    { cx: x + r, cy: y + r, from: 180 },
  ];
  const arc = ({ cx, cy, from }) =>
    Array.from({ length: ARC_POINTS + 1 }, (_, k) => {
      const a = ((from + (90 * k) / ARC_POINTS) * Math.PI) / 180;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    });
  const arcs = corners.map(arc);
  const ring = arcs.flatMap((pts, i) => {
    const [bx, by] = arcs[(i + 1) % 4][0];
    const [ax, ay] = pts[pts.length - 1];
    const between = Array.from({ length: SIDE_POINTS }, (_, k) => [ax + ((bx - ax) * (k + 1)) / (SIDE_POINTS + 1), ay + ((by - ay) * (k + 1)) / (SIDE_POINTS + 1)]);
    return [...pts, ...between];
  });
  const rand = random(seedOf(seed));
  const mx = x + w / 2;
  const my = y + h / 2;
  return ring.map(([px, py]) => {
    const dx = mx - px;
    const dy = my - py;
    const len = Math.hypot(dx, dy) || 1;
    const dip = rand() * WOBBLE;
    return [px + (dx / len) * dip, py + (dy / len) * dip];
  });
}

/** A caption name cut to about `lines` lines of the given width (px at 13px type), so a long name never
 *  runs into its neighbours. The full name is on the card. */
export function shortName(name, width, lines = 3) {
  const text = typeof name === "string" ? name : "";
  const max = lines * Math.floor(width / 6.5);
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
