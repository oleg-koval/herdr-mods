// Pure: the pan and zoom of the quest map. A view is { x, y, z } and a world point p is drawn at
// (p.x * z + x, p.y * z + y). The kit has no transforms, so main.js asks `toScreen` for every
// coordinate it draws and scales sizes by z itself.

export const MIN_Z = 0.3;
export const MAX_Z = 2.5;
const FIT_PAD = 64; // room above the map when it is taller than the view
const LOD_BELOW = 0.5; // below this zoom the map shows goals, not missions
const LOD_TARGET = 0.4; // the on-screen scale a goal circle keeps while zoomed out
const LOD_MAX = 3;
const FOCUS_MARGIN = 24; // panToFocus leaves this much room between a marker and the view edge
const WHEEL_RATE = 0.0025; // zoom per wheel pixel, as an exponent
const WHEEL_LIMIT = 1.5; // one wheel event never zooms by more than this factor

const finite = (n) => typeof n === "number" && Number.isFinite(n);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const usableView = (vp) => vp !== null && typeof vp === "object" && finite(vp.x) && finite(vp.y) && finite(vp.z) && vp.z > 0;

/**
 * Zoom by `factor` keeping the world point under (cx, cy) fixed on screen. z stays within 0.3 to
 * 2.5, except that a view already outside that range (Fit on a very tall map) is never pushed back
 * in by the clamp: zooming out of it stays put instead of jumping in.
 */
export function zoomAt(vp, factor, cx, cy) {
  if (!usableView(vp) || !finite(factor) || factor <= 0 || !finite(cx) || !finite(cy)) return vp;
  const z = clamp(vp.z * factor, Math.min(MIN_Z, vp.z), Math.max(MAX_Z, vp.z));
  const k = z / vp.z;
  return { x: cx - (cx - vp.x) * k, y: cy - (cy - vp.y) * k, z };
}

/**
 * The view that shows the whole map (`w` by `h`) in a window `vw` by `vh`: never above 1:1, a tall
 * map gets a pad at the top, a narrow one is centred. A map that fits is shown 1:1 from the corner.
 */
export function fit(box) {
  const ok = box && [box.w, box.h, box.vw, box.vh].every((n) => finite(n) && n > 0);
  if (!ok) return { x: 0, y: 0, z: 1 };
  const pad = box.h > box.vh ? FIT_PAD : 0;
  const z = Math.min(1, box.vw / box.w, (box.vh - pad) / box.h);
  return { x: z < 1 ? (box.vw - box.w * z) / 2 : 0, y: pad, z };
}

export const isLod = (z) => z < LOD_BELOW;

// How much more a goal circle is drawn than z alone gives it, so goals stay readable zoomed out.
export const lodK = (z) => clamp(LOD_TARGET / z, 1, LOD_MAX);

// Sizes for one zoom level, as multipliers on the drawn pixel sizes. Zoomed out (overview detail)
// markers keep a floor so they stay visible, goal circles grow by lodK, and text never gets
// smaller than 70 percent so a label stays readable.
export function drawScale(z) {
  const lod = isLod(z);
  return { z, lod, node: lod ? Math.max(z, 0.3) : z, goal: lod ? z * lodK(z) : z, text: Math.max(z, 0.7) };
}

export const toScreen = (vp, p) => ({ x: p.x * vp.z + vp.x, y: p.y * vp.z + vp.y });

// One wheel event's zoom factor: wheel up (negative delta) zooms in.
export const wheelFactor = (deltaY) => (finite(deltaY) ? clamp(Math.exp(-deltaY * WHEEL_RATE), 1 / WHEEL_LIMIT, WHEEL_LIMIT) : 1);

// One axis: the shift that brings [lo, hi] (screen) inside [margin, size - margin]; a span too big
// for the room is aligned to its start.
function shiftAxis(lo, hi, size) {
  if (hi - lo > size - 2 * FOCUS_MARGIN) return FOCUS_MARGIN - lo;
  if (lo < FOCUS_MARGIN) return FOCUS_MARGIN - lo;
  if (hi > size - FOCUS_MARGIN) return size - FOCUS_MARGIN - hi;
  return 0;
}

/**
 * Pan (never zoom) the least that brings the keyboard-focused marker fully on screen with a margin.
 * `box` is the marker in world units { x, y, w, h }; `view` is the visible size { w, h } in px.
 */
export function panToFocus(vp, box, view) {
  const ok = usableView(vp) && box && [box.x, box.y, box.w, box.h].every(finite) && view && finite(view.w) && finite(view.h) && view.w > 0 && view.h > 0;
  if (!ok) return vp;
  const left = box.x * vp.z + vp.x;
  const top = box.y * vp.z + vp.y;
  return {
    x: vp.x + shiftAxis(left, left + box.w * vp.z, view.w),
    y: vp.y + shiftAxis(top, top + box.h * vp.z, view.h),
    z: vp.z,
  };
}
