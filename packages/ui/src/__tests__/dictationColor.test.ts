import { describe, expect, it } from "vitest";
import { DEFAULT_LOOK } from "../lib/placeholderAnim.js";
import { colorizeText, desaturate, WIPE_MS } from "../lib/dictationColor.js";

const base = { text: "one two three", baseColumn: 0, look: DEFAULT_LOOK, t: 1 };

describe("dictation color", () => {
  it("halves saturation", () => {
    // pure red has saturation 1 -> 0.5 gives rgb(191,64,64)
    expect(desaturate("rgb(255,0,0)")).toBe("rgb(191,64,64)");
    expect(desaturate("rgb(128,128,128)")).toBe("rgb(128,128,128)");
    expect(desaturate("not-a-color")).toBe("not-a-color");
  });

  it("colors live and pending words with the muted gradient, skipping spaces", () => {
    for (const phase of ["live", "pending"] as const) {
      const runs = colorizeText({ ...base, phase, wipeAt: null, now: 0 });
      expect(runs.length).toBe(11);
      expect(runs[0]!.color).toContain("color-mix");
      expect(runs.some((r) => base.text[r.start] === " ")).toBe(false);
    }
  });

  it("leaves locked text alone and continues the gradient from baseColumn", () => {
    expect(colorizeText({ ...base, phase: "locked", wipeAt: null, now: 0 })).toEqual([]);
    const a = colorizeText({ ...base, phase: "live", wipeAt: null, now: 0 });
    const b = colorizeText({ ...base, baseColumn: 10, phase: "live", wipeAt: null, now: 0 });
    expect(a[0]!.color).not.toBe(b[0]!.color);
  });

  it("wipes left to right and finishes", () => {
    const mid = colorizeText({ ...base, phase: "wiping", wipeAt: 0, now: WIPE_MS * 0.4 });
    const share = (i: number) => Number(/ (\d+(?:\.\d+)?)%/.exec(mid.find((r) => r.start === i)!.color)![1]);
    expect(share(0)).toBeLessThan(share(10));
    expect(colorizeText({ ...base, phase: "wiping", wipeAt: 0, now: WIPE_MS * 3 })).toEqual([]);
  });

  it("does nothing when the user chose no color", () => {
    const runs = colorizeText({ ...base, look: { ...DEFAULT_LOOK, color: "none" }, phase: "live", wipeAt: null, now: 0 });
    expect(runs).toEqual([]);
  });
});
