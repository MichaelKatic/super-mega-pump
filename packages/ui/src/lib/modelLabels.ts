import type { ModelCatalogEntry, OriginTool } from "@pump/shared";

const PROVIDER_DEFAULT_MODEL_NAMES: Record<string, string> = {
  agy: "Gemini Neon",
  gemini: "Gemini Neon",
  antigravity: "Gemini Neon",
  gemini_cli: "Gemini Neon",
  claude: "Claude Sonnet",
  claude_code: "Claude Sonnet",
  codex: "GPT-6.2 Sol",
  openai: "GPT-6.2 Sol",
  ollama: "Qwen3 Coder (Offline)",
};

/**
 * Resolves a human-readable model name (e.g. "Gemini Neon", "Claude Opus", "GPT-6.2 Sol")
 * from an explicit model identifier, falling back to the provider's default model name
 * rather than a bare provider label.
 */
export function resolveModelDisplayLabel(
  model?: string | null,
  provider?: string | null,
  origin?: OriginTool | null,
  catalog?: ModelCatalogEntry[],
): string {
  const raw = model?.trim();
  if (raw) {
    const lower = raw.toLowerCase();
    if (catalog && catalog.length > 0) {
      const exact = catalog.find(
        (m) =>
          m.id.toLowerCase() === lower ||
          m.modelName.toLowerCase() === lower ||
          m.displayName.toLowerCase() === lower,
      );
      if (exact) return exact.displayName;
      const prefixed = catalog.find(
        (m) =>
          lower.startsWith(`${m.modelName.toLowerCase()}-`) ||
          (m.provider === "claude" &&
            lower.startsWith(`claude-${m.modelName.toLowerCase()}`)),
      );
      if (prefixed) return prefixed.displayName;
    }
    if (lower.includes("gemini-4-neon") || /\bneon\b/.test(lower)) return "Gemini Neon";
    if (lower.includes("gemini-4-carbon") || /\bcarbon\b/.test(lower)) return "Gemini Carbon";
    if (lower.includes("gemini-helium") || /\bhelium\b/.test(lower)) return "Gemini Helium";
    if (lower.includes("gemini-4-hydrogen") || /\bhydrogen\b/.test(lower)) return "Gemini Hydrogen";
    if (lower.includes("claude-opus") || lower === "opus") return "Claude Opus";
    if (lower.includes("claude-fable") || lower === "fable") return "Claude Fable";
    if (lower.includes("claude-sonnet") || lower === "sonnet") return "Claude Sonnet";
    if (lower.includes("claude-haiku") || lower === "haiku") return "Claude Haiku";
    if (lower.includes("gpt-6.3-astra")) return "GPT-6.3 Astra";
    if (lower.includes("gpt-6.2-sol")) return "GPT-6.2 Sol";
    if (lower.includes("gpt-6-luna")) return "GPT-6 Luna";
    return raw;
  }

  const prov = (provider ?? "").toLowerCase();
  if (prov && PROVIDER_DEFAULT_MODEL_NAMES[prov]) {
    return PROVIDER_DEFAULT_MODEL_NAMES[prov]!;
  }
  const orig = (origin ?? "").toLowerCase();
  if (orig && PROVIDER_DEFAULT_MODEL_NAMES[orig]) {
    return PROVIDER_DEFAULT_MODEL_NAMES[orig]!;
  }
  return "Claude Sonnet";
}
