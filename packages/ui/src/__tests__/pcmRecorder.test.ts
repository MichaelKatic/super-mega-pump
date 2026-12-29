import { describe, expect, it } from "vitest";
import { computeRms, concatChunks } from "../lib/pcmRecorder.js";

describe("concatChunks", () => {
  it("joins chunks in order", () => {
    const out = concatChunks([new Float32Array([1, 2]), new Float32Array([3])]);
    expect(Array.from(out)).toEqual([1, 2, 3]);
  });
});

describe("computeRms", () => {
  it("computes root-mean-square amplitude and handles empty buffers", () => {
    expect(computeRms(new Float32Array(0))).toBe(0);
    expect(computeRms(new Float32Array([0, 0, 0, 0]))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
  });
});
