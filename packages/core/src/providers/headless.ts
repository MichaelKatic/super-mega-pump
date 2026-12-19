import type { NormalizedEventType, ProviderId } from "@pump/shared";
import { resolveProviderAdapter } from "./registry.js";
import type { ProviderToolPolicyFlags, ProviderTurnHandle } from "./types.js";

export interface HeadlessTurnOptions {
  prompt: string;
  cwd?: string;
  provider?: ProviderId | "auto";
  model?: string;
  resumeSessionId?: string | null;
  permissionMode?: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions";
  extraDirs?: string[];
  jsonSchema?: string;
  systemPromptFile?: string;
  disableTools?: boolean;
  noSessionPersistence?: boolean;
  toolPolicy?: ProviderToolPolicyFlags;
  env?: NodeJS.ProcessEnv;
  onEvent?: (type: NormalizedEventType, payload: Record<string, unknown>) => void;
  onExternalSessionId?: (sessionId: string) => void;
  onHandle?: (handle: ProviderTurnHandle) => void;
}

export interface HeadlessTurnResult {
  provider: ProviderId;
  model: string | null;
  sessionId: string | null;
  exitCode: number | null;
  interrupted: boolean;
  text: string;
  answer?: unknown;
  usage?: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    totalCostUsd?: number | null;
  };
  touchedFiles: string[];
  errors: string[];
}

/**
 * Runs a single turn directly against any installed provider adapter without
 * requiring Electron, SQLite, or the background daemon. Ideal for CLI (`smp`),
 * MCP server (`smp mcp`), CI, and remote AWS hosts (e.g. Booterly).
 */
export async function runAdapterTurn(
  options: HeadlessTurnOptions,
): Promise<HeadlessTurnResult> {
  const env = options.env ?? process.env;
  const adapter = await resolveProviderAdapter(options.provider, env);

  let sessionId: string | null = options.resumeSessionId ?? null;
  let model: string | null = options.model ?? null;
  let streamedText = "";
  let finalAssistantText = "";
  let answer: unknown = undefined;
  let usage: HeadlessTurnResult["usage"] = undefined;
  const touchedFiles = new Set<string>();
  const errors: string[] = [];

  return new Promise<HeadlessTurnResult>((resolve) => {
    const handle = adapter.startTurn({
      cwd: options.cwd ?? process.cwd(),
      prompt: options.prompt,
      externalSessionId: options.resumeSessionId ?? null,
      account: null,
      env,
      model: options.model,
      permissionMode: options.permissionMode,
      toolPolicy: options.toolPolicy,
      extraDirs: options.extraDirs,
      jsonSchema: options.jsonSchema,
      systemPromptFile: options.systemPromptFile,
      disableTools: options.disableTools,
      noSessionPersistence: options.noSessionPersistence,
      callbacks: {
        onExternalSessionId(sid) {
          sessionId = sid;
          options.onExternalSessionId?.(sid);
        },
        onEvent(type, payload) {
          if (type === "session_started" && typeof payload.model === "string") {
            model = payload.model;
          } else if (type === "text_delta" && typeof payload.text === "string") {
            streamedText += payload.text;
          } else if (
            type === "assistant_message" &&
            typeof payload.text === "string"
          ) {
            finalAssistantText = payload.text;
          } else if (type === "answer") {
            answer = payload.value;
          } else if (type === "usage") {
            usage = {
              inputTokens:
                typeof payload.inputTokens === "number" ? payload.inputTokens : 0,
              outputTokens:
                typeof payload.outputTokens === "number" ? payload.outputTokens : 0,
              cacheReadTokens:
                typeof payload.cacheReadTokens === "number"
                  ? payload.cacheReadTokens
                  : undefined,
              totalCostUsd:
                typeof payload.totalCostUsd === "number"
                  ? payload.totalCostUsd
                  : null,
            };
          } else if (type === "files_touched" && Array.isArray(payload.files)) {
            for (const f of payload.files) {
              if (typeof f === "string") touchedFiles.add(f);
            }
          } else if (type === "error" && typeof payload.message === "string") {
            errors.push(payload.message);
          }

          options.onEvent?.(type, payload);
        },
        onExit(code, interrupted) {
          resolve({
            provider: adapter.provider,
            model,
            sessionId,
            exitCode: code,
            interrupted,
            text: finalAssistantText || streamedText,
            ...(answer !== undefined ? { answer } : {}),
            ...(usage ? { usage } : {}),
            touchedFiles: Array.from(touchedFiles),
            errors,
          });
        },
      },
    });

    options.onHandle?.(handle);
  });
}
