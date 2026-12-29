import { describe, expect, it } from "vitest";
import {
  computePrependScrollDelta,
  isPrependTransition,
  shouldAutoScrollToBottom,
} from "../lib/timelineScroll.js";

describe("timelineScroll helpers", () => {
  it("detects when older messages are prepended ahead of the previous head", () => {
    expect(
      isPrependTransition(
        ["ev-50", "ev-51", "ev-52"],
        ["ev-10", "ev-11", "ev-50", "ev-51", "ev-52"],
      ),
    ).toBe(true);
    // Even if the very first item was a tool-group whose key merged with older tools,
    // the second previous head item still proves a prepend occurred.
    expect(
      isPrependTransition(
        ["tool-group-ev-50", "ev-51"],
        ["ev-48", "tool-group-ev-49", "ev-51"],
      ),
    ).toBe(true);
  });

  it("does not misclassify appends, initial loads, or shrinking windows as prepends", () => {
    expect(isPrependTransition([], ["ev-1", "ev-2"])).toBe(false);
    expect(
      isPrependTransition(["ev-1", "ev-2"], ["ev-1", "ev-2", "ev-3"]),
    ).toBe(false);
    // Switching to an unrelated set of keys
    expect(
      isPrependTransition(["ev-1", "ev-2"], ["ev-90", "ev-91"]),
    ).toBe(false);
    // Trimming head on session reset (ev-1 gone, ev-2 moved to index 0)
    expect(
      isPrependTransition(["ev-1", "ev-2"], ["ev-2", "ev-3"]),
    ).toBe(false);
  });

  it("computes the exact pixel delta for the first surviving anchor", () => {
    const anchors = [
      { key: "tool-group-ev-50", offsetTop: 24 },
      { key: "ev-51", offsetTop: 140 },
    ];
    // Primary anchor vanished (merged tool group); falls back to ev-51
    const delta = computePrependScrollDelta(anchors, (key) =>
      key === "ev-51" ? 3140 : null,
    );
    expect(delta).toBe(3000);
  });

  it("never auto-scrolls to bottom on prepends, even on short chats near the bottom", () => {
    expect(
      shouldAutoScrollToBottom({
        isNewSession: false,
        wasPrepend: true,
        prevTailKey: "ev-60",
        nextTailKey: "ev-60",
        distanceFromBottom: 40,
      }),
    ).toBe(false);

    // Tail unchanged (e.g. older messages arrived without triggering prepend flag)
    expect(
      shouldAutoScrollToBottom({
        isNewSession: false,
        wasPrepend: false,
        prevTailKey: "ev-60",
        nextTailKey: "ev-60",
        distanceFromBottom: 10,
      }),
    ).toBe(false);

    // New message appended while user is pinned near the bottom
    expect(
      shouldAutoScrollToBottom({
        isNewSession: false,
        wasPrepend: false,
        prevTailKey: "ev-60",
        nextTailKey: "ev-61",
        distanceFromBottom: 20,
      }),
    ).toBe(true);

    // New message appended while user scrolled up reading history
    expect(
      shouldAutoScrollToBottom({
        isNewSession: false,
        wasPrepend: false,
        prevTailKey: "ev-60",
        nextTailKey: "ev-61",
        distanceFromBottom: 500,
      }),
    ).toBe(false);

    // Opening a new session always scrolls to bottom
    expect(
      shouldAutoScrollToBottom({
        isNewSession: true,
        wasPrepend: false,
        prevTailKey: null,
        nextTailKey: "ev-60",
        distanceFromBottom: 9999,
      }),
    ).toBe(true);
  });
});
