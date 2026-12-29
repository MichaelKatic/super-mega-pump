import { describe, expect, it } from "vitest";
import { applySpokenPunctuation } from "../audio/spokenPunctuation.js";
import { cleanWhisperOutput } from "../audio/whisperRuntime.js";

describe("spoken punctuation", () => {
  it("turns spoken names into marks and capitalizes the next sentence", () => {
    expect(applySpokenPunctuation("Hello period how are you question mark")).toBe("Hello. How are you?");
    expect(applySpokenPunctuation("Hello, period. This is fine, comma, I think exclamation point")).toBe(
      "Hello. This is fine, I think!",
    );
  });

  it("leaves the words alone when they are used as nouns", () => {
    expect(applySpokenPunctuation("the time period of the trial")).toBe("the time period of the trial");
    expect(applySpokenPunctuation("add a question mark icon here")).toBe("add a question mark icon here");
    expect(applySpokenPunctuation("period of rest")).toBe("period of rest");
  });
});

describe("whisper output cleanup", () => {
  it("drops sound annotations of any case", () => {
    expect(cleanWhisperOutput("[no speech detected] hello there [ Pause ] (water rushing) *music* world")).toBe(
      "hello there world",
    );
    expect(cleanWhisperOutput("[BLANK_AUDIO]")).toBe("");
  });
});
