import type {
  AccountProfile,
  FsDirEntry,
  FsFileContent,
  JournalEvent,
  Project,
  ProjectFolder,
  ProjectOverviewStats,
  ProviderCliStatus,
  Session,
} from "@pump/shared";
import type { WorkspaceTab } from "./usePumpStore.js";

const UI_CACHE_KEY = "smp-ui-cache-v1";
const MAX_CACHED_SESSIONS = 300;
const MAX_CACHED_EVENTS = 80;
const MAX_CACHED_DIRS = 40;
const MAX_CACHED_FILES = 25;
const MAX_CACHED_FILE_CHARS = 64 * 1024;

export interface CachedUiSnapshot {
  version: 1;
  savedAt: number;
  projects: Project[];
  folders: ProjectFolder[];
  sessions: Session[];
  accounts: AccountProfile[];
  providers: ProviderCliStatus[];
  activeProjectId: string | null;
  activeSessionId: string | null;
  sidebarHistoryLimit: number;
  openTabs: WorkspaceTab[];
  activeTabId: string | null;
  fsEntriesByKey: Record<string, FsDirEntry[]>;
  fileContentsByKey: Record<string, FsFileContent>;
  projectOverviewByProjectId?: Record<string, ProjectOverviewStats>;
  activeSessionEvents?: { sessionId: string; events: JournalEvent[] } | null;
}

export function loadUiCache(): CachedUiSnapshot | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(UI_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedUiSnapshot>;
    if (parsed.version !== 1 || !Array.isArray(parsed.projects)) return null;
    return {
      version: 1,
      savedAt: typeof parsed.savedAt === "number" ? parsed.savedAt : 0,
      projects: parsed.projects,
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      providers: Array.isArray(parsed.providers) ? parsed.providers : [],
      activeProjectId:
        typeof parsed.activeProjectId === "string"
          ? parsed.activeProjectId
          : null,
      activeSessionId:
        typeof parsed.activeSessionId === "string"
          ? parsed.activeSessionId
          : null,
      sidebarHistoryLimit:
        typeof parsed.sidebarHistoryLimit === "number"
          ? parsed.sidebarHistoryLimit
          : 25,
      openTabs: Array.isArray(parsed.openTabs) ? parsed.openTabs : [],
      activeTabId:
        typeof parsed.activeTabId === "string" ? parsed.activeTabId : null,
      fsEntriesByKey:
        parsed.fsEntriesByKey && typeof parsed.fsEntriesByKey === "object"
          ? parsed.fsEntriesByKey
          : {},
      fileContentsByKey:
        parsed.fileContentsByKey && typeof parsed.fileContentsByKey === "object"
          ? parsed.fileContentsByKey
          : {},
      projectOverviewByProjectId:
        parsed.projectOverviewByProjectId &&
        typeof parsed.projectOverviewByProjectId === "object"
          ? parsed.projectOverviewByProjectId
          : {},
      activeSessionEvents: parsed.activeSessionEvents ?? null,
    };
  } catch {
    return null;
  }
}

export function saveUiCacheNow(input: {
  projects: Project[];
  folders: ProjectFolder[];
  sessions: Session[];
  accounts: AccountProfile[];
  providers: ProviderCliStatus[];
  activeProjectId: string | null;
  activeSessionId: string | null;
  sidebarHistoryLimit: number;
  openTabs: WorkspaceTab[];
  activeTabId: string | null;
  fsEntriesByKey: Record<string, FsDirEntry[]>;
  fileContentsByKey?: Record<string, FsFileContent>;
  projectOverviewByProjectId?: Record<string, ProjectOverviewStats>;
  eventsBySession: Record<string, JournalEvent[]>;
}): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;

    // Keep cache compact and fast to parse: cap sessions, dirs, files, and active session tail events
    const fsKeys = Object.keys(input.fsEntriesByKey).slice(0, MAX_CACHED_DIRS);
    const trimmedFs: Record<string, FsDirEntry[]> = {};
    for (const k of fsKeys) {
      trimmedFs[k] = input.fsEntriesByKey[k]!;
    }

    const trimmedFiles: Record<string, FsFileContent> = {};
    if (input.fileContentsByKey) {
      const fileKeys = Object.keys(input.fileContentsByKey).slice(-MAX_CACHED_FILES);
      for (const k of fileKeys) {
        const f = input.fileContentsByKey[k];
        if (f && !f.isBinary && f.content.length <= MAX_CACHED_FILE_CHARS) {
          trimmedFiles[k] = f;
        }
      }
    }

    const activeEvents =
      input.activeSessionId && input.eventsBySession[input.activeSessionId]
        ? {
            sessionId: input.activeSessionId,
            events: input.eventsBySession[input.activeSessionId]!.slice(
              -MAX_CACHED_EVENTS,
            ),
          }
        : null;

    const payload: CachedUiSnapshot = {
      version: 1,
      savedAt: Date.now(),
      projects: input.projects,
      folders: input.folders,
      sessions: input.sessions.slice(0, MAX_CACHED_SESSIONS),
      accounts: input.accounts,
      providers: input.providers,
      activeProjectId: input.activeProjectId,
      activeSessionId: input.activeSessionId,
      sidebarHistoryLimit: input.sidebarHistoryLimit,
      openTabs: input.openTabs.filter((t) => t.kind !== "scratch"),
      activeTabId:
        input.openTabs.some(
          (t) => t.id === input.activeTabId && t.kind !== "scratch",
        )
          ? input.activeTabId
          : null,
      fsEntriesByKey: trimmedFs,
      fileContentsByKey: trimmedFiles,
      projectOverviewByProjectId: input.projectOverviewByProjectId ?? {},
      activeSessionEvents: activeEvents,
    };

    window.localStorage.setItem(UI_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

let pendingTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleUiCacheSave(
  getSnapshot: () => Parameters<typeof saveUiCacheNow>[0],
  delayMs = 250,
): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  if (pendingTimer !== null) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    // Serializing the snapshot is synchronous: do it when the UI is idle
    const ric = (
      window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void;
      }
    ).requestIdleCallback;
    if (ric) ric(() => saveUiCacheNow(getSnapshot()), { timeout: 2000 });
    else saveUiCacheNow(getSnapshot());
  }, delayMs);
}
