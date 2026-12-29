import { INTRO_LIGHTNING_ARCS, INTRO_LIGHTNING_ASPECT } from "./introLightning.generated.js";

/**
 * Geometry for the intro's lightning strikes. Each strike spans a gap between two letters.
 * The jagged shape is a CSS clip-path polygon (generated here from a seed), so the strikes are
 * drawn entirely with CSS: no canvas or SVG.
 */

/** Width in px the plan assumes for the logo; everything is converted to container units. */
export const REFERENCE_WIDTH_PX = 820;

export interface BoltPlan {
  id: number;
  /** Center, in % of the logo box. */
  cx: number;
  cy: number;
  /** Size in container-width units (cqw), so it scales with the logo. */
  widthCqw: number;
  heightCqw: number;
  angleDeg: number;
  /** Three flickering shapes: [wide blue-violet halo polygon, white-hot core polygon]. */
  variants: Array<{ halo: string; core: string }>;
  /** Bloom diameter in cqw. */
  bloomCqw: number;
  /** Animation delays for the two bursts of this strike, ms. */
  delays: [number, number];
}

/** Small deterministic RNG so a given strike always looks the same. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Jagged centerline from (0,.5) to (1,.5) by recursive midpoint displacement. */
export function boltPath(rand: () => number, amplitude: number, depth = 4): Array<[number, number]> {
  let pts: Array<[number, number]> = [
    [0, 0.5],
    [1, 0.5],
  ];
  let amp = amplitude;
  for (let level = 0; level < depth; level++) {
    const next: Array<[number, number]> = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      next.push(a);
      // Midpoint pushed sideways; x also wobbles a little so the segments are uneven.
      next.push([(a[0] + b[0]) / 2 + (rand() - 0.5) * 0.04, (a[1] + b[1]) / 2 + (rand() - 0.5) * 2 * amp]);
    }
    next.push(pts[pts.length - 1]!);
    pts = next;
    amp *= 0.55;
  }
  return pts;
}

/** A thin tapered ribbon along `path`, as a clip-path polygon (percent of the element box). */
export function ribbonPolygon(path: Array<[number, number]>, thicknessPct: number): string {
  const half = thicknessPct / 2 / 100;
  const upper: string[] = [];
  const lower: string[] = [];
  path.forEach(([x, y], i) => {
    // Thickest in the middle, pointed at the ends.
    const taper = Math.max(0.18, Math.sin(Math.PI * Math.min(1, Math.max(0, x))) ** 0.6);
    const t = half * taper;
    const slope = i + 1 < path.length ? path[i + 1]![1] - y : 0;
    const dy = Math.min(0.5, Math.abs(slope)) * 0.5; // widen steep segments so they stay visible
    upper.push(`${(x * 100).toFixed(2)}% ${((y - t - dy) * 100).toFixed(2)}%`);
    lower.unshift(`${(x * 100).toFixed(2)}% ${((y + t + dy) * 100).toFixed(2)}%`);
  });
  return `polygon(${[...upper, ...lower].join(", ")})`;
}

export function planBolts(
  arcs: ReadonlyArray<readonly [number, number, number, number]> = INTRO_LIGHTNING_ARCS,
  aspect: number = INTRO_LIGHTNING_ASPECT,
): BoltPlan[] {
  const refHeightPx = REFERENCE_WIDTH_PX / aspect;
  return arcs.map(([x1, y1, x2, y2], id) => {
    const dxPx = (x2 - x1) * REFERENCE_WIDTH_PX;
    const dyPx = (y2 - y1) * refHeightPx;
    const lenPx = Math.max(2, Math.hypot(dxPx, dyPx));
    const rand = mulberry32(id * 7919 + 13);

    // The strike reaches a little past each edge so it visibly connects.
    const spanPx = lenPx + 3;
    const boxHeightPx = Math.max(9, spanPx * 0.95);
    const amplitude = Math.min(0.32, Math.max(0.12, (spanPx * 0.2) / boxHeightPx));
    const variants = [0, 1, 2].map((v) => {
      const path = boltPath(mulberry32(id * 131 + v * 17 + 5), amplitude);
      return {
        halo: ribbonPolygon(path, (2.6 / boxHeightPx) * 100),
        core: ribbonPolygon(path, (1.05 / boxHeightPx) * 100),
      };
    });

    const px = (n: number) => (n / REFERENCE_WIDTH_PX) * 100;
    // Strikes fire left to right across the logo, with a little scatter.
    const xMid = (x1 + x2) / 2;
    const d1 = Math.round(70 + xMid * 760 + rand() * 150);
    const d2 = Math.round(d1 + 460 + rand() * 180);
    return {
      id,
      cx: ((x1 + x2) / 2) * 100,
      cy: ((y1 + y2) / 2) * 100,
      widthCqw: px(spanPx),
      heightCqw: px(boxHeightPx),
      angleDeg: (Math.atan2(dyPx, dxPx) * 180) / Math.PI,
      variants,
      bloomCqw: px(Math.max(16, spanPx * 3.2)),
      delays: [d1, d2],
    };
  });
}
