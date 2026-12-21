import { describe, expect, it } from "vitest";
import {
  SAMPLE_CODE,
  SYNTAX_LANGUAGES,
  resolveLanguage,
  tokenize,
} from "../lib/syntaxHighlight.js";
import { SYNTAX_THEMES, resolveSyntaxTheme } from "../lib/syntaxThemes.js";
import { COLOR_THEMES } from "../store/useThemeStore.js";

describe("syntax highlighting", () => {
  it("round-trips every sample without losing characters", () => {
    for (const lang of SYNTAX_LANGUAGES) {
      const code = SAMPLE_CODE[lang.id]!;
      expect(code, lang.id).toBeTruthy();
      const joined = tokenize(code, lang.id).map((t) => t.text).join("");
      expect(joined, lang.id).toBe(code);
    }
  });

  it("classifies basic TypeScript tokens", () => {
    const toks = tokenize('const x = foo("hi"); // c', "ts");
    const kinds = Object.fromEntries(toks.map((t) => [t.text, t.type]));
    expect(kinds["const"]).toBe("kw");
    expect(kinds["foo"]).toBe("fn");
    expect(kinds['"hi"']).toBe("str");
    expect(kinds["// c"]).toBe("com");
  });

  it("falls back to plain for unknown languages", () => {
    expect(tokenize("abc", "brainfuck")).toEqual([{ type: "plain", text: "abc" }]);
    expect(resolveLanguage("py")).toBe("python");
  });

  it("resolves follow-app syntax themes and ships new app themes", () => {
    expect(resolveSyntaxTheme("auto", "terminal").id).toBe("terminal");
    expect(resolveSyntaxTheme("auto", "turbo-prism").id).toBe("smp");
    expect(SYNTAX_THEMES.length).toBeGreaterThan(5);
    const ids = COLOR_THEMES.map((t) => t.id);
    for (const id of ["super-mega-pump", "high-contrast", "color-blind", "terminal"]) {
      expect(ids).toContain(id);
    }
    expect(ids[0]).toBe("super-mega-pump");
  });
});
