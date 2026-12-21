import type { SyntaxTokenType } from "./syntaxHighlight.js";

export type SyntaxPalette = Record<Exclude<SyntaxTokenType, "plain">, string> & {
  plain: string;
};

export interface SyntaxThemeDefinition {
  id: string;
  name: string;
  dark: SyntaxPalette;
  light: SyntaxPalette;
}

const p = (
  kw: string,
  str: string,
  com: string,
  num: string,
  fn: string,
  typ: string,
  prop: string,
  op: string,
  v: string,
  tag: string,
  attr: string,
  plain: string,
): SyntaxPalette => ({ kw, str, com, num, fn, typ, prop, op, var: v, tag, attr, plain });

export const SYNTAX_THEMES: SyntaxThemeDefinition[] = [
  {
    id: "smp",
    name: "Super Mega Pump",
    dark: p("#ff5fb0", "#ffd166", "#7d7aa6", "#ff9f43", "#2ee6ff", "#b88bff", "#8fe9ff", "#c7bfe8", "#ffb86b", "#ff5fb0", "#b88bff", "#e9e4ff"),
    light: p("#c2185b", "#8a5a00", "#6b6890", "#b34700", "#00758f", "#6a2fd0", "#00677d", "#4a4568", "#a8430c", "#c2185b", "#6a2fd0", "#1d1633"),
  },
  {
    id: "one-dark",
    name: "One Dark",
    dark: p("#c678dd", "#98c379", "#7f848e", "#d19a66", "#61afef", "#e5c07b", "#e06c75", "#abb2bf", "#e06c75", "#e06c75", "#d19a66", "#dcdfe4"),
    light: p("#a626a4", "#3f7d20", "#7a7f8a", "#a05a00", "#2267c5", "#8a6200", "#c0392b", "#383a42", "#c0392b", "#c0392b", "#a05a00", "#23252b"),
  },
  {
    id: "dracula",
    name: "Dracula",
    dark: p("#ff79c6", "#f1fa8c", "#8a93c2", "#bd93f9", "#50fa7b", "#8be9fd", "#ffb86c", "#f8f8f2", "#ffb86c", "#ff79c6", "#50fa7b", "#f8f8f2"),
    light: p("#c2185b", "#7a6a00", "#6a6f99", "#6a3fc0", "#1b7f3b", "#00758f", "#b05500", "#2a2a35", "#b05500", "#c2185b", "#1b7f3b", "#1f1f2b"),
  },
  {
    id: "monokai",
    name: "Monokai",
    dark: p("#f92672", "#e6db74", "#8f8f7a", "#ae81ff", "#a6e22e", "#66d9ef", "#fd971f", "#f8f8f2", "#fd971f", "#f92672", "#a6e22e", "#f8f8f2"),
    light: p("#c4144f", "#7a6f00", "#78786a", "#6b3fd0", "#4f7d00", "#007f99", "#b25f00", "#272822", "#b25f00", "#c4144f", "#4f7d00", "#272822"),
  },
  {
    id: "nord",
    name: "Nord",
    dark: p("#81a1c1", "#a3be8c", "#7b88a1", "#b48ead", "#88c0d0", "#8fbcbb", "#d8dee9", "#eceff4", "#d08770", "#81a1c1", "#8fbcbb", "#e5e9f0"),
    light: p("#3b5b85", "#46703a", "#6b7790", "#8a4f8a", "#1c6f87", "#2b7a78", "#3b4252", "#2e3440", "#b0502a", "#3b5b85", "#2b7a78", "#2e3440"),
  },
  {
    id: "solarized",
    name: "Solarized",
    dark: p("#b5c200", "#2aa198", "#7a929a", "#d33682", "#4aa0e6", "#e0a100", "#93a1a1", "#a8b5b5", "#e0663a", "#4aa0e6", "#93a1a1", "#b9c4c4"),
    light: p("#6c7a00", "#1c7a72", "#6b8288", "#b0225f", "#1f6fb0", "#996f00", "#586e75", "#586e75", "#b84a1c", "#1f6fb0", "#586e75", "#3c4f55"),
  },
  {
    id: "github",
    name: "GitHub",
    dark: p("#ff7b72", "#a5d6ff", "#8b949e", "#79c0ff", "#d2a8ff", "#ffa657", "#79c0ff", "#c9d1d9", "#ffa657", "#7ee787", "#79c0ff", "#e6edf3"),
    light: p("#cf222e", "#0a3069", "#57606a", "#0550ae", "#8250df", "#953800", "#0550ae", "#24292f", "#953800", "#116329", "#0550ae", "#1f2328"),
  },
  {
    id: "color-blind",
    name: "Color-blind safe",
    dark: p("#e69f00", "#56b4e9", "#8b98a8", "#f0e442", "#009e73", "#cc79a7", "#56b4e9", "#c9d3de", "#d55e00", "#e69f00", "#cc79a7", "#e8eef5"),
    light: p("#a85d00", "#005f99", "#5e6b7a", "#7a6a00", "#006b4f", "#a02d78", "#005f99", "#2a3948", "#b24300", "#a85d00", "#a02d78", "#14212e"),
  },
  {
    id: "terminal",
    name: "Terminal Green",
    dark: p("#9dff4d", "#33ff66", "#1f9e3d", "#c8ff3d", "#7dffb0", "#00ffaa", "#5cff7a", "#33ff33", "#b6ff00", "#9dff4d", "#00ffaa", "#33ff33"),
    light: p("#1b5e20", "#0a6b2a", "#4a7a4a", "#2e6b00", "#0b5d3a", "#0b6b4f", "#1a6b1a", "#063b06", "#3d6b00", "#1b5e20", "#0b6b4f", "#063b06"),
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    dark: p("#ff6bd5", "#ffee00", "#b8b8b8", "#ff9a3c", "#00e5ff", "#7dffb2", "#a8d8ff", "#ffffff", "#ffb347", "#ff6bd5", "#00e5ff", "#ffffff"),
    light: p("#a0007a", "#6b3f00", "#444444", "#8f2d00", "#00508a", "#005c2e", "#003f7f", "#000000", "#8f3a00", "#a0007a", "#00508a", "#000000"),
  },
];

export const FOLLOW_APP_SYNTAX = "auto";

/** Which syntax theme "Follow app theme" resolves to. */
export function syntaxThemeForAppTheme(appThemeId: string): string {
  switch (appThemeId) {
    case "high-contrast":
    case "color-blind":
    case "terminal":
      return appThemeId;
    default:
      return "smp";
  }
}

export function resolveSyntaxTheme(
  syntaxId: string,
  appThemeId: string,
): SyntaxThemeDefinition {
  const id = syntaxId === FOLLOW_APP_SYNTAX ? syntaxThemeForAppTheme(appThemeId) : syntaxId;
  return SYNTAX_THEMES.find((t) => t.id === id) ?? SYNTAX_THEMES[0]!;
}
