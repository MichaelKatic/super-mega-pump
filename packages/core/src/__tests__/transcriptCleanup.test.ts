import { describe, expect, it } from "vitest";
import {
  cleanupTranscript,
  extractVocabulary,
  isFaithfulRewrite,
  smartCleanup,
  splitIdentifier,
} from "../audio/transcriptCleanup.js";
import { cleanWhisperOutput } from "../audio/whisperRuntime.js";

describe("vocabulary extraction", () => {
  it("finds identifiers and file names in chat context", () => {
    const vocab = extractVocabulary(
      "Edit `DecisionPromptCard.tsx` and the extractDecisionPrompt function; see session_runner and my-helper.",
    );
    expect(vocab).toEqual(
      expect.arrayContaining(["DecisionPromptCard.tsx", "extractDecisionPrompt", "session_runner", "my-helper"]),
    );
  });

  it("splits identifiers into spoken words", () => {
    expect(splitIdentifier("SessionCanvas")).toEqual(["session", "canvas"]);
    expect(splitIdentifier("session_runner.ts")).toEqual(["session", "runner"]);
  });
});

describe("smartCleanup", () => {
  it("fixes developer-term mishearings and drops fillers", () => {
    expect(smartCleanup("um so type script and get hub and p n p m", [])).toBe(
      "so TypeScript and GitHub and pnpm",
    );
    expect(smartCleanup("ask cloud code to run view test", [])).toBe("ask Claude Code to run Vitest");
  });

  it("snaps spoken words onto project identifiers", () => {
    const vocab = ["SessionCanvas", "extractDecisionPrompt"];
    expect(smartCleanup("open the session canvas component", vocab)).toBe(
      "open the SessionCanvas component",
    );
    expect(smartCleanup("rename extract decision prompt", vocab)).toBe(
      "rename extractDecisionPrompt",
    );
    // one-edit typo of an identifier-like term
    expect(smartCleanup("check sessioncanvass", vocab)).toBe("check SessionCanvas");
  });

  it("does not rewrite ordinary words that merely resemble vocabulary", () => {
    expect(smartCleanup("the decisions were good", ["decision"])).toBe("the decisions were good");
  });
});

describe("AI cleanup guard", () => {
  it("accepts light touch-ups and rejects rewrites or answers", () => {
    expect(isFaithfulRewrite("open the session canvas file", "open the SessionCanvas file")).toBe(true);
    expect(isFaithfulRewrite("fix the login bug please", "fix the login bug please.")).toBe(true);
    expect(isFaithfulRewrite("fix the login bug", "Sure! Here is a long explanation of how login works in detail.")).toBe(false);
    expect(isFaithfulRewrite("fix the login bug", "")).toBe(false);
  });

  it("falls back to smart cleanup when the model fails or rambles", async () => {
    const model = { id: "claude:haiku", provider: "claude", modelName: "haiku" } as never;
    const failed = await cleanupTranscript({
      text: "um open type script file",
      mode: "ai",
      vocabulary: [],
      model,
      runModel: async () => null,
    });
    expect(failed).toMatchObject({ text: "open TypeScript file", usedAi: false });

    const rambled = await cleanupTranscript({
      text: "open the file",
      mode: "ai",
      vocabulary: [],
      model,
      runModel: async () => "I would be happy to help you with many other things as well today",
    });
    expect(rambled.usedAi).toBe(false);

    const ok = await cleanupTranscript({
      text: "open the session canvas dot tsx file",
      mode: "ai",
      vocabulary: [],
      model,
      runModel: async () => "open the SessionCanvas.tsx file",
    });
    expect(ok).toMatchObject({ text: "open the SessionCanvas.tsx file", usedAi: true });
  });

  it("does nothing when off", async () => {
    const r = await cleanupTranscript({ text: "um hi", mode: "off", vocabulary: [] });
    expect(r.text).toBe("um hi");
  });
});

describe("cleanWhisperOutput", () => {
  it("strips blank-audio markers and collapses whitespace", () => {
    expect(cleanWhisperOutput(" [BLANK_AUDIO]\n Hello   there. (silence)\n")).toBe("Hello there.");
  });
});
