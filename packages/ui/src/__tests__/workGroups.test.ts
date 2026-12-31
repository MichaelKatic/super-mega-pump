import { describe, expect, it } from "vitest";
import { groupConsecutiveTools, type WorkGroupDisplayItem } from "../lib/workGroups.js";

describe("groupConsecutiveTools", () => {
  it("folds mid-turn assistant notes inside the Work done group and keeps the final answer outside", () => {
    const items = [
      { kind: "user", key: "u1", text: "Check tiptap rules" },
      { kind: "tool", key: "t1", toolName: "Bash", input: {}, provider: "claude", model: "Claude Opus" },
      {
        kind: "assistant",
        key: "a1",
        text: "Probing tiptap's built-in input rules directly, since jsdom isn't available.",
        provider: "claude",
        model: "Claude Opus",
      },
      { kind: "tool", key: "t2", toolName: "Bash", input: {}, provider: "claude", model: "Claude Opus" },
      {
        kind: "assistant",
        key: "a2",
        text: "Done! Here is the full explanation.",
        provider: "claude",
        model: "Claude Opus",
      },
    ];

    const grouped = groupConsecutiveTools(items);
    expect(grouped.map((g) => g.kind)).toEqual(["user", "tool_group", "assistant"]);

    const group = grouped[1] as WorkGroupDisplayItem;
    expect(group.entries.map((e) => e.kind)).toEqual(["tool", "note", "tool"]);
    expect(group.entries[1]).toMatchObject({
      kind: "note",
      text: "Probing tiptap's built-in input rules directly, since jsdom isn't available.",
    });
    expect(grouped[2]).toMatchObject({
      kind: "assistant",
      text: "Done! Here is the full explanation.",
    });
  });

  it("folds leading pre-tool assistant notes in the same turn into Work done", () => {
    const items = [
      { kind: "user", key: "u1", text: "Fix bug" },
      { kind: "assistant", key: "a0", text: "Let me read the file first." },
      { kind: "tool", key: "t1", toolName: "Read", input: {} },
      { kind: "assistant", key: "a1", text: "Fixed it." },
    ];

    const grouped = groupConsecutiveTools(items);
    expect(grouped.map((g) => g.kind)).toEqual(["user", "tool_group", "assistant"]);
    const group = grouped[1] as WorkGroupDisplayItem;
    expect(group.entries.map((e) => e.kind)).toEqual(["note", "tool"]);
  });

  it("never folds background-process cards or crosses question/approval/user boundaries", () => {
    const items = [
      { kind: "tool", key: "t1", toolName: "Bash", input: {} },
      {
        kind: "assistant",
        key: "bg1",
        text: "Started background process: `npm test`",
        backgroundProcess: { processId: "p1", commandLine: "npm test" },
      },
      { kind: "tool", key: "t2", toolName: "Read", input: {} },
      { kind: "question", key: "q1" },
      { kind: "tool", key: "t3", toolName: "Edit", input: {} },
    ];

    const grouped = groupConsecutiveTools(items);
    expect(grouped.map((g) => g.kind)).toEqual([
      "tool_group",
      "assistant",
      "tool_group",
      "question",
      "tool_group",
    ]);
  });

  it("splits into a new Work done group when provider or model changes mid-turn", () => {
    const items = [
      { kind: "tool", key: "t1", toolName: "Read", input: {}, provider: "codex", model: "GPT-6.2 Sol" },
      { kind: "assistant", key: "a1", text: "Switching to deeper analysis", provider: "claude", model: "Claude Opus" },
      { kind: "tool", key: "t2", toolName: "Read", input: {}, provider: "claude", model: "Claude Opus" },
      { kind: "assistant", key: "a2", text: "Final answer", provider: "claude", model: "Claude Opus" },
    ];

    const grouped = groupConsecutiveTools(items);
    expect(grouped.map((g) => g.kind)).toEqual([
      "tool_group",
      "tool_group",
      "assistant",
    ]);
    expect((grouped[0] as WorkGroupDisplayItem).entries.map((e) => e.kind)).toEqual(["tool"]);
    expect((grouped[1] as WorkGroupDisplayItem).entries.map((e) => e.kind)).toEqual(["note", "tool"]);
  });
});
