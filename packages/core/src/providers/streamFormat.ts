import type { NormalizedEventType, ProviderId } from "@pump/shared";

export interface ClaudeStreamSerializerState {
  sessionId: string | null;
  provider: ProviderId;
  model: string | null;
  lastUsage: Record<string, unknown> | null;
  lastAnswer: unknown;
  collectedText: string;
}

export function createClaudeStreamState(
  provider: ProviderId,
  model?: string,
  sessionId?: string | null,
): ClaudeStreamSerializerState {
  return {
    sessionId: sessionId ?? null,
    provider,
    model: model ?? null,
    lastUsage: null,
    lastAnswer: undefined,
    collectedText: "",
  };
}

/**
 * Formats a normalized SMP event into a Claude Code `--output-format stream-json`
 * compatible NDJSON object so existing Claude CLI parsers (e.g. Booterly) work drop-in.
 */
export function formatClaudeStreamEvent(
  eventType: NormalizedEventType,
  payload: Record<string, unknown>,
  state: ClaudeStreamSerializerState,
): Record<string, unknown> | null {
  if (typeof payload.sessionId === "string" && payload.sessionId) {
    state.sessionId = payload.sessionId;
  }
  if (typeof payload.model === "string" && payload.model) {
    state.model = payload.model;
  }

  switch (eventType) {
    case "session_started":
      return {
        type: "system",
        subtype: payload.subtype ?? "init",
        session_id: state.sessionId ?? `smp-${state.provider}-${Date.now()}`,
        model: state.model ?? state.provider,
        smp_provider: state.provider,
      };

    case "text_delta": {
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text) return null;
      state.collectedText += text;
      return {
        type: "stream_event",
        session_id: state.sessionId ?? undefined,
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text },
        },
      };
    }

    case "thinking_delta": {
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text) return null;
      return {
        type: "stream_event",
        session_id: state.sessionId ?? undefined,
        event: {
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: text },
        },
      };
    }

    case "assistant_message": {
      const text = typeof payload.text === "string" ? payload.text : "";
      if (!text) return null;
      state.collectedText = text;
      return {
        type: "assistant",
        session_id: state.sessionId ?? undefined,
        message: {
          role: "assistant",
          model: state.model ?? state.provider,
          content: [{ type: "text", text }],
        },
      };
    }

    case "tool_call":
      return {
        type: "assistant",
        session_id: state.sessionId ?? undefined,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: typeof payload.toolId === "string" ? payload.toolId : `tool-${Date.now()}`,
              name: typeof payload.toolName === "string" ? payload.toolName : "tool",
              input:
                payload.input && typeof payload.input === "object"
                  ? payload.input
                  : {},
            },
          ],
        },
      };

    case "tool_result":
      return {
        type: "user",
        session_id: state.sessionId ?? undefined,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: typeof payload.toolId === "string" ? payload.toolId : "",
              content: typeof payload.content === "string" ? payload.content : "",
              is_error: Boolean(payload.isError),
            },
          ],
        },
      };

    case "usage":
      state.lastUsage = {
        input_tokens: typeof payload.inputTokens === "number" ? payload.inputTokens : 0,
        output_tokens: typeof payload.outputTokens === "number" ? payload.outputTokens : 0,
        cache_read_input_tokens:
          typeof payload.cacheReadTokens === "number" ? payload.cacheReadTokens : 0,
        cache_creation_input_tokens:
          typeof payload.cacheCreationTokens === "number" ? payload.cacheCreationTokens : 0,
      };
      return null;

    case "answer":
      state.lastAnswer = payload.value;
      return null;

    case "session_completed":
      return {
        type: "result",
        subtype: payload.subtype ?? "success",
        is_error: Boolean(payload.isError),
        session_id: state.sessionId ?? undefined,
        result:
          typeof payload.resultText === "string"
            ? payload.resultText
            : state.collectedText,
        ...(state.lastUsage ? { usage: state.lastUsage } : {}),
        ...(state.lastAnswer !== undefined
          ? { structured_output: state.lastAnswer }
          : {}),
        ...(typeof payload.durationMs === "number"
          ? { duration_ms: payload.durationMs }
          : {}),
        ...(typeof payload.totalCostUsd === "number"
          ? { total_cost_usd: payload.totalCostUsd }
          : {}),
      };

    case "error":
      return {
        type: "result",
        subtype: "error",
        is_error: true,
        session_id: state.sessionId ?? undefined,
        result: typeof payload.message === "string" ? payload.message : "Unknown error",
      };

    default:
      return null;
  }
}
