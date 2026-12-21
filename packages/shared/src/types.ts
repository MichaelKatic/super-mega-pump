export type ProviderId = "claude" | "codex" | "agy" | "ollama";

export interface ProviderCapabilities {
  streaming: boolean;
  resume: boolean;
  structuredOutput: boolean;
  mcpConfig: boolean;
  authCheck: boolean;
}

export interface ProviderAuthStatus {
  signedIn: boolean;
  account?: string;
  plan?: string;
  byToken?: boolean;
  detail?: string;
}

export interface ProviderCliStatus {
  provider: ProviderId;
  displayName: string;
  installed: boolean;
  executablePath?: string;
  version?: string;
  supportedInMilestone1: boolean;
  supported?: boolean;
  capabilities?: ProviderCapabilities;
  auth?: ProviderAuthStatus;
}

export interface AccountProfile {
  id: string;
  provider: ProviderId;
  label: string;
  configDir: string;
  isDefault: boolean;
  createdAt: number;
}

export interface Project {
  id: string;
  name: string;
  rootPath: string;
  gitRemote: string | null;
  defaultBranch: string | null;
  isSelfRepo?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type SessionStatus =
  | "idle"
  | "running"
  | "waiting_input"
  | "paused_for_update"
  | "completed"
  | "error";

export type SessionSource = "pump" | "external_cli";

export type OriginTool =
  | "pump"
  | "claude_code"
  | "antigravity"
  | "codex"
  | "gemini_cli";

export interface ProjectFolder {
  id: string;
  projectId: string;
  parentFolderId: string | null;
  name: string;
  sortOrder: number;
  createdAt: number;
}

export interface DiscoveredExternalProject {
  rootPath: string;
  name: string;
  origins: OriginTool[];
  conversationCount: number;
  alreadyAdded: boolean;
}

export interface QueuedPromptImage {
  name: string;
  mimeType: string;
  dataUrl: string;
  savedPath?: string;
}

export interface QueuedPromptItem {
  id: string;
  text: string;
  images?: QueuedPromptImage[];
  createdAt: number;
}

/** Merge queued follow-ups into one item (texts joined by a blank line). */
export function mergeQueuedItems(items: QueuedPromptItem[]): QueuedPromptItem[] {
  if (items.length <= 1) return items;
  const text = items
    .map((i) => i.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const images = items.flatMap((i) => i.images ?? []);
  return [
    {
      id: items[0]!.id,
      createdAt: items[0]!.createdAt,
      text,
      ...(images.length > 0 ? { images } : {}),
    },
  ];
}

export interface Session {
  id: string;
  projectId: string;
  folderId: string | null;
  provider: ProviderId;
  accountId: string | null;
  title: string;
  titleCustom?: boolean;
  cwd: string;
  externalSessionId: string | null;
  source: SessionSource;
  originTool: OriginTool;
  originMetadataPath: string | null;
  starred: boolean;
  sortOrder: number;
  parentSessionId?: string | null;
  branchedFromSeq?: number | null;
  isRevertedBranch?: boolean;
  status: SessionStatus;
  lastEventSeq: number;
  queuedPrompt: string | null;
  queuedPrompts?: QueuedPromptItem[];
  touchedFiles: string[];
  createdAt: number;
  updatedAt: number;
}

export type NormalizedEventType =
  | "user_message"
  | "text_delta"
  | "assistant_message"
  | "thinking_delta"
  | "tool_call"
  | "tool_result"
  | "question_prompt"
  | "approval_request"
  | "files_touched"
  | "session_started"
  | "session_completed"
  | "usage"
  | "answer"
  | "status_changed"
  | "error";

export interface QuestionOption {
  label: string;
  description?: string;
}

export interface QuestionPromptPayload {
  promptId: string;
  question: string;
  options?: QuestionOption[];
  multiSelect?: boolean;
  answered?: boolean;
  answer?: string;
}

export interface ApprovalRequestPayload {
  requestId: string;
  toolName: string;
  description: string;
  input: Record<string, unknown>;
  resolved?: boolean;
  approved?: boolean;
}

export interface JournalEvent {
  id: number;
  sessionId: string;
  seq: number;
  type: NormalizedEventType;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface GitFileChange {
  path: string;
  status: "M" | "A" | "D" | "R" | "??";
  staged: boolean;
  additions: number;
  deletions: number;
  touchedInSession?: boolean;
}

export interface GitDiffDetail {
  path: string;
  oldContent: string;
  newContent: string;
  unifiedDiff: string;
}

export interface ProjectChangesSnapshot {
  projectId: string;
  isGitRepo: boolean;
  branch: string;
  ahead: number;
  behind: number;
  files: GitFileChange[];
}

export interface ReviewChecklistResult {
  branch: string;
  filesCount: number;
  totalAdditions: number;
  totalDeletions: number;
  warnings: string[];
  prTitleDraft: string;
  summaryDraft: string;
  verifyCommandOutput?: {
    command: string;
    exitCode: number;
    output: string;
  };
}

export interface DaemonStatus {
  pid: number;
  port: number;
  startedAt: number;
  version: string;
  draining: boolean;
  activeSessions: number;
  pausedSessions: number;
  autoResumeOnBoot: boolean;
}

export type ToolCategory = "native" | "cli" | "mcp";

export interface ToolDefinition {
  id: string;
  kind: ToolCategory;
  name: string;
  description: string;
  command?: string;
  installed: boolean;
  executablePath?: string;
  version?: string;
  categoryLabel: string;
  sourceLabel: string;
  isCustom?: boolean;
  defaultEnabled: boolean;
  mcpConfig?: Record<string, unknown>;
}

export interface EffectiveToolItem extends ToolDefinition {
  globalEnabled: boolean;
  enabled: boolean;
  overridden: boolean;
  usedInProject?: boolean;
  projectUsageCount?: number;
  lastUsedAt?: number | null;
  detectedInProject?: boolean;
  detectedReason?: string | null;
}

export interface EffectiveToolPolicy {
  scope: "global" | "session";
  sessionId?: string;
  projectId?: string;
  tools: EffectiveToolItem[];
}

export type RunnerKind =
  | "npm"
  | "pnpm"
  | "yarn"
  | "bun"
  | "python"
  | "uv"
  | "cargo"
  | "go"
  | "dotnet"
  | "docker"
  | "make"
  | "custom";

export type ProcessCategory = "server" | "test" | "build" | "other";

export interface CommandShortcut {
  id: string;
  projectId: string;
  label: string;
  command: string;
  args: string[];
  commandLine: string;
  runnerKind: RunnerKind;
  category: ProcessCategory;
  source: string;
}

export interface ProjectRunnersSnapshot {
  projectId: string;
  primaryRunner: RunnerKind | null;
  availableRunners: RunnerKind[];
  shortcuts: CommandShortcut[];
}

export type ManagedProcessStatus = "running" | "stopped" | "exited" | "failed";

export interface ManagedProcess {
  id: string;
  projectId: string;
  sessionId: string | null;
  sessionTitle: string | null;
  label: string;
  command: string;
  args: string[];
  commandLine: string;
  cwd: string;
  runnerKind: RunnerKind;
  category: ProcessCategory;
  origin: "shortcut" | "chat_agent";
  pid: number | null;
  status: ManagedProcessStatus;
  exitCode: number | null;
  urls: string[];
  startedAt: number;
  stoppedAt: number | null;
}

export interface ModelCatalogEntry {
  id: string; // e.g. "claude:claude-sonnet-4.6", "openai:gpt-5.3-codex", "google:gemini-3-flash"
  provider: ProviderId;
  providerLabel: string;
  modelName: string;
  displayName: string;
  relativeCostMultiplier: number; // 1.0 = baseline mid-tier
  inputCostPer1MUsd: number;
  outputCostPer1MUsd: number;
  tier: "fast" | "balanced" | "frontier" | "local";
}

export interface TaskModelRule {
  id: string;
  taskKey: string;
  label: string;
  description: string;
  presetType?: string;
  modelId: string;
  locked: boolean;
  enabled: boolean;
  sortOrder: number;
}

export interface PlanUsageLimit {
  id: string;
  label: string;
  /** Window/group, e.g. "5-hour", "Weekly". */
  window: string;
  usedPct: number;
  /** Epoch ms when this limit resets, if known. */
  resetsAt?: number;
}

export type PlanUsageStatus = "live" | "unavailable" | "error";

export interface InstalledToolPlan {
  provider: ProviderId;
  displayName: string;
  installed: boolean;
  /** The provider's desktop app is installed even though its CLI is not. */
  appInstalled?: boolean;
  executablePath?: string;
  version?: string;
  planName: string;
  monthlyCostUsd: number;
  /** Combined usage: the highest individual limit (the binding constraint). */
  utilizationPct: number;
  /** True when the plan name came from the provider's local credentials. */
  planDetected?: boolean;
  usageStatus?: PlanUsageStatus;
  usageNote?: string;
  usageLimits?: PlanUsageLimit[];
  usageCheckedAt?: number;
}

export interface TaskCostBreakdown {
  taskId: string;
  taskLabel: string;
  modelId: string;
  tokensUsed: number;
  turnsCount: number;
  sharePct: number;
  estimatedCostUsd: number;
}

export interface CostEstimateSummary {
  totalMonthlyPlanBudgetUsd: number;
  currentEstimatedSpendUsd: number;
  projectedSpendUsd: number;
  deltaUsd: number;
  deltaPct: number;
  breakdown: TaskCostBreakdown[];
}

export interface AiNoteReference {
  id: string;
  projectId: string;
  filePath: string;
  relativePath: string;
  sha256: string;
  currentSha256: string | null;
  changedOnDisk: boolean;
  missingOnDisk: boolean;
  lastSyncedAt: number;
}

export interface AiNoteRule {
  id: string;
  projectId: string;
  requestText: string;
  ruleSummary: string;
  sourceType: "user_request" | "file_import";
  sourceRef: string | null;
  active: boolean;
  createdAt: number;
}

export interface ProjectAiNotesState {
  projectId: string;
  masterFilePath: string;
  masterContent: string;
  needsRegeneration: boolean;
  references: AiNoteReference[];
  rules: AiNoteRule[];
  lastGeneratedAt: number | null;
}

export interface AiNotesChangeProposal {
  requiresConfirmation: boolean;
  conflictingRules: AiNoteRule[];
  isRemovalRequest: boolean;
  proposedRuleSummary: string;
  pendingRequestText: string;
}

export interface AudioTranscriptionResult {
  text: string;
  engine: "local_whisper" | "openai_api" | "none";
  warning?: string;
}

export interface ChatImageAttachment {
  name: string;
  mimeType: string;
  base64: string;
  thumbnailDataUrl?: string;
  savedPath?: string;
}

export interface FsDirEntry {
  name: string;
  relativePath: string;
  kind: "file" | "directory";
  size?: number;
}

export interface FsFileContent {
  projectId: string;
  relativePath: string;
  absolutePath: string;
  content: string;
  size: number;
  isBinary: boolean;
  truncated: boolean;
}

export interface ProjectMediaImage {
  id: string;
  /** "user" = attached by you; "ai" = generated/written/embedded by the AI */
  source: "user" | "ai";
  name: string;
  /** Absolute path on disk, when the image lives in a file */
  path?: string;
  dataUrl?: string;
  url?: string;
  sessionId: string;
  sessionTitle: string;
  createdAt: number;
}

export interface ProjectMediaResult {
  images: ProjectMediaImage[];
}

export interface ProjectFileActivityStat {
  relativePath: string;
  userOpenCount: number;
  userEditCount: number;
  aiEditCount: number;
  lastTouchedAt: number;
}

export interface ProjectContributorStat {
  name: string;
  email: string;
  commits: number;
  sharePct: number;
  commitsPerWeek: number;
  lastCommitAt: number | null;
}

export interface ProjectOverviewStats {
  projectId: string;
  projectName: string;
  rootPath: string;
  gitRemote: string | null;
  defaultBranch: string | null;
  dates: {
    originallyCreatedAt: number | null;
    originallyCreatedSource: "git_first_commit" | "filesystem" | "smp_added";
    addedToSmpAt: number;
    lastActivityAt: number;
  };
  conversations: {
    total: number;
    byOrigin: Record<string, number>;
    running: number;
    waitingInput: number;
    starred: number;
    sideChats: number;
    totalMessages: number;
  };
  aiNotes: {
    hasNotesFile: boolean;
    activeRules: number;
    totalRules: number;
    indexedReferences: number;
    notesFilePath: string | null;
  };
  files: {
    mostOpenedByUser: ProjectFileActivityStat[];
    mostEditedByUser: ProjectFileActivityStat[];
    mostEditedByAi: ProjectFileActivityStat[];
    totalTrackedFiles: number;
  };
  runs: {
    totalCommands: number;
    currentlyRunning: number;
    byRunner: Record<string, number>;
    recentCommands: Array<{
      command: string;
      label: string | null;
      runnerKind: string | null;
      startedAt: number;
    }>;
  };
  github: {
    isGitRepo: boolean;
    totalCommits: number;
    totalPrs: number | null;
    openPrs: number | null;
    mergedPrs: number | null;
    prSource: "gh_cli" | "git_log_heuristic" | "unavailable";
    contributors: ProjectContributorStat[];
    totalContributors: number;
    repoSpanWeeks: number;
  };
  generatedAt: number;
}



