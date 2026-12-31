import type {
  GitHubIssueItem,
  IssueCategoryId,
  IssueHighlight,
} from "./version.js";
import type {
  ImageGenSettings,
  ImageToolId,
  AccountProfile,
  AiNotesChangeProposal,
  AudioTranscriptionResult,
  DictationSettings,
  DictationStatus,
  ChatImageAttachment,
  CostEstimateSummary,
  DaemonStatus,
  DiscoveredExternalProject,
  EffectiveToolPolicy,
  FsDirEntry,
  FsFileContent,
  GitBranchDetail,
  GitDiffDetail,
  GitPublishMode,
  GitPublishResult,
  GitWorkflowSnapshot,
  InstalledToolPlan,
  JournalEvent,
  ManagedProcess,
  ExternalServer,
  ModelCatalogEntry,
  ProcessCategory,
  Project,
  ProjectAiNotesState,
  ProjectChangesSnapshot,
  ProjectFolder,
  ProjectOverviewStats,
  GitHubAccount,
  ImportSettingsSnapshot,
  ImportToolId,
  ProjectMediaResult,
  ProjectFileActivityStat,
  ModelFallbackGroup,
  ModelRoutingInfo,
  ProjectRunnersSnapshot,
  ProviderCliStatus,
  ProviderId,
  ReviewChecklistResult,
  RunnerKind,
  Session,
  TaskModelRule,
  ToolDefinition,
} from "./types.js";

export type DaemonMethodMap = {
  "daemon.status": {
    params: Record<string, never>;
    result: DaemonStatus;
  };
  "daemon.setAutoResume": {
    params: { enabled: boolean };
    result: DaemonStatus;
  };
  "daemon.gracefulDrain": {
    params: { timeoutMs?: number; restartAfter?: boolean };
    result: { pausedSessionIds: string[]; status: DaemonStatus };
  };
  "daemon.resumePaused": {
    params: { sessionIds?: string[] };
    result: { resumedSessionIds: string[] };
  };
  "daemon.checkProviders": {
    params: Record<string, never>;
    result: ProviderCliStatus[];
  };
  "projects.list": {
    params: Record<string, never>;
    result: Project[];
  };
  "projects.add": {
    params: { rootPath: string; name?: string };
    result: Project;
  };
  "projects.remove": {
    params: { projectId: string };
    result: { ok: true };
  };
  "projects.getOverview": {
    params: { projectId: string; forceRefresh?: boolean };
    result: ProjectOverviewStats;
  };
  "github.listAccounts": {
    params: Record<string, never>;
    result: GitHubAccount[];
  };
  "github.switchAccount": {
    params: { host: string; login: string };
    result: GitHubAccount[];
  };
  "projects.getMedia": {
    params: { projectId: string };
    result: ProjectMediaResult;
  };
  "projects.listFileActivity": {
    params: { projectId: string };
    result: ProjectFileActivityStat[];
  };
  "projects.recordFileActivity": {
    params: {
      projectId: string;
      relativePath: string;
      action: "user_open" | "user_edit" | "ai_edit";
    };
    result: { ok: true };
  };
  "accounts.list": {
    params: { provider?: ProviderId };
    result: AccountProfile[];
  };
  "accounts.create": {
    params: { provider: ProviderId; label: string; isDefault?: boolean };
    result: AccountProfile;
  };
  "accounts.setDefault": {
    params: { accountId: string };
    result: AccountProfile;
  };
  "accounts.delete": {
    params: { accountId: string };
    result: { ok: true };
  };
  "sessions.list": {
    params: { projectId?: string };
    result: Session[];
  };
  /**
   * Which other chats are still working, for a chat that was told to wait for them
   * (the `smp_wait_for_chats` tool / `smp wait-chats`). `markWaiting` registers the
   * caller as waiting for ~45s, so chats waiting on each other don't block forever.
   */
  "sessions.otherChatsStatus": {
    params: {
      sessionId: string;
      scope?: "project" | "all";
      markWaiting?: boolean;
    };
    result: {
      busy: Array<{ id: string; title: string; status: string; projectName: string }>;
      /** Other chats that are themselves waiting (not counted as busy). */
      waiting: Array<{ id: string; title: string; projectName: string }>;
    };
  };
  "sessions.create": {
    params: {
      projectId: string;
      provider: ProviderId;
      accountId?: string | null;
      folderId?: string | null;
      title?: string;
    };
    result: Session;
  };
  "sessions.createSideChat": {
    params: {
      parentSessionId: string;
      branchedFromSeq?: number | null;
      seedRole: "user" | "assistant";
      seedText: string;
      title?: string;
    };
    result: Session;
  };
  "sessions.star": {
    params: { sessionId: string; starred: boolean };
    result: Session;
  };
  "sessions.rename": {
    params: { sessionId: string; title: string };
    result: Session;
  };
  "sessions.resetTitle": {
    params: { sessionId: string };
    result: Session;
  };
  "settings.getChatNaming": {
    params: Record<string, never>;
    result: { autoRenameImported: boolean; morphingNames: boolean };
  };
  "settings.setChatNaming": {
    params: { autoRenameImported?: boolean; morphingNames?: boolean };
    result: { autoRenameImported: boolean; morphingNames: boolean };
  };
  "sessions.delete": {
    params: { sessionId: string };
    result: { ok: true };
  };
  "sessions.move": {
    params: {
      sessionId: string;
      folderId: string | null;
      orderedSessionIds: string[];
    };
    result: Session[];
  };
  "sessions.openInOrigin": {
    params: { sessionId: string };
    result: { ok: boolean; launched: string; message?: string };
  };
  "folders.list": {
    params: { projectId?: string };
    result: ProjectFolder[];
  };
  "folders.create": {
    params: { projectId: string; name: string; parentFolderId?: string | null };
    result: ProjectFolder;
  };
  "folders.rename": {
    params: { folderId: string; name: string };
    result: ProjectFolder;
  };
  "folders.delete": {
    params: { folderId: string };
    result: { ok: true };
  };
  "import.getSettings": {
    params: Record<string, never>;
    result: ImportSettingsSnapshot;
  };
  "import.setSettings": {
    params: { tools?: Partial<Record<ImportToolId, boolean>>; autoImportNew?: boolean };
    result: ImportSettingsSnapshot;
  };
  "import.chatgptExport": {
    params: { filePath: string };
    result: { importedCount: number; updatedCount: number; skippedCount: number; totalParsed: number };
  };
  "collector.scanAll": {
    params: Record<string, never>;
    result: { importedCount: number; updatedCount: number };
  };
  "collector.scanProject": {
    params: { projectId: string };
    result: { importedCount: number; updatedCount: number };
  };
  "collector.discoverProjects": {
    params: Record<string, never>;
    result: DiscoveredExternalProject[];
  };
  "settings.getSidebarLimit": {
    params: Record<string, never>;
    result: { limit: number };
  };
  "settings.setSidebarLimit": {
    params: { limit: number };
    result: { limit: number };
  };
  "sessions.getEvents": {
    params: {
      sessionId: string;
      afterSeq?: number;
      beforeSeq?: number;
      limit?: number;
    };
    result: {
      session: Session;
      events: JournalEvent[];
      hasMoreBefore?: boolean;
    };
  };
  "sessions.sendPrompt": {
    params: {
      sessionId: string;
      prompt: string;
      permissionMode?: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions";
      modelId?: string;
      images?: ChatImageAttachment[];
    };
    result: Session;
  };
  "sessions.updateQueue": {
    params: {
      sessionId: string;
      action: "edit" | "remove" | "send_now" | "merge_all" | "merge_and_send";
      itemId: string;
      text?: string;
      images?: ChatImageAttachment[];
    };
    result: Session;
  };
  "sessions.setPermissionMode": {
    params: {
      sessionId: string;
      permissionMode:
        | "acceptEdits"
        | "auto"
        | "manual"
        | "plan"
        | "bypassPermissions";
    };
    result: { ok: true };
  };
  "sessions.rewind": {
    params: {
      sessionId: string;
      toSeq: number;
      includeTarget?: boolean;
      revertFiles?: boolean;
      editedPrompt?: string;
    };
    result: {
      session: Session;
      revertedBranch: Session;
      events: JournalEvent[];
      revertedFileCount: number;
    };
  };
  "sessions.respondInput": {
    params: {
      sessionId: string;
      promptId: string;
      response: string;
      approved?: boolean;
    };
    result: { ok: true };
  };
  "sessions.pause": {
    params: { sessionId: string };
    result: Session;
  };
  "sessions.resume": {
    params: { sessionId: string; prompt?: string };
    result: Session;
  };
  "sessions.abort": {
    params: { sessionId: string };
    result: Session;
  };
  /** Chat history lookup for agents (smp_search_chats MCP tool / `smp chats search`). */
  "chats.search": {
    params: { callerSessionId?: string; query: string; scope?: "project" | "all"; limit?: number };
    result: Array<{
      sessionId: string;
      title: string;
      projectId: string;
      projectName: string;
      snippet: string;
      updatedAt: number;
    }>;
  };
  /**
   * Reads another chat's messages for an agent. When `callerSessionId` is given, a
   * `chat_reference` event is added to the caller's timeline so the user sees which
   * chat was used as context, with a link to it.
   */
  "chats.read": {
    params: { callerSessionId?: string; sessionId: string; maxMessages?: number };
    result: {
      sessionId: string;
      title: string;
      projectId: string;
      projectName: string;
      updatedAt: number;
      externalUrl?: string;
      totalMessages: number;
      messages: Array<{ role: "user" | "assistant"; text: string; at: number }>;
    };
  };
  "sessions.search": {
    params: { query: string; projectId?: string };
    result: Array<{
      sessionId: string;
      projectId: string;
      title: string;
      snippet: string;
      updatedAt: number;
    }>;
  };
  "git.changes": {
    params: { projectId: string; sessionId?: string };
    result: ProjectChangesSnapshot;
  };
  "git.diff": {
    params: { projectId: string; filePath: string; staged?: boolean };
    result: GitDiffDetail;
  };
  "git.stage": {
    params: { projectId: string; paths: string[] };
    result: ProjectChangesSnapshot;
  };
  "git.unstage": {
    params: { projectId: string; paths: string[] };
    result: ProjectChangesSnapshot;
  };
  "git.quickReview": {
    params: { projectId: string; verifyCommand?: string };
    result: ReviewChecklistResult;
  };
  "git.createPr": {
    params: { projectId: string; title: string; body: string; draft?: boolean };
    result: { url: string; output: string };
  };
  "git.workflow": {
    params: { projectId: string };
    result: GitWorkflowSnapshot;
  };
  "git.publish": {
    params: {
      projectId: string;
      mode: GitPublishMode;
      message: string;
      /** Optional branch name to use when mode is "pr" and HEAD is the default branch. */
      branchName?: string;
    };
    result: GitPublishResult;
  };
  "git.branchDetail": {
    params: { projectId: string; branch: string };
    result: GitBranchDetail;
  };
  "git.createBranchPr": {
    params: { projectId: string; branch: string; title?: string; body?: string };
    result: { url: string; output: string };
  };
  "git.mergePr": {
    params: {
      projectId: string;
      number: number;
      method?: "merge" | "squash" | "rebase";
    };
    result: { output: string };
  };
  "pty.create": {
    params: { cwd: string; cols?: number; rows?: number; accountId?: string | null; command?: string[] };
    result: { ptyId: string };
  };
  "pty.write": {
    params: { ptyId: string; data: string };
    result: { ok: true };
  };
  "pty.resize": {
    params: { ptyId: string; cols: number; rows: number };
    result: { ok: true };
  };
  "pty.kill": {
    params: { ptyId: string };
    result: { ok: true };
  };
  "tools.catalog": {
    params: { refresh?: boolean };
    result: ToolDefinition[];
  };
  "tools.getPolicy": {
    params: { sessionId?: string; projectId?: string; rescan?: boolean };
    result: EffectiveToolPolicy;
  };
  "tools.setGlobal": {
    params: { toolId: string; enabled: boolean };
    result: EffectiveToolPolicy;
  };
  "tools.setSessionOverride": {
    params: { sessionId: string; toolId: string; enabled: boolean | null };
    result: EffectiveToolPolicy;
  };
  "tools.resetSession": {
    params: { sessionId: string };
    result: EffectiveToolPolicy;
  };
  "tools.addCustomCli": {
    params: { name: string; command: string; description?: string };
    result: ToolDefinition[];
  };
  "tools.removeCustomCli": {
    params: { toolId: string };
    result: ToolDefinition[];
  };
  "tools.addMcpServer": {
    params: {
      name: string;
      command: string;
      args?: string[];
      env?: Record<string, string>;
    };
    result: ToolDefinition[];
  };
  "tools.removeMcpServer": {
    params: { toolId: string };
    result: ToolDefinition[];
  };
  "processes.shortcuts": {
    params: { projectId: string };
    result: ProjectRunnersSnapshot;
  };
  "processes.list": {
    params: { projectId?: string };
    result: ManagedProcess[];
  };
  "processes.logs": {
    params: { processId: string };
    result: { process: ManagedProcess; logs: string };
  };
  "processes.start": {
    params: {
      projectId: string;
      command: string;
      args?: string[];
      label?: string;
      runnerKind?: RunnerKind;
      category?: ProcessCategory;
      sessionId?: string | null;
    };
    result: ManagedProcess;
  };
  "processes.stop": {
    params: { processId: string };
    result: ManagedProcess;
  };
  "processes.restart": {
    params: { processId: string };
    result: ManagedProcess;
  };
  "processes.dismissNotice": {
    params: { processId: string };
    result: ManagedProcess | null;
  };
  "processes.setContinuedSession": {
    params: { processId: string; sessionId: string; sessionTitle?: string | null };
    result: ManagedProcess | null;
  };
  "processes.remove": {
    params: { processIds: string[] };
    result: { removed: string[] };
  };
  "processes.clearExited": {
    params: { projectId?: string };
    result: { ok: true };
  };
  "processes.external": {
    params: { projectId: string };
    result: ExternalServer[];
  };
  "processes.stopExternal": {
    params: { stopPid: number };
    result: { ok: boolean };
  };
  "models.catalog": {
    params: Record<string, never>;
    result: ModelCatalogEntry[];
  };
  "models.listTasks": {
    params: Record<string, never>;
    result: TaskModelRule[];
  };
  "models.updateTask": {
    params: {
      taskId: string;
      modelId?: string;
      label?: string;
      description?: string;
      presetType?: string;
      enabled?: boolean;
    };
    result: TaskModelRule[];
  };
  "models.addTask": {
    params: {
      label: string;
      modelId: string;
      description?: string;
      presetType?: string;
    };
    result: TaskModelRule[];
  };
  "models.removeTask": {
    params: { taskId: string };
    result: TaskModelRule[];
  };
  "models.listPlans": {
    params: Record<string, never>;
    result: InstalledToolPlan[];
  };
  "providers.installCli": {
    params: { provider: ProviderId };
    result: { ok: boolean; output: string; manualUrl?: string };
  };
  "models.refreshPlans": {
    params: Record<string, never>;
    result: InstalledToolPlan[];
  };
  "models.updatePlan": {
    params: {
      provider: ProviderId;
      planName: string;
      monthlyCostUsd: number;
      utilizationPct?: number;
    };
    result: InstalledToolPlan[];
  };
  "imagegen.getSettings": {
    params: Record<string, never>;
    result: ImageGenSettings;
  };
  "imagegen.setSettings": {
    params: { tool?: ImageToolId };
    result: ImageGenSettings;
  };
  "models.listFallbackGroups": {
    params: Record<string, never>;
    result: ModelFallbackGroup[];
  };
  "models.saveFallbackGroups": {
    params: { groups: ModelFallbackGroup[] | null };
    result: ModelFallbackGroup[];
  };
  "models.estimateCost": {
    params: { draftAssignments?: Record<string, string> };
    result: CostEstimateSummary;
  };
  "notes.getProject": {
    params: { projectId: string; rescan?: boolean };
    result: ProjectAiNotesState;
  };
  "notes.regenerate": {
    params: { projectId: string };
    result: ProjectAiNotesState;
  };
  "notes.proposeChange": {
    params: { projectId: string; requestText: string };
    result: AiNotesChangeProposal;
  };
  "notes.applyChange": {
    params: {
      projectId: string;
      requestText: string;
      removeRuleIds?: string[];
    };
    result: ProjectAiNotesState;
  };
  "notes.toggleRule": {
    params: { projectId: string; ruleId: string; active: boolean };
    result: ProjectAiNotesState;
  };
  "notes.removeRule": {
    params: { projectId: string; ruleId: string };
    result: ProjectAiNotesState;
  };
  "audio.transcribe": {
    params: {
      audioBase64: string;
      mimeType: string;
      /** Recent chat text; used only to bias spelling of project terms. */
      context?: string;
      /** Quick live preview while recording: fastest installed model, no cleanup. */
      interim?: boolean;
    };
    result: AudioTranscriptionResult;
  };
  "dictation.getStatus": {
    params: Record<string, never>;
    result: DictationStatus;
  };
  "dictation.setSettings": {
    params: Partial<DictationSettings>;
    result: DictationStatus;
  };
  "dictation.install": {
    params: { model?: string };
    result: DictationStatus;
  };
  "self.getRepoInfo": {
    params: Record<string, never>;
    result: { repoPath: string | null; project: Project | null };
  };
  "self.ensureProject": {
    params: { customPath?: string };
    result: Project;
  };
  "fs.listDir": {
    params: { projectId: string; relativePath?: string };
    result: { rootPath: string; relativePath: string; entries: FsDirEntry[] };
  };
  "fs.readFile": {
    params: { projectId: string; relativePath: string };
    result: FsFileContent;
  };
  "fs.writeFile": {
    params: { projectId: string; relativePath: string; content: string };
    result: { ok: true; size: number };
  };
  "issues.list": {
    params: { state?: "open" | "closed" | "all"; forceRefresh?: boolean };
    result: {
      issues: GitHubIssueItem[];
      repo: string;
      authenticated: boolean;
      error?: string;
    };
  };
  "issues.create": {
    params: {
      category: IssueCategoryId | null;
      component: string | null;
      note: string;
      highlights: IssueHighlight[];
      appVersion?: string;
      viewContext?: string;
      viewport?: { w: number; h: number };
    };
    result: { issue: GitHubIssueItem; aiSummarized: boolean };
  };
  "issues.updateState": {
    params: {
      issueNumber: number;
      state: "open" | "closed";
      resolutionComment?: string;
      fixedInVersion?: string;
    };
    result: { issue: GitHubIssueItem };
  };
  "logos.listAll": {
    params: Record<string, never>;
    result: Record<
      string,
      {
        selectedLogoDataUrl: string | null;
        selectedLogoId: string | null;
        candidates: Array<{
          id: string;
          label: string;
          sourcePath: string;
          dataUrl: string;
        }>;
      }
    >;
  };
  "logos.scan": {
    params: { projectId?: string };
    result: {
      scannedCount: number;
      logosByProject: Record<
        string,
        {
          selectedLogoDataUrl: string | null;
          selectedLogoId: string | null;
          candidates: Array<{
            id: string;
            label: string;
            sourcePath: string;
            dataUrl: string;
          }>;
        }
      >;
    };
  };
  "logos.listProjectImages": {
    params: { projectId: string; query?: string };
    result: {
      images: Array<{
        relativePath: string;
        name: string;
        size: number;
        dataUrl: string;
      }>;
    };
  };
  "logos.select": {
    params: {
      projectId: string;
      candidateId?: string;
      projectRelativePath?: string;
      customImage?: { name: string; mimeType: string; base64: string };
      clear?: boolean;
    };
    result: {
      projectId: string;
      selectedLogoDataUrl: string | null;
      selectedLogoId: string | null;
      candidates: Array<{
        id: string;
        label: string;
        sourcePath: string;
        dataUrl: string;
      }>;
    };
  };
};

export type DaemonMethod = keyof DaemonMethodMap;

export interface RpcRequestEnvelope<M extends DaemonMethod = DaemonMethod> {
  id: string;
  method: M;
  params: DaemonMethodMap[M]["params"];
}

export interface RpcResponseEnvelope<M extends DaemonMethod = DaemonMethod> {
  id: string;
  ok: true;
  result: DaemonMethodMap[M]["result"];
}

export interface RpcErrorEnvelope {
  id: string;
  ok: false;
  error: {
    code: string;
    message: string;
  };
}

export type DaemonBroadcast =
  | { event: "event.appended"; data: JournalEvent }
  | { event: "session.updated"; data: Session }
  | { event: "sessions.pruned"; data: { sessionIds: string[] } }
  | {
      event: "session.activity";
      data: {
        sessionId: string;
        label: string | null;
        model?: string | null;
        startedAt?: number;
        /** Providers SMP is choosing between (shown cycling while it decides). */
        candidates?: ProviderId[];
        /** Set once a model is picked. */
        routing?: ModelRoutingInfo;
      };
    }
  | { event: "daemon.status"; data: DaemonStatus }
  | { event: "pty.data"; data: { ptyId: string; chunk: string } }
  | { event: "pty.exit"; data: { ptyId: string; exitCode: number } }
  | { event: "process.updated"; data: ManagedProcess }
  | {
      event: "process.log";
      data: { processId: string; chunk: string; stream: "stdout" | "stderr" };
    }
  | { event: "notes.updated"; data: ProjectAiNotesState };

export interface PumpTransport {
  call<M extends DaemonMethod>(
    method: M,
    params: DaemonMethodMap[M]["params"],
  ): Promise<DaemonMethodMap[M]["result"]>;
  subscribe(listener: (msg: DaemonBroadcast) => void): () => void;
  selectDirectory?(): Promise<string | null>;
}
