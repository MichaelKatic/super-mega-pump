import { describe, expect, it } from "vitest";
import { collapseRepeats, joinTranscript, mergeOverlap } from "../lib/dictationSegments.js";

describe("dictation segments", () => {
  it("drops the words the next segment repeats from the overlap", () => {
    expect(mergeOverlap("we went to the store and bought", "and bought some milk today")).toBe("some milk today");
    expect(mergeOverlap("it works.", "It works, and then")).toBe("and then");
  });

  it("keeps everything when nothing overlaps, and ignores empties", () => {
    expect(mergeOverlap("hello there", "completely different words")).toBe("completely different words");
    expect(mergeOverlap("", "first segment")).toBe("first segment");
    expect(mergeOverlap("hello", "")).toBe("");
  });

  it("joins with single spaces", () => {
    expect(joinTranscript("a b ", " c")).toBe("a b c");
    expect(joinTranscript("", "x")).toBe("x");
  });
});

describe("collapseRepeats", () => {
  it("keeps one copy of a phrase repeated back to back", () => {
    expect(
      collapseRepeats("Wow, that was really weird and just duplicated. I got a bunch of stuff. Wow, that was really weird and just duplicated. I got a bunch of stuff."),
    ).toBe("Wow, that was really weird and just duplicated. I got a bunch of stuff.");
  });
  it("leaves short repeats and normal text alone", () => {
    expect(collapseRepeats("no no no it is very very good")).toBe("no no no it is very very good");
    expect(collapseRepeats("the cat sat and the cat sat down")).toBe("the cat sat and the cat sat down");
  });
});
