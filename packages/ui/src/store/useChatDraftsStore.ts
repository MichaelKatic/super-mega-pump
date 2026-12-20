import { create } from "zustand";

const STORAGE_KEY = "smp-chat-drafts-v1";
const MAX_DRAFTS = 200;

interface DesktopPrefBridge {
  readUiPref?: (key: string) => Promise<unknown>;
  writeUiPref?: (key: string, value: unknown) => Promise<{ ok: boolean }>;
}

function getDesktopBridge(): DesktopPrefBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { pumpDesktop?: DesktopPrefBridge }).pumpDesktop;
}

function loadInitialDrafts(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.length > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function pruneDrafts(drafts: Record<string, string>): Record<string, string> {
  const entries = Object.entries(drafts).filter(([, v]) => v.length > 0);
  if (entries.length <= MAX_DRAFTS) {
    return Object.fromEntries(entries);
  }
  return Object.fromEntries(entries.slice(entries.length - MAX_DRAFTS));
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let latestDrafts: Record<string, string> = loadInitialDrafts();
const dirtyKeys = new Set<string>();

function flushDraftsNow(): void {
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  const pruned = pruneDrafts(latestDrafts);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // Ignore quota errors
    }
  }
  const bridge = getDesktopBridge();
  if (bridge?.writeUiPref) {
    void bridge.writeUiPref(STORAGE_KEY, pruned).catch(() => {});
  }
}

function schedulePersist(drafts: Record<string, string>): void {
  latestDrafts = drafts;
  if (persistTimer !== null) {
    clearTimeout(persistTimer);
  }
  persistTimer = setTimeout(flushDraftsNow, 250);
}

interface ChatDraftsState {
  drafts: Record<string, string>;
  setDraft: (key: string, value: string | ((prev: string) => string)) => void;
  clearDraft: (key: string) => void;
}

export const useChatDraftsStore = create<ChatDraftsState>((set) => ({
  drafts: latestDrafts,

  setDraft(key, value) {
    dirtyKeys.add(key);
    set((state) => {
      const prev = state.drafts[key] ?? "";
      const nextVal = typeof value === "function" ? value(prev) : value;
      if (nextVal === prev) return state;
      const next = { ...state.drafts };
      if (nextVal.length === 0) {
        delete next[key];
      } else {
        next[key] = nextVal;
      }
      schedulePersist(next);
      return { drafts: next };
    });
  },

  clearDraft(key) {
    dirtyKeys.add(key);
    set((state) => {
      if (!(key in state.drafts)) return state;
      const next = { ...state.drafts };
      delete next[key];
      latestDrafts = next;
      flushDraftsNow();
      return { drafts: next };
    });
  },
}));

// Hydrate from disk-backed ~/.super-mega-pump/ui-prefs.json on startup/reload
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", flushDraftsNow);

  const bridge = getDesktopBridge();
  if (bridge?.readUiPref) {
    void bridge
      .readUiPref(STORAGE_KEY)
      .then((diskVal) => {
        if (!diskVal || typeof diskVal !== "object" || Array.isArray(diskVal)) return;
        const diskDrafts = diskVal as Record<string, unknown>;
        useChatDraftsStore.setState((state) => {
          let changed = false;
          const merged = { ...state.drafts };
          for (const [k, v] of Object.entries(diskDrafts)) {
            if (typeof v === "string" && v.length > 0 && !dirtyKeys.has(k) && !(k in merged)) {
              merged[k] = v;
              changed = true;
            }
          }
          if (!changed) return state;
          latestDrafts = merged;
          return { drafts: merged };
        });
      })
      .catch(() => {});
  }
}
