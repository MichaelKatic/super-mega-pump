import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { summarizePlanUsage } from "@pump/shared";
import {
  combineUsage,
  describeClaudePlan,
  describeCodexPlan,
  fetchClaudeUsage,
  findLastCodexRateLimits,
  parseClaudeUsage,
  parseCodexRateLimits,
  readCodexUsage,
} from "../models/planUsage.js";

const CLAUDE_LIMITS_FIXTURE = {
  five_hour: null,
  seven_day: { utilization: 12, resets_at: "2026-12-28T06:00:00+00:00" },
  limits: [
    {
      kind: "session",
      group: "session",
      percent: 41,
      percent_precise: 41.5,
      resets_at: "2026-12-21T15:00:00+00:00",
      scope: null,
    },
    {
      kind: "weekly_all",
      group: "weekly",
      percent: 30,
      percent_precise: 30.2,
      resets_at: "2026-12-28T06:00:00+00:00",
      scope: null,
    },
    {
      kind: "weekly_scoped",
      group: "weekly",
      percent: 72,
      percent_precise: 72,
      resets_at: "2026-12-28T06:00:00+00:00",
      scope: { model: { id: null, display_name: "Opus" }, surface: null },
      scope_key: "opus",
    },
  ],
};

const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "smp-usage-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("Claude usage parsing", () => {
  it("parses the limits array with per-model scopes", () => {
    const limits = parseClaudeUsage(CLAUDE_LIMITS_FIXTURE);
    expect(limits.map((l) => l.label)).toEqual([
      "Session (all models)",
      "Weekly (all models)",
      "Weekly (Opus)",
    ]);
    expect(limits[0]!.usedPct).toBe(41.5);
    expect(limits[0]!.window).toBe("5-hour");
    expect(limits[2]!.resetsAt).toBe(Date.parse("2026-12-28T06:00:00+00:00"));
    expect(combineUsage(limits)).toBe(72);
  });

  it("falls back to legacy keys when there is no limits array", () => {
    const limits = parseClaudeUsage({
      five_hour: { utilization: 10, resets_at: "2026-12-21T15:00:00+00:00" },
      seven_day: { utilization: 55 },
      seven_day_sonnet: { utilization: 20 },
      seven_day_opus: null,
    });
    expect(limits.map((l) => l.id)).toEqual(["five_hour", "seven_day", "seven_day_sonnet"]);
    expect(combineUsage(limits)).toBe(55);
  });

  it("handles garbage safely and clamps percentages", () => {
    expect(parseClaudeUsage(null)).toEqual([]);
    expect(parseClaudeUsage({ seven_day: { utilization: 250 } })[0]!.usedPct).toBe(100);
    expect(combineUsage([])).toBe(0);
  });

  it("detects plan names and prices", () => {
    expect(describeClaudePlan("max", "default_claude_max_20x")).toEqual({
      planName: "Claude Max 20x",
      monthlyCostUsd: 200,
    });
    expect(describeClaudePlan("pro")).toEqual({ planName: "Claude Pro", monthlyCostUsd: 20 });
    expect(describeClaudePlan(undefined)).toEqual({});
  });

  it("reports unavailable without credentials and error on expired token", async () => {
    const home = tmp();
    expect((await fetchClaudeUsage(home)).status).toBe("unavailable");
    fs.mkdirSync(path.join(home, ".claude"));
    fs.writeFileSync(
      path.join(home, ".claude", ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: { accessToken: "x", expiresAt: Date.now() - 1000, subscriptionType: "pro" },
      }),
    );
    const r = await fetchClaudeUsage(home);
    expect(r.status).toBe("error");
    expect(r.planName).toBe("Claude Pro");
  });

  it("fetches with an injected fetch and only targets the Anthropic host", async () => {
    const home = tmp();
    fs.mkdirSync(path.join(home, ".claude"));
    fs.writeFileSync(
      path.join(home, ".claude", ".credentials.json"),
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "secret-token",
          expiresAt: Date.now() + 3600_000,
          subscriptionType: "max",
          rateLimitTier: "default_claude_max_5x",
        },
      }),
    );
    let calledUrl = "";
    const fakeFetch = (async (url: string) => {
      calledUrl = url;
      return { ok: true, status: 200, json: async () => CLAUDE_LIMITS_FIXTURE };
    }) as unknown as typeof fetch;
    const r = await fetchClaudeUsage(home, fakeFetch);
    expect(new URL(calledUrl).host).toBe("api.anthropic.com");
    expect(r.status).toBe("live");
    expect(r.planName).toBe("Claude Max 5x");
    expect(r.limits).toHaveLength(3);
    expect(JSON.stringify(r)).not.toContain("secret-token");
  });
});

describe("Codex usage parsing", () => {
  const nowSec = 1_800_000_000;
  const rollout = [
    JSON.stringify({ timestamp: "2026-09-01T00:00:00.000Z", payload: { type: "token_count", rate_limits: null } }),
    JSON.stringify({
      timestamp: "2026-09-05T10:00:00.000Z",
      payload: {
        type: "token_count",
        rate_limits: {
          primary: { used_percent: 2, window_minutes: 300, resets_at: nowSec + 600 },
          secondary: { used_percent: 64, window_minutes: 10080, resets_at: nowSec + 86400 },
          plan_type: "plus",
        },
      },
    }),
    "{partial json",
  ].join("\n");

  it("finds the last rate_limits, skipping malformed lines", () => {
    const found = findLastCodexRateLimits(rollout);
    expect(found?.limits.plan_type).toBe("plus");
    expect(found?.limits.secondary?.used_percent).toBe(64);
  });

  it("builds limits and treats already-reset windows as 0%", () => {
    const found = findLastCodexRateLimits(rollout)!;
    const live = parseCodexRateLimits(found.limits, (nowSec) * 1000);
    expect(live.map((l) => [l.window, l.usedPct])).toEqual([
      ["5-hour", 2],
      ["Weekly", 64],
    ]);
    const later = parseCodexRateLimits(found.limits, (nowSec + 3 * 86400) * 1000);
    expect(later.every((l) => l.usedPct === 0)).toBe(true);
    expect(combineUsage(live)).toBe(64);
  });

  it("maps plan types", () => {
    expect(describeCodexPlan("plus")).toEqual({ planName: "ChatGPT Plus", monthlyCostUsd: 20 });
    expect(describeCodexPlan("")).toEqual({});
  });

  it("reads the newest rollout that has rate limits", () => {
    const home = tmp();
    const dir = path.join(home, ".codex", "sessions", "2026", "12", "01");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "rollout-a.jsonl"), rollout);
    fs.writeFileSync(path.join(dir, "rollout-b.jsonl"), '{"payload":{"type":"x"}}\n');
    const r = readCodexUsage(home, nowSec * 1000);
    expect(r.status).toBe("live");
    expect(r.planName).toBe("ChatGPT Plus");
    expect(r.limits).toHaveLength(2);
  });

  it("is unavailable when there is no session data", () => {
    expect(readCodexUsage(tmp()).status).toBe("unavailable");
  });
});

describe("summarizePlanUsage", () => {
  it("computes cost-weighted utilization and rounds .99 prices to whole dollars", () => {
    const summary = summarizePlanUsage([
      { monthlyCostUsd: 200, utilizationPct: 1 },
      { monthlyCostUsd: 20, utilizationPct: 39 },
      { monthlyCostUsd: 99.99, utilizationPct: 4 },
      { monthlyCostUsd: 0, utilizationPct: 0 },
    ]);
    // 200*0.01 + 20*0.39 + 100*0.04 = 2 + 7.8 + 4 = 13.80 out of $320 -> 4.3125% -> 4.3%
    expect(summary).toEqual({
      totalMonthlyCostUsd: 320,
      usedUsd: 13.8,
      weightedUtilizationPct: 4.3,
    });
  });

  it("handles zero-budget plans cleanly", () => {
    expect(summarizePlanUsage([{ monthlyCostUsd: 0, utilizationPct: 50 }])).toEqual({
      totalMonthlyCostUsd: 0,
      usedUsd: 0,
      weightedUtilizationPct: 0,
    });
  });
});
