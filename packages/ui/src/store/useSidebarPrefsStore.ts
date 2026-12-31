import { createHmrStore } from "./hmrStore.js";

export type SidebarTabMode = "projects" | "chats" | "activity";

/** How the "New chat" project picker orders projects. */
export type NewChatProjectSort = "activity" | "alpha";

export interface ProjectSectionGroup {
  id: string;
  name: string;
  collapsed: boolean;
}

interface PersistedSidebarPrefs {
  sidebarTab: SidebarTabMode;
  projectGroups: ProjectSectionGroup[];
  projectGroupByProjectId: Record<string, string>;
  unreadSessionIds: Record<string, true>;
  activityCategoryLimit: number;
  /**
   * Parent conversations whose side chats are shown. Absent means collapsed: a
   * conversation with side chats starts collapsed until the user expands it (or starts a
   * new side chat from it).
   */
  expandedSideChatParents: Record<string, true>;
  newChatProjectSort: NewChatProjectSort;
}

const STORAGE_KEY = "smp-sidebar-prefs-v1";

function getDesktopPrefsBridge(): {
  readUiPref?: (key: string) => Promise<unknown>;
  writeUiPref?: (key: string, value: unknown) => Promise<unknown> | void;
} | null {
  if (typeof window === "undefined") return null;
  return (
    (window as unknown as {
      pumpDesktop?: {
        readUiPref?: (key: string) => Promise<unknown>;
        writeUiPref?: (key: string, value: unknown) => Promise<unknown> | void;
      };
    }).pumpDesktop ?? null
  );
}

function normalizePrefs(
  parsed: Partial<PersistedSidebarPrefs>,
): PersistedSidebarPrefs {
  return {
    sidebarTab:
      parsed.sidebarTab === "activity" || parsed.sidebarTab === "chats"
        ? parsed.sidebarTab
        : "projects",
    projectGroups: Array.isArray(parsed.projectGroups)
      ? parsed.projectGroups
      : [],
    projectGroupByProjectId:
      parsed.projectGroupByProjectId &&
      typeof parsed.projectGroupByProjectId === "object"
        ? parsed.projectGroupByProjectId
        : {},
    unreadSessionIds:
      parsed.unreadSessionIds && typeof parsed.unreadSessionIds === "object"
        ? parsed.unreadSessionIds
        : {},
    activityCategoryLimit:
      typeof parsed.activityCategoryLimit === "number" &&
      parsed.activityCategoryLimit >= 1
        ? parsed.activityCategoryLimit
        : 5,
    expandedSideChatParents:
      parsed.expandedSideChatParents &&
      typeof parsed.expandedSideChatParents === "object" &&
      !Array.isArray(parsed.expandedSideChatParents)
        ? parsed.expandedSideChatParents
        : {},
    newChatProjectSort:
      parsed.newChatProjectSort === "alpha" ? "alpha" : "activity",
  };
}

function loadPrefs(): PersistedSidebarPrefs | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return normalizePrefs(JSON.parse(raw) as Partial<PersistedSidebarPrefs>);
  } catch {
    return null;
  }
}

let pendingPrefsTimer: ReturnType<typeof setTimeout> | null = null;

function savePrefs(prefs: PersistedSidebarPrefs): void {
  if (typeof window === "undefined") return;
  if (pendingPrefsTimer !== null) clearTimeout(pendingPrefsTimer);
  pendingPrefsTimer = setTimeout(() => {
    pendingPrefsTimer = null;
    try {
      void Promise.resolve(
        getDesktopPrefsBridge()?.writeUiPref?.(STORAGE_KEY, prefs),
      ).catch(() => {});
    } catch {
      // ignore desktop bridge errors
    }
    try {
      window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }, 150);
}

export interface SidebarPrefsState extends PersistedSidebarPrefs {
  setSidebarTab: (tab: SidebarTabMode) => void;
  setActivityCategoryLimit: (limit: number) => void;
  createProjectGroup: (name: string) => ProjectSectionGroup | null;
  renameProjectGroup: (groupId: string, name: string) => void;
  deleteProjectGroup: (groupId: string) => void;
  toggleProjectGroupCollapsed: (groupId: string) => void;
  assignProjectToGroup: (projectId: string, groupId: string | null) => void;
  markSessionUnread: (sessionId: string) => void;
  markSessionRead: (sessionId: string) => void;
  markAllSessionsRead: () => void;
  toggleSideChatsExpanded: (parentSessionId: string) => void;
  expandSideChats: (parentSessionId: string) => void;
  setNewChatProjectSort: (sort: NewChatProjectSort) => void;
}

const initial = loadPrefs();

export const useSidebarPrefsStore = createHmrStore<SidebarPrefsState>("sidebarPrefs", (set, get) => {
  const commit = (partial: Partial<PersistedSidebarPrefs>) => {
    const state = get();
    const next: PersistedSidebarPrefs = {
      sidebarTab: partial.sidebarTab ?? state.sidebarTab,
      projectGroups: partial.projectGroups ?? state.projectGroups,
      projectGroupByProjectId:
        partial.projectGroupByProjectId ?? state.projectGroupByProjectId,
      unreadSessionIds: partial.unreadSessionIds ?? state.unreadSessionIds,
      activityCategoryLimit:
        partial.activityCategoryLimit ?? state.activityCategoryLimit,
      expandedSideChatParents:
        partial.expandedSideChatParents ?? state.expandedSideChatParents,
      newChatProjectSort:
        partial.newChatProjectSort ?? state.newChatProjectSort,
    };
    savePrefs(next);
    set(next);
  };

  return {
    sidebarTab: initial?.sidebarTab ?? "projects",
    projectGroups: initial?.projectGroups ?? [],
    projectGroupByProjectId: initial?.projectGroupByProjectId ?? {},
    unreadSessionIds: initial?.unreadSessionIds ?? {},
    activityCategoryLimit: initial?.activityCategoryLimit ?? 5,
    expandedSideChatParents: initial?.expandedSideChatParents ?? {},
    newChatProjectSort: initial?.newChatProjectSort ?? "activity",

    setNewChatProjectSort(sort) {
      commit({ newChatProjectSort: sort });
    },

    setSidebarTab(tab) {
      commit({ sidebarTab: tab });
    },

    setActivityCategoryLimit(limit) {
      const clamped = Math.max(1, Math.min(250, Math.round(limit)));
      commit({ activityCategoryLimit: clamped });
    },

    createProjectGroup(name) {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const group: ProjectSectionGroup = {
        id: `pgrp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: trimmed,
        collapsed: false,
      };
      commit({ projectGroups: [...get().projectGroups, group] });
      return group;
    },

    renameProjectGroup(groupId, name) {
      const trimmed = name.trim();
      if (!trimmed) return;
      commit({
        projectGroups: get().projectGroups.map((g) =>
          g.id === groupId ? { ...g, name: trimmed } : g,
        ),
      });
    },

    deleteProjectGroup(groupId) {
      const nextMap: Record<string, string> = {};
      for (const [pid, gid] of Object.entries(get().projectGroupByProjectId)) {
        if (gid !== groupId) nextMap[pid] = gid;
      }
      commit({
        projectGroups: get().projectGroups.filter((g) => g.id !== groupId),
        projectGroupByProjectId: nextMap,
      });
    },

    toggleProjectGroupCollapsed(groupId) {
      commit({
        projectGroups: get().projectGroups.map((g) =>
          g.id === groupId ? { ...g, collapsed: !g.collapsed } : g,
        ),
      });
    },

    assignProjectToGroup(projectId, groupId) {
      const nextMap = { ...get().projectGroupByProjectId };
      if (!groupId) {
        delete nextMap[projectId];
      } else {
        nextMap[projectId] = groupId;
      }
      commit({ projectGroupByProjectId: nextMap });
    },

    markSessionUnread(sessionId) {
      if (get().unreadSessionIds[sessionId]) return;
      commit({
        unreadSessionIds: { ...get().unreadSessionIds, [sessionId]: true },
      });
    },

    markSessionRead(sessionId) {
      if (!get().unreadSessionIds[sessionId]) return;
      const next = { ...get().unreadSessionIds };
      delete next[sessionId];
      commit({ unreadSessionIds: next });
    },

    toggleSideChatsExpanded(parentSessionId) {
      const next = { ...get().expandedSideChatParents };
      if (next[parentSessionId]) delete next[parentSessionId];
      else next[parentSessionId] = true;
      commit({ expandedSideChatParents: next });
    },

    expandSideChats(parentSessionId) {
      if (get().expandedSideChatParents[parentSessionId]) return;
      commit({
        expandedSideChatParents: {
          ...get().expandedSideChatParents,
          [parentSessionId]: true,
        },
      });
    },

    markAllSessionsRead() {
      if (Object.keys(get().unreadSessionIds).length === 0) return;
      commit({ unreadSessionIds: {} });
    },
  };
}, Boolean(import.meta.hot));

// Asynchronously hydrate from disk-backed ~/.super-mega-pump/ui-prefs.json (never blocks renderer)
if (typeof window !== "undefined") {
  const bridge = getDesktopPrefsBridge();
  if (bridge?.readUiPref) {
    void bridge
      .readUiPref(STORAGE_KEY)
      .then((fromFile) => {
        if (fromFile && typeof fromFile === "object") {
          const normalized = normalizePrefs(
            fromFile as Partial<PersistedSidebarPrefs>,
          );
          useSidebarPrefsStore.setState(normalized);
          try {
            window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(normalized));
          } catch {
            // ignore
          }
        }
      })
      .catch(() => {
        // Older Electron main process without pump:readUiPref handler — fall back safely to localStorage
      });
  }
}
