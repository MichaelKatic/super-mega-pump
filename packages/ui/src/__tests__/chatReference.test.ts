import { describe, expect, it } from "vitest";
import type { JournalEvent } from "@pump/shared";
import { buildDisplayItems } from "../components/SessionCanvas.js";

const ev = (seq: number, type: string, payload: Record<string, unknown>): JournalEvent =>
  ({ id: seq, sessionId: "s", seq, type, payload, createdAt: seq }) as JournalEvent;

describe("chat_reference events", () => {
  it("render as a 'using context from chat' item between messages", () => {
    const items = buildDisplayItems([
      ev(1, "user_message", { text: "find the chat where I reported this" }),
      ev(2, "chat_reference", {
        sessionId: "abc",
        title: "Super Mega Pump UI Error",
        projectId: "p2",
        projectName: "super-mega-pump",
        sameProject: false,
        externalUrl: "javascript:alert(1)",
      }),
      ev(3, "assistant_message", { text: "Found it." }),
    ]);
    expect(items.map((i) => i.kind)).toEqual(["user", "chat_ref", "assistant"]);
    const ref = items[1]!;
    expect(ref).toMatchObject({
      kind: "chat_ref",
      sessionId: "abc",
      title: "Super Mega Pump UI Error",
      projectName: "super-mega-pump",
      sameProject: false,
    });
    // Only https links are kept.
    expect((ref as { externalUrl?: string }).externalUrl).toBeUndefined();
  });

  it("ignores malformed references", () => {
    expect(buildDisplayItems([ev(1, "chat_reference", { title: "x" })])).toEqual([]);
  });
});
