import { describe, expect, it } from "vitest";
import type { JournalEvent } from "@pump/shared";
import { buildDisplayItems } from "../components/SessionCanvas.js";
import { resolveModelDisplayLabel } from "../lib/modelLabels.js";

function makeEv(
  seq: number,
  type: JournalEvent["type"],
  payload: Record<string, unknown>,
): JournalEvent {
  return {
    id: seq,
    sessionId: "sess-1",
    seq,
    type,
    payload,
    createdAt: 1_700_000_000_000 + seq * 1000,
  };
}

describe("Tool call provider & model attribution", () => {
  it("propagates provider and model from tool_call and session_started events", () => {
    const events: JournalEvent[] = [
      makeEv(1, "user_message", { text: "Check the sidebar" }),
      makeEv(2, "session_started", { model: "GPT-6.2 Sol", provider: "codex" }),
      makeEv(3, "tool_call", {
        toolName: "read_file",
        input: { Path: "Sidebar.tsx" },
      }),
      makeEv(4, "tool_result", { content: "ok" }),
      makeEv(5, "tool_call", {
        toolName: "read_file",
        input: { Path: "usePumpStore.ts" },
        provider: "claude",
        model: "Claude Opus",
      }),
      makeEv(6, "tool_result", { content: "ok" }),
    ];

    const items = buildDisplayItems(events);
    const tools = items.filter((i) => i.kind === "tool");
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({
      provider: "codex",
      model: "GPT-6.2 Sol",
    });
    expect(tools[1]).toMatchObject({
      provider: "claude",
      model: "Claude Opus",
    });
  });

  it("resolves actual model names instead of generic provider names", () => {
    expect(resolveModelDisplayLabel("gemini-4-neon", "agy")).toBe("Gemini Neon");
    expect(resolveModelDisplayLabel("claude-opus-5-5", "claude")).toBe("Claude Opus");
    expect(resolveModelDisplayLabel("gpt-6.2-sol", "codex")).toBe("GPT-6.2 Sol");
    // Even when older events only stored provider="agy", show the concrete model name
    expect(resolveModelDisplayLabel(undefined, "agy", "antigravity")).toBe("Gemini Neon");
    expect(resolveModelDisplayLabel(undefined, "claude", "claude_code")).toBe("Claude Sonnet");
    expect(resolveModelDisplayLabel(undefined, "codex", "codex")).toBe("GPT-6.2 Sol");
  });
});
