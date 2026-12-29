import { beforeEach, describe, expect, it } from "vitest";
import { ANIMS, DEFAULT_LOOK, buildCells } from "../lib/placeholderAnim.js";
import { STARRED_ANIMATION_IDS } from "../lib/starredAnimations.js";
import {
  availableAnimations,
  enabledAnimations,
  pickAnimation,
  usePlaceholderPrefsStore,
} from "../store/usePlaceholderPrefsStore.js";

describe("placeholder animations", () => {
  beforeEach(() => usePlaceholderPrefsStore.setState({ mode: "animated", enabledIds: null }));

  it("words overwrite the first cells and the width only grows when needed", () => {
    const anim = ANIMS[0]!;
    const cells = buildCells(anim, DEFAULT_LOOK, { t: 1, n: 12, amp: 1, text: "test" });
    expect(cells).toHaveLength(12);
    expect(cells.slice(0, 4).map((c) => c.ch).join("")).toBe("test");
    expect(cells.slice(0, 4).every((c) => c.text)).toBe(true);
    const longer = buildCells(anim, DEFAULT_LOOK, { t: 1, n: 3, amp: 1, text: "test" });
    expect(longer).toHaveLength(4);
    const tail = buildCells(anim, DEFAULT_LOOK, { t: 1, n: 12, amp: 1, from: 4 });
    expect(tail).toHaveLength(8);
  });

  it("every animation yields single characters at any width", () => {
    for (const a of ANIMS) {
      for (const n of [5, 17, 60]) {
        const art = a.fn({ t: 3.3, n, amp: 0.7 });
        expect(art).toHaveLength(n);
        expect(art.every((ch) => ch === undefined || Array.from(ch).length === 1)).toBe(true);
      }
    }
  });

  it("offers only the starred animations when a starred list is configured", () => {
    const expected = STARRED_ANIMATION_IDS ?? ANIMS.map((a) => a.id);
    expect(availableAnimations().map((a) => a.id)).toEqual(expected);
  });

  it("picks only from the enabled pool, and nothing in no-animation mode", () => {
    const sample = availableAnimations()[0]!;
    usePlaceholderPrefsStore.getState().useOnly(sample.id);
    expect(enabledAnimations().map((a) => a.id)).toEqual([sample.id]);
    expect(pickAnimation()?.id).toBe(sample.id);
    usePlaceholderPrefsStore.getState().update({ mode: "none" });
    expect(pickAnimation()).toBeNull();
  });

  it("treats a saved multi-selection as 'all'", () => {
    usePlaceholderPrefsStore.getState().useAll();
    expect(usePlaceholderPrefsStore.getState().enabledIds).toBeNull();
    expect(enabledAnimations().length).toBe(availableAnimations().length);
  });
});
