import { createHmrStore } from "./hmrStore.js";
import { useDockLayoutStore } from "../layout/useDockLayoutStore.js";
import { loadUiCache, scheduleUiCacheSave } from "./uiCache.js";
import { useBackgroundPanelStore } from "./useBackgroundPanelStore.js";
import { useChatDraftsStore } from "./useChatDraftsStore.js";
import { useChatImageDraftsStore } from "./useChatImageDraftsStore.js";
import { useSidebarPrefsStore } from "./useSidebarPrefsStore.js";

const pendingSessionCreations = new Map<string, Promise<Session | null>>();
/** Tracks in-flight optimistic `createSession` calls so their `session.updated` broadcast doesn't briefly duplicate the row before the RPC resolves. */
const pendingOptimisticCreates = new Map<
  string,
  { projectId: string; folderId: string | null; claimedRealId: string | null }
>();
const pendingFolderCreations = new Map<string, Promise<ProjectFolder | null>>();
/** Preserves local process -> side-chat links across daemon refreshes until daemon knows about them. */
const continuedSessionByProcessId = new Map<string, { id: string; title: string }>();
/** Keeps recently closed background processes so clicking their chat message can show them temporarily. */
const archivedBackgroundProcesses = new Map<
  string,
  { process: ManagedProcess; logs: string }
>();
const MAX_ARCHIVED_BG_PROCESSES = 200;

function archiveBackgroundProcess(proc: ManagedProcess, logs: string): void {
  if (!proc.background) return;
  archivedBackgroundProcesses.delete(proc.id);
  archivedBackgroundProcesses.set(proc.id, { process: proc, logs });
  if (archivedBackgroundProcesses.size > MAX_ARCHIVED_BG_PROCESSES) {
    const oldestKey = archivedBackgroundProcesses.keys().next().value;
    if (oldestKey) archivedBackgroundProcesses.delete(oldestKey);
  }
}

function withContinuedSession(proc: ManagedProcess): ManagedProcess {
  if (proc.continuedSessionId) return proc;
  const local = continuedSessionByProcessId.get(proc.id);
  if (!local) return proc;
  return {
    ...proc,
    continuedSessionId: local.id,
    continuedSessionTitle: local.title,
  };
}
import type {
  AccountProfile,
  AiNotesChangeProposal,
  AudioTranscriptionResult,
  BackgroundProcessMessageRef,
  ChatImageAttachment,
  CommandShortcut,
  CostEstimateSummary,
  DaemonBroadcast,
  DaemonStatus,
  DiscoveredExternalProject,
  EffectiveToolPolicy,
  FsDirEntry,
  FsFileContent,
  GitDiffDetail,
  InstalledToolPlan,
  JournalEvent,
  ManagedProcess,
  ModelCatalogEntry,
  ModelRoutingInfo,
  ProcessCategory,
  Project,
  ProjectAiNotesState,
  ProjectChangesSnapshot,
  ProjectFolder,
  ProjectOverviewStats,
  ProjectRunnersSnapshot,
  ProviderCliStatus,
  ProviderId,
  PumpTransport,
  ReviewChecklistResult,
  RunnerKind,
  Session,
  TaskModelRule,
} from "@pump/shared";
import { mergeQueuedItems } from "@pump/shared";
import { buildBackgroundTaskPrompt } from "@pump/shared";

export type WorkspaceTab =
  | {
      id: string;
      kind: "chat";
      sessionId: string;
      projectId: string;
      pinned: boolean;
    }
  | {
      id: string;
      kind: "file";
      projectId: string;
      relativePath: string;
      name: string;
      pinned: boolean;
      dirty?: boolean;
    }
  | {
      id: string;
      kind: "scratch";
      title: string;
      pinned: boolean;
    }
  | {
      id: string;
      kind: "project";
      projectId: string;
      name: string;
      pinned: boolean;
    }
  | {
      id: string;
      kind: "web";
      url: string;
      title: string;
      pinned: boolean;
    };

export interface WorkspaceSplitPane {
  direction: "horizontal" | "vertical";
  placement: "first" | "second";
  tabIds: string[];
  activeTabId: string | null;
  ratio: number;
}

function projectTabId(projectId: string): string {
  return `project:${projectId}`;
}

function chatTabId(sessionId: string): string {
  return `chat:${sessionId}`;
}

export function fileTabKey(projectId: string, relativePath: string): string {
  return `${projectId}:${relativePath}`;
}

const inFlightDirLoads = new Map<string, Promise<FsDirEntry[]>>();
const inFlightFileLoads = new Map<string, Promise<void>>();
const fileLoadedAtByKey = new Map<string, number>();
const FILE_FRESH_TTL_MS = 3_000;

function fileTabId(projectId: string, relativePath: string): string {
  return `file:${projectId}:${relativePath}`;
}

function upsertWorkspaceTab(
  tabs: WorkspaceTab[],
  incoming: WorkspaceTab,
  pin: boolean,
): WorkspaceTab[] {
  const existingIdx = tabs.findIndex((t) => t.id === incoming.id);
  if (existingIdx >= 0) {
    if (!pin || tabs[existingIdx]!.pinned) return tabs;
    return tabs.map((t, idx) => (idx === existingIdx ? { ...t, pinned: true } : t));
  }
  if (pin) {
    return [...tabs, { ...incoming, pinned: true }];
  }
  const previewIdx = tabs.findIndex((t) => !t.pinned);
  if (previewIdx >= 0) {
    return tabs.map((t, idx) =>
      idx === previewIdx ? { ...incoming, pinned: false } : t,
    );
  }
  return [...tabs, { ...incoming, pinned: false }];
}

interface PumpState {
  transport: PumpTransport | null;
  connected: boolean;
  loadingProjects: boolean;
  lastError: string | null;
  clearError: () => void;
  daemonStatus: DaemonStatus | null;
  providers: ProviderCliStatus[];
  projects: Project[];
  folders: ProjectFolder[];
  discoveredProjects: DiscoveredExternalProject[];
  sidebarHistoryLimit: number;
  accounts: AccountProfile[];
  sessions: Session[];
  activeProjectId: string | null;
  activeSessionId: string | null;
  openTabs: WorkspaceTab[];
  activeTabId: string | null;
  splitPane: WorkspaceSplitPane | null;
  explorerOpen: boolean;
  fsEntriesByKey: Record<string, FsDirEntry[]>;
  fsLoadingByKey: Record<string, boolean>;
  fileContentsByKey: Record<string, FsFileContent>;
  fileDraftsByKey: Record<string, string>;
  fileLoadingByKey: Record<string, boolean>;
  scratchContentById: Record<string, string>;
  scratchCounter: number;
  eventsBySession: Record<string, JournalEvent[]>;
  projectOverviewByProjectId: Record<string, ProjectOverviewStats>;
  projectOverviewLoadingById: Record<string, boolean>;
  loadingEventsBySession: Record<string, boolean>;
  loadingOlderBySession: Record<string, boolean>;
  hasMoreBeforeBySession: Record<string, boolean>;
  activityBySession: Record<
    string,
    | {
        label: string;
        model?: string | null;
        startedAt: number;
        candidates?: ProviderId[];
        routing?: ModelRoutingInfo;
      }
    | undefined
  >;
  /** Last known model name for each session (kept even when live activity label clears during tool calls). */
  lastModelBySession: Record<string, string>;
  changesSnapshot: ProjectChangesSnapshot | null;
  selectedDiff: GitDiffDetail | null;
  selectedDiffFile: string | null;
  reviewResult: ReviewChecklistResult | null;
  reviewOpen: boolean;
  reviewTab: "diffs" | "pr" | "notes";
  terminalOpen: boolean;
  accountsModalOpen: boolean;
  toolsModalOpen: boolean;
  toolsModalMode: "global" | "session";
  modelsModalOpen: boolean;
  selfEditModalOpen: boolean;
  globalToolPolicy: EffectiveToolPolicy | null;
  sessionToolPolicy: EffectiveToolPolicy | null;
  modelCatalog: ModelCatalogEntry[];
  taskRules: TaskModelRule[];
  installedPlans: InstalledToolPlan[];
  planUsageRefreshing: boolean;
  costEstimate: CostEstimateSummary | null;
  projectAiNotes: ProjectAiNotesState | null;
  processesOpen: boolean;
  runTab: "commands" | "servers" | "ai";
  runnersSnapshot: ProjectRunnersSnapshot | null;
  processes: ManagedProcess[];
  processLogs: Record<string, string>;
  activeProcessId: string | null;
  /** A process to scroll to and highlight in the project overview's Runs card. */
  overviewProcessFocus: {
    projectId: string;
    processId: string;
    shortcutId: string | null;
    nonce: number;
  } | null;
  terminalLaunchCmd: { command?: string[]; accountId?: string | null } | null;
  ptyListeners: Map<string, (data: string) => void>;

  initTransport: (transport: PumpTransport) => () => void;
  refreshAll: () => Promise<void>;
  selectProject: (projectId: string) => Promise<void>;
  openProjectOverview: (
    projectId: string,
    options?: { pin?: boolean; forceRefresh?: boolean },
  ) => Promise<void>;
  refreshProjectOverview: (projectId: string, forceRefresh?: boolean) => Promise<void>;
  selectSession: (sessionId: string, options?: { pin?: boolean }) => Promise<void>;
  loadOlderEvents: (sessionId: string, limit?: number) => Promise<void>;
  activateTab: (tabId: string) => Promise<void>;
  pinTab: (tabId: string) => void;
  closeTab: (tabId: string) => void;
  setExplorerOpen: (open: boolean) => void;
  /** Pending request for the explorer to expand to and highlight a project file. */
  explorerReveal: { projectId: string; relativePath: string; nonce: number } | null;
  revealInExplorer: (relativePath: string) => void;
  openProjectExplorer: (projectId: string) => Promise<void>;
  loadDirectory: (projectId: string, relativePath?: string) => Promise<FsDirEntry[]>;
  openFileTab: (
    projectId: string,
    relativePath: string,
    options?: { pin?: boolean; forceReload?: boolean },
  ) => Promise<void>;
  updateFileDraft: (projectId: string, relativePath: string, content: string) => void;
  saveFileTab: (projectId: string, relativePath: string) => Promise<void>;
  openScratchTab: () => void;
  updateScratchContent: (tabId: string, content: string) => void;
  renameScratchTab: (tabId: string, title: string) => void;
  openWebTab: (url: string, title?: string) => void;
  updateWebTab: (tabId: string, patch: { url?: string; title?: string }) => void;
  reorderTabs: (
    draggedId: string,
    targetId: string,
    position: "before" | "after",
  ) => void;
  splitTabToEdge: (
    tabId: string,
    edge: "left" | "right" | "top" | "bottom",
  ) => void;
  /** Session being dragged out of the sidebar (so tab strips/split zones can accept it). */
  externalDragSessionId: string | null;
  setExternalDragSessionId: (sessionId: string | null) => void;
  moveTabToPane: (tabId: string, pane: "primary" | "split") => void;
  activateSplitTab: (tabId: string) => void;
  setSplitRatio: (ratio: number) => void;
  closeSplitPane: () => void;
  addProject: (rootPath?: string) => Promise<void>;
  createSession: (
    provider: ProviderId,
    accountId?: string | null,
    folderId?: string | null,
    projectIdOverride?: string | null,
  ) => Promise<Session | null>;
  createSideChat: (
    parentSessionId: string,
    branchedFromSeq: number | null,
    seedRole: "user" | "assistant",
    seedText: string,
    title?: string,
  ) => Promise<Session | null>;
  toggleStarSession: (sessionId: string, starred: boolean) => Promise<void>;
  renameSession: (sessionId: string, title: string) => Promise<void>;
  resetSessionTitle: (sessionId: string) => Promise<void>;
  moveAndReorderSession: (
    sessionId: string,
    folderId: string | null,
    orderedSessionIds: string[],
  ) => Promise<void>;
  openInOriginTool: (
    sessionId: string,
  ) => Promise<{ ok: boolean; launched: string; message?: string }>;
  deleteSession: (sessionId: string) => Promise<void>;
  createFolder: (
    name: string,
    parentFolderId?: string | null,
    projectId?: string,
  ) => Promise<ProjectFolder | null>;
  renamingFolderId: string | null;
  setRenamingFolderId: (folderId: string | null) => void;
  renameFolder: (folderId: string, name: string) => Promise<void>;
  deleteFolder: (folderId: string) => Promise<void>;
  setSidebarHistoryLimit: (limit: number) => Promise<void>;
  scanActiveProjectHistory: () => Promise<{ importedCount: number; updatedCount: number }>;
  discoverExternalProjects: () => Promise<void>;
  sendPrompt: (
    prompt: string,
    permissionMode?: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions",
    modelId?: string,
    images?: ChatImageAttachment[],
  ) => Promise<void>;
  dismissBackgroundNotice: (processId: string) => Promise<void>;
  /** Hand a finished background command's result to the AI, in its chat or in a new side chat. */
  respondToBackgroundTask: (
    processId: string,
    mode: "here" | "side",
    permissionMode?: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions",
  ) => Promise<void>;
  updateQueuedPrompt: (
    sessionId: string,
    action: "edit" | "remove" | "send_now" | "merge_all" | "merge_and_send",
    itemId: string,
    text?: string,
    images?: ChatImageAttachment[],
  ) => Promise<void>;
  setSessionPermissionMode: (
    sessionId: string,
    permissionMode:
      | "acceptEdits"
      | "auto"
      | "manual"
      | "plan"
      | "bypassPermissions",
  ) => Promise<void>;
  rewindSession: (
    sessionId: string,
    toSeq: number,
    options?: {
      includeTarget?: boolean;
      revertFiles?: boolean;
      editedPrompt?: string;
    },
  ) => Promise<{ revertedFileCount: number } | null>;
  respondInput: (promptId: string, response: string, approved?: boolean) => Promise<void>;
  pauseSession: (sessionId: string) => Promise<void>;
  resumeSession: (sessionId: string) => Promise<void>;
  abortSession: (sessionId: string) => Promise<void>;
  gracefulDrain: () => Promise<void>;
  resumeAllPaused: () => Promise<void>;
  setAutoResume: (enabled: boolean) => Promise<void>;
  refreshChanges: () => Promise<void>;
  selectDiffFile: (filePath: string, staged?: boolean) => Promise<void>;
  toggleStageFile: (filePath: string, currentlyStaged: boolean) => Promise<void>;
  runQuickReview: (verifyCommand?: string) => Promise<void>;
  createPr: (title: string, body: string, draft?: boolean) => Promise<{ url: string; output: string }>;
  createAccount: (provider: ProviderId, label: string) => Promise<void>;
  setDefaultAccount: (accountId: string) => Promise<void>;
  deleteAccount: (accountId: string) => Promise<void>;
  openLoginTerminal: (accountId: string, command: string[]) => void;
  setReviewOpen: (open: boolean) => void;
  setReviewTab: (tab: "diffs" | "pr" | "notes") => void;
  setTerminalOpen: (open: boolean) => void;
  setAccountsModalOpen: (open: boolean) => void;
  openModelsModal: () => void;
  closeModelsModal: () => void;
  setSelfEditModalOpen: (open: boolean) => void;
  refreshModelRouting: (draftAssignments?: Record<string, string>) => Promise<void>;
  refreshPlanUsage: () => Promise<void>;
  updateTaskModel: (taskId: string, modelId: string) => Promise<void>;
  addTaskRule: (input: {
    label: string;
    modelId: string;
    description?: string;
    presetType?: string;
  }) => Promise<void>;
  removeTaskRule: (taskId: string) => Promise<void>;
  updateProviderPlan: (input: {
    provider: ProviderId;
    planName: string;
    monthlyCostUsd: number;
    utilizationPct?: number;
  }) => Promise<void>;
  previewCostEstimate: (draftAssignments: Record<string, string>) => Promise<void>;
  refreshProjectNotes: (rescan?: boolean) => Promise<void>;
  regenerateProjectNotes: () => Promise<void>;
  proposeNotesChange: (requestText: string) => Promise<AiNotesChangeProposal | null>;
  applyNotesChange: (requestText: string, removeRuleIds?: string[]) => Promise<void>;
  toggleNoteRule: (ruleId: string, active: boolean) => Promise<void>;
  removeNoteRule: (ruleId: string) => Promise<void>;
  transcribeAudio: (audioBase64: string, mimeType: string, context?: string, interim?: boolean) => Promise<AudioTranscriptionResult>;
  sendSelfEditPrompt: (prompt: string, customRepoPath?: string) => Promise<void>;
  /** Opens a new read-only (plan mode) chat in the project and sends `prompt`; returns the session id. */
  startReviewSession: (
    projectId: string,
    title: string,
    prompt: string,
  ) => Promise<string | null>;
  openToolsModal: (mode: "global" | "session") => void;
  closeToolsModal: () => void;
  refreshToolPolicies: (rescan?: boolean) => Promise<void>;
  setGlobalTool: (toolId: string, enabled: boolean) => Promise<void>;
  setSessionToolOverride: (toolId: string, enabled: boolean | null) => Promise<void>;
  resetSessionTools: () => Promise<void>;
  addCustomCli: (name: string, command: string, description?: string) => Promise<void>;
  removeCustomCli: (toolId: string) => Promise<void>;
  addMcpServer: (name: string, command: string, args: string[]) => Promise<void>;
  removeMcpServer: (toolId: string) => Promise<void>;
  setProcessesOpen: (open: boolean) => void;
  setRunTab: (tab: "commands" | "servers" | "ai") => void;
  refreshRunnersAndProcesses: () => Promise<void>;
  runShortcut: (shortcut: CommandShortcut) => Promise<void>;
  startCustomProcess: (commandLine: string, category?: ProcessCategory) => Promise<void>;
  stopProcess: (processId: string) => Promise<void>;
  restartProcess: (processId: string) => Promise<void>;
  selectProcess: (processId: string) => Promise<void>;
  clearExitedProcesses: () => Promise<void>;
  /** Removes finished processes from the list (running ones are skipped). */
  removeProcesses: (processIds: string[]) => Promise<void>;
  /** Opens the Background panel and focuses a process (temporarily restoring it if closed). */
  focusBackgroundProcess: (ref: BackgroundProcessMessageRef) => void;
  /** Opens the project overview and focuses a process (and its run command) there. */
  focusProcessInOverview: (ref: BackgroundProcessMessageRef) => Promise<void>;
  registerPtyListener: (ptyId: string, cb: (chunk: string) => void) => () => void;
}

const initialUiCache = loadUiCache();

export const usePumpStore = createHmrStore<PumpState>("pump", (set, get) => ({
  transport: null,
  connected: false,
  loadingProjects: !(initialUiCache && initialUiCache.projects.length > 0),
  lastError: null,
  clearError: () => set({ lastError: null }),
  daemonStatus: null,
  providers: initialUiCache?.providers ?? [],
  projects: initialUiCache?.projects ?? [],
  folders: initialUiCache?.folders ?? [],
  discoveredProjects: [],
  sidebarHistoryLimit: initialUiCache?.sidebarHistoryLimit ?? 25,
  accounts: initialUiCache?.accounts ?? [],
  sessions: initialUiCache?.sessions ?? [],
  activeProjectId: initialUiCache?.activeProjectId ?? null,
  activeSessionId: initialUiCache?.activeSessionId ?? null,
  openTabs: initialUiCache?.openTabs ?? [],
  activeTabId: initialUiCache?.activeTabId ?? null,
  splitPane: null,
  externalDragSessionId: null,
  setExternalDragSessionId(sessionId) {
    set({ externalDragSessionId: sessionId });
  },
  explorerOpen: false,
  explorerReveal: null,
  fsEntriesByKey: initialUiCache?.fsEntriesByKey ?? {},
  fsLoadingByKey: {},
  fileContentsByKey: initialUiCache?.fileContentsByKey ?? {},
  fileDraftsByKey: {},
  fileLoadingByKey: {},
  scratchContentById: {},
  scratchCounter: 0,
  eventsBySession: initialUiCache?.activeSessionEvents
    ? {
        [initialUiCache.activeSessionEvents.sessionId]:
          initialUiCache.activeSessionEvents.events,
      }
    : {},
  projectOverviewByProjectId: initialUiCache?.projectOverviewByProjectId ?? {},
  projectOverviewLoadingById: {},
  loadingEventsBySession: {},
  loadingOlderBySession: {},
  activityBySession: {},
  lastModelBySession: {},
  renamingFolderId: null,
  hasMoreBeforeBySession:
    initialUiCache?.activeSessionEvents &&
    initialUiCache.activeSessionEvents.events.length > 0 &&
    initialUiCache.activeSessionEvents.events[0]!.seq > 1
      ? { [initialUiCache.activeSessionEvents.sessionId]: true }
      : {},
  changesSnapshot: null,
  selectedDiff: null,
  selectedDiffFile: null,
  reviewResult: null,
  reviewOpen: true,
  reviewTab: "diffs",
  terminalOpen: false,
  accountsModalOpen: false,
  toolsModalOpen: false,
  toolsModalMode: "global",
  modelsModalOpen: false,
  selfEditModalOpen: false,
  globalToolPolicy: null,
  sessionToolPolicy: null,
  modelCatalog: [],
  taskRules: [],
  installedPlans: [],
  planUsageRefreshing: false,
  costEstimate: null,
  projectAiNotes: null,
  processesOpen: false,
  runTab: "commands",
  runnersSnapshot: null,
  processes: [],
  processLogs: {},
  activeProcessId: null,
  overviewProcessFocus: null,
  terminalLaunchCmd: null,
  ptyListeners: new Map(),

  initTransport(rawTransport) {
    if (
      !rawTransport ||
      typeof rawTransport.call !== "function" ||
      typeof rawTransport.subscribe !== "function"
    ) {
      set({
        transport: null,
        connected: false,
        loadingProjects: false,
        lastError:
          "Desktop transport bridge (window.pumpDesktop) is unavailable. Open Super Mega Pump in the Electron desktop app, or restart the app if the preload script failed to load.",
      });
      return () => {};
    }
    const transport: PumpTransport = {
      async call(method, params) {
        try {
          return await rawTransport.call(method, params);
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          set({ lastError: `${method}: ${message}` });
          throw err;
        }
      },
      subscribe: rawTransport.subscribe.bind(rawTransport),
      selectDirectory: rawTransport.selectDirectory
        ? rawTransport.selectDirectory.bind(rawTransport)
        : undefined,
    };
    set({ transport, connected: true, lastError: null });
    const unsubscribe = transport.subscribe((msg: DaemonBroadcast) => {
      if (msg.event === "daemon.status") {
        set({ daemonStatus: msg.data });
      } else if (msg.event === "sessions.pruned") {
        const removed = new Set(msg.data.sessionIds);
        if (removed.size > 0) {
          set((state) => ({
            sessions: state.sessions.filter((s) => !removed.has(s.id)),
            activeSessionId:
              state.activeSessionId && removed.has(state.activeSessionId)
                ? null
                : state.activeSessionId,
          }));
        }
      } else if (msg.event === "session.updated") {
        const prevSession = get().sessions.find((s) => s.id === msg.data.id);
        set((state) => {
          const idx = state.sessions.findIndex((s) => s.id === msg.data.id);
          // When this window just created an optimistic session, the daemon broadcasts
          // `session.updated` for the newly created row before the `sessions.create` RPC
          // resolves. Suppress prepending a second "New Session" until `.then()` swaps
          // the optimistic placeholder in place.
          let suppressedForOptimistic = false;
          if (idx < 0 && pendingOptimisticCreates.size > 0) {
            const incomingFolder = msg.data.folderId ?? null;
            for (const [optId, meta] of pendingOptimisticCreates.entries()) {
              if (meta.claimedRealId === msg.data.id) {
                suppressedForOptimistic = true;
                break;
              }
              if (
                meta.claimedRealId === null &&
                meta.projectId === msg.data.projectId &&
                meta.folderId === incomingFolder &&
                msg.data.source === "pump" &&
                msg.data.lastEventSeq === 0 &&
                state.sessions.some((s) => s.id === optId)
              ) {
                meta.claimedRealId = msg.data.id;
                suppressedForOptimistic = true;
                break;
              }
            }
          }
          const nextSessions =
            idx >= 0
              ? state.sessions.map((s) => (s.id === msg.data.id ? msg.data : s))
              : suppressedForOptimistic
                ? state.sessions
                : [msg.data, ...state.sessions];
          // Keep project ordering updated based on synced & live message timestamps
          let projectsChanged = false;
          const nextProjects = state.projects.map((p) => {
            if (p.id === msg.data.projectId && msg.data.updatedAt > p.updatedAt) {
              projectsChanged = true;
              return { ...p, updatedAt: msg.data.updatedAt };
            }
            return p;
          });
          if (projectsChanged) {
            nextProjects.sort((a, b) => b.updatedAt - a.updatedAt);
          }
          return {
            sessions: nextSessions,
            ...(projectsChanged ? { projects: nextProjects } : {}),
          };
        });
        // If new external messages were synced into the currently open conversation, pull them live
        if (get().activeSessionId === msg.data.id) {
          const loaded = get().eventsBySession[msg.data.id] ?? [];
          const lastSeq = loaded.length > 0 ? loaded[loaded.length - 1]!.seq : 0;
          if (msg.data.lastEventSeq > lastSeq) {
            void transport
              .call("sessions.getEvents", {
                sessionId: msg.data.id,
                afterSeq: lastSeq,
              })
              .then(({ events }) => {
                if (events.length === 0) return;
                set((state) => {
                  const cur = state.eventsBySession[msg.data.id] ?? [];
                  const existingSeqs = new Set(cur.map((e) => e.seq));
                  const fresh = events.filter((e) => !existingSeqs.has(e.seq));
                  if (fresh.length === 0) return state;
                  return {
                    eventsBySession: {
                      ...state.eventsBySession,
                      [msg.data.id]: [...cur, ...fresh],
                    },
                  };
                });
              })
              .catch(() => {});
          }
        }
        // Mark unread only when an active SMP run finishes while the user isn't viewing it
        const wasActiveInSmp =
          prevSession?.status === "running" ||
          prevSession?.status === "waiting_input";
        const isStillActive =
          msg.data.status === "running" || msg.data.status === "waiting_input";
        if (
          wasActiveInSmp &&
          !isStillActive &&
          get().activeSessionId !== msg.data.id
        ) {
          useSidebarPrefsStore.getState().markSessionUnread(msg.data.id);
        }
        if (get().activeSessionId === msg.data.id && msg.data.touchedFiles.length > 0) {
          void get().refreshChanges();
        }
        if (msg.data.status !== "running") {
          set((state) => {
            if (!state.activityBySession[msg.data.id]) return state;
            const next = { ...state.activityBySession };
            delete next[msg.data.id];
            return { activityBySession: next };
          });
        }
      } else if (msg.event === "session.activity") {
        set((state) => {
          const next = { ...state.activityBySession };
          const incomingModel =
            typeof msg.data.model === "string" && msg.data.model.trim()
              ? msg.data.model.trim()
              : null;
          if (!msg.data.label) {
            delete next[msg.data.sessionId];
          } else {
            next[msg.data.sessionId] = {
              label: msg.data.label,
              model: incomingModel,
              candidates:
                msg.data.candidates ??
                state.activityBySession[msg.data.sessionId]?.candidates,
              routing: msg.data.routing,
              startedAt:
                msg.data.startedAt ??
                state.activityBySession[msg.data.sessionId]?.startedAt ??
                Date.now(),
            };
          }
          if (incomingModel && state.lastModelBySession[msg.data.sessionId] !== incomingModel) {
            return {
              activityBySession: next,
              lastModelBySession: {
                ...state.lastModelBySession,
                [msg.data.sessionId]: incomingModel,
              },
            };
          }
          return { activityBySession: next };
        });
      } else if (msg.event === "event.appended") {
        const evModel =
          typeof msg.data.payload?.model === "string" &&
          msg.data.payload.model.trim()
            ? msg.data.payload.model.trim()
            : null;
        if (evModel && get().lastModelBySession[msg.data.sessionId] !== evModel) {
          set((state) => ({
            lastModelBySession: {
              ...state.lastModelBySession,
              [msg.data.sessionId]: evModel,
            },
          }));
        }
        // Work occurred in SMP: mark unread if the user is not currently viewing this session
        if (get().activeSessionId !== msg.data.sessionId) {
          useSidebarPrefsStore.getState().markSessionUnread(msg.data.sessionId);
        }
        // Streaming produces dozens of events per second: batch them into one
        // store update per frame instead of copying the whole list per event.
        queueAppendedEvent(msg.data);
      } else if (msg.event === "pty.data") {
        get().ptyListeners.get(msg.data.ptyId)?.(msg.data.chunk);
      } else if (msg.event === "process.updated") {
        const updated = withContinuedSession(msg.data);
        set((state) => {
          const exists = state.processes.some((p) => p.id === updated.id);
          const next = exists
            ? state.processes.map((p) => (p.id === updated.id ? updated : p))
            : [updated, ...state.processes];
          next.sort((a, b) => {
            if (a.status === "running" && b.status !== "running") return -1;
            if (a.status !== "running" && b.status === "running") return 1;
            return b.startedAt - a.startedAt;
          });
          return {
            processes: next,
            activeProcessId: state.activeProcessId ?? updated.id,
          };
        });
      } else if (msg.event === "process.log") {
        set((state) => {
          const prev = state.processLogs[msg.data.processId] ?? "";
          const combined = (prev + msg.data.chunk).slice(-128_000);
          return {
            processLogs: {
              ...state.processLogs,
              [msg.data.processId]: combined,
            },
          };
        });
      } else if (msg.event === "notes.updated") {
        if (get().activeProjectId === msg.data.projectId) {
          set({ projectAiNotes: msg.data });
        }
      }
    });

    void get().refreshAll();
    return unsubscribe;
  },

  async refreshAll() {
    const t = get().transport;
    if (!t) return;
    try {
      // Stage 1 (Fast critical path — SQLite-only RPCs, <15ms):
      // Never block initial render on slow CLI/network detection (checkProviders, tools.getPolicy).
      const [
        daemonStatus,
        projects,
        folders,
        accounts,
        sessions,
        processes,
        limitRes,
      ] = await Promise.all([
        t.call("daemon.status", {}),
        t.call("projects.list", {}),
        t.call("folders.list", {}),
        t.call("accounts.list", {}),
        t.call("sessions.list", {}),
        t.call("processes.list", {}),
        t.call("settings.getSidebarLimit", {}),
      ]);

      const activeProjectId =
        get().activeProjectId && projects.some((p) => p.id === get().activeProjectId)
          ? get().activeProjectId
          : (projects[0]?.id ?? null);

      set((state) => {
        const runningIds = new Set(
          sessions.filter((s) => s.status === "running").map((s) => s.id),
        );
        let activityChanged = false;
        const nextActivity = { ...state.activityBySession };
        for (const sid of Object.keys(nextActivity)) {
          if (!runningIds.has(sid)) {
            delete nextActivity[sid];
            activityChanged = true;
          }
        }
        return {
          daemonStatus,
          projects,
          folders,
          accounts,
          sessions,
          activeProjectId,
          processes: processes.map(withContinuedSession),
          sidebarHistoryLimit: limitRes.limit,
          loadingProjects: false,
          ...(activityChanged ? { activityBySession: nextActivity } : {}),
        };
      });

      // Immediately hydrate active session so the main workspace is interactive right away
      if (activeProjectId) {
        const projectSessions = sessions.filter((s) => s.projectId === activeProjectId);
        const nextSessionId =
          get().activeSessionId && projectSessions.some((s) => s.id === get().activeSessionId)
            ? get().activeSessionId
            : (projectSessions[0]?.id ?? null);
        if (nextSessionId) {
          void get().selectSession(nextSessionId);
        }
      }

      // Stage 2 (Non-blocking background hydration — CLI checks, git status, tool catalog, routing)
      void t
        .call("daemon.checkProviders", {})
        .then((providers) => set({ providers }))
        .catch(() => {});
      void t
        .call("tools.getPolicy", {})
        .then((globalToolPolicy) => set({ globalToolPolicy }))
        .catch(() => {});
      if (activeProjectId) {
        void get().refreshChanges();
        void get().refreshRunnersAndProcesses();
        void get().refreshProjectNotes(false);
      }
      void get().refreshModelRouting();
    } finally {
      set({ loadingProjects: false });
    }
  },

  async selectProject(projectId) {
    const projectSessions = get().sessions.filter((s) => s.projectId === projectId);
    const first = projectSessions[0];
    set({
      activeProjectId: projectId,
      activeSessionId: first ? first.id : null,
      selectedDiff: null,
      selectedDiffFile: null,
      reviewResult: null,
    });
    const tasks: Array<Promise<unknown>> = [
      get().refreshChanges(),
      get().refreshRunnersAndProcesses(),
      get().refreshProjectNotes(false),
    ];
    if (first) {
      tasks.unshift(get().selectSession(first.id));
    }
    await Promise.all(tasks);
  },

  async selectSession(sessionId, options) {
    useSidebarPrefsStore.getState().markSessionRead(sessionId);
    useBackgroundPanelStore.getState().clearTemporaryForSession(sessionId);
    const targetSession = get().sessions.find((s) => s.id === sessionId);
    const prevProjectId = get().activeProjectId;
    const projectId = targetSession?.projectId ?? prevProjectId ?? "";
    const projectChanged = Boolean(projectId && projectId !== prevProjectId);
    const tid = chatTabId(sessionId);
    const existing = get().eventsBySession[sessionId] ?? [];
    const isInitialLoad = existing.length === 0;
    const t = get().transport;

    set((state) => ({
      activeSessionId: sessionId,
      ...(projectId ? { activeProjectId: projectId } : {}),
      ...(projectChanged
        ? { selectedDiff: null, selectedDiffFile: null, reviewResult: null }
        : {}),
      openTabs: upsertWorkspaceTab(
        state.openTabs,
        {
          id: tid,
          kind: "chat",
          sessionId,
          projectId,
          pinned: Boolean(options?.pin),
        },
        Boolean(options?.pin),
      ),
      activeTabId: tid,
      ...(isInitialLoad && t
        ? {
            loadingEventsBySession: {
              ...state.loadingEventsBySession,
              [sessionId]: true,
            },
          }
        : {}),
    }));

    if (!t) return;

    if (projectChanged) {
      void get().refreshChanges();
      void get().refreshRunnersAndProcesses();
      void get().refreshProjectNotes(false);
    }

    const lastSeq = existing.length > 0 ? existing[existing.length - 1]!.seq : 0;
    const activeProjectId = get().activeProjectId ?? undefined;

    // Fetch events and tool policy in parallel, and apply events immediately as soon as they arrive
    const policyPromise = t
      .call("tools.getPolicy", { sessionId, projectId: activeProjectId })
      .then((sessionToolPolicy) => {
        if (get().activeSessionId === sessionId) {
          set({ sessionToolPolicy });
        }
      })
      .catch(() => {
        // Handled by error proxy
      });

    try {
      // Load ONLY the 80 most recent events on initial open so the conversation paints fast,
      // then backload older messages on demand / scroll up.
      const { session, events, hasMoreBefore } = await t.call(
        "sessions.getEvents",
        isInitialLoad
          ? { sessionId, limit: 80 }
          : { sessionId, afterSeq: lastSeq },
      );

      set((state) => {
        const current = state.eventsBySession[sessionId] ?? [];
        const merged =
          events.length === 0
            ? current
            : isInitialLoad && current.length === 0
              ? events
              : [
                  ...current,
                  ...events.filter(
                    (ev) => !current.some((c) => c.seq === ev.seq),
                  ),
                ];
        const prevHasMore = state.hasMoreBeforeBySession[sessionId];
        const nextHasMore = isInitialLoad
          ? Boolean(hasMoreBefore)
          : prevHasMore !== undefined
            ? prevHasMore
            : merged.length > 0 && merged[0]!.seq > 1;
        let latestModelFromEvents: string | null = null;
        for (let i = merged.length - 1; i >= 0; i--) {
          const m = merged[i]?.payload?.model;
          if (typeof m === "string" && m.trim()) {
            latestModelFromEvents = m.trim();
            break;
          }
        }
        const clearStaleActivity =
          session.status !== "running" && Boolean(state.activityBySession[sessionId]);
        const nextActivity = clearStaleActivity
          ? (() => {
              const copy = { ...state.activityBySession };
              delete copy[sessionId];
              return copy;
            })()
          : state.activityBySession;
        return {
          sessions: state.sessions.map((s) =>
            s.id === session.id ? session : s,
          ),
          eventsBySession: {
            ...state.eventsBySession,
            [sessionId]: merged,
          },
          hasMoreBeforeBySession: {
            ...state.hasMoreBeforeBySession,
            [sessionId]: nextHasMore,
          },
          ...(clearStaleActivity ? { activityBySession: nextActivity } : {}),
          ...(latestModelFromEvents && !state.lastModelBySession[sessionId]
            ? {
                lastModelBySession: {
                  ...state.lastModelBySession,
                  [sessionId]: latestModelFromEvents,
                },
              }
            : {}),
        };
      });
      // Never show only AI output: keep backloading until a user message is present.
      // Runs on every open (not only the first), since live-streamed events can make the
      // store non-empty before history was ever fetched.
      for (let i = 0; i < 50; i++) {
        const evs = get().eventsBySession[sessionId] ?? [];
        if (evs.length === 0 || evs.some((e) => e.type === "user_message")) break;
        if ((evs[0]?.seq ?? 1) <= 1) break;
        if (!get().hasMoreBeforeBySession[sessionId]) {
          set((state) => ({
            hasMoreBeforeBySession: {
              ...state.hasMoreBeforeBySession,
              [sessionId]: true,
            },
          }));
        }
        const before = evs.length;
        await get().loadOlderEvents(sessionId, 120);
        if ((get().eventsBySession[sessionId]?.length ?? 0) === before) break;
      }
    } finally {
      if (isInitialLoad) {
        set((state) => ({
          loadingEventsBySession: {
            ...state.loadingEventsBySession,
            [sessionId]: false,
          },
        }));
      }
    }
    await policyPromise;
  },

  async loadOlderEvents(sessionId, limit = 120) {
    const t = get().transport;
    if (!t) return;
    if (get().loadingOlderBySession[sessionId]) return;
    if (!get().hasMoreBeforeBySession[sessionId]) return;

    const current = get().eventsBySession[sessionId] ?? [];
    const earliestSeq = current[0]?.seq;
    if (earliestSeq === undefined || earliestSeq <= 1) {
      set((state) => ({
        hasMoreBeforeBySession: {
          ...state.hasMoreBeforeBySession,
          [sessionId]: false,
        },
      }));
      return;
    }

    set((state) => ({
      loadingOlderBySession: {
        ...state.loadingOlderBySession,
        [sessionId]: true,
      },
    }));

    try {
      const { events, hasMoreBefore } = await t.call("sessions.getEvents", {
        sessionId,
        beforeSeq: earliestSeq,
        limit,
      });
      set((state) => {
        const latest = state.eventsBySession[sessionId] ?? [];
        const existingSeqs = new Set(latest.map((e) => e.seq));
        const older = events.filter((e) => !existingSeqs.has(e.seq));
        return {
          eventsBySession: {
            ...state.eventsBySession,
            [sessionId]: older.length > 0 ? [...older, ...latest] : latest,
          },
          hasMoreBeforeBySession: {
            ...state.hasMoreBeforeBySession,
            [sessionId]: Boolean(hasMoreBefore),
          },
        };
      });
    } finally {
      set((state) => ({
        loadingOlderBySession: {
          ...state.loadingOlderBySession,
          [sessionId]: false,
        },
      }));
    }
  },

  async addProject(rootPath) {
    const t = get().transport;
    if (!t) return;
    const chosen = rootPath ?? (t.selectDirectory ? await t.selectDirectory() : null);
    if (!chosen) return;
    const project = await t.call("projects.add", { rootPath: chosen });
    set((state) => ({
      projects: [project, ...state.projects.filter((p) => p.id !== project.id)],
      activeProjectId: project.id,
      activeSessionId: null,
    }));
    await get().refreshAll();
  },

  async createSideChat(
    parentSessionId,
    branchedFromSeq,
    seedRole,
    seedText,
    title,
  ) {
    const t = get().transport;
    if (!t) return null;
    const created = await t.call("sessions.createSideChat", {
      parentSessionId,
      branchedFromSeq,
      seedRole,
      seedText,
      title,
    });
    set((state) => {
      const nextSessions = state.sessions.some((s) => s.id === created.id)
        ? state.sessions.map((s) => (s.id === created.id ? created : s))
        : [created, ...state.sessions];
      const nextProjects = state.projects
        .map((p) =>
          p.id === created.projectId && created.updatedAt > p.updatedAt
            ? { ...p, updatedAt: created.updatedAt }
            : p,
        )
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return { sessions: nextSessions, projects: nextProjects };
    });
    // Starting a side chat reveals it: a parent with side chats is otherwise collapsed.
    useSidebarPrefsStore.getState().expandSideChats(parentSessionId);
    await get().selectSession(created.id, { pin: true });
    return created;
  },

  async createSession(provider, accountId, folderId, projectIdOverride) {
    const t = get().transport;
    const projectId = projectIdOverride ?? get().activeProjectId;
    if (!t || !projectId) return null;
    const project = get().projects.find((p) => p.id === projectId);
    const now = Date.now();
    const optId = `opt-sess-${now}-${Math.random().toString(36).slice(2, 7)}`;
    const optSession: Session = {
      id: optId,
      projectId,
      folderId: folderId ?? null,
      provider,
      accountId: accountId ?? null,
      title: "New Session",
      cwd: project?.rootPath ?? "",
      externalSessionId: null,
      source: "pump",
      originTool: "pump",
      originMetadataPath: null,
      starred: false,
      sortOrder: 0,
      status: "idle",
      lastEventSeq: 0,
      queuedPrompt: null,
      queuedPrompts: [],
      touchedFiles: [],
      createdAt: now,
      updatedAt: now,
    };
    const optTid = chatTabId(optId);
    // Optimistic 0ms UI update: open new chat tab immediately without waiting for daemon round-trip
    set((state) => ({
      sessions: [optSession, ...state.sessions],
      ...(projectIdOverride ? { activeProjectId: projectId } : {}),
      activeSessionId: optId,
      eventsBySession: { ...state.eventsBySession, [optId]: [] },
      openTabs: upsertWorkspaceTab(
        state.openTabs,
        {
          id: optTid,
          kind: "chat",
          sessionId: optId,
          projectId,
          pinned: true,
        },
        true,
      ),
      activeTabId: optTid,
    }));

    pendingOptimisticCreates.set(optId, {
      projectId,
      folderId: folderId ?? null,
      claimedRealId: null,
    });
    const creationPromise = t
      .call("sessions.create", {
        projectId,
        provider,
        accountId: accountId ?? null,
        folderId: folderId ?? null,
      })
      .then((session) => {
        const realTid = chatTabId(session.id);
        // Migrate any draft typed while the session was being created
        const draftsStore = useChatDraftsStore.getState();
        const optDraft = draftsStore.drafts[`session:${optId}`];
        if (optDraft) {
          draftsStore.setDraft(`session:${session.id}`, optDraft);
          draftsStore.clearDraft(`session:${optId}`);
        }
        useChatImageDraftsStore
          .getState()
          .moveImages(`session:${optId}`, `session:${session.id}`);
        set((state) => {
          const optEvents = state.eventsBySession[optId];
          const nextEventsBySession = { ...state.eventsBySession };
          delete nextEventsBySession[optId];
          if (optEvents && !nextEventsBySession[session.id]) {
            nextEventsBySession[session.id] = optEvents.map((e) => ({
              ...e,
              sessionId: session.id,
            }));
          }
          const nextTabs = state.openTabs.map((tab) =>
            tab.id === optTid
              ? { ...tab, id: realTid, sessionId: session.id }
              : tab,
          );
          return {
            sessions: [
              session,
              ...state.sessions.filter(
                (s) => s.id !== optId && s.id !== session.id,
              ),
            ],
            activeSessionId:
              state.activeSessionId === optId
                ? session.id
                : state.activeSessionId,
            activeTabId:
              state.activeTabId === optTid ? realTid : state.activeTabId,
            openTabs: nextTabs,
            eventsBySession: nextEventsBySession,
          };
        });
        return session;
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        set((state) => ({
          lastError: message,
          sessions: state.sessions.filter((s) => s.id !== optId),
          openTabs: state.openTabs.filter((tab) => tab.id !== optTid),
          activeSessionId:
            state.activeSessionId === optId ? null : state.activeSessionId,
          activeTabId:
            state.activeTabId === optTid ? null : state.activeTabId,
        }));
        return null;
      })
      .finally(() => {
        pendingSessionCreations.delete(optId);
        pendingOptimisticCreates.delete(optId);
      });

    pendingSessionCreations.set(optId, creationPromise);
    return creationPromise;
  },

  async toggleStarSession(sessionId, starred) {
    const t = get().transport;
    if (!t) return;
    const prevSessions = get().sessions;
    // Optimistic update: instant 0ms UI feedback without waiting for RPC round-trip
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, starred } : s,
      ),
    }));
    try {
      const updated = await t.call("sessions.star", { sessionId, starred });
      set((state) => ({
        sessions: state.sessions.map((s) => (s.id === updated.id ? updated : s)),
      }));
    } catch {
      set({ sessions: prevSessions });
    }
  },

  async resetSessionTitle(sessionId) {
    const t = get().transport;
    if (!t) return;
    try {
      const updated = await t.call("sessions.resetTitle", { sessionId });
      set((state) => ({
        sessions: state.sessions.map((s) => (s.id === updated.id ? updated : s)),
      }));
    } catch {
      // surfaced through the transport error proxy
    }
  },

  async renameSession(sessionId, title) {
    const t = get().transport;
    const trimmed = title.trim();
    if (!t || !trimmed) return;
    const prevSessions = get().sessions;
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId
          ? { ...s, title: trimmed.slice(0, 120), titleCustom: true }
          : s,
      ),
    }));
    try {
      const updated = await t.call("sessions.rename", {
        sessionId,
        title: trimmed,
      });
      set((state) => ({
        sessions: state.sessions.map((s) => (s.id === updated.id ? updated : s)),
      }));
    } catch {
      set({ sessions: prevSessions });
    }
  },

  async deleteSession(sessionId) {
    const t = get().transport;
    if (!t) return;
    const prevSessions = get().sessions;
    const prevActiveSessionId = get().activeSessionId;
    const prevTabs = get().openTabs;
    const prevActiveTabId = get().activeTabId;

    // Optimistic removal + immediate tab cleanup
    set((state) => ({
      sessions: state.sessions.filter((s) => s.id !== sessionId),
      ...(state.activeSessionId === sessionId ? { activeSessionId: null } : {}),
    }));
    get().closeTab(chatTabId(sessionId));

    try {
      await t.call("sessions.delete", { sessionId });
    } catch {
      set({
        sessions: prevSessions,
        activeSessionId: prevActiveSessionId,
        openTabs: prevTabs,
        activeTabId: prevActiveTabId,
      });
    }
  },

  async moveAndReorderSession(sessionId, folderId, orderedSessionIds) {
    const t = get().transport;
    if (!t) return;
    const prevSessions = get().sessions;
    const orderMap = new Map<string, number>();
    orderedSessionIds.forEach((id, idx) => orderMap.set(id, idx + 1));

    // Optimistic reorder
    set((state) => ({
      sessions: state.sessions.map((s) => {
        const nextOrder = orderMap.get(s.id);
        if (s.id === sessionId) {
          return {
            ...s,
            folderId,
            sortOrder: nextOrder ?? s.sortOrder,
          };
        }
        if (nextOrder !== undefined) {
          return { ...s, sortOrder: nextOrder };
        }
        return s;
      }),
    }));

    try {
      const updatedList = await t.call("sessions.move", {
        sessionId,
        folderId,
        orderedSessionIds,
      });
      if (Array.isArray(updatedList) && updatedList.length > 0) {
        const byId = new Map(updatedList.map((s) => [s.id, s]));
        set((state) => ({
          sessions: state.sessions.map((s) => byId.get(s.id) ?? s),
        }));
      }
    } catch {
      set({ sessions: prevSessions });
    }
  },

  async openInOriginTool(sessionId) {
    const t = get().transport;
    if (!t) return { ok: false, launched: "", message: "Not connected" };
    return t.call("sessions.openInOrigin", { sessionId });
  },

  setRenamingFolderId(folderId) {
    set({ renamingFolderId: folderId });
  },

  async createFolder(name, parentFolderId = null, projectIdOverride) {
    const t = get().transport;
    const projectId = projectIdOverride ?? get().activeProjectId;
    const trimmed = name.trim();
    if (!t || !projectId || !trimmed) return null;

    const now = Date.now();
    const optId = `opt-folder-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const optFolder: ProjectFolder = {
      id: optId,
      projectId,
      parentFolderId: parentFolderId ?? null,
      name: trimmed,
      sortOrder: 0,
      createdAt: now,
    };

    // Optimistic 0ms insert + immediately enter inline rename mode on the new folder
    set((state) => ({
      folders: [optFolder, ...state.folders],
      renamingFolderId: optId,
    }));

    const creationPromise = t
      .call("folders.create", {
        projectId,
        name: trimmed,
        parentFolderId: parentFolderId ?? null,
      })
      .then((created) => {
        const currentOpt = get().folders.find((f) => f.id === optId);
        const finalName = currentOpt?.name ?? created.name;
        const merged: ProjectFolder = { ...created, name: finalName };
        set((state) => ({
          folders: state.folders.map((f) => (f.id === optId ? merged : f)),
          renamingFolderId:
            state.renamingFolderId === optId
              ? created.id
              : state.renamingFolderId,
        }));
        if (finalName !== created.name) {
          void t
            .call("folders.rename", { folderId: created.id, name: finalName })
            .catch(() => {});
        }
        return merged;
      })
      .catch((err: unknown) => {
        set((state) => ({
          lastError: err instanceof Error ? err.message : String(err),
          folders: state.folders.filter((f) => f.id !== optId),
          renamingFolderId:
            state.renamingFolderId === optId ? null : state.renamingFolderId,
        }));
        return null;
      })
      .finally(() => {
        pendingFolderCreations.delete(optId);
      });

    pendingFolderCreations.set(optId, creationPromise);
    return creationPromise;
  },

  async renameFolder(folderId, name) {
    const t = get().transport;
    const trimmed = name.trim();
    if (!t || !trimmed) return;
    const prevFolders = get().folders;
    set((state) => ({
      folders: state.folders.map((f) =>
        f.id === folderId ? { ...f, name: trimmed } : f,
      ),
    }));
    const pendingCreate = pendingFolderCreations.get(folderId);
    let resolvedId = folderId;
    if (pendingCreate) {
      const created = await pendingCreate;
      if (!created) return;
      resolvedId = created.id;
    }
    try {
      const updated = await t.call("folders.rename", {
        folderId: resolvedId,
        name: trimmed,
      });
      set((state) => ({
        folders: state.folders.map((f) => (f.id === updated.id ? updated : f)),
      }));
    } catch {
      set({ folders: prevFolders });
    }
  },

  async deleteFolder(folderId) {
    const t = get().transport;
    if (!t) return;
    const prevFolders = get().folders;
    const prevSessions = get().sessions;
    set((state) => ({
      folders: state.folders.filter((f) => f.id !== folderId),
      sessions: state.sessions.map((s) =>
        s.folderId === folderId ? { ...s, folderId: null } : s,
      ),
    }));
    try {
      await t.call("folders.delete", { folderId });
    } catch {
      set({ folders: prevFolders, sessions: prevSessions });
    }
  },

  async setSidebarHistoryLimit(limit) {
    const t = get().transport;
    if (!t) return;
    const prevLimit = get().sidebarHistoryLimit;
    set({ sidebarHistoryLimit: limit });
    try {
      const res = await t.call("settings.setSidebarLimit", { limit });
      set({ sidebarHistoryLimit: res.limit });
    } catch {
      set({ sidebarHistoryLimit: prevLimit });
    }
  },

  async scanActiveProjectHistory() {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return { importedCount: 0, updatedCount: 0 };
    const res = await t.call("collector.scanProject", { projectId });
    const sessions = await t.call("sessions.list", {});
    set({ sessions });
    return res;
  },

  async discoverExternalProjects() {
    const t = get().transport;
    if (!t) return;
    const discoveredProjects = await t.call("collector.discoverProjects", {});
    set({ discoveredProjects });
  },

  async sendPrompt(prompt, permissionMode, modelId, images) {
    const t = get().transport;
    if (!t) return;
    let sessionId = get().activeSessionId;
    if (!sessionId) {
      const overrideEntry =
        modelId && modelId !== "auto"
          ? get().modelCatalog.find((m) => m.id === modelId)
          : undefined;
      const provider: ProviderId = overrideEntry?.provider ?? "claude";
      const defaultAccount =
        get().accounts.find((a) => a.provider === provider && a.isDefault)?.id ??
        null;
      const created = await get().createSession(provider, defaultAccount);
      if (!created) return;
      sessionId = created.id;
    }
    // If the active session is still being created optimistically, wait for its real ID
    // after showing the optimistic message in 0ms
    const pendingCreate = sessionId ? pendingSessionCreations.get(sessionId) : undefined;

    // Sending a prompt pins the conversation tab
    get().pinTab(chatTabId(sessionId));

    const prevSession = get().sessions.find((s) => s.id === sessionId);
    const isQueuedFollowUp =
      prevSession?.status === "running" || prevSession?.status === "waiting_input";
    const now = Date.now();
    const optimisticId = -now;

    const optimisticImages =
      images && images.length > 0
        ? images.map((img) => ({
            name: img.name,
            mimeType: img.mimeType,
            dataUrl:
              img.thumbnailDataUrl ||
              `data:${img.mimeType || "image/png"};base64,${img.base64}`,
          }))
        : undefined;

    if (isQueuedFollowUp) {
      const optQueueItem = {
        id: `opt-q-${now}-${Math.random().toString(36).slice(2, 6)}`,
        text: prompt,
        ...(optimisticImages ? { images: optimisticImages } : {}),
        createdAt: now,
      };
      set((state) => ({
        sessions: state.sessions.map((s) => {
          if (s.id !== sessionId) return s;
          const nextQueue = [...(s.queuedPrompts ?? []), optQueueItem];
          return {
            ...s,
            queuedPrompt: nextQueue[0]?.text ?? null,
            queuedPrompts: nextQueue,
          };
        }),
      }));
    } else {
      const existingEvents = get().eventsBySession[sessionId] ?? [];
      const nextSeq =
        existingEvents.reduce((m, e) => (e.seq > m ? e.seq : m), 0) + 1;
      const optimisticEvent: JournalEvent = {
        id: optimisticId,
        sessionId,
        seq: nextSeq,
        type: "user_message",
        payload: {
          text: prompt,
          ...(optimisticImages ? { images: optimisticImages } : {}),
          _optimistic: true,
        },
        createdAt: now,
      };
      const overrideEntry =
        modelId && modelId !== "auto"
          ? get().modelCatalog.find(
              (m) => m.id === modelId || m.modelName === modelId,
            )
          : undefined;
      // SMP Model Selection only runs on a chat's first prompt; later auto turns reuse it.
      const isFirstPrompt = !existingEvents.some((e) => e.type === "user_message");
      const initialActivityLabel = overrideEntry
        ? `Equipping ${overrideEntry.displayName}`
        : isFirstPrompt
          ? "Selecting the best tool for the job"
          : "Thinking...";
      set((state) => ({
        eventsBySession: {
          ...state.eventsBySession,
          [sessionId]: [...(state.eventsBySession[sessionId] ?? []), optimisticEvent],
        },
        activityBySession: {
          ...state.activityBySession,
          [sessionId]: {
            label: initialActivityLabel,
            model: overrideEntry?.displayName ?? null,
            startedAt: now,
          },
        },
        sessions: state.sessions.map((s) =>
          s.id === sessionId
            ? { ...s, status: "running", updatedAt: now }
            : s,
        ),
      }));
    }

    let resolvedSessionId = sessionId;
    if (pendingCreate) {
      const real = await pendingCreate;
      if (!real) return;
      resolvedSessionId = real.id;
    }

    try {
      const updated = await t.call("sessions.sendPrompt", {
        sessionId: resolvedSessionId,
        prompt,
        permissionMode,
        ...(modelId && modelId !== "auto" ? { modelId } : {}),
        ...(images && images.length > 0 ? { images } : {}),
      });
      set((state) => ({
        sessions: state.sessions.map((s) => (s.id === updated.id ? updated : s)),
      }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => ({
        lastError: message,
        eventsBySession: {
          ...state.eventsBySession,
          [resolvedSessionId]: (state.eventsBySession[resolvedSessionId] ?? []).filter(
            (e) => e.id !== optimisticId,
          ),
        },
        sessions: prevSession
          ? state.sessions.map((s) => (s.id === resolvedSessionId ? prevSession : s))
          : state.sessions,
      }));
    }
  },

  async updateQueuedPrompt(sessionId, action, itemId, text, images) {
    const t = get().transport;
    if (!t) return;
    const prevSession = get().sessions.find((s) => s.id === sessionId);
    const isSendNow = action === "send_now" || action === "merge_and_send";
    const targetItem =
      action === "merge_and_send"
        ? mergeQueuedItems(prevSession?.queuedPrompts ?? [])[0]
        : action === "send_now"
        ? (prevSession?.queuedPrompts ?? []).find((i) => i.id === itemId) ??
          (itemId === "legacy-0" && prevSession?.queuedPrompt
            ? { id: "legacy-0", text: prevSession.queuedPrompt, createdAt: 0 }
            : undefined)
        : undefined;
    const now = Date.now();
    const optimisticId =
      isSendNow && targetItem
        ? -(now + Math.floor(Math.random() * 1000))
        : null;

    set((state) => {
      const nextSessions = state.sessions.map((s) => {
        if (s.id !== sessionId) return s;
        const existing = s.queuedPrompts ?? [];
        const nextQueue =
          action === "merge_all"
            ? mergeQueuedItems(existing)
            : action === "merge_and_send"
            ? []
            : action === "remove" || action === "send_now"
            ? existing.filter((i) => i.id !== itemId)
            : existing
                .map((i) => {
                  if (i.id !== itemId) return i;
                  const nextText = typeof text === "string" ? text.trim() : i.text;
                  if (images === undefined) {
                    return { ...i, text: nextText };
                  }
                  const nextImages = images.map((img) => ({
                    name: img.name,
                    mimeType: img.mimeType,
                    dataUrl:
                      img.thumbnailDataUrl ||
                      (img.base64 ? `data:${img.mimeType};base64,${img.base64}` : ""),
                    ...(img.savedPath ? { savedPath: img.savedPath } : {}),
                  }));
                  return {
                    ...i,
                    text: nextText,
                    images: nextImages.length > 0 ? nextImages : undefined,
                  };
                })
                .filter((i) => i.text.length > 0 || (i.images && i.images.length > 0));
        return {
          ...s,
          ...(isSendNow ? { status: "running" as const, updatedAt: now } : {}),
          queuedPrompt: nextQueue[0]?.text ?? null,
          queuedPrompts: nextQueue,
        };
      });

      if (isSendNow && targetItem && optimisticId !== null) {
        const existingEvents = state.eventsBySession[sessionId] ?? [];
        const lastSeq =
          existingEvents.length > 0
            ? existingEvents[existingEvents.length - 1]!.seq
            : 0;
        const optimisticEvent: JournalEvent = {
          id: optimisticId,
          sessionId,
          seq: lastSeq + 1,
          type: "user_message",
          payload: {
            text: targetItem.text,
            ...(targetItem.images && targetItem.images.length > 0
              ? { images: targetItem.images }
              : {}),
            _optimistic: true,
          },
          createdAt: now,
        };
        return {
          sessions: nextSessions,
          eventsBySession: {
            ...state.eventsBySession,
            [sessionId]: [...existingEvents, optimisticEvent],
          },
          activityBySession: {
            ...state.activityBySession,
            [sessionId]: {
              label: "Interrupting & sending...",
              model: null,
              startedAt: now,
            },
          },
        };
      }

      return { sessions: nextSessions };
    });

    try {
      const updated = await t.call("sessions.updateQueue", {
        sessionId,
        action,
        itemId,
        text,
        ...(images !== undefined ? { images } : {}),
      });
      set((state) => ({
        sessions: state.sessions.map((s) => (s.id === updated.id ? updated : s)),
        ...(action === "merge_all" && (updated.queuedPrompts?.length ?? 0) > 1
          ? {
              lastError:
                "Merge didn't apply: the background service is out of date. Restart Super Mega Pump.",
            }
          : {}),
      }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => ({
        lastError: message,
        ...(optimisticId
          ? {
              eventsBySession: {
                ...state.eventsBySession,
                [sessionId]: (state.eventsBySession[sessionId] ?? []).filter(
                  (e) => e.id !== optimisticId,
                ),
              },
            }
          : {}),
        sessions: prevSession
          ? state.sessions.map((s) => (s.id === sessionId ? prevSession : s))
          : state.sessions,
      }));
    }
  },

  async setSessionPermissionMode(sessionId, permissionMode) {
    const t = get().transport;
    if (!t) return;
    try {
      await t.call("sessions.setPermissionMode", { sessionId, permissionMode });
    } catch {
      // Non-fatal if daemon hasn't been relaunched yet
    }
  },

  async rewindSession(sessionId, toSeq, options) {
    const t = get().transport;
    if (!t) return null;
    try {
      const res = await t.call("sessions.rewind", {
        sessionId,
        toSeq,
        includeTarget: options?.includeTarget,
        revertFiles: options?.revertFiles,
        editedPrompt: options?.editedPrompt,
      });
      set((state) => ({
        eventsBySession: {
          ...state.eventsBySession,
          [sessionId]: res.events,
        },
        sessions: [
          res.revertedBranch,
          ...state.sessions
            .filter((s) => s.id !== res.revertedBranch.id)
            .map((s) => (s.id === res.session.id ? res.session : s)),
        ],
      }));
      if (options?.revertFiles) {
        void get().refreshChanges();
      }
      return { revertedFileCount: res.revertedFileCount };
    } catch (err: unknown) {
      set({
        lastError: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  },

  async respondInput(promptId, response, approved = true) {
    const t = get().transport;
    const sessionId = get().activeSessionId;
    if (!t || !sessionId) return;
    get().pinTab(chatTabId(sessionId));

    // Optimistic 0ms UI update: flip approval/question card immediately and set session running
    const prevSession = get().sessions.find((s) => s.id === sessionId);
    const now = Date.now();
    const optimisticId = -now;
    const existingEvents = get().eventsBySession[sessionId] ?? [];
    const nextSeq =
      existingEvents.reduce((m, e) => (e.seq > m ? e.seq : m), 0) + 1;
    const optimisticEvent: JournalEvent = {
      id: optimisticId,
      sessionId,
      seq: nextSeq,
      type: "user_message",
      payload: {
        text: response,
        inResponseTo: promptId,
        approved,
        _optimistic: true,
      },
      createdAt: now,
    };

    set((state) => ({
      eventsBySession: {
        ...state.eventsBySession,
        [sessionId]: [...(state.eventsBySession[sessionId] ?? []), optimisticEvent],
      },
      activityBySession: {
        ...state.activityBySession,
        [sessionId]: {
          label: approved ? "Running approved action..." : "Continuing...",
          startedAt: now,
        },
      },
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, status: "running", updatedAt: now } : s,
      ),
    }));

    try {
      await t.call("sessions.respondInput", {
        sessionId,
        promptId,
        response,
        approved,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      set((state) => ({
        lastError: message,
        eventsBySession: {
          ...state.eventsBySession,
          [sessionId]: (state.eventsBySession[sessionId] ?? []).filter(
            (e) => e.id !== optimisticId,
          ),
        },
        sessions: prevSession
          ? state.sessions.map((s) => (s.id === sessionId ? prevSession : s))
          : state.sessions,
      }));
    }
  },

  async pauseSession(sessionId) {
    const t = get().transport;
    if (!t) return;
    const prev = get().sessions.find((s) => s.id === sessionId);
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, status: "paused_for_update" } : s,
      ),
    }));
    try {
      await t.call("sessions.pause", { sessionId });
    } catch (err: unknown) {
      if (prev) {
        set((state) => ({
          lastError: err instanceof Error ? err.message : String(err),
          sessions: state.sessions.map((s) => (s.id === sessionId ? prev : s)),
        }));
      }
    }
  },

  async resumeSession(sessionId) {
    const t = get().transport;
    if (!t) return;
    const prev = get().sessions.find((s) => s.id === sessionId);
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId ? { ...s, status: "running" } : s,
      ),
    }));
    try {
      await t.call("sessions.resume", { sessionId });
    } catch (err: unknown) {
      if (prev) {
        set((state) => ({
          lastError: err instanceof Error ? err.message : String(err),
          sessions: state.sessions.map((s) => (s.id === sessionId ? prev : s)),
        }));
      }
    }
  },

  async abortSession(sessionId) {
    const t = get().transport;
    if (!t) return;
    const prev = get().sessions.find((s) => s.id === sessionId);
    set((state) => {
      const nextAct = { ...state.activityBySession };
      delete nextAct[sessionId];
      return {
        activityBySession: nextAct,
        sessions: state.sessions.map((s) =>
          s.id === sessionId ? { ...s, status: "idle" } : s,
        ),
      };
    });
    try {
      await t.call("sessions.abort", { sessionId });
    } catch (err: unknown) {
      if (prev) {
        set((state) => ({
          lastError: err instanceof Error ? err.message : String(err),
          sessions: state.sessions.map((s) => (s.id === sessionId ? prev : s)),
        }));
      }
    }
  },

  async gracefulDrain() {
    const t = get().transport;
    if (!t) return;
    const res = await t.call("daemon.gracefulDrain", { timeoutMs: 8000 });
    set({ daemonStatus: res.status });
    await get().refreshAll();
  },

  async resumeAllPaused() {
    const t = get().transport;
    if (!t) return;
    await t.call("daemon.resumePaused", {});
    await get().refreshAll();
  },

  async setAutoResume(enabled) {
    const t = get().transport;
    if (!t) return;
    const prev = get().daemonStatus;
    if (prev) {
      set({ daemonStatus: { ...prev, autoResumeOnBoot: enabled } });
    }
    try {
      const daemonStatus = await t.call("daemon.setAutoResume", { enabled });
      set({ daemonStatus });
    } catch (err: unknown) {
      set({
        daemonStatus: prev,
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async refreshChanges() {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const snapshot = await t.call("git.changes", {
      projectId,
      sessionId: get().activeSessionId ?? undefined,
    });
    set({ changesSnapshot: snapshot });
  },

  async selectDiffFile(filePath, staged = false) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const diff = await t.call("git.diff", { projectId, filePath, staged });
    set({ selectedDiffFile: filePath, selectedDiff: diff });
  },

  async toggleStageFile(filePath, currentlyStaged) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const snapshot = currentlyStaged
      ? await t.call("git.unstage", { projectId, paths: [filePath] })
      : await t.call("git.stage", { projectId, paths: [filePath] });
    set({ changesSnapshot: snapshot });
  },

  async runQuickReview(verifyCommand) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const result = await t.call("git.quickReview", { projectId, verifyCommand });
    set({ reviewResult: result });
  },

  async createPr(title, body, draft) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) {
      throw new Error("No active project");
    }
    return t.call("git.createPr", { projectId, title, body, draft });
  },

  async createAccount(provider, label) {
    const t = get().transport;
    if (!t) return;
    await t.call("accounts.create", { provider, label });
    const accounts = await t.call("accounts.list", {});
    set({ accounts });
  },

  async setDefaultAccount(accountId) {
    const t = get().transport;
    if (!t) return;
    const prev = get().accounts;
    const target = prev.find((a) => a.id === accountId);
    if (target) {
      set({
        accounts: prev.map((a) =>
          a.provider === target.provider
            ? { ...a, isDefault: a.id === accountId }
            : a,
        ),
      });
    }
    try {
      await t.call("accounts.setDefault", { accountId });
    } catch (err: unknown) {
      set({
        accounts: prev,
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async deleteAccount(accountId) {
    const t = get().transport;
    if (!t) return;
    const prev = get().accounts;
    set({ accounts: prev.filter((a) => a.id !== accountId) });
    try {
      await t.call("accounts.delete", { accountId });
    } catch (err: unknown) {
      set({
        accounts: prev,
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  openLoginTerminal(accountId, command) {
    set({
      terminalLaunchCmd: { accountId, command },
      terminalOpen: true,
      accountsModalOpen: false,
    });
    useDockLayoutStore.getState().openTool("terminal");
  },

  setReviewOpen: (reviewOpen) => set({ reviewOpen }),
  setReviewTab: (reviewTab) => set({ reviewTab, reviewOpen: true }),
  setTerminalOpen: (terminalOpen) =>
    set((state) => ({
      terminalOpen,
      terminalLaunchCmd: terminalOpen ? state.terminalLaunchCmd : null,
    })),
  setAccountsModalOpen: (accountsModalOpen) => set({ accountsModalOpen }),
  setSelfEditModalOpen: (selfEditModalOpen) => set({ selfEditModalOpen }),

  openModelsModal() {
    set({ modelsModalOpen: true });
    void get().refreshModelRouting();
  },

  closeModelsModal() {
    set({ modelsModalOpen: false });
  },

  async refreshModelRouting(draftAssignments) {
    const t = get().transport;
    if (!t) return;
    const [modelCatalog, taskRules, installedPlans, costEstimate] =
      await Promise.all([
        t.call("models.catalog", {}),
        t.call("models.listTasks", {}),
        t.call("models.listPlans", {}),
        t.call("models.estimateCost", { draftAssignments }),
      ]);
    set({ modelCatalog, taskRules, installedPlans, costEstimate });
  },

  async updateTaskModel(taskId, modelId) {
    const t = get().transport;
    if (!t) return;
    const prev = get().taskRules;
    set({
      taskRules: prev.map((r) => (r.id === taskId ? { ...r, modelId } : r)),
    });
    try {
      const taskRules = await t.call("models.updateTask", { taskId, modelId });
      const costEstimate = await t.call("models.estimateCost", {});
      set({ taskRules, costEstimate });
    } catch (err: unknown) {
      set({
        taskRules: prev,
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  },

  async addTaskRule(input) {
    const t = get().transport;
    if (!t) return;
    const taskRules = await t.call("models.addTask", input);
    const costEstimate = await t.call("models.estimateCost", {});
    set({ taskRules, costEstimate });
  },

  async removeTaskRule(taskId) {
    const t = get().transport;
    if (!t) return;
    const taskRules = await t.call("models.removeTask", { taskId });
    const costEstimate = await t.call("models.estimateCost", {});
    set({ taskRules, costEstimate });
  },

  async refreshPlanUsage() {
    const t = get().transport;
    if (!t || get().planUsageRefreshing) return;
    set({ planUsageRefreshing: true });
    try {
      const installedPlans = await t.call("models.refreshPlans", {});
      const costEstimate = await t.call("models.estimateCost", {});
      set({ installedPlans, costEstimate });
    } catch {
      // keep previous plan data on failure
    } finally {
      set({ planUsageRefreshing: false });
    }
  },

  async updateProviderPlan(input) {
    const t = get().transport;
    if (!t) return;
    const installedPlans = await t.call("models.updatePlan", input);
    const costEstimate = await t.call("models.estimateCost", {});
    set({ installedPlans, costEstimate });
  },

  async previewCostEstimate(draftAssignments) {
    const t = get().transport;
    if (!t) return;
    const costEstimate = await t.call("models.estimateCost", {
      draftAssignments,
    });
    set({ costEstimate });
  },

  async refreshProjectNotes(rescan = false) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) {
      set({ projectAiNotes: null });
      return;
    }
    const projectAiNotes = await t.call("notes.getProject", {
      projectId,
      rescan,
    });
    set({ projectAiNotes });
  },

  async regenerateProjectNotes() {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const projectAiNotes = await t.call("notes.regenerate", { projectId });
    set({ projectAiNotes });
  },

  async proposeNotesChange(requestText) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return null;
    return t.call("notes.proposeChange", { projectId, requestText });
  },

  async applyNotesChange(requestText, removeRuleIds) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const projectAiNotes = await t.call("notes.applyChange", {
      projectId,
      requestText,
      removeRuleIds,
    });
    set({ projectAiNotes });
  },

  async toggleNoteRule(ruleId, active) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const projectAiNotes = await t.call("notes.toggleRule", {
      projectId,
      ruleId,
      active,
    });
    set({ projectAiNotes });
  },

  async removeNoteRule(ruleId) {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId) return;
    const projectAiNotes = await t.call("notes.removeRule", {
      projectId,
      ruleId,
    });
    set({ projectAiNotes });
  },

  async transcribeAudio(audioBase64, mimeType, context, interim) {
    const t = get().transport;
    if (!t) {
      return { text: "", engine: "none", warning: "Daemon not connected" };
    }
    return t.call("audio.transcribe", { audioBase64, mimeType, context, interim });
  },

  async sendSelfEditPrompt(prompt, customRepoPath) {
    const t = get().transport;
    if (!t) return;
    const selfProj = await t.call("self.ensureProject", {
      customPath: customRepoPath,
    });
    await get().refreshAll();
    await get().selectProject(selfProj.id);
    const defaultAccount =
      get().accounts.find((a) => a.provider === "claude" && a.isDefault)?.id ??
      null;
    const created = await t.call("sessions.create", {
      projectId: selfProj.id,
      provider: "claude",
      accountId: defaultAccount,
      title: `Self-Edit: ${prompt.slice(0, 48)}`,
    });
    set((state) => ({
      sessions: [created, ...state.sessions],
      activeSessionId: created.id,
      selfEditModalOpen: false,
    }));
    await get().sendPrompt(prompt, "acceptEdits");
  },

  async startReviewSession(projectId, title, prompt) {
    const t = get().transport;
    if (!t) return null;
    if (get().activeProjectId !== projectId) {
      await get().selectProject(projectId);
    }
    const defaultAccount =
      get().accounts.find((a) => a.provider === "claude" && a.isDefault)?.id ??
      null;
    const created = await t.call("sessions.create", {
      projectId,
      provider: "claude",
      accountId: defaultAccount,
      title,
    });
    set((state) => ({ sessions: [created, ...state.sessions] }));
    await get().selectSession(created.id, { pin: true });
    // Don't block the caller on the whole review turn.
    void get().sendPrompt(prompt, "plan");
    return created.id;
  },

  openToolsModal(mode) {
    set({ toolsModalOpen: true, toolsModalMode: mode });
    void get().refreshToolPolicies(false);
  },

  closeToolsModal() {
    set({ toolsModalOpen: false });
  },

  async refreshToolPolicies(rescan = false) {
    const t = get().transport;
    if (!t) return;
    if (rescan) {
      await t.call("tools.catalog", { refresh: true });
    }
    const activeSessionId = get().activeSessionId;
    const activeProjectId = get().activeProjectId ?? undefined;
    const [globalToolPolicy, sessionToolPolicy] = await Promise.all([
      t.call("tools.getPolicy", { projectId: activeProjectId, rescan }),
      activeSessionId
        ? t.call("tools.getPolicy", {
            sessionId: activeSessionId,
            projectId: activeProjectId,
            rescan,
          })
        : Promise.resolve(null),
    ]);
    set({ globalToolPolicy, sessionToolPolicy });
  },

  async setGlobalTool(toolId, enabled) {
    const t = get().transport;
    if (!t) return;
    await t.call("tools.setGlobal", {
      toolId,
      enabled,
    });
    await get().refreshToolPolicies(false);
  },

  async setSessionToolOverride(toolId, enabled) {
    const t = get().transport;
    const sessionId = get().activeSessionId;
    if (!t || !sessionId) return;
    const sessionToolPolicy = await t.call("tools.setSessionOverride", {
      sessionId,
      toolId,
      enabled,
    });
    set({ sessionToolPolicy });
  },

  async resetSessionTools() {
    const t = get().transport;
    const sessionId = get().activeSessionId;
    if (!t || !sessionId) return;
    const sessionToolPolicy = await t.call("tools.resetSession", { sessionId });
    set({ sessionToolPolicy });
  },

  async addCustomCli(name, command, description) {
    const t = get().transport;
    if (!t) return;
    await t.call("tools.addCustomCli", { name, command, description });
    await get().refreshToolPolicies(false);
  },

  async removeCustomCli(toolId) {
    const t = get().transport;
    if (!t) return;
    await t.call("tools.removeCustomCli", { toolId });
    await get().refreshToolPolicies(false);
  },

  async addMcpServer(name, command, args) {
    const t = get().transport;
    if (!t) return;
    await t.call("tools.addMcpServer", { name, command, args });
    await get().refreshToolPolicies(false);
  },

  async removeMcpServer(toolId) {
    const t = get().transport;
    if (!t) return;
    await t.call("tools.removeMcpServer", { toolId });
    await get().refreshToolPolicies(false);
  },

  setProcessesOpen: (processesOpen) => set({ processesOpen }),
  setRunTab: (runTab) => set({ runTab }),

  async refreshRunnersAndProcesses() {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t) return;
    const [processes, runnersSnapshot] = await Promise.all([
      t.call("processes.list", {}),
      projectId ? t.call("processes.shortcuts", { projectId }) : Promise.resolve(null),
    ]);
    // A slower reply for a project the user already left must not replace the current one.
    set({
      processes: processes.map(withContinuedSession),
      runnersSnapshot: get().activeProjectId === projectId ? runnersSnapshot : get().runnersSnapshot,
    });
  },

  async runShortcut(shortcut) {
    const t = get().transport;
    if (!t) return;
    const proc = await t.call("processes.start", {
      projectId: shortcut.projectId,
      command: shortcut.command,
      args: shortcut.args,
      label: shortcut.label,
      runnerKind: shortcut.runnerKind,
      category: shortcut.category,
      sessionId: get().activeSessionId,
    });
    set({ activeProcessId: proc.id, processesOpen: true, runTab: "servers" });
  },

  async startCustomProcess(commandLine, category = "other") {
    const t = get().transport;
    const projectId = get().activeProjectId;
    if (!t || !projectId || !commandLine.trim()) return;
    const parts = commandLine.trim().split(/\s+/);
    const proc = await t.call("processes.start", {
      projectId,
      command: parts[0]!,
      args: parts.slice(1),
      label: commandLine.trim(),
      category,
      sessionId: get().activeSessionId,
    });
    set({ activeProcessId: proc.id, processesOpen: true, runTab: "servers" });
  },

  async stopProcess(processId) {
    const t = get().transport;
    if (!t) return;
    await t.call("processes.stop", { processId });
  },

  async restartProcess(processId) {
    const t = get().transport;
    if (!t) return;
    const proc = await t.call("processes.restart", { processId });
    set({ activeProcessId: proc.id });
  },

  async selectProcess(processId) {
    const t = get().transport;
    if (!t) return;
    set({ activeProcessId: processId });
    const { logs } = await t.call("processes.logs", { processId });
    set((state) => ({
      processLogs: { ...state.processLogs, [processId]: logs },
    }));
  },

  async dismissBackgroundNotice(processId) {
    const t = get().transport;
    set((state) => ({
      processes: state.processes.map((p) =>
        p.id === processId ? { ...p, notifyPending: false } : p,
      ),
    }));
    if (!t) return;
    await t.call("processes.dismissNotice", { processId }).catch(() => null);
  },

  async respondToBackgroundTask(processId, mode, permissionMode) {
    const t = get().transport;
    const proc = get().processes.find((p) => p.id === processId);
    if (!t || !proc || !proc.sessionId) return;
    const parentId = proc.sessionId;
    let output = get().processLogs[processId] ?? "";
    try {
      output = (await t.call("processes.logs", { processId })).logs;
    } catch {
      // Fall back to whatever output the UI already streamed.
    }
    const prompt = buildBackgroundTaskPrompt(proc, output);
    await get().dismissBackgroundNotice(processId);
    if (mode === "side") {
      const preview = proc.commandLine.replace(/\s+/g, " ").slice(0, 48);
      const created = await get().createSideChat(
        parentId,
        null,
        "user",
        "",
        `Background: ${preview}`,
      );
      if (!created) return;
      continuedSessionByProcessId.set(processId, {
        id: created.id,
        title: created.title,
      });
      set((state) => ({
        processes: state.processes.map((p) =>
          p.id === processId
            ? {
                ...p,
                continuedSessionId: created.id,
                continuedSessionTitle: created.title,
              }
            : p,
        ),
      }));
      void t
        .call("processes.setContinuedSession", {
          processId,
          sessionId: created.id,
          sessionTitle: created.title,
        })
        .catch(() => null);
    } else if (get().activeSessionId !== parentId) {
      await get().selectSession(parentId, { pin: true });
    }
    await get().sendPrompt(prompt, permissionMode);
  },

  async removeProcesses(processIds) {
    const toRemove = get().processes.filter(
      (p) => processIds.includes(p.id) && p.status !== "running",
    );
    const ids = new Set(toRemove.map((p) => p.id));
    if (ids.size === 0) return;
    const logsMap = get().processLogs;
    for (const proc of toRemove) {
      archiveBackgroundProcess(proc, logsMap[proc.id] ?? "");
    }
    set((state) => {
      const processLogs = { ...state.processLogs };
      for (const id of ids) {
        delete processLogs[id];
        continuedSessionByProcessId.delete(id);
      }
      return {
        processes: state.processes.filter((p) => !ids.has(p.id)),
        processLogs,
        activeProcessId:
          state.activeProcessId && ids.has(state.activeProcessId)
            ? null
            : state.activeProcessId,
      };
    });
    const t = get().transport;
    if (!t) return;
    await t.call("processes.remove", { processIds: [...ids] }).catch(() => null);
  },

  async focusProcessInOverview(ref) {
    set({
      overviewProcessFocus: {
        projectId: ref.projectId,
        processId: ref.processId,
        shortcutId: ref.runCommand?.shortcutId ?? null,
        nonce: Date.now(),
      },
    });
    await get().openProjectOverview(ref.projectId);
  },

  focusBackgroundProcess(ref) {
    useDockLayoutStore.getState().openTool("background");
    const existing = get().processes.find((p) => p.id === ref.processId);
    if (existing) {
      useBackgroundPanelStore.getState().focusProcess(existing.id, null);
      void get().selectProcess(existing.id);
      return;
    }

    const archived = archivedBackgroundProcesses.get(ref.processId);
    const forSessionId = get().activeSessionId ?? ref.sessionId;
    const parts = ref.commandLine.trim().split(/\s+/);
    const tempProcess: ManagedProcess = archived?.process ?? {
      id: ref.processId,
      projectId: ref.projectId,
      sessionId: ref.sessionId,
      sessionTitle: ref.sessionTitle,
      label: ref.commandLine.slice(0, 64),
      command: parts[0] ?? ref.commandLine,
      args: parts.slice(1),
      commandLine: ref.commandLine,
      cwd: "",
      runnerKind: "custom",
      category: "other",
      origin: "chat_agent",
      pid: null,
      status: "exited",
      exitCode: null,
      urls: [],
      ready: true,
      background: true,
      outputFile: ref.outputFile ?? null,
      startedAt: ref.startedAt,
      stoppedAt: ref.startedAt,
    };
    useBackgroundPanelStore.getState().focusProcess(tempProcess.id, {
      process: tempProcess,
      logs: archived?.logs,
      forSessionId,
    });
  },

  async clearExitedProcesses() {
    const t = get().transport;
    if (!t) return;
    await t.call("processes.clearExited", {});
    const processes = await t.call("processes.list", {});
    set({ processes });
  },

  registerPtyListener(ptyId, cb) {
    get().ptyListeners.set(ptyId, cb);
    return () => {
      get().ptyListeners.delete(ptyId);
    };
  },

  async activateTab(tabId) {
    const tab = get().openTabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (tab.kind === "chat") {
      set({ activeTabId: tabId, activeSessionId: tab.sessionId });
      await get().selectSession(tab.sessionId, { pin: tab.pinned });
    } else if (tab.kind === "file") {
      set({ activeTabId: tabId });
      const key = fileTabKey(tab.projectId, tab.relativePath);
      if (!get().fileContentsByKey[key]) {
        await get().openFileTab(tab.projectId, tab.relativePath, { pin: tab.pinned });
      }
    } else if (tab.kind === "project") {
      set({ activeTabId: tabId, activeProjectId: tab.projectId });
      if (!get().projectOverviewByProjectId[tab.projectId]) {
        await get().refreshProjectOverview(tab.projectId);
      }
    } else {
      set({ activeTabId: tabId });
    }
  },

  pinTab(tabId) {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.id === tabId ? { ...t, pinned: true } : t,
      ),
    }));
  },

  closeTab(tabId) {
    const state = get();
    const idx = state.openTabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return;
    const nextTabs = state.openTabs.filter((t) => t.id !== tabId);
    let nextActiveId = state.activeTabId;
    let nextSessionId = state.activeSessionId;

    let nextSplit = state.splitPane;
    if (nextSplit) {
      const remainingSplitIds = nextSplit.tabIds.filter((id) => id !== tabId);
      const remainingPrimary = nextTabs.filter(
        (t) => !remainingSplitIds.includes(t.id),
      );
      if (remainingSplitIds.length === 0 || remainingPrimary.length === 0) {
        nextSplit = null;
      } else {
        const nextSplitActive =
          nextSplit.activeTabId === tabId
            ? remainingSplitIds[remainingSplitIds.length - 1] ?? null
            : nextSplit.activeTabId;
        nextSplit = {
          ...nextSplit,
          tabIds: remainingSplitIds,
          activeTabId: nextSplitActive,
        };
      }
    }

    const primaryTabs = nextSplit
      ? nextTabs.filter((t) => !nextSplit!.tabIds.includes(t.id))
      : nextTabs;

    if (
      state.activeTabId === tabId ||
      (nextActiveId && !primaryTabs.some((t) => t.id === nextActiveId))
    ) {
      const replacement =
        primaryTabs[Math.min(idx, primaryTabs.length - 1)] ??
        primaryTabs[0] ??
        null;
      nextActiveId = replacement?.id ?? null;
      if (replacement?.kind === "chat") {
        nextSessionId = replacement.sessionId;
      } else if (!replacement) {
        nextSessionId = null;
      }
    }

    set({
      openTabs: nextTabs,
      activeTabId: nextActiveId,
      activeSessionId: nextSessionId,
      splitPane: nextSplit,
    });
  },

  setExplorerOpen(open) {
    set({ explorerOpen: open });
    const pid = get().activeProjectId;
    if (open && pid) {
      void get().loadDirectory(pid, "");
    }
  },

  async openProjectOverview(projectId, options) {
    const project = get().projects.find((p) => p.id === projectId);
    const tid = projectTabId(projectId);
    const name = project?.name ?? "Project Overview";

    set((state) => ({
      activeProjectId: projectId,
      openTabs: upsertWorkspaceTab(
        state.openTabs,
        {
          id: tid,
          kind: "project",
          projectId,
          name,
          pinned: Boolean(options?.pin),
        },
        Boolean(options?.pin),
      ),
      activeTabId: tid,
    }));

    const existing = get().projectOverviewByProjectId[projectId];
    if (!existing || options?.forceRefresh || Date.now() - existing.generatedAt > 30_000) {
      await get().refreshProjectOverview(projectId, Boolean(options?.forceRefresh));
    }
  },

  async refreshProjectOverview(projectId, forceRefresh = false) {
    const t = get().transport;
    if (!t) return;
    set((state) => ({
      projectOverviewLoadingById: {
        ...state.projectOverviewLoadingById,
        [projectId]: true,
      },
    }));
    try {
      const overview = await t.call("projects.getOverview", {
        projectId,
        forceRefresh,
      });
      set((state) => ({
        projectOverviewByProjectId: {
          ...state.projectOverviewByProjectId,
          [projectId]: overview,
        },
      }));
    } finally {
      set((state) => ({
        projectOverviewLoadingById: {
          ...state.projectOverviewLoadingById,
          [projectId]: false,
        },
      }));
    }
  },

  revealInExplorer(relativePath) {
    const projectId = get().activeProjectId;
    if (!projectId) return;
    set({
      explorerOpen: true,
      explorerReveal: { projectId, relativePath, nonce: Date.now() },
    });
    useDockLayoutStore.getState().openTool("explorer");
  },

  async openProjectExplorer(projectId) {
    if (get().activeProjectId !== projectId) {
      await get().selectProject(projectId);
    }
    set({ explorerOpen: true });
    useDockLayoutStore.getState().openTool("explorer");
    await get().loadDirectory(projectId, "");
  },

  async loadDirectory(projectId, relativePath = "") {
    const t = get().transport;
    if (!t) return [];
    const key = fileTabKey(projectId, relativePath);
    const existingPromise = inFlightDirLoads.get(key);
    if (existingPromise) return existingPromise;

    const hasCached = Boolean(get().fsEntriesByKey[key]);
    if (!hasCached) {
      set((state) => ({
        fsLoadingByKey: { ...state.fsLoadingByKey, [key]: true },
      }));
    }
    const promise = (async () => {
      try {
        const res = await t.call("fs.listDir", { projectId, relativePath });
        set((state) => ({
          fsEntriesByKey: { ...state.fsEntriesByKey, [key]: res.entries },
        }));
        return res.entries;
      } finally {
        inFlightDirLoads.delete(key);
        if (!hasCached) {
          set((state) => ({
            fsLoadingByKey: { ...state.fsLoadingByKey, [key]: false },
          }));
        }
      }
    })();
    inFlightDirLoads.set(key, promise);
    return promise;
  },

  async openFileTab(projectId, relativePath, options) {
    const t = get().transport;
    if (!t) return;
    const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
    const name = normalized.split("/").pop() || normalized;
    const tid = fileTabId(projectId, normalized);
    const key = fileTabKey(projectId, normalized);
    const cachedFile = get().fileContentsByKey[key];

    set((state) => ({
      openTabs: upsertWorkspaceTab(
        state.openTabs,
        {
          id: tid,
          kind: "file",
          projectId,
          relativePath: normalized,
          name,
          pinned: Boolean(options?.pin),
        },
        Boolean(options?.pin),
      ),
      activeTabId: tid,
      // Stale-while-revalidate: show cached file immediately with zero spinner
      ...(cachedFile
        ? {}
        : { fileLoadingByKey: { ...state.fileLoadingByKey, [key]: true } }),
    }));

    // Fire-and-forget user open stat tracking (never blocks file load)
    void t
      .call("projects.recordFileActivity", {
        projectId,
        relativePath: normalized,
        action: "user_open",
      })
      .catch(() => {});

    // Skip redundant RPCs when double-clicking or switching back to a freshly loaded file
    const lastLoaded = fileLoadedAtByKey.get(key) ?? 0;
    if (
      cachedFile &&
      !options?.forceReload &&
      Date.now() - lastLoaded < FILE_FRESH_TTL_MS
    ) {
      return;
    }

    const existingPromise = inFlightFileLoads.get(key);
    if (existingPromise && !options?.forceReload) {
      return existingPromise;
    }

    const promise = (async () => {
      try {
        const file = await t.call("fs.readFile", {
          projectId,
          relativePath: normalized,
        });
        fileLoadedAtByKey.set(key, Date.now());
        set((state) => {
          const prev = state.fileContentsByKey[key];
          if (
            prev &&
            prev.content === file.content &&
            prev.size === file.size &&
            prev.isBinary === file.isBinary
          ) {
            return state;
          }
          return {
            fileContentsByKey: { ...state.fileContentsByKey, [key]: file },
          };
        });
      } finally {
        inFlightFileLoads.delete(key);
        if (!cachedFile) {
          set((state) => ({
            fileLoadingByKey: { ...state.fileLoadingByKey, [key]: false },
          }));
        }
      }
    })();

    inFlightFileLoads.set(key, promise);
    return promise;
  },

  updateFileDraft(projectId, relativePath, content) {
    const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
    const key = fileTabKey(projectId, normalized);
    const tid = fileTabId(projectId, normalized);
    const saved = get().fileContentsByKey[key]?.content ?? "";
    const dirty = content !== saved;
    set((state) => ({
      fileDraftsByKey: { ...state.fileDraftsByKey, [key]: content },
      openTabs: state.openTabs.map((t) =>
        t.id === tid && t.kind === "file"
          ? { ...t, pinned: true, dirty }
          : t,
      ),
    }));
  },

  async saveFileTab(projectId, relativePath) {
    const t = get().transport;
    if (!t) return;
    const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
    const key = fileTabKey(projectId, normalized);
    const tid = fileTabId(projectId, normalized);
    const content =
      get().fileDraftsByKey[key] ?? get().fileContentsByKey[key]?.content ?? "";
    const res = await t.call("fs.writeFile", {
      projectId,
      relativePath: normalized,
      content,
    });
    void t
      .call("projects.recordFileActivity", {
        projectId,
        relativePath: normalized,
        action: "user_edit",
      })
      .catch(() => {});
    set((state) => {
      const existing = state.fileContentsByKey[key];
      const nextDrafts = { ...state.fileDraftsByKey };
      delete nextDrafts[key];
      return {
        fileDraftsByKey: nextDrafts,
        fileContentsByKey: existing
          ? {
              ...state.fileContentsByKey,
              [key]: { ...existing, content, size: res.size },
            }
          : state.fileContentsByKey,
        openTabs: state.openTabs.map((tab) =>
          tab.id === tid && tab.kind === "file"
            ? { ...tab, pinned: true, dirty: false }
            : tab,
        ),
      };
    });
    void get().refreshChanges();
    window.dispatchEvent(new CustomEvent("smp:nav-save", { detail: { tabId: tid } }));
  },

  openScratchTab() {
    const nextNum = get().scratchCounter + 1;
    const id = `scratch:${nextNum}:${Date.now()}`;
    const title = `Untitled-${nextNum}`;
    set((state) => ({
      scratchCounter: nextNum,
      openTabs: [...state.openTabs, { id, kind: "scratch", title, pinned: true }],
      activeTabId: id,
      scratchContentById: { ...state.scratchContentById, [id]: "" },
    }));
  },

  updateScratchContent(tabId, content) {
    set((state) => ({
      scratchContentById: { ...state.scratchContentById, [tabId]: content },
      openTabs: state.openTabs.map((t) =>
        t.id === tabId ? { ...t, pinned: true } : t,
      ),
    }));
  },

  renameScratchTab(tabId, title) {
    const trimmed = title.trim();
    if (!trimmed) return;
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.id === tabId && t.kind === "scratch" ? { ...t, title: trimmed } : t,
      ),
    }));
  },

  openWebTab(url, title) {
    const trimmed = url.trim();
    if (!trimmed) return;
    const existing = get().openTabs.find(
      (t) => t.kind === "web" && t.url === trimmed,
    );
    if (existing) {
      set((state) => {
        if (state.splitPane?.tabIds.includes(existing.id)) {
          return {
            splitPane: { ...state.splitPane, activeTabId: existing.id },
          };
        }
        return { activeTabId: existing.id };
      });
      return;
    }
    let fallbackTitle = trimmed;
    try {
      const u = new URL(trimmed);
      fallbackTitle = u.hostname.replace(/^www\./, "") || trimmed;
    } catch {
      // keep raw
    }
    const id = `web:${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const tab: WorkspaceTab = {
      id,
      kind: "web",
      url: trimmed,
      title: title?.trim() || fallbackTitle,
      pinned: true,
    };
    set((state) => ({
      openTabs: [...state.openTabs, tab],
      activeTabId: id,
    }));
  },

  updateWebTab(tabId, patch) {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.id === tabId && t.kind === "web"
          ? {
              ...t,
              ...(patch.url !== undefined ? { url: patch.url } : {}),
              ...(patch.title !== undefined ? { title: patch.title } : {}),
            }
          : t,
      ),
    }));
  },

  reorderTabs(draggedId, targetId, position) {
    if (draggedId === targetId) return;
    set((state) => {
      const fromIdx = state.openTabs.findIndex((t) => t.id === draggedId);
      const toIdx = state.openTabs.findIndex((t) => t.id === targetId);
      if (fromIdx < 0 || toIdx < 0) return state;

      const nextTabs = state.openTabs.slice();
      const [moved] = nextTabs.splice(fromIdx, 1);
      if (!moved) return state;
      const newTargetIdx = nextTabs.findIndex((t) => t.id === targetId);
      const insertAt = position === "after" ? newTargetIdx + 1 : newTargetIdx;
      nextTabs.splice(insertAt, 0, moved);

      // Keep splitPane membership aligned with targetId's pane
      let nextSplit = state.splitPane;
      if (nextSplit) {
        const targetInSplit = nextSplit.tabIds.includes(targetId);
        const draggedInSplit = nextSplit.tabIds.includes(draggedId);
        let splitIds = nextSplit.tabIds.filter((id) => id !== draggedId);
        if (targetInSplit) {
          const tIdx = splitIds.indexOf(targetId);
          const pos = position === "after" ? tIdx + 1 : tIdx;
          splitIds.splice(pos, 0, draggedId);
        }
        const primaryLeft = nextTabs.filter((t) => !splitIds.includes(t.id));
        if (splitIds.length === 0 || primaryLeft.length === 0) {
          nextSplit = null;
        } else {
          nextSplit = {
            ...nextSplit,
            tabIds: splitIds,
            activeTabId:
              targetInSplit
                ? draggedId
                : draggedInSplit && nextSplit.activeTabId === draggedId
                  ? splitIds[0] ?? null
                  : nextSplit.activeTabId,
          };
        }
      }

      return {
        openTabs: nextTabs,
        splitPane: nextSplit,
        activeTabId:
          nextSplit && nextSplit.tabIds.includes(state.activeTabId ?? "")
            ? nextTabs.find((t) => !nextSplit!.tabIds.includes(t.id))?.id ??
              state.activeTabId
            : state.activeTabId,
      };
    });
  },

  splitTabToEdge(tabId, edge) {
    set((state) => {
      if (!state.openTabs.some((t) => t.id === tabId)) return state;
      const direction =
        edge === "left" || edge === "right" ? "horizontal" : "vertical";
      const placement =
        edge === "left" || edge === "top" ? "first" : "second";
      const otherTabs = state.openTabs.filter((t) => t.id !== tabId);
      if (otherTabs.length === 0) return state;

      const existingSplitIds =
        state.splitPane && state.splitPane.direction === direction
          ? state.splitPane.tabIds.filter((id) => id !== tabId)
          : [];
      const nextSplitIds = [...existingSplitIds, tabId];
      const primaryRemaining = state.openTabs.filter(
        (t) => !nextSplitIds.includes(t.id),
      );
      if (primaryRemaining.length === 0) return state;

      const nextActivePrimary =
        state.activeTabId && primaryRemaining.some((t) => t.id === state.activeTabId)
          ? state.activeTabId
          : primaryRemaining[0]!.id;

      return {
        activeTabId: nextActivePrimary,
        splitPane: {
          direction,
          placement,
          tabIds: nextSplitIds,
          activeTabId: tabId,
          ratio: state.splitPane?.ratio ?? 0.5,
        },
      };
    });
  },

  moveTabToPane(tabId, pane) {
    set((state) => {
      if (!state.splitPane) return state;
      if (!state.openTabs.some((t) => t.id === tabId)) return state;
      if (pane === "split") {
        const nextSplitIds = state.splitPane.tabIds.includes(tabId)
          ? state.splitPane.tabIds
          : [...state.splitPane.tabIds, tabId];
        const primaryLeft = state.openTabs.filter(
          (t) => !nextSplitIds.includes(t.id),
        );
        if (primaryLeft.length === 0) {
          return { splitPane: null, activeTabId: tabId };
        }
        return {
          activeTabId:
            state.activeTabId === tabId
              ? primaryLeft[0]!.id
              : state.activeTabId,
          splitPane: {
            ...state.splitPane,
            tabIds: nextSplitIds,
            activeTabId: tabId,
          },
        };
      } else {
        const nextSplitIds = state.splitPane.tabIds.filter((id) => id !== tabId);
        if (nextSplitIds.length === 0) {
          return { splitPane: null, activeTabId: tabId };
        }
        return {
          activeTabId: tabId,
          splitPane: {
            ...state.splitPane,
            tabIds: nextSplitIds,
            activeTabId:
              state.splitPane.activeTabId === tabId
                ? nextSplitIds[0] ?? null
                : state.splitPane.activeTabId,
          },
        };
      }
    });
  },

  activateSplitTab(tabId) {
    set((state) => {
      if (!state.splitPane) return state;
      const tab = state.openTabs.find((t) => t.id === tabId);
      return {
        splitPane: { ...state.splitPane, activeTabId: tabId },
        ...(tab?.kind === "chat"
          ? { activeSessionId: tab.sessionId }
          : {}),
      };
    });
  },

  setSplitRatio(ratio) {
    const clamped = Math.max(0.2, Math.min(0.8, ratio));
    set((state) =>
      state.splitPane
        ? { splitPane: { ...state.splitPane, ratio: clamped } }
        : state,
    );
  },

  closeSplitPane() {
    set((state) => ({
      splitPane: null,
      activeTabId: state.activeTabId ?? state.splitPane?.activeTabId ?? null,
    }));
  },
}), Boolean(import.meta.hot));

// ── Batched journal event appends ──────────────────────────────────────────
const pendingAppendedEvents = new Map<string, JournalEvent[]>();
let appendFlushScheduled = false;

function applyAppendedEvents(
  list: JournalEvent[],
  incoming: JournalEvent[],
): JournalEvent[] {
  let work: JournalEvent[] | null = null;
  const ensure = () => (work ??= list.slice());

  // Newest real (non-optimistic) seq: anything above it can't be a duplicate.
  let lastRealSeq = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (!list[i]!.payload?._optimistic) {
      lastRealSeq = list[i]!.seq;
      break;
    }
  }
  let realSeqs: Set<number> | null = null;

  for (const ev of incoming) {
    const current = work ?? list;
    if (ev.seq <= lastRealSeq) {
      // Rare path (overlap with a history load): do the exact duplicate check
      if (!realSeqs) {
        realSeqs = new Set<number>();
        for (const e of current) {
          if (!e.payload?._optimistic) realSeqs.add(e.seq);
        }
      }
      if (realSeqs.has(ev.seq)) continue;
    }
    if (ev.type === "user_message") {
      const incomingResp =
        typeof ev.payload?.inResponseTo === "string" ? ev.payload.inResponseTo : null;
      const optIdx = current.findIndex((e) => {
        if (e.type !== "user_message" || e.payload?._optimistic !== true) return false;
        if (incomingResp) return e.payload.inResponseTo === incomingResp;
        return String(e.payload.text ?? "") === String(ev.payload?.text ?? "");
      });
      if (optIdx >= 0) {
        ensure()[optIdx] = ev;
        realSeqs?.add(ev.seq);
        lastRealSeq = Math.max(lastRealSeq, ev.seq);
        continue;
      }
    }
    ensure().push(ev);
    realSeqs?.add(ev.seq);
    lastRealSeq = Math.max(lastRealSeq, ev.seq);
  }
  return work ?? list;
}

function flushAppendedEvents(): void {
  appendFlushScheduled = false;
  if (pendingAppendedEvents.size === 0) return;
  const batch = new Map(pendingAppendedEvents);
  pendingAppendedEvents.clear();
  usePumpStore.setState((state) => {
    let changed = false;
    const nextEvents = { ...state.eventsBySession };
    for (const [sessionId, incoming] of batch) {
      const list = state.eventsBySession[sessionId] ?? [];
      const merged = applyAppendedEvents(list, incoming);
      if (merged !== list) {
        nextEvents[sessionId] = merged;
        changed = true;
      }
    }
    return changed ? { eventsBySession: nextEvents } : state;
  });
}

function queueAppendedEvent(ev: JournalEvent): void {
  const list = pendingAppendedEvents.get(ev.sessionId);
  if (list) list.push(ev);
  else pendingAppendedEvents.set(ev.sessionId, [ev]);
  if (appendFlushScheduled) return;
  appendFlushScheduled = true;
  // rAF gives one update per frame; the timeout is a fallback for hidden or
  // minimized windows where rAF is paused. Whichever fires first flushes.
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(flushAppendedEvents);
  }
  setTimeout(flushAppendedEvents, 100);
}

// Stale-while-revalidate UI persistence: automatically cache projects, folders,
// sessions, accounts, providers, open tabs, and explorer directory trees (debounced).
const unsubscribeUiCache = usePumpStore.subscribe((state, prev) => {
  if (
    state.projects !== prev.projects ||
    state.folders !== prev.folders ||
    state.sessions !== prev.sessions ||
    state.accounts !== prev.accounts ||
    state.providers !== prev.providers ||
    state.activeProjectId !== prev.activeProjectId ||
    state.activeSessionId !== prev.activeSessionId ||
    state.sidebarHistoryLimit !== prev.sidebarHistoryLimit ||
    state.openTabs !== prev.openTabs ||
    state.activeTabId !== prev.activeTabId ||
    state.fsEntriesByKey !== prev.fsEntriesByKey ||
    state.fileContentsByKey !== prev.fileContentsByKey ||
    state.projectOverviewByProjectId !== prev.projectOverviewByProjectId ||
    (state.activeSessionId &&
      state.eventsBySession[state.activeSessionId] !==
        prev.eventsBySession[state.activeSessionId])
  ) {
    const onlyEventsChanged =
      state.projects === prev.projects &&
      state.folders === prev.folders &&
      state.sessions === prev.sessions &&
      state.accounts === prev.accounts &&
      state.providers === prev.providers &&
      state.activeProjectId === prev.activeProjectId &&
      state.activeSessionId === prev.activeSessionId &&
      state.openTabs === prev.openTabs &&
      state.activeTabId === prev.activeTabId &&
      state.fsEntriesByKey === prev.fsEntriesByKey &&
      state.fileContentsByKey === prev.fileContentsByKey;
    scheduleUiCacheSave(() => {
      const s = usePumpStore.getState();
      return {
        projects: s.projects,
        folders: s.folders,
        sessions: s.sessions,
        accounts: s.accounts,
        providers: s.providers,
        activeProjectId: s.activeProjectId,
        activeSessionId: s.activeSessionId,
        sidebarHistoryLimit: s.sidebarHistoryLimit,
        openTabs: s.openTabs,
        activeTabId: s.activeTabId,
        fsEntriesByKey: s.fsEntriesByKey,
        fileContentsByKey: s.fileContentsByKey,
        projectOverviewByProjectId: s.projectOverviewByProjectId,
        eventsBySession: s.eventsBySession,
      };
    }, onlyEventsChanged ? 3000 : 250);
  }
});

// Publish how much background work is running (AI turns + agent-started processes) on
// `window` so the standalone dev build-error dialog (apps/desktop/src/devErrorToast.ts),
// which can't import app code, can say "Working on a fix" instead of only the error.
let unsubscribeBgWork: (() => void) | null = null;
if (typeof window !== "undefined") {
  const w = window as unknown as { __smpBackgroundWork?: number };
  const publishBackgroundWork = (state: PumpState) => {
    let count = 0;
    for (const s of state.sessions) if (s.status === "running") count++;
    for (const p of state.processes) {
      if (p.status === "running" && p.origin === "chat_agent") count++;
    }
    if (w.__smpBackgroundWork === count) return;
    w.__smpBackgroundWork = count;
    window.dispatchEvent(new CustomEvent("smp:background-work", { detail: count }));
  };
  publishBackgroundWork(usePumpStore.getState());
  unsubscribeBgWork = usePumpStore.subscribe(publishBackgroundWork);
}

// A temporary (unpinned, preview) chat tab closes on its own once the user moves to
// another tab. Tabs in the split pane are left alone since they stay visible there.
const unsubscribeTempChatClose = usePumpStore.subscribe((state, prev) => {
  const left = prev.activeTabId;
  if (!left || !state.activeTabId || left === state.activeTabId) return;
  const tab = state.openTabs.find((t) => t.id === left);
  if (!tab || tab.kind !== "chat" || tab.pinned) return;
  if (state.splitPane?.tabIds.includes(left)) return;
  // Defer so the close runs after the current state update has finished.
  queueMicrotask(() => {
    const now = usePumpStore.getState();
    const still = now.openTabs.find((t) => t.id === left);
    if (!still || still.pinned || now.activeTabId === left) return;
    now.closeTab(left);
  });
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    unsubscribeUiCache();
    unsubscribeBgWork?.();
    unsubscribeTempChatClose();
  });
}
