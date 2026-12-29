export type SpeechActivityState = "idle" | "speaking" | "paused";
export type DictationPlaceholderState = "none" | "speaking" | "paused";

/** RMS level required to enter `speaking` from `idle` or `paused`. */
export const SPEECH_START_THRESHOLD = 0.022;
/** Lower RMS level required to stay `speaking` (hysteresis). */
export const SPEECH_CONTINUE_THRESHOLD = 0.012;
/** Minimum sustained duration above `SPEECH_START_THRESHOLD` to ignore clicks/pops. */
export const SPEECH_ONSET_MS = 100;
/** Silence duration below `SPEECH_CONTINUE_THRESHOLD` before entering `paused`. */
export const SPEECH_HANGOVER_MS = 700;

/** Interval between scramble re-rolls while actively speaking. */
export const SCRAMBLE_INTERVAL_MS = 60;
/** Number of placeholder characters rendered while scrambling. */
export const SCRAMBLE_LENGTH = 5;
/** Extra scramble characters per second of speech that is not transcribed yet. */
export const SCRAMBLE_CHARS_PER_PENDING_SECOND = 6;
/** Upper bound so a long take never fills the composer with noise. */
export const SCRAMBLE_MAX_LENGTH = 60;

/** How many scramble characters to show for `pendingSeconds` of untranscribed audio. */
export function scrambleLengthForPendingSeconds(pendingSeconds: number): number {
  if (!Number.isFinite(pendingSeconds) || pendingSeconds <= 0) return SCRAMBLE_LENGTH;
  return Math.min(
    SCRAMBLE_MAX_LENGTH,
    SCRAMBLE_LENGTH + Math.round(pendingSeconds * SCRAMBLE_CHARS_PER_PENDING_SECOND),
  );
}

/** Static placeholder shown when speech pauses (or when reduced motion is enabled). */
export const PAUSED_PLACEHOLDER = ".....";
/** Character pool used for animated scramble placeholders. */
export const SCRAMBLE_ALPHABET =
  "abcdefghijklmnopqrstuvwxyz0123456789@#$%&*+~";

/** Maximum time budget to finish typing any pending transcript backlog. */
export const TYPEWRITER_MAX_DURATION_MS = 400;
/** Minimum typing speed so short phrases still feel snappy. */
export const TYPEWRITER_MIN_CHARS_PER_SEC = 80;

export interface SpeechDetectorConfig {
  startThreshold: number;
  continueThreshold: number;
  onsetMs: number;
  hangoverMs: number;
}

export const DEFAULT_SPEECH_CONFIG: SpeechDetectorConfig = {
  startThreshold: SPEECH_START_THRESHOLD,
  continueThreshold: SPEECH_CONTINUE_THRESHOLD,
  onsetMs: SPEECH_ONSET_MS,
  hangoverMs: SPEECH_HANGOVER_MS,
};

export interface SpeechDetectorSnapshot {
  state: SpeechActivityState;
  onsetSinceMs: number | null;
  lastVoiceMs: number | null;
}

export function createSpeechDetectorState(): SpeechDetectorSnapshot {
  return {
    state: "idle",
    onsetSinceMs: null,
    lastVoiceMs: null,
  };
}

/**
 * Pure speech activity state machine with onset debounce, hangover, and hysteresis.
 * Callers supply timestamps explicitly so the logic is deterministic and testable.
 */
export function stepSpeechDetector(
  prev: SpeechDetectorSnapshot,
  rms: number,
  nowMs: number,
  config: SpeechDetectorConfig = DEFAULT_SPEECH_CONFIG,
): SpeechDetectorSnapshot {
  if (prev.state === "speaking") {
    if (rms >= config.continueThreshold) {
      return {
        state: "speaking",
        onsetSinceMs: null,
        lastVoiceMs: nowMs,
      };
    }
    const silentFor =
      prev.lastVoiceMs === null ? 0 : Math.max(0, nowMs - prev.lastVoiceMs);
    if (silentFor >= config.hangoverMs) {
      return {
        state: "paused",
        onsetSinceMs: null,
        lastVoiceMs: prev.lastVoiceMs,
      };
    }
    return prev;
  }

  // `idle` or `paused`: require higher `startThreshold` held for `onsetMs`.
  if (rms >= config.startThreshold) {
    if (prev.onsetSinceMs === null) {
      if (config.onsetMs <= 0) {
        return {
          state: "speaking",
          onsetSinceMs: null,
          lastVoiceMs: nowMs,
        };
      }
      return {
        state: prev.state,
        onsetSinceMs: nowMs,
        lastVoiceMs: prev.lastVoiceMs,
      };
    }
    if (nowMs - prev.onsetSinceMs >= config.onsetMs) {
      return {
        state: "speaking",
        onsetSinceMs: null,
        lastVoiceMs: nowMs,
      };
    }
    return prev;
  }

  if (prev.onsetSinceMs !== null) {
    return {
      state: prev.state,
      onsetSinceMs: null,
      lastVoiceMs: prev.lastVoiceMs,
    };
  }
  return prev;
}

/** Generates a random placeholder string of `length` characters using `rng`. */
export function generateScramble(
  length: number = SCRAMBLE_LENGTH,
  rng: () => number = Math.random,
  alphabet: string = SCRAMBLE_ALPHABET,
): string {
  if (length <= 0 || alphabet.length === 0) return "";
  let out = "";
  for (let i = 0; i < length; i++) {
    const raw = rng();
    const clamped = raw >= 1 ? 0.999999999999 : raw < 0 ? 0 : raw;
    out += alphabet[Math.floor(clamped * alphabet.length)]!;
  }
  return out;
}

export function placeholderTextForState(
  state: DictationPlaceholderState,
  options?: {
    length?: number;
    rng?: () => number;
    reducedMotion?: boolean;
  },
): string {
  if (state === "none") return "";
  if (state === "paused" || options?.reducedMotion) return PAUSED_PLACEHOLDER;
  return generateScramble(options?.length ?? SCRAMBLE_LENGTH, options?.rng);
}

export function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) {
    i++;
  }
  return i;
}

export interface TypewriterStepOptions {
  /** Remaining time budget (ms) to finish typing the current target. */
  remainingBudgetMs?: number;
  /** Floor typing speed in characters per second. */
  minCharsPerSec?: number;
}

export interface TypewriterStepResult {
  text: string;
  done: boolean;
  remainingBudgetMs: number;
}

/**
 * Advances `currentTyped` toward `target` by `elapsedMs`.
 * Preserves the common prefix when `target` is revised, never overshoots `target`,
 * and adapts speed so any backlog finishes within `remainingBudgetMs` (~400 ms).
 */
export function stepTypewriter(
  currentTyped: string,
  target: string,
  elapsedMs: number,
  options?: TypewriterStepOptions,
): TypewriterStepResult {
  const budget = Math.max(
    0,
    options?.remainingBudgetMs ?? TYPEWRITER_MAX_DURATION_MS,
  );
  const minCharsPerSec =
    options?.minCharsPerSec ?? TYPEWRITER_MIN_CHARS_PER_SEC;

  const prefixLen = commonPrefixLength(currentTyped, target);
  const remaining = target.length - prefixLen;

  if (remaining === 0) {
    return { text: target, done: true, remainingBudgetMs: 0 };
  }

  if (elapsedMs <= 0) {
    return {
      text: target.slice(0, prefixLen),
      done: false,
      remainingBudgetMs: budget,
    };
  }

  const effectiveBudget = Math.max(elapsedMs, budget);
  const charsPerSec = Math.max(
    minCharsPerSec,
    (remaining * 1000) / effectiveBudget,
  );
  const stepChars = Math.max(1, Math.ceil((charsPerSec * elapsedMs) / 1000));
  const nextLen = Math.min(target.length, prefixLen + stepChars);
  const done = nextLen >= target.length;

  return {
    text: target.slice(0, nextLen),
    done,
    remainingBudgetMs: done ? 0 : Math.max(0, budget - elapsedMs),
  };
}
