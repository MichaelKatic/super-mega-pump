import { describe, expect, it } from "vitest";
import { parseAntigravityStreamLine } from "../providers/antigravityAdapter.js";
import { parseCodexStreamLine } from "../providers/codexAdapter.js";
import {
  createClaudeStreamState,
  formatClaudeStreamEvent,
} from "../providers/streamFormat.js";

describe("parseCodexStreamLine", () => {
  it("parses thread.started into external_session and session_started", () => {
    const events = parseCodexStreamLine(
      JSON.stringify({ type: "thread.started", thread_id: "thr_123" }),
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({
      type: "external_session",
      payload: { sessionId: "thr_123" },
    });
    expect(events[1]?.eventType).toBe("session_started");
  });

  it("parses command_execution and file_change items", () => {
    const started = parseCodexStreamLine(
      JSON.stringify({
        type: "item.started",
        item: { id: "cmd_1", type: "command_execution", command: "pnpm test" },
      }),
    );
    expect(started[0]?.eventType).toBe("tool_call");
    expect(started[0]?.payload.toolName).toBe("Bash");

    const fileDone = parseCodexStreamLine(
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "fc_1",
          type: "file_change",
          status: "completed",
          changes: [{ path: "src/index.ts", kind: "update" }],
        },
      }),
    );
    expect(fileDone.map((e) => e.eventType)).toEqual([
      "files_touched",
      "tool_result",
    ]);
    expect(fileDone[0]?.payload.files).toEqual(["src/index.ts"]);
  });

  it("parses turn.completed with token usage", () => {
    const events = parseCodexStreamLine(
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 120, output_tokens: 45, cached_input_tokens: 30 },
      }),
    );
    expect(events.map((e) => e.eventType)).toEqual([
      "usage",
      "session_completed",
    ]);
    expect(events[0]?.payload).toMatchObject({
      inputTokens: 120,
      outputTokens: 45,
      cacheReadTokens: 30,
    });
  });
});

describe("parseAntigravityStreamLine", () => {
  it("parses NDJSON events and falls back to plain text", () => {
    const jsonEvents = parseAntigravityStreamLine(
      JSON.stringify({
        type: "text_delta",
        session_id: "agy_42",
        text: "Hello from AGY",
      }),
    );
    expect(jsonEvents[0]).toEqual({
      type: "external_session",
      payload: { sessionId: "agy_42" },
    });
    expect(jsonEvents[1]?.eventType).toBe("text_delta");

    const plain = parseAntigravityStreamLine("raw line output");
    expect(plain[0]?.eventType).toBe("text_delta");
    expect(plain[0]?.payload.text).toBe("raw line output\n");
  });
});

describe("formatClaudeStreamEvent", () => {
  it("serializes normalized SMP events into Claude stream-json wire format", () => {
    const state = createClaudeStreamState("codex", "gpt-5.3-codex", "thr_99");

    const init = formatClaudeStreamEvent("session_started", {}, state);
    expect(init).toMatchObject({
      type: "system",
      subtype: "init",
      session_id: "thr_99",
      model: "gpt-5.3-codex",
      smp_provider: "codex",
    });

    const delta = formatClaudeStreamEvent("text_delta", { text: "Hi " }, state);
    expect(delta).toMatchObject({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        delta: { type: "text_delta", text: "Hi " },
      },
    });

    expect(
      formatClaudeStreamEvent(
        "usage",
        { inputTokens: 10, outputTokens: 5 },
        state,
      ),
    ).toBeNull();
    expect(
      formatClaudeStreamEvent("answer", { value: { ok: true } }, state),
    ).toBeNull();

    const result = formatClaudeStreamEvent(
      "session_completed",
      { subtype: "success", isError: false },
      state,
    );
    expect(result).toMatchObject({
      type: "result",
      is_error: false,
      session_id: "thr_99",
      result: "Hi ",
      usage: { input_tokens: 10, output_tokens: 5 },
      structured_output: { ok: true },
    });
  });
});
