import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  summarizePlanUsage,
  type CostEstimateSummary,
  type InstalledToolPlan,
  type ModelCatalogEntry,
  type ModelFallbackGroup,
  type ModelRoutingInfo,
  type PlanUsageLimit,
  type ProviderCliStatus,
  type ProviderId,
  type TaskCostBreakdown,
  type TaskModelRule,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import {
  combineUsage,
  fetchAgyUsage,
  fetchClaudeUsage,
  readCodexUsage,
  type ProviderUsageResult,
} from "./planUsage.js";
import { describeGooglePlan, detectAgyPlan, type AgyPlanInfo } from "./agyPlan.js";
import { isHeavyAnalysisPrompt } from "./analysisEscalation.js";

const AGY_PLAN_CACHE_KEY = "agy_plan_cache";
const AGY_PLAN_TTL_MS = 6 * 60 * 60 * 1000;

export const MODEL_CATALOG: ModelCatalogEntry[] = [
  {
    id: "claude:opus",
    provider: "claude",
    providerLabel: "Claude",
    modelName: "opus",
    displayName: "Claude Opus",
    relativeCostMultiplier: 3.0,
    inputCostPer1MUsd: 15,
    outputCostPer1MUsd: 75,
    tier: "frontier",
  },
  {
    id: "claude:fable",
    provider: "claude",
    providerLabel: "Claude",
    modelName: "fable",
    displayName: "Claude Fable",
    relativeCostMultiplier: 2.0,
    inputCostPer1MUsd: 8,
    outputCostPer1MUsd: 40,
    tier: "frontier",
  },
  {
    id: "claude:sonnet",
    provider: "claude",
    providerLabel: "Claude",
    modelName: "sonnet",
    displayName: "Claude Sonnet",
    relativeCostMultiplier: 1.0,
    inputCostPer1MUsd: 3,
    outputCostPer1MUsd: 15,
    tier: "balanced",
  },
  {
    id: "claude:haiku",
    provider: "claude",
    providerLabel: "Claude",
    modelName: "haiku",
    displayName: "Claude Haiku",
    relativeCostMultiplier: 0.25,
    inputCostPer1MUsd: 0.8,
    outputCostPer1MUsd: 4,
    tier: "fast",
  },
  // Slugs from `codex debug models` (codex-cli 0.179, ChatGPT sign-in). Prices are estimates.
  {
    id: "codex:gpt-6.3-astra",
    provider: "codex",
    providerLabel: "OpenAI",
    modelName: "gpt-6.3-astra",
    displayName: "GPT-6.3 Astra",
    relativeCostMultiplier: 2.5,
    inputCostPer1MUsd: 10,
    outputCostPer1MUsd: 40,
    tier: "frontier",
  },
  {
    id: "codex:gpt-6.2-sol",
    provider: "codex",
    providerLabel: "OpenAI",
    modelName: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    relativeCostMultiplier: 1.0,
    inputCostPer1MUsd: 2.5,
    outputCostPer1MUsd: 10,
    tier: "balanced",
  },
  {
    id: "codex:gpt-6-luna",
    provider: "codex",
    providerLabel: "OpenAI",
    modelName: "gpt-6-luna",
    displayName: "GPT-6 Luna",
    relativeCostMultiplier: 0.2,
    inputCostPer1MUsd: 0.4,
    outputCostPer1MUsd: 1.6,
    tier: "fast",
  },
  // Gemini model families via Antigravity (`agy`). Low/Medium/High/Extra are thinking
  // levels on each model, not separate models; agy's default level is used. Google
  // publishes no per-model prices (all share one quota group), so costs are rough
  // relative estimates following antigravity.google/docs/models.md descriptions.
  {
    id: "agy:gemini-4-neon",
    provider: "agy",
    providerLabel: "Google Gemini",
    modelName: "gemini-4-neon",
    displayName: "Gemini Neon",
    relativeCostMultiplier: 1.2,
    inputCostPer1MUsd: 3.5,
    outputCostPer1MUsd: 14,
    tier: "frontier",
  },
  {
    id: "agy:gemini-4-carbon",
    provider: "agy",
    providerLabel: "Google Gemini",
    modelName: "gemini-4-carbon",
    displayName: "Gemini Carbon",
    relativeCostMultiplier: 1.0,
    inputCostPer1MUsd: 2.5,
    outputCostPer1MUsd: 10,
    tier: "frontier",
  },
  {
    id: "agy:gemini-helium",
    provider: "agy",
    providerLabel: "Google Gemini",
    modelName: "gemini-helium",
    displayName: "Gemini Helium",
    relativeCostMultiplier: 0.25,
    inputCostPer1MUsd: 0.5,
    outputCostPer1MUsd: 2,
    tier: "fast",
  },
  {
    id: "agy:gemini-4-hydrogen",
    provider: "agy",
    providerLabel: "Google Gemini",
    modelName: "gemini-4-hydrogen",
    displayName: "Gemini Hydrogen",
    relativeCostMultiplier: 0.15,
    inputCostPer1MUsd: 0.3,
    outputCostPer1MUsd: 1.2,
    tier: "fast",
  },
  {
    id: "ollama:qwen3-coder",
    provider: "ollama",
    providerLabel: "Local (Ollama)",
    modelName: "qwen3-coder",
    displayName: "Qwen3 Coder (Offline)",
    relativeCostMultiplier: 0,
    inputCostPer1MUsd: 0,
    outputCostPer1MUsd: 0,
    tier: "local",
  },
  {
    id: "ollama:llama3.2-3b",
    provider: "ollama",
    providerLabel: "Local (Ollama)",
    modelName: "llama3.2:3b",
    displayName: "Llama 3.2 3B (Offline, free)",
    relativeCostMultiplier: 0,
    inputCostPer1MUsd: 0,
    outputCostPer1MUsd: 0,
    tier: "local",
  },
];

/** Retired catalog ids -> replacements, so saved task rules and picks keep working. */
export const LEGACY_MODEL_IDS: Record<string, string> = {
  "agy:gemini-3.1-pro": "agy:gemini-4-neon",
  "agy:gemini-3-flash": "agy:gemini-4-carbon",
  "agy:gemini-3-nano": "agy:gemini-helium",
  // Briefly listed effort-suffixed ids; effort is a setting, not a model.
  "agy:gemini-4-neon-high": "agy:gemini-4-neon",
  "agy:gemini-4-carbon-medium": "agy:gemini-4-carbon",
  "agy:gemini-4-hydrogen-low": "agy:gemini-4-hydrogen",
  "codex:gpt-5.3-codex": "codex:gpt-6.3-astra",
  "codex:gpt-5.2": "codex:gpt-6.2-sol",
  "codex:gpt-5-mini": "codex:gpt-6-luna",
};

const DEFAULT_TASK_RULES: TaskModelRule[] = [
  {
    id: "task:pump_routing",
    taskKey: "pump_routing",
    label: "SMP Model Selection",
    description:
      "Runs on the first prompt of a chat to choose which model should handle the work. It selects the model; it does not run the task itself.",
    presetType: "orchestration",
    modelId: "claude:sonnet",
    locked: true,
    enabled: true,
    sortOrder: 1,
  },
  {
    id: "task:code_planning",
    taskKey: "code_planning",
    label: "Code Planning",
    description:
      "Designs architecture, step-by-step plans, and file breakdowns before editing code.",
    presetType: "planning",
    modelId: "agy:gemini-4-neon",
    locked: true,
    enabled: true,
    sortOrder: 2,
  },
  {
    id: "task:simple_coding",
    taskKey: "simple_coding",
    label: "Simple Coding",
    description:
      "Handles quick edits, small refactors, bug fixes, and boilerplate generation.",
    presetType: "coding",
    modelId: "codex:gpt-6.2-sol",
    locked: true,
    enabled: true,
    sortOrder: 3,
  },
  {
    id: "task:auto_code_review",
    taskKey: "auto_code_review",
    label: "Auto Code Review (Post-Task Set)",
    description:
      "Automatically runs after a full set of coding tasks completes to catch bugs, edge cases, and regressions.",
    presetType: "review",
    modelId: "claude:fable",
    locked: true,
    enabled: true,
    sortOrder: 4,
  },
  {
    id: "task:user_code_review",
    taskKey: "user_code_review",
    label: "User-Triggered Code Review",
    description:
      "Runs when you click Quick PR Review or manually request an on-demand diff audit.",
    presetType: "review",
    modelId: "agy:gemini-4-carbon",
    locked: true,
    enabled: true,
    sortOrder: 5,
  },
  {
    id: "task:ai_notes",
    taskKey: "ai_notes",
    label: "AI Notes Detection / Consolidation / Generation",
    description:
      "Detects project instruction files, identifies rule contradictions, and regenerates the project's master AI_TOOLING.pump.md notes.",
    presetType: "notes",
    modelId: "agy:gemini-4-carbon",
    locked: true,
    enabled: true,
    sortOrder: 6,
  },
  {
    id: "task:audio_transcription",
    taskKey: "audio_transcription",
    label: "Audio Transcription",
    description:
      "Converts recorded voice prompts or uploaded audio clips into text with free local Whisper (no AI credits).",
    presetType: "audio",
    modelId: "codex:gpt-6-luna",
    locked: true,
    enabled: true,
    sortOrder: 7,
  },
  {
    id: "task:audio_cleanup",
    taskKey: "audio_cleanup",
    label: "Dictation Cleanup",
    description:
      "Optional: fixes misheard words in dictated text using chat context. Pick a cheap model, or set cleanup to Smart/Off under Voice dictation to avoid using any AI.",
    presetType: "audio",
    modelId: "claude:haiku",
    locked: true,
    enabled: true,
    sortOrder: 8,
  },
  {
    id: "task:image_generation",
    taskKey: "image_generation",
    label: "Image Generation",
    description:
      "When a chat needs a picture, it uses this engine. Pick Nano Banana (Gemini), ChatGPT through the Codex CLI, or a code-drawn image.",
    presetType: "image",
    modelId: "agy:gemini-4-neon",
    locked: true,
    enabled: true,
    sortOrder: 9,
  },
  {
    id: "task:code_image_generation",
    taskKey: "code_image_generation",
    label: "Code Image Generation",
    description:
      "When image generation is set to \"Code-drawn image\", this model writes and runs the script that draws the picture.",
    presetType: "coding",
    modelId: "claude:sonnet",
    locked: true,
    enabled: true,
    sortOrder: 10,
  },
  // Starter user-defined tasks
  {
    id: "task:custom_deep_debug",
    taskKey: "deep_debugging",
    label: "Deep Architecture & Hard Debugging",
    description:
      "Multi-file root-cause investigation and complex state or concurrency debugging.",
    presetType: "coding",
    modelId: "claude:opus",
    locked: false,
    enabled: true,
    sortOrder: 100,
  },
  {
    id: "task:custom_test_writing",
    taskKey: "test_writing",
    label: "Test Generation & Verification",
    description:
      "Writes unit/integration tests and fixes failing assertions.",
    presetType: "testing",
    modelId: "codex:gpt-6.3-astra",
    locked: false,
    enabled: true,
    sortOrder: 101,
  },
  {
    id: "task:custom_pr_summary",
    taskKey: "pr_summary",
    label: "PR Summaries & Commit Messages",
    description:
      "Drafts concise PR descriptions, changelogs, and commit messages.",
    presetType: "docs",
    modelId: "agy:gemini-helium",
    locked: false,
    enabled: true,
    sortOrder: 102,
  },
];

export const DEFAULT_FALLBACK_GROUPS: ModelFallbackGroup[] = [
  {
    id: "fb:frontier",
    label: "Frontier reasoning",
    description:
      "Hardest planning, architecture and review work. If Fable is maxed, Opus on the same plan is tried before leaving Claude.",
    modelIds: [
      "claude:fable",
      "claude:opus",
      "codex:gpt-6.3-astra",
      "agy:gemini-4-neon",
      "claude:sonnet",
    ],
    sortOrder: 1,
  },
  {
    id: "fb:balanced",
    label: "Balanced coding",
    description: "Everyday coding and review. Sonnet first, then the equivalent mid-tier models.",
    modelIds: [
      "claude:sonnet",
      "codex:gpt-6.2-sol",
      "agy:gemini-4-carbon",
      "claude:opus",
      "agy:gemini-4-neon",
    ],
    sortOrder: 2,
  },
  {
    id: "fb:fast",
    label: "Fast & cheap",
    description: "Notes, summaries, cleanup and routing chatter. Cheapest cloud models, then local.",
    modelIds: [
      "claude:haiku",
      "codex:gpt-6-luna",
      "agy:gemini-helium",
      "agy:gemini-4-hydrogen",
      "ollama:llama3.2-3b",
    ],
    sortOrder: 3,
  },
  {
    id: "fb:local",
    label: "Local / offline",
    description: "Free models running on this machine.",
    modelIds: ["ollama:qwen3-coder", "ollama:llama3.2-3b"],
    sortOrder: 4,
  },
];

const FALLBACK_GROUPS_KEY = "model_fallback_groups";
const USAGE_FULL_PCT = 99.5;

/** "Claude Fable" -> "fable", "GPT-6.3 Astra" -> "astra": how usage limits name a model. */
function modelToken(m: ModelCatalogEntry): string {
  const words = m.displayName
    .toLowerCase()
    .replace(/\(.*\)/, "")
    .trim()
    .split(/\s+/);
  return words[words.length - 1] ?? m.modelName.toLowerCase();
}

/**
 * True when a usage limit that covers this model is full. Model-specific limits
 * ("Weekly (Fable)") only block that model; provider-wide ones ("all models") block all of
 * the provider's models; limits scoped to something else (a surface) are ignored.
 */
export function isModelOutOfUsage(
  model: ModelCatalogEntry,
  limits: PlanUsageLimit[],
  catalog: ModelCatalogEntry[] = MODEL_CATALOG,
  now = Date.now(),
): boolean {
  const siblings = catalog.filter((m) => m.provider === model.provider);
  for (const limit of limits) {
    if (limit.usedPct < USAGE_FULL_PCT) continue;
    if (limit.resetsAt !== undefined && limit.resetsAt <= now) continue;
    const label = limit.label.toLowerCase();
    const scoped = siblings.filter((m) => label.includes(modelToken(m)));
    if (scoped.length > 0) {
      if (scoped.some((m) => m.id === model.id)) return true;
      continue;
    }
    const paren = /\(([^)]+)\)/.exec(label)?.[1];
    if (paren && !/all models|all|any/.test(paren) && model.provider === "claude") continue;
    return true;
  }
  return false;
}

/** The Antigravity desktop app (the `agy` CLI may not be installed alongside it). */
export function detectAntigravityApp(): boolean {
  const candidates: string[] = [];
  const localAppData = process.env.LOCALAPPDATA;
  if (process.platform === "win32") {
    if (localAppData) {
      candidates.push(path.join(localAppData, "Programs", "antigravity", "Antigravity.exe"));
    }
    candidates.push("C:/Program Files/Antigravity/Antigravity.exe");
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Antigravity.app");
  } else {
    candidates.push("/usr/bin/antigravity", "/opt/Antigravity/antigravity");
  }
  if (candidates.some((c) => fs.existsSync(c))) return true;
  return fs.existsSync(path.join(os.homedir(), ".gemini", "antigravity"));
}

const DEFAULT_PLANS: Array<{
  provider: ProviderId;
  planName: string;
  monthlyCostUsd: number;
  utilizationPct: number;
}> = [
  {
    provider: "claude",
    planName: "Claude Max",
    monthlyCostUsd: 200,
    utilizationPct: 0,
  },
  {
    provider: "codex",
    planName: "ChatGPT Plus",
    monthlyCostUsd: 20,
    utilizationPct: 0,
  },
  {
    provider: "agy",
    planName: "Google AI Pro",
    monthlyCostUsd: 20,
    utilizationPct: 0,
  },
  {
    provider: "ollama",
    planName: "Local Offline",
    monthlyCostUsd: 0,
    utilizationPct: 0,
  },
];

// Default baseline traffic share weights when a task has no recorded ledger entries yet
const DEFAULT_TASK_WEIGHTS: Record<string, number> = {
  "task:pump_routing": 0.12,
  "task:code_planning": 0.15,
  "task:simple_coding": 0.25,
  "task:auto_code_review": 0.15,
  "task:user_code_review": 0.1,
  "task:ai_notes": 0.05,
  "task:audio_transcription": 0.03,
  "task:audio_cleanup": 0.01,
  "task:image_generation": 0.01,
  "task:code_image_generation": 0.01,
};

export class ModelRoutingManager {
  private usageCache = new Map<
    ProviderId,
    ProviderUsageResult & { checkedAt: number }
  >();

  constructor(private readonly store: PumpStore) {
    this.ensureSeeded();
  }

  private ensureSeeded(): void {
    let existingTasks = this.store.listTaskModelRules();
    let migrated = false;
    for (const t of existingTasks) {
      const replacement = LEGACY_MODEL_IDS[t.modelId];
      const def = t.locked
        ? DEFAULT_TASK_RULES.find((d) => d.taskKey === t.taskKey)
        : undefined;
      const stale =
        def && (def.label !== t.label || def.description !== t.description);
      if (replacement || stale) {
        this.store.upsertTaskModelRule({
          ...t,
          modelId: replacement ?? t.modelId,
          ...(stale ? { label: def.label, description: def.description } : {}),
        });
        migrated = true;
      }
    }
    if (migrated) existingTasks = this.store.listTaskModelRules();
    const existingKeys = new Set(existingTasks.map((t) => t.taskKey));
    for (const def of DEFAULT_TASK_RULES) {
      if (!existingKeys.has(def.taskKey)) {
        // Seed starter custom tasks only on initial empty setup; always ensure locked tasks exist
        if (def.locked || existingTasks.length === 0) {
          this.store.upsertTaskModelRule(def);
        }
      }
    }

    const existingPlans = new Map(
      this.store.listProviderPlans().map((p) => [p.provider, p]),
    );
    for (const plan of DEFAULT_PLANS) {
      if (!existingPlans.has(plan.provider)) {
        this.store.upsertProviderPlan(plan);
      }
    }
  }

  getCatalog(): ModelCatalogEntry[] {
    return MODEL_CATALOG;
  }

  getModelById(modelId: string): ModelCatalogEntry | undefined {
    const id = LEGACY_MODEL_IDS[modelId] ?? modelId;
    const exact = MODEL_CATALOG.find(
      (m) => m.id === id || m.modelName === id,
    );
    if (exact) return exact;
    const lower = id.toLowerCase();
    // Match versioned provider slugs like "claude-opus-5-5" or "gemini-4-neon-high"
    return MODEL_CATALOG.find(
      (m) =>
        lower.startsWith(`${m.modelName.toLowerCase()}-`) ||
        (m.provider === "claude" &&
          lower.startsWith(`claude-${m.modelName.toLowerCase()}`)) ||
        lower === m.displayName.toLowerCase(),
    );
  }

  /**
   * Default catalog model for a provider when a session runs on that provider
   * without an explicit same-provider routing pick (e.g. continuing an imported
   * Antigravity/Claude/Codex session).
   */
  getDefaultModelForProvider(
    provider: ProviderId,
  ): ModelCatalogEntry | undefined {
    const defaultIds: Record<ProviderId, string> = {
      agy: "agy:gemini-4-neon",
      claude: "claude:sonnet",
      codex: "codex:gpt-6.2-sol",
      ollama: "ollama:qwen3-coder",
    };
    return (
      this.getModelById(defaultIds[provider]) ??
      MODEL_CATALOG.find((m) => m.provider === provider)
    );
  }

  /**
   * Finds a model the user explicitly asked for in their prompt, e.g. "work on this with
   * gemini neon" or "use Opus". Requires an intent phrase before the name so incidental
   * mentions ("the Gemini Neon docs") don't switch models. Longest name wins.
   */
  detectModelInPrompt(prompt: string): ModelCatalogEntry | undefined {
    const text = prompt.toLowerCase().replace(/\s+/g, " ");
    const intent =
      "(?:with|using|use|via|on|through|switch(?:ing)? to|change(?: the)? model to|try|let)";
    const names = MODEL_CATALOG.flatMap((m) => {
      const display = m.displayName.toLowerCase().replace(/\s*\(.*\)\s*$/, "");
      return [{ m, name: display }];
    }).sort((a, b) => b.name.length - a.name.length);
    for (const { m, name } of names) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${intent} ${escaped}\\b`).test(text)) return m;
    }
    return undefined;
  }

  listFallbackGroups(): ModelFallbackGroup[] {
    const raw = this.store.getSetting(FALLBACK_GROUPS_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as ModelFallbackGroup[];
        if (Array.isArray(parsed)) {
          return parsed
            .map((g) => ({
              ...g,
              modelIds: g.modelIds.map((id) => LEGACY_MODEL_IDS[id] ?? id),
            }))
            .sort((a, b) => a.sortOrder - b.sortOrder);
        }
      } catch {
        // fall through to defaults
      }
    }
    return DEFAULT_FALLBACK_GROUPS;
  }

  /** Pass null to restore the built-in groups. */
  saveFallbackGroups(groups: ModelFallbackGroup[] | null): ModelFallbackGroup[] {
    if (groups === null) {
      this.store.setSetting(FALLBACK_GROUPS_KEY, "");
      return this.listFallbackGroups();
    }
    const clean = groups
      .filter((g) => g.label.trim())
      .map((g, i) => ({
        id: g.id || `fb:custom_${crypto.randomUUID().slice(0, 8)}`,
        label: g.label.trim(),
        description: g.description ?? "",
        modelIds: [...new Set(g.modelIds.filter((id) => this.getModelById(id)))],
        sortOrder: i + 1,
      }));
    this.store.setSetting(FALLBACK_GROUPS_KEY, JSON.stringify(clean));
    return this.listFallbackGroups();
  }

  /** Refreshes Claude/Codex usage when the cache is older than `maxAgeMs` (cheap calls only). */
  async refreshQuickUsage(maxAgeMs = 2 * 60_000): Promise<void> {
    const now = Date.now();
    const stale = (p: ProviderId) => now - (this.usageCache.get(p)?.checkedAt ?? 0) > maxAgeMs;
    const tasks: Array<Promise<void>> = [];
    if (stale("claude")) {
      tasks.push(
        Promise.race([
          fetchClaudeUsage().catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 4000)),
        ]).then((r) => {
          if (r) this.usageCache.set("claude", { ...r, checkedAt: Date.now() });
        }),
      );
    }
    if (stale("codex")) {
      try {
        this.usageCache.set("codex", { ...readCodexUsage(), checkedAt: now });
      } catch {
        // no codex usage data
      }
    }
    await Promise.all(tasks);
  }

  isModelAvailable(model: ModelCatalogEntry): boolean {
    const u = this.usageCache.get(model.provider);
    if (!u || u.status !== "live") return true;
    return !isModelOutOfUsage(model, u.limits);
  }

  /**
   * Picks `modelId`, or the next usable model in its fallback group(s) when it is out of
   * usage or its CLI is missing. Returns the original when nothing in the group is usable,
   * so the run fails with the provider's own message instead of silently doing nothing.
   */
  resolveWithFallback(
    modelId: string,
    isInstalled: (provider: ProviderId) => boolean,
  ): {
    model: ModelCatalogEntry | undefined;
    fallback?: NonNullable<ModelRoutingInfo["fallbackFrom"]> & { groupLabel: string };
  } {
    const wanted = this.getModelById(modelId);
    if (!wanted) return { model: undefined };
    const skipReason = (m: ModelCatalogEntry): string | null =>
      !isInstalled(m.provider)
        ? `${m.providerLabel} CLI is not installed`
        : !this.isModelAvailable(m)
          ? `${m.displayName} has hit its usage limit`
          : null;
    const reason = skipReason(wanted);
    if (!reason) return { model: wanted };
    for (const group of this.listFallbackGroups()) {
      const ids = group.modelIds.map((id) => this.getModelById(id)?.id ?? id);
      const at = ids.indexOf(wanted.id);
      if (at < 0) continue;
      for (const id of [...ids.slice(at + 1), ...ids.slice(0, at)]) {
        const candidate = this.getModelById(id);
        if (candidate && !skipReason(candidate)) {
          return {
            model: candidate,
            fallback: {
              modelId: wanted.id,
              displayName: wanted.displayName,
              reason,
              groupLabel: group.label,
            },
          };
        }
      }
    }
    return { model: wanted };
  }

  listTasks(): TaskModelRule[] {
    this.ensureSeeded();
    return this.store.listTaskModelRules();
  }

  getModelForTask(taskId: string): ModelCatalogEntry | undefined {
    const task = this.listTasks().find(
      (t) => t.id === taskId || t.taskKey === taskId,
    );
    if (!task) return undefined;
    return this.getModelById(task.modelId);
  }

  /**
   * SMP Model Selection: picks the model that will do the work for a chat's first prompt,
   * from the enabled task rules. Heavy multi-file analysis prompts escalate to a frontier
   * model (Deep Debugging / Code Planning), planning prompts go to Code Planning, and
   * everything else to Simple Coding. (The "task:pump_routing" rule's own model is the
   * selector, not the executor.)
   */
  selectModelForPrompt(prompt: string): ModelCatalogEntry | undefined {
    const tasks = this.listTasks();
    const enabled = (idOrKey: string) =>
      tasks.some(
        (t) => (t.id === idOrKey || t.taskKey === idOrKey) && t.enabled,
      );

    if (isHeavyAnalysisPrompt(prompt)) {
      for (const taskKey of ["deep_debugging", "task:code_planning", "task:auto_code_review"]) {
        if (!enabled(taskKey)) continue;
        const candidate = this.getModelForTask(taskKey);
        if (candidate?.tier === "frontier") return candidate;
      }
      const frontier = this.selectPowerfulModel(undefined, () => true);
      if (frontier) return frontier;
    }

    const planning = /\b(plan|design|architect(?:ure)?|roadmap|strategy|break ?down|approach)\b/i.test(
      prompt,
    );
    const taskId =
      planning && enabled("task:code_planning")
        ? "task:code_planning"
        : "task:simple_coding";
    return (
      this.getModelForTask(taskId) ?? this.getModelForTask("task:pump_routing")
    );
  }

  /**
   * Picks a more powerful (frontier-tier) installed and available model when a turn is
   * analyzing many files or large amounts of code on a lighter model. Returns undefined
   * when already on a frontier model or no stronger installed model is available.
   */
  selectPowerfulModel(
    currentModelId: string | undefined,
    isInstalled: (provider: ProviderId) => boolean,
  ): ModelCatalogEntry | undefined {
    const current = currentModelId ? this.getModelById(currentModelId) : undefined;
    if (current?.tier === "frontier") return undefined;

    const tasks = this.listTasks();
    const candidates: ModelCatalogEntry[] = [];
    const seen = new Set<string>();
    const addCandidate = (model: ModelCatalogEntry | undefined) => {
      if (!model || model.tier !== "frontier" || seen.has(model.id)) return;
      seen.add(model.id);
      candidates.push(model);
    };

    // 1. User's configured frontier task rules (deep debugging, planning, auto review)
    for (const key of ["deep_debugging", "task:code_planning", "task:auto_code_review"]) {
      const rule = tasks.find(
        (t) => (t.id === key || t.taskKey === key) && t.enabled,
      );
      if (rule) addCandidate(this.getModelById(rule.modelId));
    }

    // 2. Frontier fallback group order (user-customizable)
    const frontierGroup = this.listFallbackGroups().find(
      (g) => g.id === "fb:frontier",
    );
    for (const id of frontierGroup?.modelIds ?? []) {
      addCandidate(this.getModelById(id));
    }

    // 3. Any remaining frontier models in the catalog
    for (const m of MODEL_CATALOG) {
      addCandidate(m);
    }

    for (const candidate of candidates) {
      if (current && candidate.id === current.id) continue;
      if (!isInstalled(candidate.provider)) continue;
      if (!this.isModelAvailable(candidate)) continue;
      return candidate;
    }

    return undefined;
  }

  updateTask(input: {
    taskId: string;
    modelId?: string;
    label?: string;
    description?: string;
    presetType?: string;
    enabled?: boolean;
  }): TaskModelRule[] {
    const all = this.listTasks();
    const target = all.find((t) => t.id === input.taskId);
    if (!target) {
      throw new Error(`Task rule not found: ${input.taskId}`);
    }
    this.store.upsertTaskModelRule({
      ...target,
      modelId: input.modelId ?? target.modelId,
      label: target.locked ? target.label : (input.label ?? target.label),
      description: target.locked
        ? target.description
        : (input.description ?? target.description),
      presetType: input.presetType ?? target.presetType,
      enabled: input.enabled ?? target.enabled,
    });
    return this.listTasks();
  }

  addTask(input: {
    label: string;
    modelId: string;
    description?: string;
    presetType?: string;
  }): TaskModelRule[] {
    const all = this.listTasks();
    const maxSort = all.reduce((m, t) => Math.max(m, t.sortOrder), 100);
    const id = `task:custom_${crypto.randomUUID().slice(0, 8)}`;
    const taskKey = input.label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    this.store.upsertTaskModelRule({
      id,
      taskKey: `${taskKey || "custom"}_${Date.now().toString(36)}`,
      label: input.label,
      description: input.description ?? "User-defined routing rule.",
      presetType: input.presetType,
      modelId: input.modelId,
      locked: false,
      enabled: true,
      sortOrder: maxSort + 1,
    });
    return this.listTasks();
  }

  removeTask(taskId: string): TaskModelRule[] {
    this.store.deleteTaskModelRule(taskId);
    return this.listTasks();
  }

  listPlans(cliStatuses: ProviderCliStatus[]): InstalledToolPlan[] {
    this.ensureSeeded();
    const saved = new Map(
      this.store.listProviderPlans().map((p) => [p.provider, p]),
    );
    const statusMap = new Map(cliStatuses.map((s) => [s.provider, s]));

    const providers: Array<{ provider: ProviderId; displayName: string }> = [
      { provider: "claude", displayName: "Claude Code CLI" },
      { provider: "codex", displayName: "OpenAI Codex CLI" },
      { provider: "agy", displayName: "Google Antigravity CLI (agy)" },
      { provider: "ollama", displayName: "Local Offline Models (Ollama)" },
    ];

    return providers.map(({ provider, displayName }) => {
      const cli = statusMap.get(provider);
      const p = saved.get(provider);
      return {
        provider,
        ...(provider === "agy" && !(cli?.installed ?? false) && detectAntigravityApp()
          ? { appInstalled: true }
          : {}),
        displayName: cli?.displayName ?? displayName,
        installed: cli?.installed ?? provider === "ollama",
        executablePath: cli?.executablePath,
        version: cli?.version,
        planName: p?.planName ?? "Free / Pay-as-you-go",
        monthlyCostUsd: Math.round(p?.monthlyCostUsd ?? 0),
        utilizationPct: p?.utilizationPct ?? 0,
        ...this.usageFields(provider, cli?.installed ?? provider === "ollama"),
      };
    });
  }

  private usageFields(
    provider: ProviderId,
    installed: boolean,
  ): Partial<InstalledToolPlan> {
    const u = this.usageCache.get(provider);
    if (u) {
      return {
        planDetected: !!u.planName,
        usageStatus: u.status,
        usageNote: u.note,
        usageLimits: u.limits,
        usageCheckedAt: u.checkedAt,
      };
    }
    if (provider === "agy" || provider === "ollama") {
      return {
        usageStatus: "unavailable",
        usageNote: this.unavailableNote(provider, installed),
        usageLimits: [],
      };
    }
    return {};
  }

  /** Plan from agy's interactive /quota screen, cached because opening agy takes seconds. */
  private async getAgyPlan(exe: string): Promise<AgyPlanInfo | null> {
    const raw = this.store.getSetting(AGY_PLAN_CACHE_KEY);
    if (raw) {
      try {
        const cached = JSON.parse(raw) as AgyPlanInfo & { checkedAt: number };
        if (Date.now() - cached.checkedAt < AGY_PLAN_TTL_MS) return cached;
      } catch {
        // re-detect
      }
    }
    const plan = await detectAgyPlan(exe);
    if (plan) {
      this.store.setSetting(
        AGY_PLAN_CACHE_KEY,
        JSON.stringify({ ...plan, checkedAt: Date.now() }),
      );
    }
    return plan;
  }

  private unavailableNote(provider: ProviderId, installed: boolean): string {
    if (provider === "ollama") {
      return "Runs locally, so there are no usage limits to track.";
    }
    return installed
      ? "Run Refresh to query `agy usage` for your Antigravity quota."
      : "Antigravity CLI not detected.";
  }

  /**
   * Re-queries each provider's local data for live plan usage, updates the
   * detected plan name/price, and persists the combined % for cost estimates.
   */
  async refreshPlanUsage(
    cliStatuses: ProviderCliStatus[],
  ): Promise<InstalledToolPlan[]> {
    this.ensureSeeded();
    const installed = new Map(cliStatuses.map((s) => [s.provider, s.installed]));
    const now = Date.now();
    const results = new Map<ProviderId, ProviderUsageResult>();
    const [claude] = await Promise.all([fetchClaudeUsage().catch(() => null)]);
    if (claude) results.set("claude", claude);
    try {
      results.set("codex", readCodexUsage());
    } catch {
      // ignore
    }
    const agyInstalled = installed.get("agy") ?? false;
    const agyExe = cliStatuses.find((c) => c.provider === "agy")?.executablePath;
    if (agyInstalled) {
      const [usage, plan] = await Promise.all([
        fetchAgyUsage(agyExe ?? "agy").catch(() => ({
          status: "error" as const,
          limits: [],
          note: "Failed to run `agy usage`.",
        })),
        this.getAgyPlan(agyExe ?? "agy").catch(() => null),
      ]);
      results.set("agy", { ...usage, ...(plan ? describeGooglePlan(plan) : {}) });
    } else {
      results.set("agy", {
        status: "unavailable",
        limits: [],
        note: this.unavailableNote("agy", false),
      });
    }
    results.set("ollama", {
      status: "unavailable",
      limits: [],
      note: this.unavailableNote("ollama", true),
    });

    const saved = new Map(
      this.store.listProviderPlans().map((p) => [p.provider, p]),
    );
    for (const [provider, r] of results) {
      this.usageCache.set(provider, { ...r, checkedAt: now });
      const prev = saved.get(provider);
      const detectedName = r.planName;
      const live = r.status === "live";
      if (!prev && !detectedName && !live) continue;
      this.store.upsertProviderPlan({
        provider,
        planName: detectedName ?? prev?.planName ?? "Free / Pay-as-you-go",
        monthlyCostUsd: Math.round(r.monthlyCostUsd ?? prev?.monthlyCostUsd ?? 0),
        utilizationPct: live ? combineUsage(r.limits) : prev?.utilizationPct ?? 0,
      });
    }
    return this.listPlans(cliStatuses);
  }

  updatePlan(
    input: {
      provider: ProviderId;
      planName: string;
      monthlyCostUsd: number;
      utilizationPct?: number;
    },
    cliStatuses: ProviderCliStatus[],
  ): InstalledToolPlan[] {
    this.store.upsertProviderPlan({
      ...input,
      monthlyCostUsd: Math.round(input.monthlyCostUsd),
    });
    return this.listPlans(cliStatuses);
  }

  estimateCost(
    cliStatuses: ProviderCliStatus[],
    draftAssignments?: Record<string, string>,
  ): CostEstimateSummary {
    const tasks = this.listTasks();
    const plans = this.listPlans(cliStatuses);
    const planSummary = summarizePlanUsage(plans);
    const totalMonthlyPlanBudgetUsd = planSummary.totalMonthlyCostUsd;

    // 30-day ledger entries (tracked for token/turn counts only; pay-as-you-go
    // API costs reported by CLIs are excluded from subscription utilization spend)
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const ledger = this.store.listUsage(thirtyDaysAgo);

    const ledgerByTask = new Map<string, { tokens: number; turns: number }>();
    for (const row of ledger) {
      const prev = ledgerByTask.get(row.taskId) ?? {
        tokens: 0,
        turns: 0,
      };
      prev.tokens += row.tokensUsed;
      prev.turns += 1;
      ledgerByTask.set(row.taskId, prev);
    }

    // Plan utilization spend per provider (e.g. 10% of $200 Claude plan = $20)
    const planSpendByProvider = new Map<ProviderId, number>();
    for (const plan of plans) {
      planSpendByProvider.set(
        plan.provider,
        (plan.monthlyCostUsd * Math.max(0, Math.min(100, plan.utilizationPct))) /
          100,
      );
    }

    // Group tasks by current provider to attribute plan utilization proportionally
    const weightByProvider = new Map<ProviderId, number>();
    for (const task of tasks) {
      const model = this.getModelById(task.modelId);
      const prov = model?.provider ?? "claude";
      const w = DEFAULT_TASK_WEIGHTS[task.id] ?? 0.05;
      weightByProvider.set(prov, (weightByProvider.get(prov) ?? 0) + w);
    }

    let currentEstimatedSpendUsd = 0;
    let projectedSpendUsd = 0;
    const rawBreakdown: Array<{
      task: TaskModelRule;
      effectiveModelId: string;
      tokensUsed: number;
      turnsCount: number;
      currentCost: number;
      projectedCost: number;
    }> = [];

    for (const task of tasks) {
      const currentModel = this.getModelById(task.modelId);
      const currentProv = currentModel?.provider ?? "claude";
      const ledgerStats = ledgerByTask.get(task.id) ?? {
        tokens: 0,
        turns: 0,
      };

      const provPlanSpend = planSpendByProvider.get(currentProv) ?? 0;
      const provTotalWeight = weightByProvider.get(currentProv) || 1;
      const taskWeight = DEFAULT_TASK_WEIGHTS[task.id] ?? 0.05;
      const currentCost = provPlanSpend * (taskWeight / provTotalWeight);

      const draftModelId = draftAssignments?.[task.id] ?? task.modelId;
      const draftModel = this.getModelById(draftModelId);

      let projectedCost = currentCost;
      if (draftModelId !== task.modelId && currentModel && draftModel) {
        const curMult = Math.max(0.05, currentModel.relativeCostMultiplier);
        const newMult = draftModel.relativeCostMultiplier;
        // If current cost was 0 (fresh install with 0% utilization), show baseline monthly projection delta
        const baseForDelta =
          currentCost > 0 ? currentCost : taskWeight * 25 * curMult;
        projectedCost =
          currentCost > 0
            ? currentCost * (newMult / curMult)
            : baseForDelta * (newMult / curMult) - baseForDelta;
        if (currentCost === 0) {
          // Keep current at 0 while showing clean positive/negative delta
          projectedCost = Math.max(0, currentCost + (newMult - curMult) * taskWeight * 25);
        }
      }

      currentEstimatedSpendUsd += currentCost;
      projectedSpendUsd += projectedCost;
      rawBreakdown.push({
        task,
        effectiveModelId: draftModelId,
        tokensUsed: ledgerStats.tokens,
        turnsCount: ledgerStats.turns,
        currentCost,
        projectedCost,
      });
    }

    // Include utilization from any paid provider that has no task rules routed to it
    // so Current spend always matches total utilized subscription cost.
    for (const [prov, spend] of planSpendByProvider) {
      if (spend > 0 && !weightByProvider.has(prov)) {
        currentEstimatedSpendUsd += spend;
        projectedSpendUsd += spend;
      }
    }

    const totalForShare = projectedSpendUsd > 0 ? projectedSpendUsd : 1;
    const breakdown: TaskCostBreakdown[] = rawBreakdown.map((r) => ({
      taskId: r.task.id,
      taskLabel: r.task.label,
      modelId: r.effectiveModelId,
      tokensUsed: r.tokensUsed,
      turnsCount: r.turnsCount,
      sharePct:
        projectedSpendUsd > 0
          ? Math.round((r.projectedCost / totalForShare) * 1000) / 10
          : 0,
      estimatedCostUsd: Math.round(r.projectedCost * 100) / 100,
    }));

    const deltaUsd = Math.round((projectedSpendUsd - currentEstimatedSpendUsd) * 100) / 100;
    const deltaPct =
      currentEstimatedSpendUsd > 0
        ? Math.round((deltaUsd / currentEstimatedSpendUsd) * 1000) / 10
        : 0;

    return {
      totalMonthlyPlanBudgetUsd,
      planUsedUsd: planSummary.usedUsd,
      planUtilizationPct: planSummary.weightedUtilizationPct,
      currentEstimatedSpendUsd: Math.round(currentEstimatedSpendUsd * 100) / 100,
      projectedSpendUsd: Math.round(projectedSpendUsd * 100) / 100,
      deltaUsd,
      deltaPct,
      breakdown,
    };
  }
}
