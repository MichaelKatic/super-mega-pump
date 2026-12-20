import { create } from "zustand";
import { usePumpStore } from "./usePumpStore.js";

export type LinkOpenMode = "tab" | "external" | "popup";

const STORAGE_KEY = "smp-link-prefs-v1";

interface DesktopLinkBridge {
  readUiPref?: (key: string) => Promise<unknown>;
  writeUiPref?: (key: string, value: unknown) => Promise<{ ok: boolean }>;
  openLink?: (url: string, mode: "external" | "popup") => Promise<{ ok: boolean }>;
}

function getBridge(): DesktopLinkBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { pumpDesktop?: DesktopLinkBridge }).pumpDesktop;
}

function loadInitialMode(): LinkOpenMode {
  if (typeof window === "undefined") return "tab";
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return "tab";
    const parsed = JSON.parse(raw) as { defaultLinkAction?: string };
    if (
      parsed.defaultLinkAction === "tab" ||
      parsed.defaultLinkAction === "external" ||
      parsed.defaultLinkAction === "popup"
    ) {
      return parsed.defaultLinkAction;
    }
  } catch {
    // ignore
  }
  return "tab";
}

function saveMode(mode: LinkOpenMode): void {
  const payload = { defaultLinkAction: mode };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore
    }
  }
  const bridge = getBridge();
  if (bridge?.writeUiPref) {
    void bridge.writeUiPref(STORAGE_KEY, payload).catch(() => {});
  }
}

interface LinkPrefsState {
  defaultLinkAction: LinkOpenMode;
  linkSettingsOpen: boolean;
  setDefaultLinkAction: (mode: LinkOpenMode) => void;
  setLinkSettingsOpen: (open: boolean) => void;
}

export const useLinkPrefsStore = create<LinkPrefsState>((set) => ({
  defaultLinkAction: loadInitialMode(),
  linkSettingsOpen: false,

  setDefaultLinkAction(mode) {
    set({ defaultLinkAction: mode });
    saveMode(mode);
  },

  setLinkSettingsOpen(open) {
    set({ linkSettingsOpen: open });
  },
}));

export function openLinkWithMode(url: string, overrideMode?: LinkOpenMode): void {
  if (!/^https?:\/\//i.test(url)) return;
  const mode = overrideMode ?? useLinkPrefsStore.getState().defaultLinkAction;
  if (mode === "tab") {
    usePumpStore.getState().openWebTab(url);
    return;
  }
  const bridge = getBridge();
  if (bridge?.openLink) {
    void bridge.openLink(url, mode).catch(() => {
      window.open(url, "_blank", "noopener,noreferrer");
    });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

if (typeof window !== "undefined") {
  const bridge = getBridge();
  if (bridge?.readUiPref) {
    void bridge
      .readUiPref(STORAGE_KEY)
      .then((diskVal) => {
        if (!diskVal || typeof diskVal !== "object") return;
        const mode = (diskVal as { defaultLinkAction?: string }).defaultLinkAction;
        if (mode === "tab" || mode === "external" || mode === "popup") {
          useLinkPrefsStore.setState({ defaultLinkAction: mode });
        }
      })
      .catch(() => {});
  }
}
