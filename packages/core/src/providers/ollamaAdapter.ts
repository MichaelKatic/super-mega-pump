import fs from "node:fs";
import type {
  AccountProfile,
  ProviderAuthStatus,
  ProviderCapabilities,
  ProviderCliStatus,
} from "@pump/shared";
import type {
  ProviderAdapter,
  ProviderTurnHandle,
  ProviderTurnOptions,
} from "./types.js";

function resolveOllamaHost(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.OLLAMA_HOST?.trim() || "http://127.0.0.1:11434";
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

export class OllamaAdapter implements ProviderAdapter {
  readonly provider = "ollama" as const;
  readonly displayName = "Ollama (Local)";
  readonly supportedInMilestone1 = true;
  readonly supported = true;
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    resume: false,
    structuredOutput: true,
    mcpConfig: false,
    authCheck: true,
  };

  async detectCli(): Promise<ProviderCliStatus> {
    const host = resolveOllamaHost();
    try {
      const res = await fetch(`${host}/api/tags`, {
        signal: AbortSignal.timeout(400),
      });
      if (!res.ok) {
        return {
          provider: this.provider,
          displayName: this.displayName,
          installed: false,
          supportedInMilestone1: true,
          supported: true,
          capabilities: this.capabilities,
        };
      }
      const data = (await res.json()) as { models?: Array<{ name: string }> };
      const count = Array.isArray(data.models) ? data.models.length : 0;
      return {
        provider: this.provider,
        displayName: this.displayName,
        installed: true,
        executablePath: host,
        version: `${count} model${count === 1 ? "" : "s"}`,
        supportedInMilestone1: true,
        supported: true,
        capabilities: this.capabilities,
      };
    } catch {
      return {
        provider: this.provider,
        displayName: this.displayName,
        installed: false,
        supportedInMilestone1: true,
        supported: true,
        capabilities: this.capabilities,
      };
    }
  }

  async checkAuth(
    _account: AccountProfile | null,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<ProviderAuthStatus> {
    const host = resolveOllamaHost(env);
    try {
      const res = await fetch(`${host}/api/tags`, {
        signal: AbortSignal.timeout(1500),
      });
      return res.ok
        ? { signedIn: true, account: "local", detail: host }
        : { signedIn: false, detail: `Ollama unreachable at ${host}` };
    } catch {
      return { signedIn: false, detail: `Ollama not running at ${host}` };
    }
  }

  getLoginCommand(_account: AccountProfile | null): string[] {
    return ["ollama", "serve"];
  }

  startTurn(options: ProviderTurnOptions): ProviderTurnHandle {
    const controller = new AbortController();
    let interrupted = false;
    let finished = false;
    const host = resolveOllamaHost(options.env);
    const model = options.model || "qwen2.5-coder:14b";

    const messages: Array<{ role: "system" | "user"; content: string }> = [];
    const systemParts: string[] = [];
    if (options.systemPromptFile && fs.existsSync(options.systemPromptFile)) {
      try {
        systemParts.push(fs.readFileSync(options.systemPromptFile, "utf8").trim());
      } catch {
        // ignore
      }
    }
    if (options.toolPolicy?.systemPromptNotice) {
      systemParts.push(options.toolPolicy.systemPromptNotice);
    }
    if (systemParts.length > 0) {
      messages.push({ role: "system", content: systemParts.join("\n\n") });
    }
    messages.push({ role: "user", content: options.prompt });

    let format: unknown = undefined;
    if (options.jsonSchema) {
      try {
        format = JSON.parse(options.jsonSchema);
      } catch {
        format = "json";
      }
    }

    const run = async () => {
      try {
        options.callbacks.onEvent("session_started", {
          subtype: "init",
          model,
          sessionId: options.externalSessionId ?? null,
        });

        const res = await fetch(`${host}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            ...(format ? { format } : {}),
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          const text = await res.text().catch(() => "");
          options.callbacks.onEvent("error", {
            message: `Ollama request failed (${res.status}): ${text || res.statusText}`,
          });
          if (!finished) {
            finished = true;
            options.callbacks.onExit(1, interrupted);
          }
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let fullText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            let chunk: Record<string, unknown>;
            try {
              chunk = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            const msg = chunk.message as Record<string, unknown> | undefined;
            if (msg && typeof msg.content === "string" && msg.content.length > 0) {
              fullText += msg.content;
              options.callbacks.onEvent("text_delta", { text: msg.content });
            }
            if (chunk.done === true) {
              options.callbacks.onEvent("usage", {
                inputTokens:
                  typeof chunk.prompt_eval_count === "number"
                    ? chunk.prompt_eval_count
                    : 0,
                outputTokens:
                  typeof chunk.eval_count === "number" ? chunk.eval_count : 0,
                totalCostUsd: 0,
              });
            }
          }
        }

        if (fullText) {
          options.callbacks.onEvent("assistant_message", { text: fullText });
          if (options.jsonSchema) {
            try {
              options.callbacks.onEvent("answer", { value: JSON.parse(fullText) });
            } catch {
              // ignore
            }
          }
        }

        options.callbacks.onEvent("session_completed", {
          subtype: "success",
          isError: false,
          resultText: fullText,
        });

        if (!finished) {
          finished = true;
          options.callbacks.onExit(0, interrupted);
        }
      } catch (err) {
        if (!interrupted) {
          options.callbacks.onEvent("error", {
            message: `Ollama stream error: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
        if (!finished) {
          finished = true;
          options.callbacks.onExit(interrupted ? 0 : 1, interrupted);
        }
      }
    };

    void run();

    return {
      respondControlRequest() {},
      async pause() {
        interrupted = true;
        controller.abort();
      },
      abort() {
        interrupted = true;
        controller.abort();
      },
    };
  }
}

export function createOllamaAdapter(): ProviderAdapter {
  return new OllamaAdapter();
}
