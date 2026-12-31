import { describe, expect, it } from "vitest";
import { normalizeRanges } from "../lib/multiCursor.js";

describe("multi-cursor ranges", () => {
  it("sorts, merges overlaps and drops anything touching the main cursor", () => {
    const r = normalizeRanges(
      [{ from: 9, to: 9 }, { from: 3, to: 5 }, { from: 4, to: 7 }, { from: 20, to: 20 }],
      { from: 20, to: 20 },
    );
    expect(r).toEqual([{ from: 3, to: 7 }, { from: 9, to: 9 }]);
  });
});
