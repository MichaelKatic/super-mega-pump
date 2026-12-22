import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PlanUsageLimit, PlanUsageStatus } from "@pump/shared";

export interface ProviderUsageResult {
  status: PlanUsageStatus;
  note?: string;
  limits: PlanUsageLimit[];
  /** Detected plan display name / monthly price, when the provider reveals them. */
  planName?: string;
  monthlyCostUsd?: number;
}

/** Combined usage = the highest individual limit (the binding constraint). */
export function combineUsage(limits: PlanUsageLimit[]): number {
  if (limits.length === 0) return 0;
  return Math.round(Math.max(...limits.map((l) => l.usedPct)) * 10) / 10;
}

function clampPct(n: unknown): number {
  const v = typeof n === "number" && Number.isFinite(n) ? n : 0;
  return Math.max(0, Math.min(100, v));
}

function parseIsoMs(v: unknown): number | undefined {
  if (typeof v !== "string") return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

// ── Claude ────────────────────────────────────────────────────────────────

const LEGACY_CLAUDE_KEYS: Array<{
  key: string;
  label: string;
  window: string;
}> = [
  { key: "five_hour", label: "Session (all models)", window: "5-hour" },
  { key: "seven_day", label: "Weekly (all models)", window: "Weekly" },
  { key: "seven_day_opus", label: "Weekly (Opus)", window: "Weekly" },
  { key: "seven_day_sonnet", label: "Weekly (Sonnet)", window: "Weekly" },
];

const CLAUDE_GROUP_WINDOW: Record<string, string> = {
  session: "5-hour",
  five_hour: "5-hour",
  weekly: "Weekly",
};

/** Parses the response of Claude's OAuth usage endpoint into limits. */
export function parseClaudeUsage(json: unknown): PlanUsageLimit[] {
  if (!json || typeof json !== "object") return [];
  const root = json as Record<string, unknown>;
  const out: PlanUsageLimit[] = [];

  if (Array.isArray(root.limits) && root.limits.length > 0) {
    for (const raw of root.limits) {
      if (!raw || typeof raw !== "object") continue;
      const l = raw as Record<string, unknown>;
      const kind = String(l.kind ?? "limit");
      const group = String(l.group ?? "");
      const scope = l.scope as
        | { model?: { display_name?: string } | null; surface?: string | null }
        | null
        | undefined;
      const model = scope?.model?.display_name;
      const window = CLAUDE_GROUP_WINDOW[group] ?? (group || "Limit");
      const base = kind.includes("weekly")
        ? "Weekly"
        : kind.includes("session") || kind.includes("five")
          ? "Session"
          : window;
      const label = model
        ? `${base} (${model})`
        : scope?.surface
          ? `${base} (${scope.surface})`
          : `${base} (all models)`;
      out.push({
        id: String(l.scope_key ?? kind) + (model ? `:${model}` : ""),
        label,
        window,
        usedPct: clampPct(
          typeof l.percent_precise === "number" ? l.percent_precise : l.percent,
        ),
        resetsAt: parseIsoMs(l.resets_at),
      });
    }
    return out;
  }

  for (const def of LEGACY_CLAUDE_KEYS) {
    const v = root[def.key] as
      | { utilization?: number; resets_at?: string }
      | null
      | undefined;
    if (!v || typeof v !== "object") continue;
    out.push({
      id: def.key,
      label: def.label,
      window: def.window,
      usedPct: clampPct(v.utilization),
      resetsAt: parseIsoMs(v.resets_at),
    });
  }
  return out;
}

export function describeClaudePlan(
  subscriptionType?: string,
  rateLimitTier?: string,
): { planName?: string; monthlyCostUsd?: number } {
  const type = (subscriptionType ?? "").toLowerCase();
  const tier = (rateLimitTier ?? "").toLowerCase();
  if (type === "max") {
    if (tier.includes("20x")) return { planName: "Claude Max 20x", monthlyCostUsd: 200 };
    if (tier.includes("5x")) return { planName: "Claude Max 5x", monthlyCostUsd: 100 };
    return { planName: "Claude Max" };
  }
  if (type === "pro") return { planName: "Claude Pro", monthlyCostUsd: 20 };
  if (type === "team") return { planName: "Claude Team" };
  if (type === "enterprise") return { planName: "Claude Enterprise" };
  if (type === "free") return { planName: "Claude Free", monthlyCostUsd: 0 };
  return {};
}

interface ClaudeCreds {
  accessToken?: string;
  expiresAt?: number;
  subscriptionType?: string;
  rateLimitTier?: string;
}

function readClaudeCreds(homeDir: string): ClaudeCreds | null {
  try {
    const raw = fs.readFileSync(
      path.join(homeDir, ".claude", ".credentials.json"),
      "utf8",
    );
    const parsed = JSON.parse(raw) as { claudeAiOauth?: ClaudeCreds };
    return parsed.claudeAiOauth ?? null;
  } catch {
    return null;
  }
}

/**
 * Queries Claude's usage endpoint using the local Claude Code OAuth token.
 * The token is only ever sent to api.anthropic.com and is never logged.
 */
export async function fetchClaudeUsage(
  homeDir = os.homedir(),
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderUsageResult> {
  const creds = readClaudeCreds(homeDir);
  if (!creds?.accessToken) {
    return {
      status: "unavailable",
      limits: [],
      note: "Not signed in to Claude Code (no local credentials found).",
    };
  }
  const plan = describeClaudePlan(creds.subscriptionType, creds.rateLimitTier);
  if (creds.expiresAt && creds.expiresAt < Date.now()) {
    return {
      status: "error",
      limits: [],
      ...plan,
      note: "Claude login token expired. Open Claude Code once to refresh it, then refresh here.",
    };
  }
  try {
    const res = await fetchImpl("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "super-mega-pump-usage",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return {
        status: "error",
        limits: [],
        ...plan,
        note: `Claude usage request failed (HTTP ${res.status}).`,
      };
    }
    const limits = parseClaudeUsage(await res.json());
    if (limits.length === 0) {
      return {
        status: "unavailable",
        limits,
        ...plan,
        note: "Claude returned no usage limits for this account.",
      };
    }
    return { status: "live", limits, ...plan };
  } catch (err) {
    return {
      status: "error",
      limits: [],
      ...plan,
      note: `Could not reach Claude usage service: ${err instanceof Error ? err.message : "unknown error"}`,
    };
  }
}

// ── Codex ─────────────────────────────────────────────────────────────────

interface CodexRateLimits {
  primary?: { used_percent?: number; window_minutes?: number; resets_at?: number };
  secondary?: { used_percent?: number; window_minutes?: number; resets_at?: number };
  plan_type?: string;
}

function windowLabel(minutes?: number): string {
  if (!minutes) return "Limit";
  if (minutes % 10080 === 0) return minutes === 10080 ? "Weekly" : `${minutes / 10080}-week`;
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-min`;
}

/** Finds the last `rate_limits` object in a Codex rollout (JSONL text). */
export function findLastCodexRateLimits(
  jsonl: string,
): { limits: CodexRateLimits; timestamp?: number } | null {
  const lines = jsonl.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.includes('"rate_limits"')) continue;
    try {
      const obj = JSON.parse(line) as {
        timestamp?: string;
        payload?: { rate_limits?: CodexRateLimits | null };
      };
      const rl = obj.payload?.rate_limits;
      if (rl && (rl.primary || rl.secondary)) {
        return { limits: rl, timestamp: parseIsoMs(obj.timestamp) };
      }
    } catch {
      // partial / malformed line — keep scanning backwards
    }
  }
  return null;
}

export function parseCodexRateLimits(
  rl: CodexRateLimits,
  now = Date.now(),
): PlanUsageLimit[] {
  const out: PlanUsageLimit[] = [];
  for (const [id, w] of [
    ["primary", rl.primary],
    ["secondary", rl.secondary],
  ] as const) {
    if (!w) continue;
    const resetsAt = w.resets_at ? w.resets_at * 1000 : undefined;
    // A window that has already reset since the last recorded session is 0%.
    const expired = resetsAt !== undefined && resetsAt <= now;
    const window = windowLabel(w.window_minutes);
    out.push({
      id,
      label: `${window} limit`,
      window,
      usedPct: expired ? 0 : clampPct(w.used_percent),
      resetsAt: expired ? undefined : resetsAt,
    });
  }
  return out;
}

export function describeCodexPlan(planType?: string): {
  planName?: string;
  monthlyCostUsd?: number;
} {
  switch ((planType ?? "").toLowerCase()) {
    case "plus":
      return { planName: "ChatGPT Plus", monthlyCostUsd: 20 };
    case "pro":
      return { planName: "ChatGPT Pro", monthlyCostUsd: 200 };
    case "free":
      return { planName: "ChatGPT Free", monthlyCostUsd: 0 };
    case "team":
    case "business":
      return { planName: "ChatGPT Business" };
    case "enterprise":
      return { planName: "ChatGPT Enterprise" };
    case "":
      return {};
    default:
      return { planName: `ChatGPT ${planType}` };
  }
}

function listRolloutsNewestFirst(sessionsDir: string): string[] {
  const files: Array<{ file: string; mtime: number }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) {
        try {
          files.push({ file: full, mtime: fs.statSync(full).mtimeMs });
        } catch {
          // ignore
        }
      }
    }
  };
  walk(sessionsDir, 0);
  return files.sort((a, b) => b.mtime - a.mtime).map((f) => f.file);
}

/** Reads Codex usage from the most recent rollout that recorded rate limits. */
export function readCodexUsage(
  homeDir = os.homedir(),
  now = Date.now(),
): ProviderUsageResult {
  const sessionsDir = path.join(homeDir, ".codex", "sessions");
  if (!fs.existsSync(sessionsDir)) {
    return {
      status: "unavailable",
      limits: [],
      note: "No Codex session data found. Run Codex once to record usage.",
    };
  }
  for (const file of listRolloutsNewestFirst(sessionsDir).slice(0, 40)) {
    let text: string;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const found = findLastCodexRateLimits(text);
    if (!found) continue;
    const limits = parseCodexRateLimits(found.limits, now);
    if (limits.length === 0) continue;
    const plan = describeCodexPlan(found.limits.plan_type);
    const ageMin = found.timestamp ? Math.round((now - found.timestamp) / 60000) : null;
    return {
      status: "live",
      limits,
      ...plan,
      note:
        ageMin !== null && ageMin > 5
          ? `From your last Codex session (${ageMin < 120 ? `${ageMin} min` : `${Math.round(ageMin / 60)} h`} ago); may be slightly behind.`
          : undefined,
    };
  }
  return {
    status: "unavailable",
    limits: [],
    note: "Codex sessions contain no rate-limit data yet.",
  };
}

// ── Antigravity (agy) ─────────────────────────────────────────────────────

const AGY_WINDOW_LABEL: Record<string, string> = {
  "5h": "5-hour",
  weekly: "Weekly",
};

/**
 * Parses `agy usage --json`. Quota is reported per model group as
 * `remaining_fraction`; we convert to used %.
 */
export function parseAgyUsage(json: unknown): PlanUsageLimit[] {
  const root = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  const command = root.command as Record<string, unknown> | undefined;
  const data = (command?.data ?? root.data ?? root) as Record<string, unknown>;
  const groups = Array.isArray(data.groups) ? data.groups : [];
  const out: PlanUsageLimit[] = [];
  for (const g of groups) {
    if (!g || typeof g !== "object") continue;
    const group = g as Record<string, unknown>;
    const groupName = typeof group.name === "string" ? group.name : "Models";
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    for (const b of buckets) {
      if (!b || typeof b !== "object") continue;
      const bucket = b as Record<string, unknown>;
      const remaining =
        typeof bucket.remaining_fraction === "number" ? bucket.remaining_fraction : null;
      if (remaining === null) continue;
      const windowKey = typeof bucket.window === "string" ? bucket.window : "";
      const window = AGY_WINDOW_LABEL[windowKey] ?? (windowKey || "Limit");
      out.push({
        id: `agy:${typeof bucket.id === "string" ? bucket.id : `${groupName}:${windowKey}`}`,
        label: `${groupName} (${window})`,
        window,
        usedPct: Math.round(clampPct((1 - remaining) * 100) * 10) / 10,
        resetsAt: parseIsoMs(bucket.reset_time),
      });
    }
  }
  return out;
}

/** Runs `agy usage --json`. agy exits non-zero even on success, so read stdout regardless. */
export async function fetchAgyUsage(
  exe = "agy",
  timeoutMs = 15000,
): Promise<ProviderUsageResult> {
  const { execFile } = await import("node:child_process");
  const stdout = await new Promise<string>((resolve) => {
    execFile(
      exe,
      ["usage", "--json"],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (_err, out) => resolve(typeof out === "string" ? out : String(out ?? "")),
    );
  });
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith("{"));
  if (!line) {
    return {
      status: "unavailable",
      limits: [],
      note: "`agy usage` returned no data. Make sure you're signed in (`agy login`).",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return { status: "error", limits: [], note: "Could not parse `agy usage` output." };
  }
  const status = (parsed as Record<string, unknown>).status;
  const limits = parseAgyUsage(parsed);
  if (status !== "SUCCESS" || limits.length === 0) {
    const err = (parsed as Record<string, unknown>).error;
    return {
      status: "unavailable",
      limits: [],
      note: typeof err === "string" && err ? err : "Antigravity reported no quota data.",
    };
  }
  return { status: "live", limits };
}
