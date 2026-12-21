import { describe, expect, it } from "vitest";
import type { JournalEvent } from "@pump/shared";
import { buildDisplayItems } from "../components/SessionCanvas.js";

const ev = (seq: number, type: string, payload: Record<string, unknown>): JournalEvent =>
  ({ id: seq, sessionId: "s", seq, type, payload, createdAt: seq }) as JournalEvent;

describe("question prompts", () => {
  it("shows one card when the tool call and the permission request both report it", () => {
    const opts = [{ label: "A" }, { label: "B" }];
    const items = buildDisplayItems([
      ev(1, "question_prompt", { promptId: "toolu_1", question: "Where?", options: opts }),
      ev(2, "question_prompt", { promptId: "req-9", question: "Where?", options: opts }),
    ]);
    const questions = items.filter((i) => i.kind === "question");
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({ promptId: "req-9" });
  });

  it("keeps distinct questions separate", () => {
    const items = buildDisplayItems([
      ev(1, "question_prompt", { promptId: "a", question: "One?", options: [] }),
      ev(2, "question_prompt", { promptId: "b", question: "Two?", options: [] }),
    ]);
    expect(items.filter((i) => i.kind === "question")).toHaveLength(2);
  });
});
