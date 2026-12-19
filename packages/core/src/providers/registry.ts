import type {
  ProviderCliStatus,
  ProviderId,
} from "@pump/shared";
import { AntigravityAdapter } from "./antigravityAdapter.js";
import { ClaudeCodeAdapter } from "./claudeAdapter.js";
import { CodexAdapter } from "./codexAdapter.js";
import { OllamaAdapter } from "./ollamaAdapter.js";
import type { ProviderAdapter } from "./types.js";

export const DEFAULT_PROVIDER_ORDER: readonly ProviderId[] = [
  "claude",
  "codex",
  "agy",
  "ollama",
];

export function createDefaultAdapters(): Map<ProviderId, ProviderAdapter> {
  const adapters: ProviderAdapter[] = [
    new ClaudeCodeAdapter(),
    new CodexAdapter(),
    new AntigravityAdapter(),
    new OllamaAdapter(),
  ];
  return new Map(adapters.map((a) => [a.provider, a]));
}

export async function detectAllProviders(options?: {
  includeAuth?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<ProviderCliStatus[]> {
  const adapters = createDefaultAdapters();
  const includeAuth = options?.includeAuth ?? false;
  const env = options?.env ?? process.env;

  return Promise.all(
    DEFAULT_PROVIDER_ORDER.map(async (id) => {
      const adapter = adapters.get(id)!;
      const status = await adapter.detectCli();
      if (includeAuth && adapter.checkAuth) {
        const auth = await adapter.checkAuth(null, env);
        return { ...status, auth };
      }
      return status;
    }),
  );
}

export async function resolveProviderAdapter(
  requested: ProviderId | "auto" | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProviderAdapter> {
  const adapters = createDefaultAdapters();
  if (requested && requested !== "auto") {
    const found = adapters.get(requested);
    if (!found) {
      throw new Error(`Unknown provider: ${requested}`);
    }
    return found;
  }

  const statuses = await detectAllProviders({ includeAuth: true, env });
  const signedInInstalled = statuses.find((s) => s.installed && s.auth?.signedIn);
  if (signedInInstalled) {
    return adapters.get(signedInInstalled.provider)!;
  }
  const anyInstalled = statuses.find((s) => s.installed);
  if (anyInstalled) {
    return adapters.get(anyInstalled.provider)!;
  }
  return adapters.get("claude")!;
}
