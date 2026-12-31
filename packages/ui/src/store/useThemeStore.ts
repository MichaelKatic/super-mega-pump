import { create } from "zustand";
import type { IssueHighlight } from "@pump/shared";
import {
  FOLLOW_APP_SYNTAX,
  SYNTAX_THEMES,
  resolveSyntaxTheme,
} from "../lib/syntaxThemes.js";

export type ColorMode = "dark" | "light";
export type ColorThemeId =
  | "super-mega-pump"
  | "high-contrast"
  | "color-blind"
  | "terminal"
  | "claude"
  | "antigravity"
  | "chatgpt"
  | "turbo-prism"
  | "midnight-cyan"
  | "emerald-forge"
  | "sunset-ember"
  | "royal-violet"
  | "slate-mono";

export type SettingsCategoryId =
  | "display"
  | "chat"
  | "dictionary"
  | "code"
  | "issues"
  | "links"
  | "import"
  | "info";

export interface ColorThemeDefinition {
  id: ColorThemeId;
  name: string;
  tagline: string;
  dark: {
    bg: string;
    panel: string;
    surface: string;
    border: string;
    accent: string;
    accentSecondary: string;
    accentTertiary?: string;
    /** Sparing warm highlights (yellow / orange from "Super" & "Mega") */
    warmYellow?: string;
    warmOrange?: string;
    text: string;
    muted: string;
  };
  light: {
    bg: string;
    panel: string;
    surface: string;
    border: string;
    accent: string;
    accentSecondary: string;
    accentTertiary?: string;
    /** Sparing warm highlights (yellow / orange from "Super" & "Mega") */
    warmYellow?: string;
    warmOrange?: string;
    text: string;
    muted: string;
  };
}

export const COLOR_THEMES: ColorThemeDefinition[] = [
  {
    id: "super-mega-pump",
    name: "Super Mega Pump",
    tagline: "The PUMP gradient: electric cyan, violet & hot pink",
    dark: {
      bg: "#0a0713",
      panel: "#100b1e",
      surface: "#1a1230",
      border: "#2d2150",
      accent: "#2ee6ff",
      accentSecondary: "#b66bff",
      accentTertiary: "#ff4fa3",
      warmYellow: "#ffd23f",
      warmOrange: "#ff8a3d",
      text: "#eee9ff",
      muted: "#a79cc9",
    },
    light: {
      bg: "#f7f4fe",
      panel: "#ffffff",
      surface: "#eee8fb",
      border: "#d8cbf2",
      accent: "#0a7c9c",
      accentSecondary: "#7c3aed",
      accentTertiary: "#d81b78",
      warmYellow: "#b88400",
      warmOrange: "#d4550a",
      text: "#1a1030",
      muted: "#5b4b7e",
    },
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    tagline: "Pure black & white with bold yellow focus",
    dark: {
      bg: "#000000",
      panel: "#000000",
      surface: "#0d0d0d",
      border: "#ffffff",
      accent: "#ffee00",
      accentSecondary: "#00e5ff",
      accentTertiary: "#ff6bd5",
      text: "#ffffff",
      muted: "#e0e0e0",
    },
    light: {
      bg: "#ffffff",
      panel: "#ffffff",
      surface: "#f2f2f2",
      border: "#000000",
      accent: "#0000cc",
      accentSecondary: "#7a0099",
      accentTertiary: "#b00020",
      text: "#000000",
      muted: "#1a1a1a",
    },
  },
  {
    id: "color-blind",
    name: "Color-blind Friendly",
    tagline: "Okabe-Ito palette: blue & orange, no red/green reliance",
    dark: {
      bg: "#0b0f14",
      panel: "#10161d",
      surface: "#17202a",
      border: "#2a3948",
      accent: "#56b4e9",
      accentSecondary: "#e69f00",
      accentTertiary: "#cc79a7",
      text: "#eef3f8",
      muted: "#9fb0c3",
    },
    light: {
      bg: "#f5f8fb",
      panel: "#ffffff",
      surface: "#e9f0f7",
      border: "#c7d5e3",
      accent: "#0072b2",
      accentSecondary: "#b45300",
      accentTertiary: "#a02d78",
      text: "#0f1b28",
      muted: "#43566b",
    },
  },
  {
    id: "terminal",
    name: "Terminal",
    tagline: "Classic green phosphor on black, monospace everywhere",
    dark: {
      bg: "#000000",
      panel: "#020a02",
      surface: "#061406",
      border: "#0f5a0f",
      accent: "#33ff66",
      accentSecondary: "#b6ff00",
      accentTertiary: "#00ffaa",
      text: "#33ff33",
      muted: "#1fb81f",
    },
    light: {
      bg: "#e8f5e8",
      panel: "#f2fbf2",
      surface: "#d9edd9",
      border: "#2e7d32",
      accent: "#0a6b0a",
      accentSecondary: "#2e6b00",
      accentTertiary: "#0b6b4f",
      text: "#063b06",
      muted: "#2c6b2c",
    },
  },
  {
    id: "claude",
    name: "Claude",
    tagline: "Warm charcoal with Claude's terracotta orange",
    dark: {
      bg: "#1f1e1d",
      panel: "#262624",
      surface: "#30302e",
      border: "#3d3c39",
      accent: "#d97757",
      accentSecondary: "#e8a27c",
      accentTertiary: "#8fb573",
      text: "#f0eee6",
      muted: "#a8a69c",
    },
    light: {
      bg: "#faf9f5",
      panel: "#ffffff",
      surface: "#f0eee6",
      border: "#e3dacc",
      accent: "#b9532f",
      accentSecondary: "#c6613f",
      accentTertiary: "#4f7a37",
      text: "#1f1e1d",
      muted: "#66645c",
    },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    tagline: "Near-black canvas with Gemini blue & teal",
    dark: {
      bg: "#0b0b0c",
      panel: "#121214",
      surface: "#1a1a1d",
      border: "#27272b",
      accent: "#4d8dff",
      accentSecondary: "#34d1c3",
      accentTertiary: "#8ab4ff",
      text: "#ebebed",
      muted: "#8b8b93",
    },
    light: {
      bg: "#f6f7fb",
      panel: "#ffffff",
      surface: "#eceef6",
      border: "#d9dcea",
      accent: "#1f5fd6",
      accentSecondary: "#0b8f86",
      accentTertiary: "#3b6fd6",
      text: "#14151a",
      muted: "#555a6b",
    },
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    tagline: "Neutral graphite with OpenAI blue & green",
    dark: {
      bg: "#212121",
      panel: "#181818",
      surface: "#2f2f2f",
      border: "#3b3b3b",
      accent: "#4a8bf5",
      accentSecondary: "#10a37f",
      accentTertiary: "#b4b4b4",
      text: "#ececec",
      muted: "#9b9b9b",
    },
    light: {
      bg: "#ffffff",
      panel: "#f9f9f9",
      surface: "#f0f0f0",
      border: "#e3e3e3",
      accent: "#1a5fd8",
      accentSecondary: "#0b7a5e",
      accentTertiary: "#5d5d5d",
      text: "#0d0d0d",
      muted: "#5d5d5d",
    },
  },
  {
    id: "turbo-prism",
    name: "Turbo Prism",
    tagline: "Signature cyan, violet & warm gold accents",
    dark: {
      bg: "#090b10",
      panel: "#0d1117",
      surface: "#131922",
      border: "#1f2633",
      accent: "#22d3ee",
      accentSecondary: "#a855f7",
      text: "#e6edf3",
      muted: "#94a3b8",
    },
    light: {
      bg: "#f4f7fb",
      panel: "#ffffff",
      surface: "#eef3f9",
      border: "#d5dfec",
      accent: "#0891b2",
      accentSecondary: "#7c3aed",
      text: "#0f172a",
      muted: "#475569",
    },
  },
  {
    id: "midnight-cyan",
    name: "Oceanic Blue",
    tagline: "Crisp deep navy & electric sky blue",
    dark: {
      bg: "#070c16",
      panel: "#0c1424",
      surface: "#121e33",
      border: "#1d2d4a",
      accent: "#38bdf8",
      accentSecondary: "#2563eb",
      text: "#e6f1ff",
      muted: "#8ea8cc",
    },
    light: {
      bg: "#f1f6fc",
      panel: "#ffffff",
      surface: "#e6f0fa",
      border: "#c9dcf0",
      accent: "#0284c7",
      accentSecondary: "#1d4ed8",
      text: "#0b192c",
      muted: "#456080",
    },
  },
  {
    id: "emerald-forge",
    name: "Emerald Forge",
    tagline: "Forest carbon with vibrant mint highlights",
    dark: {
      bg: "#070e0c",
      panel: "#0c1714",
      surface: "#12221d",
      border: "#1c332c",
      accent: "#10b981",
      accentSecondary: "#14b8a6",
      text: "#e6f7f1",
      muted: "#8bb5a6",
    },
    light: {
      bg: "#f2faf6",
      panel: "#ffffff",
      surface: "#e4f4ec",
      border: "#c5e4d5",
      accent: "#059669",
      accentSecondary: "#0d9488",
      text: "#0b241b",
      muted: "#3f6a5a",
    },
  },
  {
    id: "sunset-ember",
    name: "Sunset Ember",
    tagline: "Warm obsidian with amber & coral glow",
    dark: {
      bg: "#100a08",
      panel: "#18100d",
      surface: "#231713",
      border: "#36241d",
      accent: "#fb923c",
      accentSecondary: "#f43f5e",
      text: "#fdf2ea",
      muted: "#b99c8c",
    },
    light: {
      bg: "#fdf6f1",
      panel: "#ffffff",
      surface: "#faebe0",
      border: "#ecd2be",
      accent: "#ea580c",
      accentSecondary: "#e11d48",
      text: "#27140c",
      muted: "#754f3c",
    },
  },
  {
    id: "royal-violet",
    name: "Royal Violet",
    tagline: "Velvet indigo with amethyst & magenta",
    dark: {
      bg: "#0b0814",
      panel: "#130e21",
      surface: "#1c1530",
      border: "#2c224a",
      accent: "#a855f7",
      accentSecondary: "#ec4899",
      text: "#f2ebff",
      muted: "#a596c4",
    },
    light: {
      bg: "#f7f3fc",
      panel: "#ffffff",
      surface: "#eee6fa",
      border: "#d9c8f2",
      accent: "#7c3aed",
      accentSecondary: "#db2777",
      text: "#1e1136",
      muted: "#5d4880",
    },
  },
  {
    id: "slate-mono",
    name: "Graphite Mono",
    tagline: "Minimal neutral monochrome workspace",
    dark: {
      bg: "#0a0a0c",
      panel: "#121216",
      surface: "#1a1a20",
      border: "#2a2a33",
      accent: "#e2e8f0",
      accentSecondary: "#94a3b8",
      text: "#f1f5f9",
      muted: "#9ca3af",
    },
    light: {
      bg: "#f5f5f7",
      panel: "#ffffff",
      surface: "#ebebef",
      border: "#d4d4dc",
      accent: "#18181b",
      accentSecondary: "#52525b",
      text: "#111114",
      muted: "#52525b",
    },
  },
];

const STORAGE_KEY = "smp:theme-prefs:v1";

interface PersistedThemePrefs {
  mode: ColorMode;
  themeId: ColorThemeId;
  showSelectionReporter: boolean;
  syntaxThemeId: string;
}

function loadPrefs(): PersistedThemePrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedThemePrefs>;
      const mode: ColorMode = parsed.mode === "light" ? "light" : "dark";
      const validIds = new Set(COLOR_THEMES.map((t) => t.id));
      const themeId: ColorThemeId =
        parsed.themeId && validIds.has(parsed.themeId)
          ? parsed.themeId
          : "super-mega-pump";
      const showSelectionReporter = parsed.showSelectionReporter !== false;
      const syntaxThemeId =
        parsed.syntaxThemeId === FOLLOW_APP_SYNTAX ||
        SYNTAX_THEMES.some((t) => t.id === parsed.syntaxThemeId)
          ? (parsed.syntaxThemeId as string)
          : FOLLOW_APP_SYNTAX;
      return { mode, themeId, showSelectionReporter, syntaxThemeId };
    }
  } catch {
    // ignore storage errors
  }
  return {
    mode: "dark",
    themeId: "super-mega-pump",
    showSelectionReporter: true,
    syntaxThemeId: FOLLOW_APP_SYNTAX,
  };
}

function savePrefs(prefs: PersistedThemePrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

export function applyThemeToDocument(
  themeId: ColorThemeId,
  mode: ColorMode,
  syntaxThemeId: string = FOLLOW_APP_SYNTAX,
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-theme", themeId);
  root.setAttribute("data-mode", mode);
  const def = COLOR_THEMES.find((t) => t.id === themeId) ?? COLOR_THEMES[0]!;
  const palette = mode === "light" ? def.light : def.dark;
  root.style.setProperty("--smp-bg", palette.bg);
  root.style.setProperty("--smp-panel", palette.panel);
  root.style.setProperty("--smp-surface", palette.surface);
  root.style.setProperty("--smp-border", palette.border);
  root.style.setProperty("--smp-accent", palette.accent);
  root.style.setProperty("--smp-accent-2", palette.accentSecondary);
  root.style.setProperty(
    "--smp-accent-3",
    palette.accentTertiary ?? palette.accentSecondary,
  );
  root.style.setProperty(
    "--smp-warm-yellow",
    palette.warmYellow ?? palette.accent,
  );
  root.style.setProperty(
    "--smp-warm-orange",
    palette.warmOrange ?? palette.accentSecondary,
  );
  root.style.setProperty("--smp-text", palette.text);
  root.style.setProperty("--smp-muted", palette.muted);
  root.style.colorScheme = mode;

  const syn = resolveSyntaxTheme(syntaxThemeId, themeId);
  const synPalette = mode === "light" ? syn.light : syn.dark;
  for (const [token, color] of Object.entries(synPalette)) {
    root.style.setProperty(`--smp-syn-${token}`, color);
  }
}

interface ThemeStoreState {
  mode: ColorMode;
  themeId: ColorThemeId;
  syntaxThemeId: string;
  showSelectionReporter: boolean;
  settingsModalOpen: boolean;
  settingsCategory: SettingsCategoryId;
  issueModalOpen: boolean;
  issueModalTab: "report" | "list";
  issueHighlightDraft: IssueHighlight | null;
  openIssueCount: number;
  setMode: (mode: ColorMode) => void;
  setThemeId: (themeId: ColorThemeId) => void;
  setSyntaxThemeId: (syntaxThemeId: string) => void;
  setShowSelectionReporter: (show: boolean) => void;
  openSettingsModal: (category?: SettingsCategoryId) => void;
  closeSettingsModal: () => void;
  setSettingsCategory: (category: SettingsCategoryId) => void;
  openIssueModal: (opts?: {
    tab?: "report" | "list";
    highlight?: IssueHighlight | null;
  }) => void;
  closeIssueModal: () => void;
  setIssueModalTab: (tab: "report" | "list") => void;
  setIssueHighlightDraft: (highlight: IssueHighlight | null) => void;
  setOpenIssueCount: (count: number) => void;
}

const initial = loadPrefs();
applyThemeToDocument(initial.themeId, initial.mode, initial.syntaxThemeId);

export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  mode: initial.mode,
  themeId: initial.themeId,
  syntaxThemeId: initial.syntaxThemeId,
  showSelectionReporter: initial.showSelectionReporter,
  settingsModalOpen: false,
  settingsCategory: "display",
  issueModalOpen: false,
  issueModalTab: "report",
  issueHighlightDraft: null,
  openIssueCount: 0,

  setMode(mode) {
    const { themeId, syntaxThemeId } = get();
    applyThemeToDocument(themeId, mode, syntaxThemeId);
    savePrefs({
      mode,
      themeId,
      syntaxThemeId,
      showSelectionReporter: get().showSelectionReporter,
    });
    set({ mode });
  },

  setThemeId(themeId) {
    const { mode, syntaxThemeId } = get();
    applyThemeToDocument(themeId, mode, syntaxThemeId);
    savePrefs({
      mode,
      themeId,
      syntaxThemeId,
      showSelectionReporter: get().showSelectionReporter,
    });
    set({ themeId });
  },

  setSyntaxThemeId(syntaxThemeId) {
    const { mode, themeId } = get();
    applyThemeToDocument(themeId, mode, syntaxThemeId);
    savePrefs({
      mode,
      themeId,
      syntaxThemeId,
      showSelectionReporter: get().showSelectionReporter,
    });
    set({ syntaxThemeId });
  },

  setShowSelectionReporter(show) {
    savePrefs({
      mode: get().mode,
      themeId: get().themeId,
      syntaxThemeId: get().syntaxThemeId,
      showSelectionReporter: show,
    });
    set({ showSelectionReporter: show });
  },

  openSettingsModal(category = "display") {
    set({ settingsModalOpen: true, settingsCategory: category });
  },

  closeSettingsModal() {
    set({ settingsModalOpen: false });
  },

  setSettingsCategory(category) {
    set({ settingsCategory: category });
  },

  openIssueModal(opts) {
    set((state) => ({
      issueModalOpen: true,
      issueModalTab: opts?.tab ?? "report",
      issueHighlightDraft:
        opts && "highlight" in opts
          ? (opts.highlight ?? null)
          : state.issueHighlightDraft,
    }));
  },

  closeIssueModal() {
    set({ issueModalOpen: false });
  },

  setIssueModalTab(tab) {
    set({ issueModalTab: tab });
  },

  setIssueHighlightDraft(highlight) {
    set({ issueHighlightDraft: highlight });
  },

  setOpenIssueCount(count) {
    set({ openIssueCount: Math.max(0, count) });
  },
}));

// Desktop: the native right-click menu ("Edit dictionary…") asks to open a
// settings page.
{
  const b =
    typeof window === "undefined"
      ? undefined
      : (window as unknown as {
          pumpDesktop?: {
            onOpenSettings?: (l: (p: { category: string }) => void) => () => void;
          };
        }).pumpDesktop;
  b?.onOpenSettings?.(({ category }) => {
    useThemeStore.getState().openSettingsModal(category as SettingsCategoryId);
  });
}
