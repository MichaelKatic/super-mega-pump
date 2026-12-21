interface SpellBridge {
  spellIsMisspelled?: (word: string) => boolean;
  spellSuggest?: (word: string) => string[];
}

function spell(): SpellBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { pumpDesktop?: SpellBridge }).pumpDesktop;
}

export function autoCorrectAvailable(): boolean {
  const s = spell();
  return Boolean(s?.spellIsMisspelled && s?.spellSuggest);
}

const DELIMITER = /^[\s.,!?;:)\]}"]$/;

function matchCase(original: string, fix: string): string {
  if (original[0] && original[0] === original[0].toUpperCase() && original.slice(1) === original.slice(1).toLowerCase()) {
    return fix[0]!.toUpperCase() + fix.slice(1);
  }
  return fix;
}

/**
 * Called after the user typed `typedChar` into a textarea. If the word just
 * completed is misspelled, replace it with the top dictionary suggestion using
 * execCommand so the browser's native undo (Ctrl+Z) still reverts it.
 */
export function maybeAutoCorrectWord(
  el: HTMLTextAreaElement,
  typedChar: string | null,
): void {
  if (!typedChar || !DELIMITER.test(typedChar)) return;
  const s = spell();
  if (!s?.spellIsMisspelled || !s.spellSuggest) return;
  const caret = el.selectionStart;
  if (caret !== el.selectionEnd || caret < 2) return;
  const before = el.value.slice(0, caret - 1);
  const m = /([A-Za-z']{3,})$/.exec(before);
  if (!m) return;
  const word = m[1]!;
  const start = before.length - word.length;
  // Skip code-ish contexts: identifiers, paths, mentions, inline/fenced code
  const prev = before[start - 1] ?? "";
  if (/[\w/\\.@#$`_-]/.test(prev)) return;
  if ((before.match(/`/g)?.length ?? 0) % 2 === 1) return;
  if (/^[A-Z]+$/.test(word) || /[a-z][A-Z]/.test(word)) return;
  if (!s.spellIsMisspelled(word)) return;
  const suggestion = s.spellSuggest(word)[0];
  if (!suggestion || /\s/.test(suggestion)) return;
  const fix = matchCase(word, suggestion);
  el.setSelectionRange(start, start + word.length);
  if (!document.execCommand("insertText", false, fix)) {
    el.setRangeText(fix, start, start + word.length, "end");
  }
  const newCaret = start + fix.length + 1;
  el.setSelectionRange(newCaret, newCaret);
}

/**
 * Editor-agnostic version: `before` is the text of the current line/block up to
 * (not including) the delimiter just typed. Returns the replacement to apply
 * as offsets into `before`, or null.
 */
export function computeAutoCorrection(
  before: string,
  typedChar: string,
): { start: number; end: number; fix: string } | null {
  if (!DELIMITER.test(typedChar)) return null;
  const s = spell();
  if (!s?.spellIsMisspelled || !s.spellSuggest) return null;
  const m = /([A-Za-z']{3,})$/.exec(before);
  if (!m) return null;
  const word = m[1]!;
  const start = before.length - word.length;
  const prev = before[start - 1] ?? "";
  if (/[\w/\\.@#$`_-]/.test(prev)) return null;
  if ((before.match(/`/g)?.length ?? 0) % 2 === 1) return null;
  if (/^[A-Z]+$/.test(word) || /[a-z][A-Z]/.test(word)) return null;
  if (!s.spellIsMisspelled(word)) return null;
  const suggestion = s.spellSuggest(word)[0];
  if (!suggestion || /\s/.test(suggestion)) return null;
  return { start, end: before.length, fix: matchCase(word, suggestion) };
}
