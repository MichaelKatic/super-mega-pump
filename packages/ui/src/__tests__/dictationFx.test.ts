import { describe, expect, it } from "vitest";
import {
  commonPrefixLength,
  createSpeechDetectorState,
  generateScramble,
  PAUSED_PLACEHOLDER,
  placeholderTextForState,
  SCRAMBLE_ALPHABET,
  SCRAMBLE_LENGTH,
  SPEECH_CONTINUE_THRESHOLD,
  SPEECH_HANGOVER_MS,
  SPEECH_ONSET_MS,
  SPEECH_START_THRESHOLD,
  stepSpeechDetector,
  stepTypewriter,
  TYPEWRITER_MAX_DURATION_MS,
} from "../lib/dictationFx.js";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("stepSpeechDetector", () => {
  it("debounces onset so a single loud chunk does not trigger speaking", () => {
    let st = createSpeechDetectorState();
    expect(st.state).toBe("idle");

    // Single loud click at t=100
    st = stepSpeechDetector(st, SPEECH_START_THRESHOLD + 0.05, 100);
    expect(st.state).toBe("idle");

    // Immediately drops back to silence -> onset resets
    st = stepSpeechDetector(st, 0.001, 164);
    expect(st.state).toBe("idle");
    expect(st.onsetSinceMs).toBeNull();

    // Another single loud chunk later still shouldn't trigger immediately
    st = stepSpeechDetector(st, SPEECH_START_THRESHOLD + 0.05, 300);
    expect(st.state).toBe("idle");
  });

  it("transitions idle -> speaking after sustained onset, then speaking -> paused after hangover, then resumes speaking", () => {
    let st = createSpeechDetectorState();
    const loud = SPEECH_START_THRESHOLD + 0.03;
    const quiet = SPEECH_CONTINUE_THRESHOLD * 0.25;

    // Sustained speech reaches SPEECH_ONSET_MS
    st = stepSpeechDetector(st, loud, 0);
    expect(st.state).toBe("idle");
    st = stepSpeechDetector(st, loud, SPEECH_ONSET_MS - 1);
    expect(st.state).toBe("idle");
    st = stepSpeechDetector(st, loud, SPEECH_ONSET_MS);
    expect(st.state).toBe("speaking");

    // Silence shorter than hangover keeps speaking
    st = stepSpeechDetector(st, quiet, SPEECH_ONSET_MS + SPEECH_HANGOVER_MS - 1);
    expect(st.state).toBe("speaking");

    // Silence reaching hangover transitions to paused
    const pausedAt = SPEECH_ONSET_MS + SPEECH_HANGOVER_MS;
    st = stepSpeechDetector(st, quiet, pausedAt);
    expect(st.state).toBe("paused");

    // Single loud spike while paused does not resume immediately
    st = stepSpeechDetector(st, loud, pausedAt + 100);
    expect(st.state).toBe("paused");
    st = stepSpeechDetector(st, quiet, pausedAt + 150);
    expect(st.state).toBe("paused");

    // Sustained speech while paused resumes speaking
    st = stepSpeechDetector(st, loud, pausedAt + 200);
    expect(st.state).toBe("paused");
    st = stepSpeechDetector(st, loud, pausedAt + 200 + SPEECH_ONSET_MS);
    expect(st.state).toBe("speaking");
  });

  it("enforces hysteresis between startThreshold and continueThreshold", () => {
    expect(SPEECH_START_THRESHOLD).toBeGreaterThan(SPEECH_CONTINUE_THRESHOLD);
    const midLevel = (SPEECH_START_THRESHOLD + SPEECH_CONTINUE_THRESHOLD) / 2;

    // Mid-level cannot start speech from idle
    let st = createSpeechDetectorState();
    st = stepSpeechDetector(st, midLevel, 0);
    st = stepSpeechDetector(st, midLevel, SPEECH_ONSET_MS + 500);
    expect(st.state).toBe("idle");

    // Enter speaking with loud signal
    st = stepSpeechDetector(st, SPEECH_START_THRESHOLD + 0.02, 1000);
    st = stepSpeechDetector(
      st,
      SPEECH_START_THRESHOLD + 0.02,
      1000 + SPEECH_ONSET_MS,
    );
    expect(st.state).toBe("speaking");

    // Mid-level keeps speech alive well past hangover duration
    const tSpeaking = 1000 + SPEECH_ONSET_MS;
    st = stepSpeechDetector(st, midLevel, tSpeaking + 400);
    expect(st.state).toBe("speaking");
    st = stepSpeechDetector(st, midLevel, tSpeaking + 1200);
    expect(st.state).toBe("speaking");

    // Drop to silence -> transitions to paused after hangover
    st = stepSpeechDetector(st, 0, tSpeaking + 1200 + SPEECH_HANGOVER_MS);
    expect(st.state).toBe("paused");

    // Mid-level cannot resume speech from paused
    st = stepSpeechDetector(st, midLevel, tSpeaking + 2000);
    st = stepSpeechDetector(
      st,
      midLevel,
      tSpeaking + 2000 + SPEECH_ONSET_MS + 500,
    );
    expect(st.state).toBe("paused");
  });
});

describe("generateScramble & placeholderTextForState", () => {
  it("generates deterministic strings of requested length with a seeded rng", () => {
    const a = generateScramble(SCRAMBLE_LENGTH, mulberry32(42));
    const b = generateScramble(SCRAMBLE_LENGTH, mulberry32(42));
    const c = generateScramble(SCRAMBLE_LENGTH, mulberry32(99));

    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toHaveLength(SCRAMBLE_LENGTH);
    for (const ch of a) {
      expect(SCRAMBLE_ALPHABET).toContain(ch);
    }

    expect(generateScramble(0, mulberry32(1))).toBe("");
    expect(generateScramble(8, mulberry32(7))).toHaveLength(8);
  });

  it("returns expected placeholder text per state and respects reducedMotion", () => {
    expect(placeholderTextForState("none", { rng: mulberry32(1) })).toBe("");
    expect(placeholderTextForState("paused", { rng: mulberry32(1) })).toBe(
      PAUSED_PLACEHOLDER,
    );
    expect(PAUSED_PLACEHOLDER).toBe(".....");

    const speaking = placeholderTextForState("speaking", {
      rng: mulberry32(123),
    });
    expect(speaking).toBe(generateScramble(SCRAMBLE_LENGTH, mulberry32(123)));
    expect(speaking).toHaveLength(SCRAMBLE_LENGTH);

    // Reduced motion returns static five dots instead of scrambling
    expect(
      placeholderTextForState("speaking", {
        rng: mulberry32(123),
        reducedMotion: true,
      }),
    ).toBe(PAUSED_PLACEHOLDER);
  });
});

describe("stepTypewriter", () => {
  it("preserves common prefix when target is revised mid-typing and never overshoots", () => {
    expect(commonPrefixLength("hello worm", "hello world")).toBe(9);

    const s1 = stepTypewriter("", "hello worm", 16);
    expect(s1.text.length).toBeGreaterThan(0);
    expect("hello worm".startsWith(s1.text)).toBe(true);

    // Suppose we reached "hello wor" and interim revises target to "hello world today"
    const revised = stepTypewriter("hello worm", "hello world today", 16);
    expect(revised.text.startsWith("hello wor")).toBe(true);
    expect(revised.text.length).toBeGreaterThan("hello wor".length);
    expect("hello world today".startsWith(revised.text)).toBe(true);

    // Stepping with a huge elapsed time never types beyond target
    const end = stepTypewriter(revised.text, "hello world today", 5000);
    expect(end.text).toBe("hello world today");
    expect(end.done).toBe(true);
    expect(end.remainingBudgetMs).toBe(0);
  });

  it("finishes long text within the time budget (~400 ms)", () => {
    const longText = "The quick brown fox jumps over the lazy dog. ".repeat(40);
    let typed = "";
    let budget = TYPEWRITER_MAX_DURATION_MS;
    let elapsedTotal = 0;
    let done = false;

    while (!done && elapsedTotal < 2000) {
      const step = stepTypewriter(typed, longText, 16, {
        remainingBudgetMs: budget,
      });
      expect(longText.startsWith(step.text)).toBe(true);
      expect(step.text.length).toBeGreaterThanOrEqual(typed.length);
      typed = step.text;
      budget = step.remainingBudgetMs;
      done = step.done;
      elapsedTotal += 16;
    }

    expect(done).toBe(true);
    expect(typed).toBe(longText);
    // 25 frames * 16ms = 400ms
    expect(elapsedTotal).toBeLessThanOrEqual(TYPEWRITER_MAX_DURATION_MS);
  });

  it("handles empty target and target shorter than currentTyped", () => {
    const empty = stepTypewriter("hello world", "", 16);
    expect(empty.text).toBe("");
    expect(empty.done).toBe(true);

    const alreadyEmpty = stepTypewriter("", "", 16);
    expect(alreadyEmpty.text).toBe("");
    expect(alreadyEmpty.done).toBe(true);

    // Interim revised shorter (prefix of what was typed)
    const shorter = stepTypewriter("hello world extra", "hello world", 16);
    expect(shorter.text).toBe("hello world");
    expect(shorter.done).toBe(true);

    // Interim revised shorter with different tail
    const shorterRevised = stepTypewriter("hello world", "hi", 16);
    expect(shorterRevised.text).toBe("hi");
    expect(shorterRevised.done).toBe(true);
  });
});
