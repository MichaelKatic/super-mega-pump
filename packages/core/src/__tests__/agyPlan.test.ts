import { describe, expect, it } from "vitest";
import { describeGooglePlan, parseAgyQuotaScreen } from "../models/agyPlan.js";

// Captured from agy 1.6.2's interactive /quota screen (account line removed).
const SCREEN =
  "\x1b[1m└ Models & Quota\x1b[0m\r\n\nGEMINI MODELS\r\n  Weekly Limit Remaining\n[█████░] 96.19%\r\n\n" +
  "CLAUDE AND GPT MODELS\r\n  Five Hour Limit Remaining\n[██████] 100.00%\r\n\n" +
  "\x1b[1mPLAN\x1b[0m  \x1b[34mGoogle AI Ultra\x1b[0m\r\n  You can upgrade to a higher Google AI Ultra plan to receive the highest rate\r\n  limits.\r\n";

describe("agy /quota plan detection", () => {
  it("reads the plan line and the higher-tier hint through ANSI codes", () => {
    expect(parseAgyQuotaScreen(SCREEN)).toEqual({ planName: "Google AI Ultra", hasHigherTier: true });
    expect(parseAgyQuotaScreen("Models & Quota\r\nloading…")).toBeNull();
  });

  it("prices plans in whole dollars, using the upgrade hint to tell the Ultra tiers apart", () => {
    expect(describeGooglePlan({ planName: "Google AI Ultra", hasHigherTier: true })).toEqual({ planName: "Google AI Ultra", monthlyCostUsd: 100 });
    expect(describeGooglePlan({ planName: "Google AI Ultra", hasHigherTier: false }).monthlyCostUsd).toBe(200);
    expect(describeGooglePlan({ planName: "Google AI Pro", hasHigherTier: false }).monthlyCostUsd).toBe(20);
    expect(describeGooglePlan({ planName: "Google AI Plus", hasHigherTier: false }).monthlyCostUsd).toBe(5);
    expect(describeGooglePlan({ planName: "Google AI Free", hasHigherTier: false }).monthlyCostUsd).toBe(0);
  });
});
