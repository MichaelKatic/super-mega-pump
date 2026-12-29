import { describe, expect, it, beforeEach } from "vitest";
import { useNavHistoryStore } from "../store/useNavHistoryStore.js";
import { scrambleLengthForPendingSeconds, SCRAMBLE_LENGTH, SCRAMBLE_MAX_LENGTH } from "../lib/dictationFx.js";

describe("nav history", () => {
  beforeEach(() => useNavHistoryStore.setState({ entries: [], index: -1, restoring: false, pending: null }));

  it("records tabs, ignores repeats, and drops forward entries after a new move", () => {
    const { record } = useNavHistoryStore.getState();
    record({ kind: "tab", tabId: "a", label: "A" });
    record({ kind: "tab", tabId: "a", label: "A" });
    record({ kind: "tab", tabId: "b", label: "B" });
    expect(useNavHistoryStore.getState().entries).toHaveLength(2);
    useNavHistoryStore.setState({ index: 0 });
    record({ kind: "tab", tabId: "c", label: "C" });
    expect(useNavHistoryStore.getState().entries.map((e) => e.tabId)).toEqual(["a", "c"]);
  });

  it("coalesces quick scrolls in the same tab and skips recording while restoring", () => {
    const { record } = useNavHistoryStore.getState();
    record({ kind: "scroll", tabId: "a", scrollTop: 100, label: "A" });
    record({ kind: "scroll", tabId: "a", scrollTop: 900, label: "A" });
    expect(useNavHistoryStore.getState().entries).toHaveLength(1);
    expect(useNavHistoryStore.getState().entries[0]!.scrollTop).toBe(900);
    useNavHistoryStore.setState({ restoring: true });
    record({ kind: "tab", tabId: "z", label: "Z" });
    expect(useNavHistoryStore.getState().entries).toHaveLength(1);
  });
});

describe("scramble length", () => {
  it("grows with pending audio and is capped", () => {
    expect(scrambleLengthForPendingSeconds(0)).toBe(SCRAMBLE_LENGTH);
    expect(scrambleLengthForPendingSeconds(3)).toBeGreaterThan(SCRAMBLE_LENGTH);
    expect(scrambleLengthForPendingSeconds(500)).toBe(SCRAMBLE_MAX_LENGTH);
  });
});
