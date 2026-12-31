import { describe, expect, it } from "vitest";
import {
  deleteLines,
  detectIndentUnit,
  duplicateLines,
  moveLines,
  onBackspace,
  onEnter,
  onTab,
  onTypeChar,
  smartHome,
  toggleComment,
  type Edit,
  type EditState,
} from "../lib/codeEdit.js";

/** Applies an edit the way the editor does and returns text with the selection as |...|. */
function run(value: string, edit: Edit | null): string {
  if (!edit) return "<none>";
  const out = value.slice(0, edit.from) + edit.text + value.slice(edit.to);
  const s = edit.selStart;
  const e = edit.selEnd;
  return s === e ? out.slice(0, s) + "|" + out.slice(s) : out.slice(0, s) + "[" + out.slice(s, e) + "]" + out.slice(e);
}
const st = (value: string, start: number, end = start): EditState => ({ value, start, end });
/** "a|b" -> state with caret at the bar; "a[b]c" -> selection. */
function at(src: string): EditState {
  const caret = src.indexOf("|");
  if (caret >= 0) return st(src.replace("|", ""), caret);
  const a = src.indexOf("[");
  const b = src.indexOf("]") - 1;
  return st(src.replace("[", "").replace("]", ""), a, b);
}
const apply = (src: string, fn: (s: EditState) => Edit | null) => {
  const s = at(src);
  return run(s.value, fn(s));
};

describe("auto indent", () => {
  it("keeps the indent on Enter", () => {
    expect(apply("  foo|", (s) => onEnter(s, "ts", "  "))).toBe("  foo\n  |");
  });
  it("adds one level after an opener and splits a bracket pair", () => {
    expect(apply("if (x) {|", (s) => onEnter(s, "ts", "  "))).toBe("if (x) {\n  |");
    expect(apply("f({|})", (s) => onEnter(s, "ts", "  "))).toBe("f({\n  |\n})");
  });
  it("indents after lua block openers and python colons", () => {
    expect(apply("function f()|", (s) => onEnter(s, "lua", "\t"))).toBe("function f()\n\t|");
    expect(apply("if x then|", (s) => onEnter(s, "lua", "  "))).toBe("if x then\n  |");
    expect(apply("def f():|", (s) => onEnter(s, "py", "    "))).toBe("def f():\n    |");
  });
});

describe("tab", () => {
  it("inserts up to the next stop and indents/outdents blocks", () => {
    expect(apply("a|", (s) => onTab(s, false, "  "))).toBe("a |");
    expect(apply("[a\nb]", (s) => onTab(s, false, "  "))).toBe("  [a\n  b]");
    expect(apply("[  a\n    b]", (s) => onTab(s, true, "  "))).toBe("[a\n  b]");
    expect(apply("\tx|", (s) => onTab(s, true, "\t"))).toBe("x|");
  });
});

describe("pairs", () => {
  it("auto-closes, overtypes and wraps", () => {
    expect(apply("f|", (s) => onTypeChar(s, "(", "ts", "  "))).toBe("f(|)");
    expect(apply("f(|)", (s) => onTypeChar(s, ")", "ts", "  "))).toBe("f()|");
    expect(apply("[x]", (s) => onTypeChar(s, '"', "ts", "  "))).toBe('"[x]"');
    expect(apply("x = |", (s) => onTypeChar(s, '"', "ts", "  "))).toBe('x = "|"');
    expect(apply("don|", (s) => onTypeChar(s, "'", "ts", "  "))).toBe("<none>");
  });
  it("steps a closer back one level on an indented line", () => {
    expect(apply("{\n  |", (s) => onTypeChar(s, "}", "ts", "  "))).toBe("{\n}|");
  });
  it("dedents lua end", () => {
    expect(apply("if x then\n  en|", (s) => onTypeChar(s, "d", "lua", "  "))).toBe("if x then\nend|");
  });
  it("backspace removes an empty pair or one indent stop", () => {
    expect(apply("f(|)", (s) => onBackspace(s, "  "))).toBe("f|");
    expect(apply("    |x", (s) => onBackspace(s, "  "))).toBe("  |x");
  });
});

describe("comments and lines", () => {
  it("toggles line comments on and off", () => {
    expect(apply("[a\n  b]", (s) => toggleComment(s, "lua"))).toBe("-- [a\n--   b]");
    expect(apply("[-- a\n--   b]", (s) => toggleComment(s, "lua"))).toBe("[a\n  b]");
    expect(apply("a|", (s) => toggleComment(s, "css"))).toBe("/* a */|");
  });
  it("moves, duplicates and deletes lines", () => {
    expect(apply("a\nb|\nc", (s) => moveLines(s, -1))).toBe("b|\na\nc");
    expect(apply("a|\nb\nc", (s) => moveLines(s, 1))).toBe("b\na|\nc");
    expect(apply("a|\nb", (s) => duplicateLines(s, 1))).toBe("a\na|\nb");
    expect(apply("a\nb|\nc", (s) => deleteLines(s))).toBe("a\n|c");
    expect(apply("a\nb|", (s) => deleteLines(s))).toBe("a|");
  });
  it("smart home toggles between indent and column 0", () => {
    expect(apply("  ab|", (s) => smartHome(s))).toBe("  |ab");
    expect(apply("  |ab", (s) => smartHome(s))).toBe("|  ab");
  });
  it("detects the indent unit", () => {
    expect(detectIndentUnit("a\n\tb\n\tc")).toBe("\t");
    expect(detectIndentUnit("a\n    b\n        c")).toBe("    ");
    expect(detectIndentUnit("a\nb")).toBe("  ");
  });
});
