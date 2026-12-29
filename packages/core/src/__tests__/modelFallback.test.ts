import { describe, expect, it } from "vitest";
import type { PlanUsageLimit } from "@pump/shared";
import { MODEL_CATALOG, isModelOutOfUsage } from "../models/modelRouter.js";

const model = (id: string) => MODEL_CATALOG.find((m) => m.id === id)!;
const limit = (label: string, usedPct: number, resetsAt?: number): PlanUsageLimit => ({
  id: label,
  label,
  window: "Weekly",
  usedPct,
  resetsAt,
});

describe("isModelOutOfUsage", () => {
  it("a full Fable limit blocks Fable only, not other Claude models", () => {
    const limits = [limit("Weekly (Fable)", 100), limit("Weekly (all models)", 40)];
    expect(isModelOutOfUsage(model("claude:fable"), limits)).toBe(true);
    expect(isModelOutOfUsage(model("claude:opus"), limits)).toBe(false);
    expect(isModelOutOfUsage(model("claude:sonnet"), limits)).toBe(false);
  });

  it("a full all-models limit blocks every model of that provider", () => {
    const limits = [limit("Session (all models)", 100)];
    expect(isModelOutOfUsage(model("claude:opus"), limits)).toBe(true);
    expect(isModelOutOfUsage(model("claude:haiku"), limits)).toBe(true);
  });

  it("ignores full limits that already reset, and surface-scoped Claude limits", () => {
    expect(isModelOutOfUsage(model("claude:opus"), [limit("Weekly (all models)", 100, Date.now() - 1000)])).toBe(false);
    expect(isModelOutOfUsage(model("claude:opus"), [limit("Weekly (Claude Design)", 100)])).toBe(false);
  });
});
