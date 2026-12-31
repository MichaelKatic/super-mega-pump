import { describe, expect, it } from "vitest";
import type { JournalEvent } from "@pump/shared";
import { resolveAiBrand } from "../components/OriginIcon.js";
import {
  findCurrentTurnStartedAt,
  hasActiveTrailingToolGroup,
  resolveLiveActivityDisplay,
} from "../lib/liveActivity.js";
import type { WorkGroupDisplayItem } from "../lib/workGroups.js";

function makeEv(
  seq: number,
  type: JournalEvent["type"],
  payload: Record<string, unknown>,
  createdAt = 1_700_000_000_000 + seq * 1000,
): JournalEvent {
  return {
    id: seq,
    sessionId: "sess-1",
    seq,
    type,
    payload,
    createdAt,
  };
}

describe("resolveLiveActivityDisplay", () => {
  it("falls back to the active Gemini model/provider instead of default Claude when liveActivity is missing after a chat_ref", () => {
    const events: JournalEvent[] = [
      makeEv(1, "user_message", { text: "Check model grouping" }, 10_000),
      makeEv(
        2,
        "session_started",
        { model: "Gemini Neon", provider: "agy" },
        11_000,
      ),
      makeEv(
        3,
        "tool_call",
        { toolName: "run_command", model: "Gemini Neon", provider: "agy" },
        12_000,
      ),
      makeEv(4, "chat_reference", { sessionId: "other-1", title: "Detect Installed Agent CLIs" }, 13_000),
      makeEv(5, "tool_result", { content: "ok" }, 14_000),
    ];
    const doneGroup: WorkGroupDisplayItem = {
      kind: "tool_group",
      key: "tool-group-ev-3",
      entries: [
        {
          kind: "tool",
          key: "ev-3",
          toolName: "run_command",
          input: {},
          result: "ok",
          model: "Gemini Neon",
          provider: "agy",
        },
      ],
    };

    const res = resolveLiveActivityDisplay({
      sessionStatus: "running",
      sessionProvider: "claude", // default provider for newly created SMP chats
      sessionUpdatedAt: 1_000, // stale session updatedAt from much earlier
      liveActivity: undefined,
      lastSessionModel: undefined,
      selectedModelId: "auto",
      modelCatalog: [],
      events,
      visibleItems: [
        { kind: "user" },
        doneGroup,
        { kind: "chat_ref" },
      ],
    });

    expect(res.show).toBe(true);
    expect(res.model).toBe("Gemini Neon");
    expect(res.provider).toBe("agy");
    expect(res.label).toBe("Thinking · Gemini Neon");
    expect(res.startedAt).toBe(11_000);
    expect(
      resolveAiBrand({
        origin: "pump",
        provider: res.provider,
        model: res.model,
      }),
    ).toBe("gemini");
  });

  it("hides LiveAiActivityRow while a tool_group followed by chat_ref still has an unfinished tool", () => {
    const runningGroup: WorkGroupDisplayItem = {
      kind: "tool_group",
      key: "tool-group-ev-3",
      entries: [
        {
          kind: "tool",
          key: "ev-3",
          toolName: "run_command",
          input: {},
          result: undefined,
          model: "Gemini Neon",
          provider: "agy",
        },
      ],
    };

    expect(
      hasActiveTrailingToolGroup([
        { kind: "user" },
        runningGroup,
        { kind: "chat_ref" },
      ]),
    ).toBe(true);

    const res = resolveLiveActivityDisplay({
      sessionStatus: "running",
      sessionProvider: "claude",
      liveActivity: undefined,
      modelCatalog: [],
      events: [
        makeEv(1, "user_message", { text: "Read chat" }),
        makeEv(2, "tool_call", { toolName: "run_command", model: "Gemini Neon", provider: "agy" }),
      ],
      visibleItems: [{ kind: "user" }, runningGroup, { kind: "chat_ref" }],
    });

    expect(res.show).toBe(false);
  });

  it("preserves explicit liveActivity label, model, routing, and startedAt when present", () => {
    const res = resolveLiveActivityDisplay({
      sessionStatus: "running",
      sessionProvider: "claude",
      sessionUpdatedAt: 5_000,
      liveActivity: {
        label: "Equipping GPT-6.2 Sol",
        model: "GPT-6.2 Sol",
        startedAt: 25_000,
        candidates: ["claude", "codex", "agy"],
      },
      modelCatalog: [],
      events: [makeEv(1, "user_message", { text: "Hi" }, 24_000)],
      visibleItems: [{ kind: "user" }],
    });

    expect(res.show).toBe(true);
    expect(res.label).toBe("Equipping GPT-6.2 Sol");
    expect(res.model).toBe("GPT-6.2 Sol");
    expect(res.startedAt).toBe(25_000);
    expect(res.candidates).toEqual(["claude", "codex", "agy"]);
  });

  it("does not show when session is not running", () => {
    const res = resolveLiveActivityDisplay({
      sessionStatus: "idle",
      sessionProvider: "claude",
      liveActivity: { label: "Thinking...", startedAt: 1000 },
      modelCatalog: [],
      events: [],
      visibleItems: [{ kind: "user" }],
    });
    expect(res.show).toBe(false);
  });

  it("uses the latest turn's user_message timestamp when session_started is absent", () => {
    const events = [
      makeEv(1, "user_message", { text: "Old turn" }, 1_000),
      makeEv(2, "assistant_message", { text: "Old reply" }, 2_000),
      makeEv(3, "user_message", { text: "New turn" }, 9_000),
    ];
    expect(findCurrentTurnStartedAt(events)).toBe(9_000);
  });
});
