/**
 * Pure editing helpers for the plain-text code editors (file tabs and scratch tabs).
 * Every function takes the text plus the selection and returns an `Edit` (a minimal replace
 * plus the selection to restore), or null when the key should keep its native behavior.
 */
export interface EditState {
  value: string;
  start: number;
  end: number;
}

export interface Edit {
  from: number;
  to: number;
  text: string;
  selStart: number;
  selEnd: number;
}

const OPEN_TO_CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set(Object.values(OPEN_TO_CLOSE));
const QUOTES = new Set(['"', "'", "`"]);

export const lineStartOf = (v: string, pos: number): number => v.lastIndexOf("\n", pos - 1) + 1;
export const lineEndOf = (v: string, pos: number): number => {
  const i = v.indexOf("\n", pos);
  return i < 0 ? v.length : i;
};
const indentOf = (line: string): string => /^[ \t]*/.exec(line)![0];
const isWord = (c: string | undefined): boolean => !!c && /[\w$]/.test(c);

/** Languages whose opening of a block is signalled by a trailing colon. */
const COLON_BLOCK = new Set(["py", "yaml", "yml"]);
const LUA = new Set(["lua", "luau"]);

/** Indent unit for a file: a tab if tab-indented lines dominate, else the smallest space indent (2-8). */
export function detectIndentUnit(value: string): string {
  let tabs = 0;
  let spaces = 0;
  let smallest = 0;
  for (const line of value.split("\n", 400)) {
    if (line.startsWith("\t")) tabs++;
    else {
      const n = /^ +/.exec(line)?.[0].length ?? 0;
      if (n > 0 && /\S/.test(line)) {
        spaces++;
        if (smallest === 0 || n < smallest) smallest = n;
      }
    }
  }
  if (tabs > spaces) return "\t";
  return " ".repeat(smallest >= 2 && smallest <= 8 ? smallest : 2);
}

const noChange = (pos: number, end = pos): Edit => ({ from: pos, to: pos, text: "", selStart: pos, selEnd: end });

/* ───────────── Enter: keep the indent, add one after an opener, split a bracket pair ───────────── */

export function onEnter(s: EditState, lang: string, unit: string): Edit {
  const { value, start, end } = s;
  const ls = lineStartOf(value, start);
  const prefix = value.slice(ls, start);
  const indent = indentOf(prefix);
  const before = value[start - 1];
  const after = value[end];
  const trimmed = prefix.trimEnd();

  const opensBlock =
    /[{([]$/.test(trimmed) ||
    (COLON_BLOCK.has(lang) && /:$/.test(trimmed)) ||
    (LUA.has(lang) && (/\b(then|do|repeat|else)$/.test(trimmed) || /\bfunction\b[^()]*\([^()]*\)$/.test(trimmed)));

  if (before && OPEN_TO_CLOSE[before] && OPEN_TO_CLOSE[before] === after) {
    const inner = "\n" + indent + unit;
    const text = inner + "\n" + indent;
    return { from: start, to: end, text, selStart: start + inner.length, selEnd: start + inner.length };
  }
  const text = "\n" + indent + (opensBlock ? unit : "");
  return { from: start, to: end, text, selStart: start + text.length, selEnd: start + text.length };
}

/** Ctrl+Enter / Ctrl+Shift+Enter: open an indented line below / above without splitting the current one. */
export function insertLine(s: EditState, above: boolean, lang: string, unit: string): Edit {
  const { value, start } = s;
  const ls = lineStartOf(value, start);
  const le = lineEndOf(value, start);
  const indent = indentOf(value.slice(ls, le));
  if (above) {
    const text = indent + "\n";
    return { from: ls, to: ls, text, selStart: ls + indent.length, selEnd: ls + indent.length };
  }
  const extra = /[{([]\s*$/.test(value.slice(ls, le)) || (COLON_BLOCK.has(lang) && /:\s*$/.test(value.slice(ls, le))) ? unit : "";
  const text = "\n" + indent + extra;
  return { from: le, to: le, text, selStart: le + text.length, selEnd: le + text.length };
}

/* ───────────── Tab / Shift+Tab ───────────── */

function blockRange(s: EditState): { from: number; to: number } {
  const { value, start, end } = s;
  const from = lineStartOf(value, start);
  // A selection that ends exactly at the start of a line does not include that line.
  const effectiveEnd = end > start && value[end - 1] === "\n" ? end - 1 : end;
  return { from, to: lineEndOf(value, effectiveEnd) };
}

export function onTab(s: EditState, shift: boolean, unit: string): Edit {
  const { value, start, end } = s;
  const multiLine = value.slice(start, end).includes("\n");

  if (!shift && !multiLine) {
    // Plain Tab: replace the selection with the next indent stop.
    const col = start - lineStartOf(value, start);
    const text = unit === "\t" ? "\t" : " ".repeat(unit.length - (col % unit.length));
    return { from: start, to: end, text, selStart: start + text.length, selEnd: start + text.length };
  }

  const { from, to } = blockRange(s);
  const lines = value.slice(from, to).split("\n");
  let firstDelta = 0;
  let totalDelta = 0;
  const out = lines.map((line, i) => {
    let next: string;
    if (!shift) next = line.length === 0 ? line : unit + line;
    else if (line.startsWith("\t")) next = line.slice(1);
    else {
      const n = Math.min(unit === "\t" ? 4 : unit.length, /^ */.exec(line)![0].length);
      next = line.slice(n);
    }
    const d = next.length - line.length;
    if (i === 0) firstDelta = d;
    totalDelta += d;
    return next;
  });
  const text = out.join("\n");
  return {
    from,
    to,
    text,
    selStart: Math.max(from, start + firstDelta),
    selEnd: Math.max(from, end + totalDelta),
  };
}

/* ───────────── Typing: auto-close, overtype, wrap selection ───────────── */

export function onTypeChar(s: EditState, ch: string, lang: string, unit: string): Edit | null {
  const { value, start, end } = s;
  const hasSel = end > start;
  const next = value[end];
  const prev = value[start - 1];

  if (hasSel && (OPEN_TO_CLOSE[ch] || QUOTES.has(ch))) {
    const close = OPEN_TO_CLOSE[ch] ?? ch;
    return {
      from: start,
      to: end,
      text: ch + value.slice(start, end) + close,
      selStart: start + 1,
      selEnd: end + 1,
    };
  }
  if (hasSel) return null;

  if ((CLOSERS.has(ch) || QUOTES.has(ch)) && next === ch) return noChange(start + 1);

  if (OPEN_TO_CLOSE[ch]) {
    if (next === undefined || /\s/.test(next) || CLOSERS.has(next)) {
      return { from: start, to: start, text: ch + OPEN_TO_CLOSE[ch], selStart: start + 1, selEnd: start + 1 };
    }
    return null;
  }
  if (QUOTES.has(ch)) {
    // No pair after a word character (don't, it's) or in front of one.
    if (isWord(prev) || isWord(next) || prev === ch || (next !== undefined && !/\s/.test(next) && !CLOSERS.has(next))) {
      return null;
    }
    return { from: start, to: start, text: ch + ch, selStart: start + 1, selEnd: start + 1 };
  }

  // A closer typed alone on an indented line steps back one level.
  if (CLOSERS.has(ch)) {
    const ls = lineStartOf(value, start);
    const prefix = value.slice(ls, start);
    if (prefix.length > 0 && /^[ \t]+$/.test(prefix) && prefix.endsWith(unit)) {
      const newIndent = prefix.slice(0, prefix.length - unit.length);
      return { from: ls, to: start, text: newIndent + ch, selStart: ls + newIndent.length + 1, selEnd: ls + newIndent.length + 1 };
    }
    return null;
  }

  // Lua: `end`, `else` and `until` typed on an indented line step back one level.
  if (LUA.has(lang) && /[a-z]/.test(ch) && !isWord(next)) {
    const ls = lineStartOf(value, start);
    const prefix = value.slice(ls, start);
    const m = /^([ \t]+)(.*)$/.exec(prefix + ch);
    if (m && /^(end|else|until)$/.test(m[2]!) && m[1]!.endsWith(unit)) {
      const newIndent = m[1]!.slice(0, m[1]!.length - unit.length);
      const text = newIndent + m[2]!;
      return { from: ls, to: start, text, selStart: ls + text.length, selEnd: ls + text.length };
    }
  }
  return null;
}

/* ───────────── Backspace ───────────── */

export function onBackspace(s: EditState, unit: string): Edit | null {
  const { value, start, end } = s;
  if (end > start || start === 0) return null;
  const prev = value[start - 1]!;
  const next = value[start];
  if ((OPEN_TO_CLOSE[prev] && OPEN_TO_CLOSE[prev] === next) || (QUOTES.has(prev) && prev === next)) {
    return { from: start - 1, to: start + 1, text: "", selStart: start - 1, selEnd: start - 1 };
  }
  // Inside leading spaces: delete back to the previous indent stop.
  const ls = lineStartOf(value, start);
  const prefix = value.slice(ls, start);
  if (unit !== "\t" && prefix.length > 0 && /^ +$/.test(prefix)) {
    const n = prefix.length % unit.length || unit.length;
    return { from: start - n, to: start, text: "", selStart: start - n, selEnd: start - n };
  }
  return null;
}

/* ───────────── Comments ───────────── */

interface CommentSyntax {
  line?: string;
  block?: [string, string];
}

const SLASH = { line: "//" };
const HASH = { line: "#" };
const COMMENTS: Record<string, CommentSyntax> = {
  ts: SLASH, tsx: SLASH, js: SLASH, jsx: SLASH, mjs: SLASH, cjs: SLASH, java: SLASH, kt: SLASH, swift: SLASH,
  c: SLASH, h: SLASH, cpp: SLASH, hpp: SLASH, cs: SLASH, go: SLASH, rs: SLASH, jsonc: SLASH, gradle: SLASH,
  py: HASH, sh: HASH, bash: HASH, zsh: HASH, ps1: HASH, psm1: HASH, yml: HASH, yaml: HASH, toml: HASH, env: HASH,
  rb: HASH, lua: { line: "--" }, luau: { line: "--" }, sql: { line: "--" },
  ini: { line: ";" }, cfg: { line: ";" }, bat: { line: "REM" }, cmd: { line: "REM" },
  css: { block: ["/*", "*/"] }, scss: { block: ["/*", "*/"] },
  html: { block: ["<!--", "-->"] }, htm: { block: ["<!--", "-->"] }, xml: { block: ["<!--", "-->"] },
  svg: { block: ["<!--", "-->"] }, md: { block: ["<!--", "-->"] },
};

export function toggleComment(s: EditState, lang: string): Edit | null {
  const syn = COMMENTS[lang.toLowerCase()];
  if (!syn) return null;
  const { value, start, end } = s;
  const { from, to } = blockRange(s);
  const lines = value.slice(from, to).split("\n");
  const body = lines.filter((l) => l.trim().length > 0);
  if (body.length === 0) return null;

  const open = syn.line ?? syn.block![0];
  const close = syn.block?.[1];
  const isCommented = (l: string) => {
    const t = l.trim();
    return t.startsWith(open) && (!close || t.endsWith(close));
  };
  const uncomment = body.every(isCommented);
  const minIndent = Math.min(...body.map((l) => indentOf(l).length));

  let firstDelta = 0;
  let totalDelta = 0;
  const out = lines.map((line, i) => {
    let next = line;
    if (line.trim().length > 0) {
      if (uncomment) {
        const ind = indentOf(line);
        let rest = line.slice(ind.length).slice(open.length);
        if (rest.startsWith(" ")) rest = rest.slice(1);
        if (close) rest = rest.replace(new RegExp("\\s?" + close.replace(/[*/]/g, "\\$&") + "\\s*$"), "");
        next = ind + rest;
      } else {
        const ind = line.slice(0, minIndent);
        next = ind + open + " " + line.slice(minIndent) + (close ? " " + close : "");
      }
    }
    const d = next.length - line.length;
    if (i === 0) firstDelta = d;
    totalDelta += d;
    return next;
  });
  return {
    from,
    to,
    text: out.join("\n"),
    selStart: Math.max(from, start + firstDelta),
    selEnd: Math.max(from, end + totalDelta),
  };
}

/* ───────────── Line operations ───────────── */

/** Alt+Up / Alt+Down: swap the selected lines with the neighbouring line. */
export function moveLines(s: EditState, dir: -1 | 1): Edit | null {
  const { value, start, end } = s;
  const { from, to } = blockRange(s);
  if (dir < 0) {
    if (from === 0) return null;
    const prevStart = lineStartOf(value, from - 1);
    const prevLine = value.slice(prevStart, from - 1);
    const block = value.slice(from, to);
    return {
      from: prevStart,
      to,
      text: block + "\n" + prevLine,
      selStart: start - (prevLine.length + 1),
      selEnd: end - (prevLine.length + 1),
    };
  }
  if (to >= value.length) return null;
  const nextEnd = lineEndOf(value, to + 1);
  const nextLine = value.slice(to + 1, nextEnd);
  const block = value.slice(from, to);
  return {
    from,
    to: nextEnd,
    text: nextLine + "\n" + block,
    selStart: start + nextLine.length + 1,
    selEnd: end + nextLine.length + 1,
  };
}

/** Shift+Alt+Up / Down: copy the selected lines above or below. */
export function duplicateLines(s: EditState, dir: -1 | 1): Edit {
  const { value, start, end } = s;
  const { from, to } = blockRange(s);
  const block = value.slice(from, to);
  if (dir < 0) {
    return { from, to: from, text: block + "\n", selStart: start, selEnd: end };
  }
  const shift = block.length + 1;
  return { from: to, to, text: "\n" + block, selStart: start + shift, selEnd: end + shift };
}

/** Ctrl+Shift+K: delete the selected lines. */
export function deleteLines(s: EditState): Edit {
  const { value } = s;
  const { from, to } = blockRange(s);
  // Remove the trailing newline with the block (or the preceding one on the last line).
  if (to < value.length) return { from, to: to + 1, text: "", selStart: from, selEnd: from };
  const f = from > 0 ? from - 1 : from;
  return { from: f, to, text: "", selStart: f, selEnd: f };
}

/** Home: first press goes to the first non-blank character, second to column 0. */
export function smartHome(s: EditState): Edit | null {
  const { value, start, end } = s;
  if (end > start) return null;
  const ls = lineStartOf(value, start);
  const firstText = ls + indentOf(value.slice(ls, lineEndOf(value, start))).length;
  const target = start === firstText ? ls : firstText;
  return target === start ? null : noChange(target);
}

/* ───────────── Find / replace helpers ───────────── */

export function findMatches(value: string, query: string, caseSensitive: boolean): number[] {
  if (!query) return [];
  const hay = caseSensitive ? value : value.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const out: number[] = [];
  let i = hay.indexOf(needle);
  while (i >= 0 && out.length < 5000) {
    out.push(i);
    i = hay.indexOf(needle, i + Math.max(1, needle.length));
  }
  return out;
}

export function lineColOf(value: string, pos: number): { line: number; col: number } {
  let line = 1;
  for (let i = value.indexOf("\n"); i >= 0 && i < pos; i = value.indexOf("\n", i + 1)) line++;
  return { line, col: pos - lineStartOf(value, pos) + 1 };
}
