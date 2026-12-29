import { create } from "zustand";
import { usePumpStore } from "./usePumpStore.js";
import { useThemeStore } from "./useThemeStore.js";

/**
 * Back/forward history of where the user has been: tabs, modals, scroll positions,
 * caret jumps in files and saves. Ctrl+Left / Ctrl+Right walk it.
 */

export type NavModal = "accounts" | "tools:global" | "tools:session" | "models" | "selfEdit" | "settings";

export interface NavEntry {
  id: number;
  kind: "tab" | "scroll" | "line" | "modal" | "save";
  tabId?: string;
  modal?: NavModal;
  scrollTop?: number;
  line?: number;
  label: string;
  ts: number;
}

export interface NavRestoreRequest {
  tabId: string;
  scrollTop?: number;
  line?: number;
  nonce: number;
}

interface NavHistoryState {
  entries: NavEntry[];
  index: number;
  /** Set while history is applying a location, so the move itself is not recorded. */
  restoring: boolean;
  pending: NavRestoreRequest | null;
  record: (entry: Omit<NavEntry, "id" | "ts">) => void;
  back: () => Promise<void>;
  forward: () => Promise<void>;
  clearPending: (nonce: number) => void;
}

const MAX_ENTRIES = 200;
/** A scroll/line entry replaces the previous one for the same tab if it follows this closely. */
const COALESCE_MS = 4000;
let nextId = 1;
let nextNonce = 1;

function closeAllModals(): void {
  usePumpStore.setState({
    accountsModalOpen: false,
    toolsModalOpen: false,
    modelsModalOpen: false,
    selfEditModalOpen: false,
  });
  useThemeStore.getState().closeSettingsModal();
}

function openModal(modal: NavModal): void {
  const ps = usePumpStore.getState();
  if (modal === "accounts") ps.setAccountsModalOpen(true);
  else if (modal === "tools:global") ps.openToolsModal("global");
  else if (modal === "tools:session") ps.openToolsModal("session");
  else if (modal === "models") ps.openModelsModal();
  else if (modal === "selfEdit") ps.setSelfEditModalOpen(true);
  else useThemeStore.getState().openSettingsModal();
}

/** Applies one entry. Returns false when its target no longer exists (e.g. the tab was closed). */
async function applyEntry(entry: NavEntry): Promise<boolean> {
  closeAllModals();
  if (entry.kind === "modal" && entry.modal) {
    openModal(entry.modal);
    return true;
  }
  const tabId = entry.tabId;
  if (!tabId) return false;
  const ps = usePumpStore.getState();
  if (!ps.openTabs.some((t) => t.id === tabId)) return false;
  if (ps.activeTabId !== tabId) await ps.activateTab(tabId);
  if (entry.kind === "scroll" || entry.kind === "line" || entry.kind === "save") {
    useNavHistoryStore.setState({
      pending: {
        tabId,
        ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
        ...(entry.line !== undefined ? { line: entry.line } : {}),
        nonce: nextNonce++,
      },
    });
  }
  return true;
}

async function step(dir: 1 | -1): Promise<void> {
  const { entries, index, restoring } = useNavHistoryStore.getState();
  if (restoring) return;
  useNavHistoryStore.setState({ restoring: true });
  try {
    for (let j = index + dir; j >= 0 && j < entries.length; j += dir) {
      if (await applyEntry(entries[j]!)) {
        useNavHistoryStore.setState({ index: j });
        return;
      }
    }
  } finally {
    // Store subscribers fire synchronously; give late effects a moment before recording resumes.
    setTimeout(() => useNavHistoryStore.setState({ restoring: false }), 150);
  }
}

export const useNavHistoryStore = create<NavHistoryState>((set, get) => ({
  entries: [],
  index: -1,
  restoring: false,
  pending: null,

  record(entry) {
    const { entries, index, restoring } = get();
    if (restoring) return;
    const now = Date.now();
    const cur = entries[index];
    if (cur && cur.kind === entry.kind && cur.tabId === entry.tabId && cur.modal === entry.modal) {
      if (entry.kind === "tab" || entry.kind === "modal") return;
      if ((entry.kind === "scroll" || entry.kind === "line") && now - cur.ts < COALESCE_MS) {
        const replaced = entries.slice(0, index);
        replaced.push({ ...cur, ...entry, id: cur.id, ts: now });
        set({ entries: replaced, index: replaced.length - 1 });
        return;
      }
    }
    const kept = entries.slice(0, index + 1);
    kept.push({ ...entry, id: nextId++, ts: now });
    const trimmed = kept.length > MAX_ENTRIES ? kept.slice(kept.length - MAX_ENTRIES) : kept;
    set({ entries: trimmed, index: trimmed.length - 1 });
  },

  back: () => step(-1),
  forward: () => step(1),
  clearPending(nonce) {
    if (get().pending?.nonce === nonce) set({ pending: null });
  },
}));

/* ------------------------- recording helpers for views ------------------------ */

const scrollTimers = new Map<string, ReturnType<typeof setTimeout>>();
const lastRecordedScroll = new Map<string, number>();
const lastRecordedLine = new Map<string, number>();

/** Debounced: records where a tab was scrolled to once scrolling settles and moved far enough. */
export function noteScroll(tabId: string, scrollTop: number, label: string): void {
  clearTimeout(scrollTimers.get(tabId));
  scrollTimers.set(
    tabId,
    setTimeout(() => {
      const last = lastRecordedScroll.get(tabId);
      if (last !== undefined && Math.abs(scrollTop - last) < 400) return;
      lastRecordedScroll.set(tabId, scrollTop);
      useNavHistoryStore.getState().record({ kind: "scroll", tabId, scrollTop, label });
    }, 700),
  );
}

/** Debounced: records caret jumps of several lines in a file. */
export function noteLine(tabId: string, line: number, label: string): void {
  const key = `line:${tabId}`;
  clearTimeout(scrollTimers.get(key));
  scrollTimers.set(
    key,
    setTimeout(() => {
      const last = lastRecordedLine.get(tabId);
      lastRecordedLine.set(tabId, line);
      if (last !== undefined && Math.abs(line - last) < 8) return;
      useNavHistoryStore.getState().record({ kind: "line", tabId, line, label });
    }, 700),
  );
}

/* --------------------------------- wiring -------------------------------- */

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable;
}

/** Starts recording and the keyboard shortcuts. Call once; returns a cleanup. */
export function initNavHistory(): () => void {
  const rec = (entry: Omit<NavEntry, "id" | "ts">) => useNavHistoryStore.getState().record(entry);

  const tabLabel = (tabId: string): string => {
    const ps = usePumpStore.getState();
    const tab = ps.openTabs.find((t) => t.id === tabId);
    if (!tab) return "Tab";
    if (tab.kind === "chat") {
      return ps.sessions.find((s) => s.id === tab.sessionId)?.title ?? "Chat";
    }
    if (tab.kind === "file") return tab.relativePath;
    if (tab.kind === "project") {
      return ps.projects.find((p) => p.id === tab.projectId)?.name ?? "Project";
    }
    return "title" in tab ? String((tab as { title?: string }).title ?? "Tab") : "Tab";
  };

  const unsubPump = usePumpStore.subscribe((s, p) => {
    if (s.activeTabId && s.activeTabId !== p.activeTabId) {
      rec({ kind: "tab", tabId: s.activeTabId, label: tabLabel(s.activeTabId) });
    }
    if (s.accountsModalOpen && !p.accountsModalOpen) rec({ kind: "modal", modal: "accounts", label: "Accounts" });
    if (s.toolsModalOpen && !p.toolsModalOpen) {
      rec({
        kind: "modal",
        modal: s.toolsModalMode === "session" ? "tools:session" : "tools:global",
        label: "Tools",
      });
    }
    if (s.modelsModalOpen && !p.modelsModalOpen) rec({ kind: "modal", modal: "models", label: "Model routing" });
    if (s.selfEditModalOpen && !p.selfEditModalOpen) rec({ kind: "modal", modal: "selfEdit", label: "Self edit" });
  });

  const unsubTheme = useThemeStore.subscribe((s, p) => {
    if (s.settingsModalOpen && !p.settingsModalOpen) rec({ kind: "modal", modal: "settings", label: "Settings" });
  });

  const onSave = (e: Event) => {
    const tabId = (e as CustomEvent<{ tabId: string }>).detail?.tabId;
    if (tabId) rec({ kind: "save", tabId, label: `Saved ${tabLabel(tabId)}` });
  };
  window.addEventListener("smp:nav-save", onSave);

  const onKey = (e: KeyboardEvent) => {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.shiftKey || e.metaKey) return;
    const ctrlOnly = e.ctrlKey && !e.altKey;
    const altOnly = e.altKey && !e.ctrlKey;
    if (!ctrlOnly && !altOnly) return;
    // Ctrl+arrow is "move by word" while typing, so there it needs Alt+arrow instead.
    if (ctrlOnly && isEditableTarget(e.target)) return;
    e.preventDefault();
    const nav = useNavHistoryStore.getState();
    void (e.key === "ArrowLeft" ? nav.back() : nav.forward());
  };
  window.addEventListener("keydown", onKey, true);

  return () => {
    unsubPump();
    unsubTheme();
    window.removeEventListener("smp:nav-save", onSave);
    window.removeEventListener("keydown", onKey, true);
  };
}
