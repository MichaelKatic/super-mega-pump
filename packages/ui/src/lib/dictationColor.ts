import { colorFor, type PlaceholderLook } from "./placeholderAnim.js";

/**
 * Colors for dictated words while they are still provisional.
 *
 * Fresh words get a muted version of the placeholder's gradient (saturation halved), using the
 * same animation clock and column numbers as the placeholder, so words and animation read as
 * one continuous gradient. Once a segment is final it wipes back to the normal text color from
 * left to right.
 */

/** live: still being transcribed; pending: closed, waiting for the clean-up pass. */
export type SegmentPhase = "live" | "pending" | "wiping" | "locked";

export const WIPE_MS = 750;
/** Characters over which the wipe front fades from gradient to normal. */
export const WIPE_EDGE = 5;
/** Saturation kept when muting the gradient. */
export const SATURATION_KEPT = 0.5;
/** Share of the (desaturated) gradient color kept against the normal text color. */
export const MUTED_SHARE = 88;
const TEXT_COLOR = "var(--smp-text, #f1f5f9)";

function parseColor(c: string): [number, number, number] | null {
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(c);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const hex = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  return null;
}

/** Scales the HSL saturation of a color; unknown formats are returned unchanged. */
export function desaturate(color: string, keep = SATURATION_KEPT): string {
  const rgb = parseColor(color);
  if (!rgb) return color;
  const [r, g, b] = rgb.map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d > 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  s *= keep;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r1, g1, b1] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const to = (v: number) => Math.round((v + m) * 255);
  return `rgb(${to(r1)},${to(g1)},${to(b1)})`;
}

export interface ColorRun {
  start: number;
  end: number;
  color: string;
}

function mix(color: string, colorShare: number): string {
  return `color-mix(in srgb, ${color} ${colorShare}%, ${TEXT_COLOR})`;
}

/** Milliseconds until a wipe over `len` characters has fully finished. */
export function wipeDurationMs(len: number): number {
  return WIPE_MS * (1 + WIPE_EDGE / Math.max(len, 1));
}

/**
 * Per-character colors for one segment's text. `baseColumn` is the segment's offset within its
 * stream, so the gradient lines up with the placeholder animation that follows it. Locked text
 * (and finished wipes) get no runs, meaning the normal text color.
 */
export function colorizeText(opts: {
  text: string;
  phase: SegmentPhase;
  wipeAt: number | null;
  baseColumn: number;
  look: PlaceholderLook;
  /** Placeholder animation clock, seconds. */
  t: number;
  now: number;
}): ColorRun[] {
  const { text, phase, look } = opts;
  if (phase === "locked" || look.color === "none" || text.length === 0) return [];
  const len = text.length;
  const progress = phase === "wiping" && opts.wipeAt !== null ? (opts.now - opts.wipeAt) / WIPE_MS : 0;
  const front = progress * (len + WIPE_EDGE);
  if (phase === "wiping" && front >= len + WIPE_EDGE) return [];
  const runs: ColorRun[] = [];
  for (let k = 0; k < len; k++) {
    if (/\s/.test(text[k]!)) continue;
    const base = colorFor(look.color, look.solid, opts.baseColumn + k, opts.t);
    if (!base) continue;
    // How far the wipe has passed this character: 0 = still gradient, 1 = normal color.
    const passed = phase === "wiping" ? Math.max(0, Math.min(1, (front - k) / WIPE_EDGE)) : 0;
    runs.push({ start: k, end: k + 1, color: mix(desaturate(base), MUTED_SHARE * (1 - passed)) });
  }
  return runs;
}
