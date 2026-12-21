/**
 * Markdown helpers for the chat composer (a plain textarea). All edits go
 * through execCommand("insertText") so the browser's native undo still works
 * and React sees a normal input event.
 */

function insert(el: HTMLTextAreaElement, text: string): void {
  if (!document.execCommand("insertText", false, text)) {
    const s = el.selectionStart;
    el.setRangeText(text, s, el.selectionEnd, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

function replaceRange(
  el: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
): void {
  el.setSelectionRange(start, end);
  insert(el, text);
}

const LIST_RE = /^(\s*)([-*+]|\d+\.|>)\s/;

/** Typing "* " at the start of a line becomes a "- " bullet. Call after a space is typed. */
export function convertTypedMarkdown(el: HTMLTextAreaElement): void {
  const caret = el.selectionStart;
  if (caret !== el.selectionEnd) return;
  const lineStart = el.value.lastIndexOf("\n", caret - 1) + 1;
  const line = el.value.slice(lineStart, caret);
  const m = /^(\s*)\* $/.exec(line);
  if (m) replaceRange(el, lineStart + m[1]!.length, caret, "- ");
}

/**
 * Shift+Enter inside a list or quote continues it on the next line
 * ("1." becomes "2.", "- " stays "- ", "> " stays "> "). Shift+Enter on an
 * empty item ends the list. Returns true when it handled the key.
 */
export function continueMarkdownBlock(el: HTMLTextAreaElement): boolean {
  const caret = el.selectionStart;
  if (caret !== el.selectionEnd) return false;
  const lineStart = el.value.lastIndexOf("\n", caret - 1) + 1;
  const before = el.value.slice(lineStart, caret);
  const m = LIST_RE.exec(before);
  if (!m) return false;
  const prefixLen = m[0].length;
  if (before.length === prefixLen) {
    // Empty item: drop the marker and leave the list
    replaceRange(el, lineStart, caret, "");
    return true;
  }
  const marker = m[2]!;
  const next = /^\d+\.$/.test(marker) ? `${parseInt(marker, 10) + 1}.` : marker;
  insert(el, `\n${m[1]}${next} `);
  return true;
}

export type MarkdownFormat =
  | "bold"
  | "italic"
  | "code"
  | "quote"
  | "bullet"
  | "numbered";

function wrapSelection(el: HTMLTextAreaElement, open: string, close: string): void {
  const { selectionStart: s, selectionEnd: e, value } = el;
  const selected = value.slice(s, e);
  if (selected) {
    insert(el, `${open}${selected}${close}`);
    el.setSelectionRange(s + open.length, s + open.length + selected.length);
  } else {
    insert(el, `${open}${close}`);
    el.setSelectionRange(s + open.length, s + open.length);
  }
}

function prefixLines(
  el: HTMLTextAreaElement,
  prefix: (index: number) => string,
  detect: RegExp,
): void {
  const { selectionStart: s, selectionEnd: e, value } = el;
  const start = value.lastIndexOf("\n", s - 1) + 1;
  const nl = value.indexOf("\n", e);
  const end = nl === -1 ? value.length : nl;
  const lines = value.slice(start, end).split("\n");
  const allPrefixed = lines.every((l) => detect.test(l));
  const out = lines
    .map((l, i) => (allPrefixed ? l.replace(detect, "") : `${prefix(i)}${l}`))
    .join("\n");
  replaceRange(el, start, end, out);
  el.setSelectionRange(start + out.length, start + out.length);
}

export function applyMarkdownFormat(
  el: HTMLTextAreaElement,
  format: MarkdownFormat,
): void {
  el.focus();
  switch (format) {
    case "bold":
      return wrapSelection(el, "**", "**");
    case "italic":
      return wrapSelection(el, "*", "*");
    case "code": {
      const multi = el.value.slice(el.selectionStart, el.selectionEnd).includes("\n");
      return multi ? wrapSelection(el, "```\n", "\n```") : wrapSelection(el, "`", "`");
    }
    case "quote":
      return prefixLines(el, () => "> ", /^>\s?/);
    case "bullet":
      return prefixLines(el, () => "- ", /^[-*+]\s/);
    case "numbered":
      return prefixLines(el, (i) => `${i + 1}. `, /^\d+\.\s/);
  }
}
