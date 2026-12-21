import { create } from "zustand";
import type { IssueHighlight } from "@pump/shared";

export type ColorMode = "dark" | "light";
export type ColorThemeId =
  | "turbo-prism"
  | "midnight-cyan"
  | "emerald-forge"
  | "sunset-ember"
  | "royal-violet"
  | "slate-mono";

export type SettingsCategoryId = "display" | "issues" | "links" | "info";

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
    text: string;
    muted: string;
  };
}

export const COLOR_THEMES: ColorThemeDefinition[] = [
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
          : "turbo-prism";
      const showSelectionReporter = parsed.showSelectionReporter !== false;
      return { mode, themeId, showSelectionReporter };
    }
  } catch {
    // ignore storage errors
  }
  return { mode: "dark", themeId: "turbo-prism", showSelectionReporter: true };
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
  root.style.setProperty("--smp-text", palette.text);
  root.style.setProperty("--smp-muted", palette.muted);
  root.style.colorScheme = mode;
}

interface ThemeStoreState {
  mode: ColorMode;
  themeId: ColorThemeId;
  showSelectionReporter: boolean;
  settingsModalOpen: boolean;
  settingsCategory: SettingsCategoryId;
  issueModalOpen: boolean;
  issueModalTab: "report" | "list";
  issueHighlightDraft: IssueHighlight | null;
  openIssueCount: number;
  setMode: (mode: ColorMode) => void;
  setThemeId: (themeId: ColorThemeId) => void;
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
applyThemeToDocument(initial.themeId, initial.mode);

export const useThemeStore = create<ThemeStoreState>((set, get) => ({
  mode: initial.mode,
  themeId: initial.themeId,
  showSelectionReporter: initial.showSelectionReporter,
  settingsModalOpen: false,
  settingsCategory: "display",
  issueModalOpen: false,
  issueModalTab: "report",
  issueHighlightDraft: null,
  openIssueCount: 0,

  setMode(mode) {
    const themeId = get().themeId;
    applyThemeToDocument(themeId, mode);
    savePrefs({
      mode,
      themeId,
      showSelectionReporter: get().showSelectionReporter,
    });
    set({ mode });
  },

  setThemeId(themeId) {
    const mode = get().mode;
    applyThemeToDocument(themeId, mode);
    savePrefs({
      mode,
      themeId,
      showSelectionReporter: get().showSelectionReporter,
    });
    set({ themeId });
  },

  setShowSelectionReporter(show) {
    savePrefs({
      mode: get().mode,
      themeId: get().themeId,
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
