import { describe, expect, it } from "vitest";
import { INTRO_LIGHTNING_ARCS } from "../lib/introLightning.generated.js";
import { boltPath, mulberry32, planBolts, ribbonPolygon } from "../lib/lightningBolt.js";

describe("intro lightning", () => {
  it("finds strikes across the wordmark's gaps", () => {
    expect(INTRO_LIGHTNING_ARCS.length).toBeGreaterThan(10);
    for (const [x1, y1, x2, y2] of INTRO_LIGHTNING_ARCS) {
      for (const v of [x1, y1, x2, y2]) expect(v).toBeGreaterThanOrEqual(0);
      for (const v of [x1, y1, x2, y2]) expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("builds a jagged path from end to end and the same one for the same seed", () => {
    const a = boltPath(mulberry32(3), 0.3);
    const b = boltPath(mulberry32(3), 0.3);
    expect(a).toEqual(b);
    expect(a[0]).toEqual([0, 0.5]);
    expect(a[a.length - 1]).toEqual([1, 0.5]);
    expect(a.length).toBe(17);
    expect(new Set(a.map((p) => p[1].toFixed(3))).size).toBeGreaterThan(8);
  });

  it("makes closed polygons and plans every strike left to right", () => {
    expect(ribbonPolygon(boltPath(mulberry32(1), 0.2), 8)).toMatch(/^polygon\(.+\)$/);
    const plans = planBolts();
    expect(plans).toHaveLength(INTRO_LIGHTNING_ARCS.length);
    expect(plans.every((p) => p.variants.length === 3 && p.delays[1] > p.delays[0])).toBe(true);
    expect(plans[0]!.delays[0]).toBeLessThan(plans[plans.length - 1]!.delays[0]);
  });
});
