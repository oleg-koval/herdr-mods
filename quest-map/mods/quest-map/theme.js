// Pure: the Atlas (parchment) colour tokens and a colour helper. The kit takes `#rrggbb` or
// `#rrggbbaa`, never an rgba() string, so "rgba" here means the 8-digit hex form.
export const ATLAS = {
  bg: "#f1e5c6",
  bg2: "#c9b07a",
  ink: "#3b2a1a",
  muted: "#523c1e",
  accent: "#9b2d20",
  done: "#3b2a1a",
  side: "#b07f22",
  line: "#7a2a1c",
  sea: "#a9c4c1",
  shore: "#dcc89a",
};

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function hexToRgba(hex, alpha) {
  if (typeof hex !== "string" || !HEX.test(hex)) return hex;
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
  const a = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
  return `${full}${Math.round(a * 255).toString(16).padStart(2, "0")}`.toLowerCase();
}
