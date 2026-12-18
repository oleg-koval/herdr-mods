// Pure geometry for the quest map. Each goal is an island. Ordered goals run left to right by tier
// and end in the goal circle, so they take a whole row; a goal listed in columns does too. "Any order"
// goals fan around the goal circle and sit side by side in a grid across the box, as do collapsed ones.
// Reads only `id`, `order` (goal) and `id`, `after`, `side` (mission). All numbers are layout pixels.
import { tiers } from "./order.js";

const TOP = 20; // first lane starts here, and the same margin closes the last lane
const X0 = 70; // start flag, and the first tier column of an ordered goal
const GOAL_INSET = 170; // goal circle centre, measured from the right edge of the box
const DY = 120; // between parallel missions
const FAN_RADIUS = 150;
const FAN_MAX_ARC = 5; // up to this many missions share the upper arc; more go round the full circle
const LIST_MIN = 7; // an any-order goal with this many steps is listed in columns: a ring's captions overlap beyond 6
const LIST_ROW = 52;
const LIST_COL = 380;
const LIST_X0 = 40;
const SHUT_H = 240; // a collapsed goal is its circle, its banner and a hint line under it
const MIN_ORDERED = 240;
const MIN_ANY = Math.max(300, 2 * FAN_RADIUS + DY);
const SIDE_STEP = 60;
const SIDE_FROM_BOTTOM = 40;
const SLOT_MIN = 540; // one island of a grid row: a fan, its captions on both sides (about 516 wide), and a side quest left of it
const SHORE = 4;
// What each kind of point needs around it for its caption, as [left, up, right, down].
const EXT = {
  step: [90, 54, 90, 52],
  listed: [24, 24, 320, 24],
  side: [12, 22, 206, 22],
  goal: [110, 60, 110, 85], // the ring and the banner under it
  shut: [170, 60, 170, 138], // the same, plus the hint line under the banner
  start: [30, 40, 30, 22],
};

const DEFAULT_BOX = { w: 1200, h: 688 };
const usable = (n, fallback) => (Number.isFinite(n) && n > 0 ? n : fallback);

// A fan mission's caption goes outward from the goal, clear of the goal's banner and of its neighbours.
// Offsets are from the marker centre; NODE is the marker radius (NODE_R in main.js).
const NODE = 16;
const CAP_GAP = 8;
const CAP_H = 62; // above or below a marker: three wrapped lines and the status line
const CAP_W = 160;
export const CAP_SIDE_H = 52; // left or right of one: two lines and the status line, so neighbours on the arc do not meet
export const CAP_SIDE_W = 100;
const FAN_UP = FAN_RADIUS + NODE + CAP_GAP + CAP_H; // the highest a fan reaches above its goal circle
const CAPTION = {
  above: [-CAP_W / 2, -(NODE + CAP_GAP + CAP_H), CAP_W / 2, -(NODE + CAP_GAP)],
  below: [-CAP_W / 2, NODE + CAP_GAP, CAP_W / 2, NODE + CAP_GAP + CAP_H],
  left: [-(NODE + CAP_GAP + CAP_SIDE_W), -CAP_SIDE_H / 2, -(NODE + CAP_GAP), CAP_SIDE_H / 2],
  right: [NODE + CAP_GAP, -CAP_SIDE_H / 2, NODE + CAP_GAP + CAP_SIDE_W, CAP_SIDE_H / 2],
};

const rad = (deg) => (deg * Math.PI) / 180;
const onCircle = (c, deg) => ({ x: c.x + FAN_RADIUS * Math.cos(rad(deg)), y: c.y + FAN_RADIUS * Math.sin(rad(deg)) });

// -150..-30 degrees (screen angles: 0 = right, -90 = up); one mission goes straight up.
function fanAngles(n) {
  if (n === 1) return [-90];
  if (n <= FAN_MAX_ARC) return Array.from({ length: n }, (_, i) => -150 + (120 * i) / (n - 1));
  return Array.from({ length: n }, (_, i) => -90 + (360 * i) / n);
}

/** Which side of its marker a fan mission's caption sits on, from the marker's angle round the goal. */
export function fanSide(deg) {
  const side = Math.cos(rad(deg));
  if (side < -0.3) return "left";
  if (side > 0.3) return "right";
  return Math.sin(rad(deg)) < 0 ? "above" : "below";
}

/** The caption's box, [x0, y0, x1, y1], for a marker at p. */
export function captionRect(p, side) {
  const [a, b, c, d] = CAPTION[side];
  return [p.x + a, p.y + b, p.x + c, p.y + d];
}

/** The goal circle and its banner, [x0, y0, x1, y1]: what no caption may cover. */
export const goalBlock = (p) => [p.x - EXT.goal[0], p.y - EXT.goal[1], p.x + EXT.goal[2], p.y + EXT.goal[3]];

// A marker with its caption, as the [left, up, right, down] reach from the marker centre.
function reach(side) {
  const [a, b, c, d] = CAPTION[side];
  return [-Math.min(a, -NODE), -Math.min(b, -NODE), Math.max(c, NODE), Math.max(d, NODE)];
}

function columns(steps) {
  const { tier } = tiers(steps);
  const cols = [];
  for (const m of steps) (cols[tier[m.id]] ??= []).push(m.id);
  return cols;
}

function laneHeight(isAny, widest, sideCount) {
  const base = isAny ? MIN_ANY : Math.max(MIN_ORDERED, DY * widest + DY);
  if (sideCount === 0) return base;
  // Side points rise 60 apiece from the lane bottom; the lowest row of steps must stay above them
  // (half the lane, so the rule is H >= 120 * (side points + rows - 1)).
  const clear = isAny ? 0 : DY * (sideCount + widest - 1);
  return Math.max(base + SIDE_STEP * (sideCount - 1), clear);
}

/** Ids of goals big enough to be listed instead of fanned: any order, LIST_MIN or more steps. */
export function bigGoals(goals, missionsByGoal) {
  return new Set(goals.filter((g) => g.order === "any" && (missionsByGoal?.[g.id] ?? []).filter((m) => m.side !== true).length >= LIST_MIN).map((g) => g.id));
}

const isListed = (goal, list) => goal.order === "any" && list.filter((m) => m.side !== true).length >= LIST_MIN;

/** The box around an island's points and their captions, kept inside the drawing area. */
function islandOf(parts) {
  const rects = parts.flatMap(({ ext, pts }) => pts.map((p) => [p.x - ext[0], p.y - ext[1], p.x + ext[2], p.y + ext[3]]));
  const lo = (i) => Math.max(0, Math.min(...rects.map((r) => r[i])) - SHORE);
  const hi = (i) => Math.max(...rects.map((r) => r[i])) + SHORE;
  return { x: lo(0), y: lo(1), w: hi(2) - lo(0), h: hi(3) - lo(1) };
}

function shiftLane(lane, dy) {
  const down = (p) => ({ x: p.x, y: p.y + dy });
  return {
    ...lane,
    goal: down(lane.goal),
    start: lane.start && down(lane.start),
    side: down(lane.side),
    pos: Object.fromEntries(Object.entries(lane.pos).map(([id, p]) => [id, down(p)])),
    island: { ...lane.island, y: lane.island.y + dy },
  };
}

function layoutOne(goal, list, top, box, shut, goalX) {
  if (shut) {
    const goalPt = { x: goalX, y: top + SHUT_H / 2 - 20 };
    return { height: SHUT_H, lane: { goal: goalPt, start: null, pos: {}, side: { x: goalX, y: top + SHUT_H - SIDE_FROM_BOTTOM }, list: false, shut: true, island: islandOf([{ ext: EXT.shut, pts: [goalPt] }]) } };
  }
  const isAny = goal.order === "any";
  const steps = list.filter((m) => m.side !== true);
  const sides = list.filter((m) => m.side === true);
  const isList = isListed(goal, list);
  const cols = isAny ? [] : columns(steps);
  const widest = cols.reduce((hi, col) => Math.max(hi, col?.length ?? 0), 0);
  const listCols = isList && goalX - LIST_X0 - 120 >= 2 * LIST_COL ? 2 : 1;
  const listRows = Math.ceil(steps.length / listCols);
  const base = laneHeight(isAny, widest, sides.length);
  const angles = isAny && !isList ? fanAngles(steps.length) : [];
  const sideOf = angles.map(fanSide);
  // Every fan's circle sits the same FAN_UP below its island top, so circles line up along a row; the lane
  // is as tall as the fan's lowest caption needs, so the island holds it and the next row clears it.
  const fanDown = Math.max(EXT.goal[3], ...angles.map((a, i) => reach(sideOf[i])[3] + onCircle({ x: 0, y: 0 }, a).y));
  const fanTop = TOP / 2 + SHORE + FAN_UP;
  const height = isList ? Math.max(base, listRows * LIST_ROW + 2 * TOP + SIDE_STEP * sides.length) : Math.max(base, angles.length ? fanTop + fanDown + SHORE + TOP / 2 : 0);
  const y = angles.length ? top + fanTop : top + height / 2 - 20;
  const goalPt = { x: goalX, y };
  const pos = {};
  const caps = {};

  if (isList) {
    // Column by column, so rank reads down the left column first.
    steps.forEach((m, i) =>
      (pos[m.id] = { x: LIST_X0 + Math.floor(i / listRows) * LIST_COL, y: top + TOP + LIST_ROW / 2 + (i % listRows) * LIST_ROW }));
  } else if (isAny) {
    steps.forEach((m, i) => {
      pos[m.id] = onCircle(goalPt, angles[i]);
      caps[m.id] = sideOf[i];
    });
  } else {
    // Tier 0 only exists for cyclic missions; it gets its own column right of the start flag.
    const shift = cols[0]?.length > 0 ? 1 : 0;
    const step = (goalX - X0) / (cols.length + shift);
    cols.forEach((col, tier) =>
      col?.forEach((id, i) => (pos[id] = { x: X0 + step * (tier + shift), y: y + (i - (col.length - 1) / 2) * DY })),
    );
  }

  const sideX = isList ? goalX : isAny ? goalX - 250 : X0 + 70;
  const slot = (i) => ({ x: sideX, y: top + height - SIDE_FROM_BOTTOM - SIDE_STEP * i });
  sides.forEach((m, i) => (pos[m.id] = slot(i)));

  const start = isAny ? null : { x: X0, y };
  const island = islandOf([
    { ext: EXT.goal, pts: [goalPt] },
    { ext: EXT.start, pts: start ? [start] : [] },
    ...(isAny && !isList ? steps.map((m, i) => ({ ext: reach(sideOf[i]), pts: [pos[m.id]] })) : [{ ext: isList ? EXT.listed : EXT.step, pts: steps.map((m) => pos[m.id]) }]),
    { ext: EXT.side, pts: sides.map((m) => pos[m.id]) },
  ]);
  return { height, lane: { goal: goalPt, start, pos, side: slot(0), list: isList, island, caps } };
}

/**
 * @param {Array<{ id: string, order: string }>} goals
 * @param {Record<string, Array<{ id: string, after?: string[], side?: boolean }>>} missionsByGoal
 * @param {{ w: number, h: number }} box
 * @param {Set<string>} [shutIds] goals drawn collapsed: their missions get no positions
 */
export function layoutGoals(goals, missionsByGoal, rawBox, shutIds = new Set()) {
  const box = { w: usable(rawBox?.w, DEFAULT_BOX.w), h: usable(rawBox?.h, DEFAULT_BOX.h) };
  const perRow = Math.max(1, Math.floor(box.w / SLOT_MIN));
  const slotW = Math.max(SLOT_MIN, box.w / perRow);
  const wideX = Math.max(box.w - GOAL_INSET, X0 + 200);
  const rows = [];
  for (const goal of goals) {
    const list = missionsByGoal?.[goal.id] ?? [];
    const shut = shutIds.has(goal.id);
    const wide = !shut && (goal.order !== "any" || isListed(goal, list));
    const open = rows.at(-1);
    const item = { goal, list, shut };
    if (!wide && open?.wide === false && open.items.length < perRow) open.items.push(item);
    else rows.push({ wide, items: [item] });
  }
  let top = TOP;
  const out = {};
  for (const row of rows) {
    const laid = row.items.map((it, col) => {
      const goalX = row.wide ? wideX : col * slotW + slotW * 0.5;
      return { id: it.goal.id, ...layoutOne(it.goal, it.list, top, box, it.shut, goalX) };
    });
    const height = Math.max(...laid.map((l) => l.height));
    for (const l of laid) out[l.id] = l.height === height ? l.lane : shiftLane(l.lane, (height - l.height) / 2);
    top += height;
  }
  return { goals: out, height: top + TOP };
}

// Every goal collapsed: the only things drawn are the goal circles. Returns the x that centres them
// across the width, or null while any goal still draws steps.
export function shutCentre(lanes, width) {
  const all = Object.values(lanes?.goals ?? {});
  if (all.length === 0 || !all.every((l) => l.shut === true)) return null;
  const xs = all.map((l) => l.goal.x);
  return width / 2 - (Math.min(...xs) + Math.max(...xs)) / 2;
}
