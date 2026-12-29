import { describe, expect, it } from "vitest";
import { mergeEdits } from "../lib/dictationMerge.js";
import { mergeOverlap } from "../lib/dictationSegments.js";

describe("mergeEdits", () => {
  it("takes the new transcript when the user has not edited", () => {
    expect(mergeEdits("the cat sat", "the cat sat", "the cat sat down")).toBe("the cat sat down");
  });

  it("keeps words the user added while applying the transcript's changes", () => {
    // user added "big" in the middle; transcript fixes "sat" -> "sit" and adds "down"
    expect(mergeEdits("the cat sat", "the big cat sat", "the cat sit down")).toBe("the big cat sit down");
  });

  it("keeps words the user removed removed, and still appends new words", () => {
    expect(mergeEdits("one two three", "one three", "one two three four")).toBe("one three four");
  });

  it("does not resurrect or duplicate when the user rewrote the same words", () => {
    expect(mergeEdits("hello wrld", "hello world", "hello world today")).toBe("hello world today");
  });
});

describe("mergeOverlap", () => {
  it("handles an overlap with a differently-worded first word", () => {
    expect(mergeOverlap("it picks up background noise", "and picks up background noise pretty crazy")).toBe(
      "pretty crazy",
    );
  });
  it("does not treat a lone short word as overlap", () => {
    expect(mergeOverlap("we saw the", "the dog ran")).toBe("the dog ran");
  });
});
