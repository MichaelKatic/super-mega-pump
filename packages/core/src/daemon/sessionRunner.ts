import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function runGitSafe(
  cwd: string,
  args: string[],
  timeoutMs = 3500,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 2 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function captureGitCheckpoint(cwd: string): Promise<{
  gitRef: string | null;
  gitHead: string | null;
  untrackedFiles: string[];
} | null> {
  const head = (await runGitSafe(cwd, ["rev-parse", "HEAD"]))?.trim() ?? null;
  if (!head) return null;
  const [stashRefRaw, untrackedRaw] = await Promise.all([
    runGitSafe(cwd, ["stash", "create"]),
    runGitSafe(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);
  const stashRef = stashRefRaw?.trim() || null;
  const untrackedFiles = (untrackedRaw ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    gitRef: stashRef ?? head,
    gitHead: head,
    untrackedFiles,
  };
}

async function restoreGitCheckpoint(
  cwd: string,
  checkpoint: {
    gitRef: string | null;
    gitHead: string | null;
    untrackedFiles: string[];
  },
): Promise<number> {
  const targetRef = checkpoint.gitRef ?? checkpoint.gitHead;
  if (!targetRef) return 0;

  let revertedCount = 0;
  // Restore tracked files to exact checkpoint snapshot
  const diffRaw = await runGitSafe(cwd, ["diff", "--name-only", targetRef]);
  const changedTracked = (diffRaw ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (changedTracked.length > 0) {
    await runGitSafe(cwd, ["checkout", targetRef, "--", "."], 6000);
    revertedCount += changedTracked.length;
  }

  // Remove newly created untracked files that did not exist at checkpoint time
  const currentUntrackedRaw = await runGitSafe(cwd, [
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  const allowedUntracked = new Set(checkpoint.untrackedFiles);
  const currentUntracked = (currentUntrackedRaw ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const rel of currentUntracked) {
    if (allowedUntracked.has(rel) || rel.startsWith(".smp-attachments/")) {
      continue;
    }
    try {
      const full = path.join(cwd, rel);
      fs.rmSync(full, { force: true });
      revertedCount++;
    } catch {
      // ignore individual unlink failures
    }
  }
  return revertedCount;
}
import type {
  BackgroundProcessMessageRef,
  ChatImageAttachment,
  JournalEvent,
  ModelRoutingInfo,
  ProjectAiNotesState,
  ProviderCliStatus,
  ProviderId,
  QueuedPromptImage,
  Session,
} from "@pump/shared";
import { mergeQueuedItems } from "@pump/shared";
import type { AccountProfileManager } from "../accounts/profileManager.js";
import type { PumpStore } from "../db/repositories.js";
import { ClaudeCodeAdapter } from "../providers/claudeAdapter.js";
import { createAntigravityAdapter } from "../providers/antigravityAdapter.js";
import { createCodexAdapter } from "../providers/codexAdapter.js";
import { createOllamaAdapter } from "../providers/ollamaAdapter.js";
import type { ProviderAdapter, ProviderTurnHandle } from "../providers/types.js";
import type { ModelRoutingManager } from "../models/modelRouter.js";
import { CodeAnalysisLoadTracker } from "../models/analysisEscalation.js";
import {
  AiNotesManager,
  looksLikeProjectDirective,
} from "../notes/aiNotesManager.js";
import { recoverSessionFromTranscript } from "./sessionRecovery.js";
import {
  clearContinuationIds,
  getContinuationId,
  setContinuationId,
} from "./continuation.js";
import type { ProcessManager } from "../processes/processManager.js";
import type { ToolPolicyManager } from "../tools/toolPolicyManager.js";

interface ActiveRun {
  handle: ProviderTurnHandle;
  pausingForUpdate: boolean;
  userAborted: boolean;
  escalating?: boolean;
}

function saveImagesToWorkspaceDir(
  cwd: string,
  rawImages?: ChatImageAttachment[],
  existingByPath?: Map<string, QueuedPromptImage>,
): QueuedPromptImage[] {
  const out: QueuedPromptImage[] = [];
  if (!rawImages || rawImages.length === 0) return out;
  const attachDir = path.join(cwd, ".smp-attachments");
  let dirCreated = false;
  const ts = Date.now();
  rawImages.forEach((img, idx) => {
    if (!img.base64) {
      if (img.savedPath) {
        const existing = existingByPath?.get(img.savedPath);
        out.push({
          name: img.name || existing?.name || path.basename(img.savedPath),
          mimeType: img.mimeType || existing?.mimeType || "image/png",
          savedPath: img.savedPath,
          dataUrl: img.thumbnailDataUrl || existing?.dataUrl || "",
        });
      }
      return;
    }
    if (!dirCreated) {
      fs.mkdirSync(attachDir, { recursive: true });
      dirCreated = true;
    }
    const mime = img.mimeType || "image/png";
    const ext =
      mime.includes("jpeg") || mime.includes("jpg")
        ? "jpg"
        : mime.includes("webp")
          ? "webp"
          : mime.includes("gif")
            ? "gif"
            : "png";
    const fileName = `paste-${ts}-${idx + 1}.${ext}`;
    const savedPath = path.join(attachDir, fileName);
    const buf = Buffer.from(img.base64, "base64");
    fs.writeFileSync(savedPath, buf);
    const thumb =
      typeof img.thumbnailDataUrl === "string" &&
      img.thumbnailDataUrl.startsWith("data:image/") &&
      img.thumbnailDataUrl.length <= 512 * 1024
        ? img.thumbnailDataUrl
        : "";
    out.push({
      name: img.name || fileName,
      mimeType: mime,
      savedPath,
      dataUrl:
        thumb ||
        (buf.length <= 2 * 1024 * 1024
          ? `data:${mime};base64,${img.base64}`
          : ""),
    });
  });
  return out;
}

export interface SessionActivityEvent {
  sessionId: string;
  label: string | null;
  model?: string | null;
  startedAt?: number;
  candidates?: ProviderId[];
  routing?: ModelRoutingInfo;
}

export class SessionRunner {
  private readonly adapters = new Map<ProviderId, ProviderAdapter>();
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly escalatingSessions = new Set<string>();
  private readonly currentActivityBySession = new Map<string, SessionActivityEvent>();
  private readonly permissionModeBySession = new Map<
    string,
    "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions"
  >();
  private readonly pendingApprovalsBySession = new Map<
    string,
    Array<{ requestId: string; input: Record<string, unknown> }>
  >();
  public draining = false;

  constructor(
    private readonly store: PumpStore,
    private readonly accounts: AccountProfileManager,
    private readonly toolPolicies: ToolPolicyManager,
    private readonly processes: ProcessManager,
    private readonly modelRouter: ModelRoutingManager,
    private readonly aiNotes: AiNotesManager,
    private readonly emitEvent: (event: JournalEvent) => void,
    private readonly emitSession: (session: Session) => void,
    private readonly emitNotesUpdated: (state: ProjectAiNotesState) => void,
    private readonly emitActivity?: (activity: SessionActivityEvent) => void,
  ) {
    const claude = new ClaudeCodeAdapter();
    const codex = createCodexAdapter();
    const agy = createAntigravityAdapter();
    const ollama = createOllamaAdapter();
    this.adapters.set(claude.provider, claude);
    this.adapters.set(codex.provider, codex);
    this.adapters.set(agy.provider, agy);
    this.adapters.set(ollama.provider, ollama);
  }

  private cachedProviders: { at: number; data: ProviderCliStatus[] } | null = null;

  async checkProviders(force = false): Promise<ProviderCliStatus[]> {
    if (
      !force &&
      this.cachedProviders &&
      Date.now() - this.cachedProviders.at < 60_000
    ) {
      return this.cachedProviders.data;
    }
    const results = await Promise.all(
      Array.from(this.adapters.values()).map((a) => a.detectCli()),
    );
    this.cachedProviders = { at: Date.now(), data: results };
    return results;
  }

  /** A turn is running for this chat (new prompts would be queued). */
  isRunning(sessionId: string): boolean {
    return this.activeRuns.has(sessionId) || this.escalatingSessions.has(sessionId);
  }

  private reportActivity(activity: SessionActivityEvent): void {
    if (!activity.label) {
      this.currentActivityBySession.delete(activity.sessionId);
    } else {
      const prev = this.currentActivityBySession.get(activity.sessionId);
      this.currentActivityBySession.set(activity.sessionId, {
        ...activity,
        candidates: activity.candidates ?? prev?.candidates,
        startedAt: activity.startedAt ?? prev?.startedAt ?? Date.now(),
      });
    }
    this.emitActivity?.(activity);
  }

  /** Snapshot of live activity banners for all currently active sessions (replayed to newly connected clients). */
  getActiveActivities(): SessionActivityEvent[] {
    return Array.from(this.currentActivityBySession.values());
  }

  /**
   * Reconciles any session whose persisted status is still "running" even though
   * no turn is actually active in this daemon (e.g. after a synchronous start failure
   * or unexpected state drift).
   */
  reconcileOrphanedRunningSessions(projectId?: string): Session[] {
    const reconciled: Session[] = [];
    for (const s of this.store.listSessions(projectId)) {
      if (s.status !== "running" || this.isRunning(s.id)) continue;
      this.reportActivity({ sessionId: s.id, label: null });
      const updated = this.store.updateSession(s.id, { status: "idle" });
      this.emitSession(updated);
      reconciled.push(updated);
    }
    return reconciled;
  }

  getActiveCount(): number {
    return this.activeRuns.size;
  }

  getActiveSessionIds(): string[] {
    const ids = new Set<string>(this.activeRuns.keys());
    for (const id of this.escalatingSessions) ids.add(id);
    return Array.from(ids);
  }

  getPausedCount(): number {
    return this.store
      .listSessions()
      .filter((s) => s.status === "paused_for_update").length;
  }

  private resolveSavedPermissionMode(
    sessionId: string,
  ): "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions" {
    const inMem = this.permissionModeBySession.get(sessionId);
    if (inMem) return inMem;
    const saved =
      this.store.getSetting(`session_perm:${sessionId}`) ??
      this.store.getSetting("default_permission_mode");
    if (
      saved === "acceptEdits" ||
      saved === "auto" ||
      saved === "manual" ||
      saved === "plan" ||
      saved === "bypassPermissions"
    ) {
      this.permissionModeBySession.set(sessionId, saved);
      return saved;
    }
    return "acceptEdits";
  }

  async sendPrompt(
    sessionId: string,
    prompt: string,
    permissionMode?: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions",
    modelOverrideId?: string,
    images?: ChatImageAttachment[],
    preSavedImages?: QueuedPromptImage[],
    options?: {
      skipUserEvent?: boolean;
      escalatedFrom?: {
        modelId: string;
        displayName: string;
        reason: string;
      };
    },
  ): Promise<Session> {
    if (this.draining) {
      throw new Error("Daemon is draining for update. Resume after restart.");
    }

    const session = this.store.getSession(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const saveImagesToWorkspace = (
      rawImages?: ChatImageAttachment[],
    ): QueuedPromptImage[] => saveImagesToWorkspaceDir(session.cwd, rawImages);

    const effectivePermissionMode =
      permissionMode ?? this.resolveSavedPermissionMode(sessionId);
    this.permissionModeBySession.set(sessionId, effectivePermissionMode);
    this.store.setSetting(`session_perm:${sessionId}`, effectivePermissionMode);
    this.store.setSetting("default_permission_mode", effectivePermissionMode);

    if (this.activeRuns.has(sessionId)) {
      const queuedImages = [
        ...(preSavedImages ?? []),
        ...saveImagesToWorkspace(images),
      ];
      const existingQueue = session.queuedPrompts ?? [];
      const nextQueue = [
        ...existingQueue,
        {
          id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          text: prompt,
          ...(queuedImages.length > 0 ? { images: queuedImages } : {}),
          createdAt: Date.now(),
        },
      ];
      const updated = this.store.updateSession(sessionId, {
        queuedPrompts: nextQueue,
      });
      this.emitSession(updated);
      return updated;
    }

    // Save pasted images inside the project's .smp-attachments/ folder so AI CLIs
    // (Claude Code, Codex, Antigravity) can read them without outside-workspace sandbox blocks.
    const savedImages: QueuedPromptImage[] = [
      ...(preSavedImages ?? []),
      ...saveImagesToWorkspace(images),
    ];

    // Journal the user's message before the slow routing/provider checks below, so a
    // drained queued follow-up shows in the chat as soon as it leaves the queue
    // (it has no optimistic bubble in the UI, unlike a directly sent prompt).
    if (!options?.skipUserEvent) {
      const userEvent = this.store.appendEvent(sessionId, "user_message", {
        text: prompt,
        ...(savedImages.length > 0 ? { images: savedImages } : {}),
      });
      this.emitEvent(userEvent);
      // Capture a fast non-destructive git checkpoint before the AI modifies files
      void captureGitCheckpoint(session.cwd)
        .then((cp) => {
          if (cp) {
            this.store.saveCheckpoint(
              sessionId,
              userEvent.seq,
              cp.gitRef,
              cp.gitHead,
              cp.untrackedFiles,
            );
          }
        })
        .catch(() => {});
    }

    // "Work on this with gemini neon" selects that model for this turn instead of
    // leaving the current model to shell out to another CLI itself.
    let routingSource: ModelRoutingInfo["source"] = options?.escalatedFrom
      ? "auto_escalation"
      : modelOverrideId && modelOverrideId !== "auto"
        ? "user_choice"
        : "task_rule";
    if (!options?.escalatedFrom && (!modelOverrideId || modelOverrideId === "auto")) {
      const mentioned = this.modelRouter.detectModelInPrompt(prompt);
      if (mentioned) {
        modelOverrideId = mentioned.id;
        routingSource = "prompt_mention";
      }
    }

    const turnStartedAt = Date.now();
    // "SMP Model Selection" (task:pump_routing) only picks the model; it never runs the
    // task. It happens once, on the chat's first prompt, and the pick sticks afterwards.
    const isAutoModel = !modelOverrideId || modelOverrideId === "auto";
    const storedModelId = isAutoModel
      ? this.store.getSetting(`session_model:${sessionId}`)
      : undefined;
    const storedEntry = storedModelId
      ? this.modelRouter.getModelById(storedModelId)
      : undefined;
    const needsSelection = isAutoModel && !storedEntry;
    if (needsSelection) {
      this.reportActivity({
        sessionId,
        label: "Selecting the best tool for the job",
        startedAt: turnStartedAt,
      });
    }

    // Cross-tool continuation: if session originated in Antigravity/Codex/Gemini,
    // run via Claude adapter while keeping originTool & externalSessionId intact.
    const overrideEntry0 =
      modelOverrideId && modelOverrideId !== "auto"
        ? this.modelRouter.getModelById(modelOverrideId)
        : undefined;
    const routingModel0 =
      overrideEntry0 ??
      storedEntry ??
      this.modelRouter.selectModelForPrompt(prompt);

    const cliStatuses = await this.checkProviders();
    const isProviderInstalled = (p: ProviderId): boolean =>
      Boolean(cliStatuses.find((c) => c.provider === p)?.installed);

    if (needsSelection) {
      this.reportActivity({
        sessionId,
        label: "Selecting the best tool for the job",
        startedAt: turnStartedAt,
        candidates: cliStatuses
          .filter((c) => c.installed && c.supported)
          .map((c) => c.provider),
      });
    }

    // Auto-routed turns skip a model that is out of usage and take the next one in its
    // fallback group. Explicit picks (a chosen or named model) are left alone.
    let fallbackInfo: ReturnType<ModelRoutingManager["resolveWithFallback"]>["fallback"];
    let overrideEntry = overrideEntry0;
    let routingModel = routingModel0;
    if (!overrideEntry0 && routingModel0) {
      await this.modelRouter.refreshQuickUsage().catch(() => undefined);
      const resolved = this.modelRouter.resolveWithFallback(
        routingModel0.id,
        isProviderInstalled,
      );
      if (resolved.fallback && resolved.model) {
        fallbackInfo = resolved.fallback;
        routingModel = resolved.model;
        overrideEntry = resolved.model;
        routingSource = "fallback";
      }
    }

    let effectiveProvider: ProviderId =
      overrideEntry?.provider ??
      (isProviderInstalled(session.provider)
        ? session.provider
        : routingModel && isProviderInstalled(routingModel.provider)
          ? routingModel.provider
          : (cliStatuses.find((c) => c.installed && c.supported)?.provider ??
            "claude"));
    let adapter = this.adapters.get(effectiveProvider);
    if (
      !adapter ||
      !(adapter.supported ?? adapter.supportedInMilestone1) ||
      (!overrideEntry && !isProviderInstalled(effectiveProvider))
    ) {
      effectiveProvider =
        cliStatuses.find((c) => c.installed && c.supported)?.provider ?? "claude";
      adapter = this.adapters.get(effectiveProvider);
    }
    if (!adapter) {
      this.reportActivity({ sessionId, label: null });
      throw new Error(`Unsupported provider: ${session.provider}`);
    }
    if (overrideEntry && !isProviderInstalled(effectiveProvider)) {
      this.reportActivity({ sessionId, label: null });
      throw new Error(
        `${adapter.displayName} CLI is not installed on this machine. Switch to Auto or pick an installed model.`,
      );
    }

    const effectiveModelEntry =
      overrideEntry && overrideEntry.provider === effectiveProvider
        ? overrideEntry
        : routingModel && routingModel.provider === effectiveProvider
          ? routingModel
          : this.modelRouter.getDefaultModelForProvider(effectiveProvider);
    const startingModelName =
      effectiveModelEntry?.displayName ??
      overrideEntry?.displayName ??
      routingModel?.displayName ??
      effectiveProvider;
    const taskRule = this.modelRouter
      .listTasks()
      .find((t) => t.id === "task:pump_routing");
    const routingInfo: ModelRoutingInfo = {
      modelId:
        (effectiveModelEntry ?? overrideEntry ?? routingModel)?.id ??
        `${effectiveProvider}:default`,
      source: routingSource,
      ruleLabel:
        routingSource === "auto_escalation"
          ? "Heavy code analysis escalation"
          : routingSource === "user_choice"
            ? "You picked this model"
            : routingSource === "prompt_mention"
              ? "Your message asked for this model"
              : (taskRule?.label ?? "SMP Model Selection"),
      ...(routingSource === "auto_escalation" && options?.escalatedFrom
        ? {
            ruleDescription: options.escalatedFrom.reason,
            fallbackFrom: {
              modelId: options.escalatedFrom.modelId,
              displayName: options.escalatedFrom.displayName,
              reason: options.escalatedFrom.reason,
            },
          }
        : routingSource === "task_rule" || routingSource === "fallback"
          ? { ruleDescription: taskRule?.description }
          : {}),
      ...(fallbackInfo
        ? {
            fallbackFrom: {
              modelId: fallbackInfo.modelId,
              displayName: fallbackInfo.displayName,
              reason: fallbackInfo.reason,
            },
            fallbackGroupLabel: fallbackInfo.groupLabel,
          }
        : {}),
    };
    if (needsSelection && routingModel0) {
      this.store.setSetting(`session_model:${sessionId}`, routingModel0.id);
    }
    this.reportActivity(
      needsSelection || !isAutoModel || Boolean(options?.escalatedFrom)
        ? {
            sessionId,
            label: `Equipping ${startingModelName}`,
            model: startingModelName,
            startedAt: turnStartedAt,
            routing: routingInfo,
          }
        : {
            sessionId,
            label: `Thinking · ${startingModelName}`,
            model: startingModelName,
            startedAt: turnStartedAt,
          },
    );

    const account = session.accountId
      ? this.store.getAccount(session.accountId)
      : null;
    const env = this.accounts.resolveEnv(effectiveProvider, account);
    const toolPolicy = await this.toolPolicies.buildClaudeToolArgs(sessionId);
    const modelForTurn =
      routingModel && routingModel.provider === effectiveProvider
        ? routingModel.modelName
        : effectiveModelEntry?.modelName;
    const turnModelDisplay =
      effectiveModelEntry?.displayName ?? modelForTurn;

    const isCrossToolImported =
      session.originTool !== "pump" && session.originTool !== "claude_code";
    // The chat's own externalSessionId only belongs to its native provider. Any other
    // provider resumes from its own continuation id (or starts fresh with context).
    const usesNativeId = !isCrossToolImported && effectiveProvider === session.provider;
    const resumeId = usesNativeId
      ? session.externalSessionId
      : getContinuationId(this.store, sessionId, effectiveProvider);

    if (!resumeId) {
      const priorEvents = this.store
        .getEvents(sessionId)
        .filter((e) => e.type === "user_message" || e.type === "assistant_message")
        .slice(-10);
      if (priorEvents.length > 0) {
        const transcriptSnippet = priorEvents
          .map((e) => {
            const role = e.type === "user_message" ? "User" : "Assistant";
            return `${role}: ${String(e.payload.text ?? "").slice(0, 600)}`;
          })
          .join("\n\n");
        const from = isCrossToolImported
          ? `imported from ${session.originTool}`
          : "already in progress";
        const prefix = `Continuing a conversation ${from}. Prior context:\n${transcriptSnippet}`;
        toolPolicy.systemPromptNotice = toolPolicy.systemPromptNotice
          ? `${prefix}\n\n${toolPolicy.systemPromptNotice}`
          : prefix;
      }
    }

    // Auto-update AI tooling notes if user sent a non-conflicting project directive
    if (looksLikeProjectDirective(prompt)) {
      try {
        const proposal = this.aiNotes.proposeChange(session.projectId, prompt);
        if (!proposal.requiresConfirmation) {
          const updatedNotes = this.aiNotes.applyChange({
            projectId: session.projectId,
            requestText: prompt,
          });
          this.emitNotesUpdated(updatedNotes);
        }
      } catch {
        // Non-fatal if notes update fails
      }
    }

    const effectivePrompt =
      savedImages.length > 0
        ? [
            prompt.trim(),
            `The user attached ${savedImages.length} image(s) saved locally at:\n` +
              savedImages.map((img) => `- ${img.savedPath}`).join("\n") +
              `\nPlease inspect the attached image file(s) with your Read tool before responding.`,
          ]
            .filter(Boolean)
            .join("\n\n")
        : prompt;

    // Update title on first real prompt if still default
    const isDefaultTitle =
      session.title === "New Session" || session.title.startsWith("External ");
    const nextTitle = isDefaultTitle
      ? (prompt.trim() || (savedImages[0]?.name ? `Image: ${savedImages[0].name}` : session.title))
          .slice(0, 72)
          .replace(/\s+/g, " ")
          .trim() || session.title
      : session.title;

    const runningSession = this.store.updateSession(sessionId, {
      title: nextTitle,
      status: "running",
    });
    this.emitSession(runningSession);

    const runState: ActiveRun = {
      handle: null as unknown as ProviderTurnHandle,
      pausingForUpdate: false,
      userAborted: false,
    };
    let resolvedTurnModel = turnModelDisplay;
    const analysisTracker = new CodeAnalysisLoadTracker();
    let escalationCheckedAndTriggered = false;
    const canAutoEscalate =
      isAutoModel &&
      !options?.escalatedFrom &&
      (effectiveModelEntry?.tier ?? routingModel?.tier) !== "frontier";

    const maybeAutoEscalateForHeavyAnalysis = (): boolean => {
      if (!canAutoEscalate || escalationCheckedAndTriggered || runState.userAborted) {
        return false;
      }
      const check = analysisTracker.check();
      if (!check.escalate) return false;
      const activeModelId = effectiveModelEntry?.id ?? routingModel?.id;
      const upgraded = this.modelRouter.selectPowerfulModel(
        activeModelId,
        isProviderInstalled,
      );
      if (!upgraded || upgraded.id === activeModelId) return false;

      escalationCheckedAndTriggered = true;
      // Persist the stronger model for subsequent Auto turns in this chat.
      this.store.setSetting(`session_model:${sessionId}`, upgraded.id);

      // Only interrupt and hand off mid-turn when the worker has only been reading/analyzing
      // so far (never interrupt mid-edit to avoid partial file modifications).
      if (analysisTracker.hasMutatedFiles) {
        return false;
      }

      runState.escalating = true;
      this.escalatingSessions.add(sessionId);
      if (this.activeRuns.get(sessionId) === runState) {
        this.activeRuns.delete(sessionId);
      }
      runState.handle?.abort();

      const inspected = analysisTracker.getAnalyzedFiles();
      const handoffPrompt =
        inspected.length > 0
          ? `${prompt}\n\n[Automatically switched to ${upgraded.displayName} because this task requires analyzing many files. Files already inspected so far:\n${inspected.map((f) => `- ${f}`).join("\n")}\nContinue the deep analysis and complete the user's request.]`
          : prompt;
      const liveMode =
        this.permissionModeBySession.get(sessionId) ?? effectivePermissionMode;

      void this.sendPrompt(
        sessionId,
        handoffPrompt,
        liveMode,
        upgraded.id,
        undefined,
        savedImages,
        {
          skipUserEvent: true,
          escalatedFrom: {
            modelId: routingModel?.id ?? `${effectiveProvider}:default`,
            displayName: startingModelName,
            reason: check.reason,
          },
        },
      )
        .catch(() => {
          this.reportActivity({ sessionId, label: null });
          const latest = this.store.getSession(sessionId);
          if (latest && latest.status === "running") {
            const errored = this.store.updateSession(sessionId, { status: "error" });
            this.emitSession(errored);
          }
        })
        .finally(() => {
          this.escalatingSessions.delete(sessionId);
        });
      return true;
    };

    let handle: ProviderTurnHandle;
    try {
      handle = adapter.startTurn({
      cwd: runningSession.cwd,
      prompt: effectivePrompt,
      externalSessionId: resumeId,
      account,
      env,
      model: modelForTurn,
      permissionMode: effectivePermissionMode,
      toolPolicy,
      callbacks: {
        onExternalSessionId: (externalSessionId) => {
          if (!usesNativeId) {
            setContinuationId(this.store, sessionId, effectiveProvider, externalSessionId);
            return;
          }
          const current = this.store.getSession(sessionId);
          if (current && current.externalSessionId !== externalSessionId) {
            const patched = this.store.updateSession(sessionId, {
              externalSessionId,
            });
            this.emitSession(patched);
          }
        },
        onEvent: (type, payload) => {
          if (runState.userAborted || runState.escalating) return;
          if (
            type === "session_started" &&
            typeof payload.model === "string" &&
            payload.model
          ) {
            resolvedTurnModel =
              this.modelRouter.getModelById(payload.model)?.displayName ??
              payload.model;
          }
          const enrichedPayload =
            type === "assistant_message" ||
            type === "text_delta" ||
            type === "tool_call" ||
            type === "session_started"
              ? {
                  ...payload,
                  provider: payload.provider ?? effectiveProvider,
                  ...(payload.model || resolvedTurnModel
                    ? {
                        model:
                          typeof payload.model === "string" && payload.model
                            ? (this.modelRouter.getModelById(payload.model)
                                ?.displayName ?? payload.model)
                            : resolvedTurnModel,
                      }
                    : {}),
                }
              : payload;
          if (type === "approval_request") {
            const reqId = String(payload.requestId ?? "");
            const reqInput =
              payload.input && typeof payload.input === "object"
                ? (payload.input as Record<string, unknown>)
                : {};
            const liveMode =
              this.permissionModeBySession.get(sessionId) ??
              effectivePermissionMode;
            // If user switched to Brave mode mid-turn, auto-approve immediately without prompting
            if (liveMode === "bypassPermissions" && reqId && runState.handle) {
              runState.handle.respondControlRequest(reqId, {
                approved: true,
                updatedInput: reqInput,
              });
              return;
            }
            if (reqId) {
              const list = this.pendingApprovalsBySession.get(sessionId) ?? [];
              list.push({ requestId: reqId, input: reqInput });
              this.pendingApprovalsBySession.set(sessionId, list);
            }
          }

          const ev = this.store.appendEvent(sessionId, type, enrichedPayload);
          this.emitEvent(ev);

          if (type === "session_started") {
            const initModel =
              typeof payload.model === "string" && payload.model
                ? (this.modelRouter.getModelById(payload.model)?.displayName ??
                  payload.model)
                : resolvedTurnModel;
            this.reportActivity({
              sessionId,
              label: initModel ? `Thinking · ${initModel}` : "Thinking...",
              model: initModel ?? null,
              startedAt: turnStartedAt,
            });
          } else if (type === "thinking_delta") {
            this.reportActivity({
              sessionId,
              label: resolvedTurnModel
                ? `Thinking · ${resolvedTurnModel}`
                : "Thinking...",
              model: resolvedTurnModel ?? null,
              startedAt: turnStartedAt,
            });
          } else if (type === "question_prompt" || type === "approval_request") {
            this.reportActivity({ sessionId, label: null });
            const waiting = this.store.updateSession(sessionId, {
              status: "waiting_input",
            });
            this.emitSession(waiting);
          } else if (type === "files_touched" && Array.isArray(payload.files)) {
            const files = payload.files.filter(
              (f): f is string => typeof f === "string",
            );
            if (files.length > 0) {
              const patched = this.store.updateSession(sessionId, {
                touchedFiles: files,
              });
              this.emitSession(patched);
            }
          } else if (type === "tool_call") {
            this.reportActivity({
              sessionId,
              label: null,
              model: resolvedTurnModel ?? null,
            });
            const toolName = String(payload.toolName ?? "");
            const toolId =
              typeof payload.toolId === "string" ? payload.toolId : undefined;
            const input =
              payload.input && typeof payload.input === "object"
                ? (payload.input as Record<string, unknown>)
                : {};
            this.toolPolicies.flagToolCall(runningSession.projectId, toolName, input);
            if (
              (toolName === "Bash" || toolName === "PowerShell") &&
              typeof input.command === "string"
            ) {
              this.processes.recordChatToolStart({
                toolId: toolId ?? "",
                projectId: runningSession.projectId,
                sessionId,
                sessionTitle: nextTitle,
                cwd: runningSession.cwd,
                commandLine: input.command,
                background: input.run_in_background === true,
              });
            }
            analysisTracker.recordToolCall(toolName, input, toolId);
            maybeAutoEscalateForHeavyAnalysis();
          } else if (type === "tool_result") {
            const toolId =
              typeof payload.toolId === "string" ? payload.toolId : undefined;
            const content = String(payload.content ?? "");
            analysisTracker.recordToolResult(toolId, content);
            if (maybeAutoEscalateForHeavyAnalysis()) {
              return;
            }
            this.reportActivity({
              sessionId,
              label: resolvedTurnModel
                ? `Thinking · ${resolvedTurnModel}`
                : "Thinking...",
              model: resolvedTurnModel ?? null,
              startedAt: turnStartedAt,
            });
            const bgProc = this.processes.recordChatToolFinish({
              toolId: toolId ?? "",
              isError: Boolean(payload.isError),
              output: content,
            });
            if (bgProc) {
              const bgRef: BackgroundProcessMessageRef = {
                processId: bgProc.id,
                projectId: bgProc.projectId,
                sessionId: bgProc.sessionId ?? sessionId,
                sessionTitle: bgProc.sessionTitle ?? nextTitle,
                commandLine: bgProc.commandLine,
                outputFile: bgProc.outputFile ?? null,
                startedAt: bgProc.startedAt,
              };
              const bgEv = this.store.appendEvent(sessionId, "assistant_message", {
                text: `Started background process: \`${bgProc.commandLine}\``,
                provider: effectiveProvider,
                ...(resolvedTurnModel ? { model: resolvedTurnModel } : {}),
                backgroundProcess: bgRef,
              });
              this.emitEvent(bgEv);
            }
          } else if (type === "session_completed") {
            this.reportActivity({ sessionId, label: null });
            const costUsd =
              typeof payload.totalCostUsd === "number" ? payload.totalCostUsd : 0;
            this.store.recordUsage({
              sessionId,
              taskId: "task:pump_routing",
              provider: effectiveProvider,
              modelId: routingModel?.id ?? `${effectiveProvider}:default`,
              tokensUsed: 0,
              costUsd,
            });
          }
        },
        onExit: (code, interrupted) => {
          if (runState.escalating) {
            return;
          }
          // If this run was superseded by a newer run (e.g. "Send Now" or rewind + resend),
          // ignore its late exit so it doesn't clobber the new run's state or status.
          const currentActive = this.activeRuns.get(sessionId);
          if (currentActive && currentActive !== runState) {
            return;
          }
          if (currentActive === runState) {
            this.activeRuns.delete(sessionId);
          }
          this.pendingApprovalsBySession.delete(sessionId);
          this.processes.finishAllForSession(sessionId);
          if (runState.userAborted) {
            this.reportActivity({ sessionId, label: null });
            return;
          }
          this.reportActivity({ sessionId, label: null });
          const latest = this.store.getSession(sessionId);
          if (!latest) return;

          let nextStatus: Session["status"] = "completed";
          if (runState.pausingForUpdate) {
            nextStatus = "paused_for_update";
          } else if (runState.userAborted || interrupted) {
            nextStatus = "idle";
          } else if (code !== 0) {
            nextStatus = "error";
          }

          const updated = this.store.updateSession(sessionId, {
            status: nextStatus,
          });
          this.emitSession(updated);

          if (nextStatus === "completed") this.onTurnCompleted?.(sessionId);

          const queue = updated.queuedPrompts ?? [];
          if (
            nextStatus === "completed" &&
            queue.length > 0 &&
            !this.draining
          ) {
            const [nextItem, ...rest] = queue;
            const popped = this.store.updateSession(sessionId, {
              queuedPrompts: rest,
            });
            this.emitSession(popped);
            if (nextItem) {
              const latestMode =
                this.permissionModeBySession.get(sessionId) ??
                effectivePermissionMode;
              void this.sendPrompt(
                sessionId,
                nextItem.text,
                latestMode,
                undefined,
                undefined,
                nextItem.images,
              );
            }
          }
        },
      },
    });
    } catch (err) {
      this.reportActivity({ sessionId, label: null });
      const latest = this.store.getSession(sessionId);
      if (latest && latest.status === "running") {
        const errored = this.store.updateSession(sessionId, { status: "error" });
        this.emitSession(errored);
      }
      throw err;
    }

    runState.handle = handle;
    this.activeRuns.set(sessionId, runState);

    return runningSession;
  }

  async updateQueuedPrompt(
    sessionId: string,
    action: "edit" | "remove" | "send_now" | "merge_all" | "merge_and_send",
    itemId: string,
    text?: string,
    images?: ChatImageAttachment[],
  ): Promise<Session> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    const existing = session.queuedPrompts ?? [];

    if (action === "merge_and_send") {
      const merged = mergeQueuedItems(existing);
      if (merged.length === 0) return session;
      const updated = this.store.updateSession(sessionId, {
        queuedPrompts: merged,
      });
      this.emitSession(updated);
      return this.updateQueuedPrompt(sessionId, "send_now", merged[0]!.id);
    }

    if (action === "send_now") {
      const target =
        existing.find((i) => i.id === itemId) ??
        (itemId === "legacy-0" && session.queuedPrompt
          ? { id: "legacy-0", text: session.queuedPrompt, createdAt: 0 }
          : undefined);
      if (!target) return session;
      const nextQueue = existing.filter((i) => i.id !== target.id);
      const popped = this.store.updateSession(sessionId, {
        queuedPrompts: nextQueue,
      });
      this.emitSession(popped);

      // Interrupt any currently running worker before immediately dispatching this queued item
      if (this.activeRuns.has(sessionId)) {
        this.abortSession(sessionId);
      }

      const latestMode = this.permissionModeBySession.get(sessionId);
      return this.sendPrompt(
        sessionId,
        target.text,
        latestMode,
        undefined,
        undefined,
        target.images,
      );
    }

    if (action === "merge_all") {
      const merged = this.store.updateSession(sessionId, {
        queuedPrompts: mergeQueuedItems(existing),
      });
      this.emitSession(merged);
      return merged;
    }

    const nextQueue =
      action === "remove"
        ? existing.filter((i) => i.id !== itemId)
        : existing
            .map((i) => {
              if (i.id !== itemId) return i;
              const nextText = typeof text === "string" ? text.trim() : i.text;
              if (images === undefined) {
                return { ...i, text: nextText };
              }
              const existingByPath = new Map<string, QueuedPromptImage>();
              for (const prevImg of i.images ?? []) {
                if (prevImg.savedPath) existingByPath.set(prevImg.savedPath, prevImg);
              }
              const savedImages = saveImagesToWorkspaceDir(
                session.cwd,
                images,
                existingByPath,
              );
              return {
                ...i,
                text: nextText,
                images: savedImages.length > 0 ? savedImages : undefined,
              };
            })
            .filter((i) => i.text.length > 0 || (i.images && i.images.length > 0));
    const updated = this.store.updateSession(sessionId, {
      queuedPrompts: nextQueue,
    });
    this.emitSession(updated);
    return updated;
  }

  setPermissionMode(
    sessionId: string,
    mode: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions",
  ): void {
    this.permissionModeBySession.set(sessionId, mode);
    this.store.setSetting(`session_perm:${sessionId}`, mode);
    this.store.setSetting("default_permission_mode", mode);
    if (mode !== "bypassPermissions") return;

    // Switching to Brave mode mid-turn immediately auto-approves any pending approval prompts
    const active = this.activeRuns.get(sessionId);
    const pending = this.pendingApprovalsBySession.get(sessionId);
    if (active && pending && pending.length > 0) {
      this.pendingApprovalsBySession.delete(sessionId);
      for (const req of pending) {
        active.handle.respondControlRequest(req.requestId, {
          approved: true,
          updatedInput: req.input,
        });
        const ev = this.store.appendEvent(sessionId, "user_message", {
          text: "Auto-approved (Brave mode)",
          inResponseTo: req.requestId,
          approved: true,
        });
        this.emitEvent(ev);
      }
      const updated = this.store.updateSession(sessionId, {
        status: "running",
      });
      this.emitSession(updated);
    }
  }

  respondInput(
    sessionId: string,
    promptId: string,
    response: string,
    approved = true,
  ): void {
    const pending = this.pendingApprovalsBySession.get(sessionId);
    if (pending) {
      const remaining = pending.filter((p) => p.requestId !== promptId);
      if (remaining.length > 0) {
        this.pendingApprovalsBySession.set(sessionId, remaining);
      } else {
        this.pendingApprovalsBySession.delete(sessionId);
      }
    }
    const active = this.activeRuns.get(sessionId);
    if (active) {
      active.handle.respondControlRequest(promptId, {
        approved,
        responseText: response,
      });
      const updated = this.store.updateSession(sessionId, {
        status: "running",
      });
      this.emitSession(updated);
    }
    const ev = this.store.appendEvent(sessionId, "user_message", {
      text: response,
      inResponseTo: promptId,
      approved,
    });
    this.emitEvent(ev);
  }

  async pauseSession(
    sessionId: string,
    forUpdate = false,
  ): Promise<Session> {
    const active = this.activeRuns.get(sessionId);
    if (!active) {
      const existing = this.store.getSession(sessionId);
      if (!existing) throw new Error(`Session not found: ${sessionId}`);
      if (forUpdate && (existing.status === "running" || existing.status === "waiting_input")) {
        const paused = this.store.updateSession(sessionId, {
          status: "paused_for_update",
        });
        this.emitSession(paused);
        return paused;
      }
      return existing;
    }

    active.pausingForUpdate = forUpdate;
    await active.handle.pause();
    return this.store.getSession(sessionId)!;
  }

  async rewindSession(params: {
    sessionId: string;
    toSeq: number;
    includeTarget?: boolean;
    revertFiles?: boolean;
    editedPrompt?: string;
  }): Promise<{
    session: Session;
    revertedBranch: Session;
    events: JournalEvent[];
    revertedFileCount: number;
  }> {
    const { sessionId, toSeq, includeTarget = false, revertFiles = false, editedPrompt } = params;
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);

    // Stop any active execution first
    if (this.activeRuns.has(sessionId)) {
      this.abortSession(sessionId);
    }

    const allEvents = this.store.getEvents(sessionId);
    const keepUpToSeq = includeTarget ? toSeq : Math.max(0, toSeq - 1);

    // Preserve the pre-rewind conversation timeline as a grayed-out reverted branch child
    const targetEv = allEvents.find((e) => e.seq === toSeq);
    const snippet = String(targetEv?.payload.text ?? session.title)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 48);
    const revertedBranch = this.store.createSession({
      projectId: session.projectId,
      folderId: session.folderId,
      provider: session.provider,
      accountId: session.accountId,
      parentSessionId: session.id,
      branchedFromSeq: toSeq,
      title: `Reverted: ${snippet || session.title}`.slice(0, 96),
      cwd: session.cwd,
      source: session.source,
      originTool: session.originTool,
      status: "completed",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    for (const ev of allEvents) {
      this.store.appendEvent(revertedBranch.id, ev.type, ev.payload);
    }
    this.emitSession(revertedBranch);

    // Optionally revert workspace file changes back to the checkpoint taken at toSeq
    let revertedFileCount = 0;
    if (revertFiles) {
      const checkpoint = this.store.getCheckpoint(sessionId, toSeq);
      if (checkpoint) {
        revertedFileCount = await restoreGitCheckpoint(session.cwd, checkpoint);
      }
    }

    // Truncate parent session events back to the rewind point and reset CLI resume ID
    // so the AI continues cleanly from the rewound history
    const remainingEvents = this.store.truncateEventsAfter(sessionId, keepUpToSeq);
    clearContinuationIds(this.store, sessionId);
    const updatedSession = this.store.updateSession(sessionId, {
      status: "idle",
      externalSessionId: null,
      queuedPrompts: [],
    });
    this.emitSession(updatedSession);

    if (editedPrompt && editedPrompt.trim()) {
      void this.sendPrompt(sessionId, editedPrompt.trim());
    }

    return {
      session: updatedSession,
      revertedBranch,
      events: remainingEvents,
      revertedFileCount,
    };
  }

  /** Called when a turn finishes successfully (used for auto-naming). */
  onTurnCompleted?: (sessionId: string) => void;

  abortSession(sessionId: string): Session {
    const active = this.activeRuns.get(sessionId);
    if (active) {
      active.userAborted = true;
      this.activeRuns.delete(sessionId);
      this.pendingApprovalsBySession.delete(sessionId);
      active.handle.abort();
    }
    this.escalatingSessions.delete(sessionId);
    this.reportActivity({ sessionId, label: null });
    const updated = this.store.updateSession(sessionId, { status: "idle" });
    this.emitSession(updated);
    return updated;
  }

  /**
   * Pull any assistant output the provider logged to its own transcript but that
   * never reached Pump's journal (e.g. the daemon stopped mid-turn).
   */
  async recoverFromTranscript(sessionId: string): Promise<number> {
    try {
      const events = await recoverSessionFromTranscript(this.store, sessionId);
      for (const ev of events) this.emitEvent(ev);
      if (events.length > 0) {
        const session = this.store.getSession(sessionId);
        if (session) this.emitSession(session);
      }
      return events.length;
    } catch {
      return 0;
    }
  }

  async gracefulDrain(timeoutMs = 8000): Promise<string[]> {
    this.draining = true;
    const runningIds = Array.from(this.activeRuns.keys());
    const pausedIds: string[] = [];

    await Promise.race([
      Promise.all(
        runningIds.map(async (id) => {
          await this.pauseSession(id, true);
          pausedIds.push(id);
        }),
      ),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);

    // Also mark any leftover waiting_input sessions as paused_for_update
    for (const s of this.store.listSessions()) {
      if (s.status === "running" || s.status === "waiting_input") {
        await this.recoverFromTranscript(s.id);
        this.store.updateSession(s.id, { status: "paused_for_update" });
        if (!pausedIds.includes(s.id)) pausedIds.push(s.id);
      }
    }

    return pausedIds;
  }

  async resumeSession(sessionId: string, customPrompt?: string): Promise<Session> {
    const session = this.store.getSession(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    if (customPrompt) {
      return this.sendPrompt(sessionId, customPrompt);
    }

    // The provider's own log may show the turn actually finished before the stop.
    await this.recoverFromTranscript(sessionId);

    // Inspect recent events to see if the last user message was never answered before pause/restart
    const recentEvents = this.store.getEvents(sessionId);
    let lastRealUserIdx = -1;
    for (let i = recentEvents.length - 1; i >= 0; i--) {
      const ev = recentEvents[i]!;
      if (ev.type !== "user_message") continue;
      if (ev.payload.inResponseTo) continue;
      const txt = String(ev.payload.text ?? "").trim();
      if (
        !txt ||
        txt.startsWith("Continue from where you were paused") ||
        txt === "Continue from where we left off."
      ) {
        continue;
      }
      lastRealUserIdx = i;
      break;
    }

    if (lastRealUserIdx >= 0) {
      const after = recentEvents.slice(lastRealUserIdx + 1);
      const gotFinalReply = after.some(
        (e) => e.type === "assistant_message" || e.type === "session_completed",
      );
      if (!gotFinalReply) {
        const unanswered = recentEvents[lastRealUserIdx]!;
        const unansweredText = String(unanswered.payload.text ?? "").trim();
        const unansweredImages = Array.isArray(unanswered.payload.images)
          ? (unanswered.payload.images as QueuedPromptImage[])
          : undefined;
        const resumePrompt = `The application restarted before you finished responding to my last message. Please answer or complete this request now:\n\n${unansweredText}`;
        return this.sendPrompt(
          sessionId,
          resumePrompt,
          undefined,
          undefined,
          undefined,
          unansweredImages,
          { skipUserEvent: true },
        );
      }
    }

    // Otherwise pop the next queued follow-up if any, or send a standard continuation
    const queue = session.queuedPrompts ?? [];
    if (queue.length > 0) {
      const [nextItem, ...rest] = queue;
      const popped = this.store.updateSession(sessionId, {
        queuedPrompts: rest,
      });
      this.emitSession(popped);
      if (nextItem) {
        return this.sendPrompt(
          sessionId,
          nextItem.text,
          undefined,
          undefined,
          undefined,
          nextItem.images,
        );
      }
    }

    return this.sendPrompt(
      sessionId,
      "Continue from where you were paused for an application update.",
    );
  }

  async resumePaused(sessionIds?: string[]): Promise<string[]> {
    this.draining = false;
    const candidates = this.store
      .listSessions()
      .filter(
        (s) =>
          s.status === "paused_for_update" &&
          (!sessionIds || sessionIds.includes(s.id)),
      );

    const resumed: string[] = [];
    for (const session of candidates) {
      await this.resumeSession(session.id);
      resumed.push(session.id);
    }
    return resumed;
  }
}
