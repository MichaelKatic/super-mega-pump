/**
 * Long dictation is transcribed in overlapping segments so each request stays short and fast.
 * These helpers stitch the segment transcripts back together.
 */

/** Seconds of the previous segment re-transcribed at the start of the next one, for context. */
export const SEGMENT_OVERLAP_SECONDS = 2;
/** A segment this long is closed at the next pause. */
export const SEGMENT_SOFT_SECONDS = 5;
/** A segment this long is closed even while the user is still talking. */
export const SEGMENT_HARD_SECONDS = 14;

const norm = (w: string): string => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");

const wordsOf = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);

/** Joins two transcript pieces with a single space. */
export function joinTranscript(a: string, b: string): string {
  const left = a.trimEnd();
  const right = b.trimStart();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

/**
 * The part of `next` that is not already at the end of `committed`. The next segment starts a
 * little before the previous one ended, so its first words repeat the last words of
 * `committed`. The longest repeat is dropped (ignoring case and punctuation), allowing the new
 * transcript to have a word or two of its own in front of it, since Whisper often words the
 * very start of a clip differently.
 */
export function mergeOverlap(committed: string, next: string, maxWords = 24): string {
  const prev = wordsOf(committed);
  const incoming = wordsOf(next);
  if (prev.length === 0 || incoming.length === 0) return incoming.join(" ");
  for (let skip = 0; skip <= Math.min(3, incoming.length - 1); skip++) {
    const limit = Math.min(maxWords, prev.length, incoming.length - skip);
    for (let k = limit; k > 0; k--) {
      let same = true;
      for (let i = 0; i < k; i++) {
        const a = norm(prev[prev.length - k + i]!);
        const b = norm(incoming[skip + i]!);
        if (!a || a !== b) {
          same = false;
          break;
        }
      }
      // A single short word ("the", "a") matching is not enough evidence of an overlap.
      if (same && (k > 1 || norm(incoming[skip]!).length >= 4)) return incoming.slice(skip + k).join(" ");
    }
  }
  return incoming.join(" ");
}

/**
 * Fast, short-context Whisper decoding sometimes loops, repeating a whole phrase back to back
 * ("... that was weird. I got stuff. that was weird. I got stuff."). A phrase of three or more
 * words repeated immediately is kept once.
 */
export function collapseRepeats(text: string, minWords = 3, maxWords = 40): string {
  let words = wordsOf(text);
  let changed = true;
  while (changed) {
    changed = false;
    for (let k = Math.min(maxWords, Math.floor(words.length / 2)); k >= minWords && !changed; k--) {
      for (let i = 0; i + 2 * k <= words.length; i++) {
        let same = true;
        for (let j = 0; j < k; j++) {
          const a = norm(words[i + j]!);
          if (!a || a !== norm(words[i + k + j]!)) {
            same = false;
            break;
          }
        }
        if (same) {
          words = [...words.slice(0, i + k), ...words.slice(i + 2 * k)];
          changed = true;
          break;
        }
      }
    }
  }
  return words.join(" ");
}
