import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  buildBackgroundTaskPrompt,
  CHATS_PROJECT_ID,
  SMP_VERSION,
  type ChatReferencePayload,
  type DaemonBroadcast,
  type DaemonMethod,
  type DaemonMethodMap,
  type DaemonStatus,
  type ImageGenSettings,
  type ManagedProcess,
  type RpcErrorEnvelope,
  type RpcRequestEnvelope,
  type RpcResponseEnvelope,
  Session,
} from "@pump/shared";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { AccountProfileManager } from "../accounts/profileManager.js";
import {
  getDictationSettings,
  getDictationStatus,
  installDictationModel,
  setDictationSettings,
  transcribeAndClean,
} from "../audio/dictation.js";
import { MultiToolCollector } from "../collector/multiToolCollector.js";
import { openSessionInOriginTool } from "../collector/openInOrigin.js";
import { openPumpDatabase, type PumpDatabase } from "../db/database.js";
import { getPumpPaths, type PumpPaths } from "../db/paths.js";
import { BrowserBridge } from "./browserBridge.js";
import { PumpStore } from "../db/repositories.js";
import {
  createGitHubPr,
  getFileDiff,
  getProjectChanges,
  inspectGitRepo,
  runQuickReview,
  stageFiles,
  unstageFiles,
} from "../git/gitService.js";
import {
  createBranchPr,
  getBranchDetail,
  getGitWorkflow,
  mergePr,
  publishChanges,
} from "../git/gitWorkflow.js";
import {
  createGitHubIssue,
  listGitHubIssues,
  updateGitHubIssueState,
} from "../issues/githubIssues.js";
import { ModelRoutingManager } from "../models/modelRouter.js";
import { IMAGE_TOOLS, isImageTool } from "../imagegen/backends.js";
import { AiNotesManager } from "../notes/aiNotesManager.js";
import { PtyManager } from "../pty/ptyManager.js";
import { ProcessManager } from "../processes/processManager.js";
import {
  listAllProjectLogos,
  listProjectImagesForPicker,
  scanProjectLogos,
  selectProjectLogo,
} from "../projects/projectLogoScanner.js";
import {
  SessionTitler,
  defaultTitleFromMessages,
} from "../sessions/sessionTitler.js";
import { installProviderCli } from "../providers/cliInstaller.js";
import { collectProjectMedia } from "../projects/projectMedia.js";
import {
  collectAllFileActivity,
  getCachedOrCollectProjectOverview,
  prewarmAllProjectOverviews,
} from "../projects/projectOverview.js";
import { listGitHubAccounts, switchGitHubAccount } from "../github/accounts.js";
import { detectProjectRunners } from "../processes/runnerDetector.js";
import {
  detectExternalServers,
  stopExternalServer,
} from "../processes/externalServerDetector.js";
import { detectSelfRepoPath, ensureSelfProject } from "../self/selfRepo.js";
import { ToolPolicyManager } from "../tools/toolPolicyManager.js";
import { SessionRunner } from "./sessionRunner.js";

export interface DaemonStateFile {
  pid: number;
  port: number;
  token: string;
  startedAt: number;
  version: string;
}

export interface PumpDaemonHandle {
  port: number;
  token: string;
  paths: PumpPaths;
  close: () => Promise<void>;
}

const DAEMON_VERSION = SMP_VERSION;

const RpcEnvelopeSchema = z.object({
  id: z.string().min(1),
  method: z.string().min(1),
  params: z.record(z.unknown()).default({}),
});

function timingSafeTokenEqual(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isAllowedWsOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // Electron main / Node clients send no Origin header
  try {
    const u = new URL(origin);
    if (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "127.0.0.1" || u.hostname === "localhost")
    ) {
      return true;
    }
    if (u.protocol === "chrome-extension:" || u.protocol === "moz-extension:") {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function startPumpDaemon(options?: {
  port?: number;
  homeDir?: string;
  token?: string;
  enableCollector?: boolean;
}): Promise<PumpDaemonHandle> {
  const paths = getPumpPaths(options?.homeDir);
  const database: PumpDatabase = openPumpDatabase(paths.dbPath);
  const store = new PumpStore(database);
  const accounts = new AccountProfileManager(store, paths.profilesDir);
  const toolPolicies = new ToolPolicyManager(store, paths.homeDir);
  const modelRouter = new ModelRoutingManager(store);
  const imageGenSettings = async (): Promise<ImageGenSettings> => {
    const saved = store.getSetting("image_tool");
    const statuses = await runner.checkProviders();
    const agyInstalled = statuses.find((c) => c.provider === "agy")?.installed ?? false;
    const codexInstalled = statuses.find((c) => c.provider === "codex")?.installed ?? false;
    return {
      tool: isImageTool(saved) ? saved : "nano_banana",
      codexInstalled,
      tools: IMAGE_TOOLS.map((t) => ({
        ...t,
        available:
          t.id === "nano_banana" ? agyInstalled : t.id === "chatgpt" ? codexInstalled : true,
        ...(t.id === "nano_banana" && !agyInstalled
          ? { note: "Antigravity (agy) is not installed or signed in." }
          : t.id === "chatgpt" && !codexInstalled
            ? { note: "Install the Codex CLI (bottom right) and run `codex login` to use this." }
            : {}),
      })),
    };
  };
  toolPolicies.setImageConfigProvider(() => {
    const tool = store.getSetting("image_tool");
    const rule = modelRouter.getModelForTask("task:code_image_generation");
    return {
      tool: isImageTool(tool) ? tool : "nano_banana",
      codeProvider: rule?.provider ?? "claude",
      codeModel: rule?.modelName ?? null,
    };
  });
  const aiNotes = new AiNotesManager(
    store,
    () => modelRouter.getModelForTask("task:ai_notes")?.displayName ?? "Default",
  );
  const ptyManager = new PtyManager();
  const startedAt = Date.now();
  const token = options?.token ?? crypto.randomBytes(24).toString("hex");

  const clients = new Set<WebSocket>();
  const broadcast = (msg: DaemonBroadcast): void => {
    const raw = JSON.stringify(msg);
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(raw);
      }
    }
  };

  const processManager = new ProcessManager(
    (proc) => {
      broadcast({ event: "process.updated", data: proc });
      maybeAutoContinue(proc);
    },
    (data) => broadcast({ event: "process.log", data }),
  );

  // When a chat's background command finishes and the user has not sent that chat a new
  // message since the command started, hand the result straight back to the AI so the
  // chat continues on its own. Otherwise the "Background tasks finished" notice stays up.
  const lastUserPromptAt = new Map<string, number>();
  const autoContinued = new Set<string>();
  /** Finished background commands waiting for their chat's current turn to end. */
  const deferredAutoContinue = new Map<string, Set<string>>();

  function maybeAutoContinue(proc: ManagedProcess): void {
    const sessionId = proc.sessionId;
    if (
      !proc.background ||
      !proc.notifyPending ||
      proc.status === "running" ||
      !sessionId ||
      autoContinued.has(proc.id)
    ) {
      return;
    }
    if ((lastUserPromptAt.get(sessionId) ?? 0) > proc.startedAt) return;
    const session = store.getSession(sessionId);
    if (!session || session.status === "paused_for_update") return;
    if (runner.isRunning(sessionId) || session.status === "waiting_input") {
      // Continue once the current turn ends (it may still pick the result up itself).
      let set = deferredAutoContinue.get(sessionId);
      if (!set) deferredAutoContinue.set(sessionId, (set = new Set()));
      set.add(proc.id);
      return;
    }
    autoContinued.add(proc.id);
    let output = "";
    try {
      output = processManager.getLogs(proc.id).logs;
    } catch {
      // Entry was removed; send what we know.
    }
    const prompt = buildBackgroundTaskPrompt(proc, output);
    processManager.dismissNotice(proc.id);
    void runner.sendPrompt(sessionId, prompt).catch((err) => {
      // Could not continue (e.g. daemon draining): bring the manual notice back.
      // It stays in `autoContinued`, so this does not retry in a loop.
      processManager.restoreNotice(proc.id);
      console.error("[smp] auto-continue after background task failed:", err);
    });
  }

  function flushDeferredAutoContinue(session: Session): void {
    const ids = deferredAutoContinue.get(session.id);
    if (!ids || session.status === "running" || session.status === "waiting_input") return;
    if (runner.isRunning(session.id)) return;
    deferredAutoContinue.delete(session.id);
    // Several commands finishing together go back as one message each, in order;
    // later ones queue behind the first turn.
    for (const id of ids) {
      try {
        maybeAutoContinue(processManager.getLogs(id).process);
      } catch {
        // Process entry was removed meanwhile.
      }
    }
  }

  // Chats currently inside smp_wait_for_chats (id -> expiry). They don't count as busy
  // for other waiting chats, so two chats told to wait for "all others" can't deadlock.
  const waitingChats = new Map<string, number>();

  const runner = new SessionRunner(
    store,
    accounts,
    toolPolicies,
    processManager,
    modelRouter,
    aiNotes,
    (ev) => broadcast({ event: "event.appended", data: ev }),
    (session) => {
      broadcast({ event: "session.updated", data: session });
      flushDeferredAutoContinue(session);
    },
    (notesState) => broadcast({ event: "notes.updated", data: notesState }),
    (activity) => broadcast({ event: "session.activity", data: activity }),
  );

  // Merge any duplicate projects pointing at the same folder (e.g. case-variant Windows paths)
  // and ensure the Super Mega Pump self-project exists so users can modify SMP directly.
  try {
    // Built-in "Chats" project: scratch folder for chats with no project context.
    const chatsDir = path.join(paths.homeDir, "chats");
    fs.mkdirSync(chatsDir, { recursive: true });
    store.ensureChatsProject(chatsDir);
  } catch {
    // Non-fatal
  }
  try {
    store.deduplicateProjectsByRootPath();
    store.pruneNoiseSessions();
    if (detectSelfRepoPath()) {
      void ensureSelfProject(store).catch(() => {});
    }
  } catch {
    // Non-fatal
  }

  // Reconcile any orphaned 'running' sessions from an ungraceful crash
  for (const s of store.listSessions()) {
    if (s.status === "running" || s.status === "waiting_input") {
      store.updateSession(s.id, { status: "paused_for_update" });
      // Recover output the provider logged to its own transcript before the stop.
      void runner.recoverFromTranscript(s.id);
    }
  }

  const getAutoResume = (): boolean =>
    store.getSetting("auto_resume_on_boot") === "true";

  const getStatus = (port: number): DaemonStatus => ({
    pid: process.pid,
    port,
    startedAt,
    version: DAEMON_VERSION,
    draining: runner.draining,
    activeSessions: runner.getActiveCount(),
    activeSessionIds: runner.getActiveSessionIds(),
    pausedSessions: runner.getPausedCount(),
    autoResumeOnBoot: getAutoResume(),
  });

  const emitSessionUpdated = (session: Session) =>
    broadcast({ event: "session.updated", data: session });
  const pruneAndBroadcastNoise = (): number => {
    const prunedIds = store.pruneNoiseSessionIds();
    if (prunedIds.length > 0) {
      broadcast({ event: "sessions.pruned", data: { sessionIds: prunedIds } });
    }
    return prunedIds.length;
  };
  const titler = new SessionTitler(store, emitSessionUpdated);
  runner.onTurnCompleted = (sessionId) => titler.onTurnCompleted(sessionId);

  const collector = new MultiToolCollector(store, emitSessionUpdated);
  collector.onSessionImported = (session) => titler.onImported(session);

  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          pid: process.pid,
          version: DAEMON_VERSION,
          startedAt,
          activeSessions: runner.getActiveCount(),
        }),
      );
      return;
    }
    if (req.url === "/shutdown" && req.method === "POST") {
      const auth = req.headers.authorization;
      const provided = auth?.startsWith("Bearer ") ? auth.slice(7) : null;
      if (!timingSafeTokenEqual(provided, token)) {
        res.writeHead(401);
        res.end();
        return;
      }
      if (runner.getActiveCount() > 0) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, reason: "active_sessions" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      setTimeout(() => void close().then(() => process.exit(0)), 50);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  let boundPort = options?.port ?? 47831;

  const handleMethod = async <M extends DaemonMethod>(
    method: M,
    params: DaemonMethodMap[M]["params"],
  ): Promise<DaemonMethodMap[M]["result"]> => {
    switch (method) {
      case "daemon.status":
        return getStatus(boundPort) as DaemonMethodMap[M]["result"];

      case "daemon.setAutoResume": {
        const p = params as DaemonMethodMap["daemon.setAutoResume"]["params"];
        store.setSetting("auto_resume_on_boot", p.enabled ? "true" : "false");
        const st = getStatus(boundPort);
        broadcast({ event: "daemon.status", data: st });
        return st as DaemonMethodMap[M]["result"];
      }

      case "daemon.gracefulDrain": {
        const p = params as DaemonMethodMap["daemon.gracefulDrain"]["params"];
        const pausedSessionIds = await runner.gracefulDrain(p.timeoutMs);
        const st = getStatus(boundPort);
        broadcast({ event: "daemon.status", data: st });
        if (p.restartAfter) {
          setTimeout(() => {
            void close().then(() => process.exit(0));
          }, 250);
        }
        return {
          pausedSessionIds,
          status: st,
        } as DaemonMethodMap[M]["result"];
      }

      case "daemon.resumePaused": {
        const p = params as DaemonMethodMap["daemon.resumePaused"]["params"];
        const resumedSessionIds = await runner.resumePaused(p.sessionIds);
        broadcast({ event: "daemon.status", data: getStatus(boundPort) });
        return { resumedSessionIds } as DaemonMethodMap[M]["result"];
      }

      case "daemon.checkProviders":
        return (await runner.checkProviders()) as DaemonMethodMap[M]["result"];

      case "projects.list":
        return store.listProjects() as DaemonMethodMap[M]["result"];

      case "projects.add": {
        const p = params as DaemonMethodMap["projects.add"]["params"];
        const info = await inspectGitRepo(p.rootPath);
        const proj = store.upsertProject({
          name: p.name ?? info.name,
          rootPath: info.rootPath,
          gitRemote: info.gitRemote,
          defaultBranch: info.defaultBranch,
        });
        try {
          toolPolicies.scanProjectTools(proj.id, proj.rootPath, true);
        } catch {
          // Non-fatal
        }
        try {
          aiNotes.getProjectState(proj.id, true);
        } catch {
          // Non-fatal if project folder has no writable root
        }
        try {
          await collector.scanForProject(proj);
        } catch {
          // Non-fatal if external scraper fails
        }
        // Auto-scan newly added project for logos in the background
        void scanProjectLogos(paths, proj, false).catch(() => {});
        return proj as DaemonMethodMap[M]["result"];
      }

      case "projects.remove": {
        const p = params as DaemonMethodMap["projects.remove"]["params"];
        store.removeProject(p.projectId);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "projects.getOverview": {
        const p = params as DaemonMethodMap["projects.getOverview"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await getCachedOrCollectProjectOverview(
          store,
          processManager,
          project,
          Boolean(p.forceRefresh),
        )) as DaemonMethodMap[M]["result"];
      }

      case "github.listAccounts": {
        return (await listGitHubAccounts()) as DaemonMethodMap[M]["result"];
      }

      case "github.switchAccount": {
        const p = params as DaemonMethodMap["github.switchAccount"]["params"];
        await switchGitHubAccount(p.host, p.login);
        return (await listGitHubAccounts()) as DaemonMethodMap[M]["result"];
      }

      case "projects.getMedia": {
        const p = params as DaemonMethodMap["projects.getMedia"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return collectProjectMedia(store, project) as DaemonMethodMap[M]["result"];
      }

      case "projects.listFileActivity": {
        const p = params as DaemonMethodMap["projects.listFileActivity"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return collectAllFileActivity(store, project) as DaemonMethodMap[M]["result"];
      }

      case "projects.recordFileActivity": {
        const p = params as DaemonMethodMap["projects.recordFileActivity"]["params"];
        store.recordProjectFileActivity(p.projectId, p.relativePath, p.action);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "accounts.list": {
        const p = params as DaemonMethodMap["accounts.list"]["params"];
        return accounts.list(p.provider) as DaemonMethodMap[M]["result"];
      }

      case "accounts.create": {
        const p = params as DaemonMethodMap["accounts.create"]["params"];
        return accounts.create(p) as DaemonMethodMap[M]["result"];
      }

      case "accounts.setDefault": {
        const p = params as DaemonMethodMap["accounts.setDefault"]["params"];
        return accounts.setDefault(p.accountId) as DaemonMethodMap[M]["result"];
      }

      case "accounts.delete": {
        const p = params as DaemonMethodMap["accounts.delete"]["params"];
        accounts.remove(p.accountId);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "sessions.list": {
        const p = params as DaemonMethodMap["sessions.list"]["params"];
        runner.reconcileOrphanedRunningSessions(p.projectId);
        return store.listSessions(p.projectId) as DaemonMethodMap[M]["result"];
      }

      case "sessions.otherChatsStatus": {
        const p = params as DaemonMethodMap["sessions.otherChatsStatus"]["params"];
        const self = store.getSession(p.sessionId);
        if (!self) throw new Error(`Session not found: ${p.sessionId}`);
        const now = Date.now();
        for (const [id, until] of waitingChats) if (until < now) waitingChats.delete(id);
        if (p.markWaiting) waitingChats.set(self.id, now + 45_000);
        else waitingChats.delete(self.id);

        const scope = p.scope ?? "project";
        const projectNames = new Map(store.listProjects().map((pr) => [pr.id, pr.name]));
        const busy: DaemonMethodMap["sessions.otherChatsStatus"]["result"]["busy"] = [];
        const waiting: DaemonMethodMap["sessions.otherChatsStatus"]["result"]["waiting"] = [];
        for (const s of store.listSessions(scope === "project" ? self.projectId : undefined)) {
          if (s.id === self.id) continue;
          // The caller's own side chats / parent are part of the same conversation.
          if (s.parentSessionId === self.id || self.parentSessionId === s.id) continue;
          const working = s.status === "running" || s.status === "paused_for_update";
          if (!working) continue;
          const projectName = projectNames.get(s.projectId) ?? "";
          if (waitingChats.has(s.id)) {
            waiting.push({ id: s.id, title: s.title, projectName });
          } else {
            busy.push({ id: s.id, title: s.title, status: s.status, projectName });
          }
        }
        return { busy, waiting } as DaemonMethodMap[M]["result"];
      }

      case "sessions.create": {
        const p = params as DaemonMethodMap["sessions.create"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const created = store.createSession({
          projectId: project.id,
          folderId: p.folderId ?? null,
          provider: p.provider,
          accountId: p.accountId ?? null,
          title: p.title ?? "New Session",
          cwd: project.rootPath,
          placeAtTop: true,
        });
        if (created.sortOrder > 0) {
          // Siblings were shifted down to make room; push their new order to clients.
          for (const sibling of store.listSessions(project.id)) {
            if (
              sibling.id !== created.id &&
              sibling.folderId === created.folderId &&
              sibling.sortOrder > 1
            ) {
              broadcast({ event: "session.updated", data: sibling });
            }
          }
        }
        broadcast({ event: "session.updated", data: created });
        // Refresh project tool metadata asynchronously so New Chat returns in <1ms
        if (project.id !== CHATS_PROJECT_ID) setImmediate(() => {
          try {
            toolPolicies.scanProjectTools(project.id, project.rootPath, false);
          } catch {
            // Non-fatal
          }
        });
        return created as DaemonMethodMap[M]["result"];
      }

      case "sessions.createSideChat": {
        const p = params as DaemonMethodMap["sessions.createSideChat"]["params"];
        const parent = store.getSession(p.parentSessionId);
        if (!parent) {
          throw new Error(`Parent session not found: ${p.parentSessionId}`);
        }
        const preview = p.seedText.replace(/\s+/g, " ").trim().slice(0, 64);
        const title =
          p.title?.trim() ||
          (preview ? `Side chat: ${preview}` : `Side chat: ${parent.title}`);
        const created = store.createSession({
          projectId: parent.projectId,
          folderId: parent.folderId,
          provider: parent.provider,
          accountId: parent.accountId,
          parentSessionId: parent.id,
          branchedFromSeq: p.branchedFromSeq ?? null,
          title,
          cwd: parent.cwd,
          source: "pump",
          originTool: "pump",
        });
        if (p.seedText.trim()) {
          store.appendEvent(
            created.id,
            p.seedRole === "user" ? "user_message" : "assistant_message",
            {
              text: p.seedText,
              sideChatSeed: true,
              parentSessionId: parent.id,
              branchedFromSeq: p.branchedFromSeq ?? null,
            },
          );
        }
        const fresh = store.getSession(created.id) ?? created;
        broadcast({ event: "session.updated", data: fresh });
        return fresh as DaemonMethodMap[M]["result"];
      }

      case "sessions.star": {
        const p = params as DaemonMethodMap["sessions.star"]["params"];
        const updated = store.updateSession(p.sessionId, { starred: p.starred });
        broadcast({ event: "session.updated", data: updated });
        return updated as DaemonMethodMap[M]["result"];
      }

      case "sessions.rename": {
        const p = params as DaemonMethodMap["sessions.rename"]["params"];
        const trimmed = p.title.trim();
        if (!trimmed) throw new Error("Conversation title cannot be empty");
        const updated = store.updateSession(p.sessionId, {
          title: trimmed.slice(0, 120),
          titleCustom: true,
        });
        broadcast({ event: "session.updated", data: updated });
        return updated as DaemonMethodMap[M]["result"];
      }

      case "sessions.resetTitle": {
        const p = params as DaemonMethodMap["sessions.resetTitle"]["params"];
        const session = store.getSession(p.sessionId);
        if (!session) throw new Error(`Session not found: ${p.sessionId}`);
        const msgs: Array<{ role: "user" | "assistant"; text: string }> = [];
        for (const ev of store.getEvents(session.id)) {
          if (ev.type === "user_message" && typeof ev.payload.text === "string") {
            msgs.push({ role: "user", text: ev.payload.text });
          }
        }
        const updated = store.updateSession(session.id, {
          title: defaultTitleFromMessages(msgs),
          titleCustom: false,
          updatedAt: session.updatedAt,
        });
        // Imported chats get their tool's own title back, if it has one
        if (session.source !== "pump") collector.syncClientMetadata(session.projectId);
        const final = store.getSession(session.id) ?? updated;
        broadcast({ event: "session.updated", data: final });
        return final as DaemonMethodMap[M]["result"];
      }

      case "settings.getChatNaming":
        return titler.getSettings() as DaemonMethodMap[M]["result"];

      case "settings.setChatNaming": {
        const p = params as DaemonMethodMap["settings.setChatNaming"]["params"];
        return titler.setSettings(p) as DaemonMethodMap[M]["result"];
      }

      case "sessions.move": {
        const p = params as DaemonMethodMap["sessions.move"]["params"];
        const updatedList = store.moveAndReorderSessions(
          p.sessionId,
          p.folderId,
          p.orderedSessionIds,
        );
        for (const s of updatedList) {
          broadcast({ event: "session.updated", data: s });
        }
        return updatedList as DaemonMethodMap[M]["result"];
      }

      case "sessions.openInOrigin": {
        const p = params as DaemonMethodMap["sessions.openInOrigin"]["params"];
        const session = store.getSession(p.sessionId);
        if (!session) throw new Error(`Session not found: ${p.sessionId}`);
        return (await openSessionInOriginTool(
          session,
        )) as DaemonMethodMap[M]["result"];
      }

      case "sessions.delete": {
        const p = params as DaemonMethodMap["sessions.delete"]["params"];
        store.deleteSession(p.sessionId);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "folders.list": {
        const p = params as DaemonMethodMap["folders.list"]["params"];
        return store.listFolders(p.projectId) as DaemonMethodMap[M]["result"];
      }

      case "folders.create": {
        const p = params as DaemonMethodMap["folders.create"]["params"];
        return store.createFolder(p) as DaemonMethodMap[M]["result"];
      }

      case "folders.rename": {
        const p = params as DaemonMethodMap["folders.rename"]["params"];
        return store.renameFolder(p.folderId, p.name) as DaemonMethodMap[M]["result"];
      }

      case "folders.delete": {
        const p = params as DaemonMethodMap["folders.delete"]["params"];
        store.deleteFolder(p.folderId);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "import.getSettings":
        return collector.getImportSettings() as DaemonMethodMap[M]["result"];

      case "import.setSettings": {
        const p = params as DaemonMethodMap["import.setSettings"]["params"];
        return (await collector.setImportSettings(p)) as DaemonMethodMap[M]["result"];
      }

      case "import.chatgptExport": {
        const p = params as DaemonMethodMap["import.chatgptExport"]["params"];
        return (await collector.importChatGptExport(
          p.filePath,
        )) as DaemonMethodMap[M]["result"];
      }

      case "collector.scanAll": {
        pruneAndBroadcastNoise();
        const [projRes, chatRes] = await Promise.all([
          collector.scanAllProjects(),
          collector.scanChats(),
        ]);
        return {
          importedCount: projRes.importedCount + chatRes.importedCount,
          updatedCount: projRes.updatedCount + chatRes.updatedCount,
        } as DaemonMethodMap[M]["result"];
      }

      case "collector.scanProject": {
        const p = params as DaemonMethodMap["collector.scanProject"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        pruneAndBroadcastNoise();
        return (await collector.scanForProject(
          project,
        )) as DaemonMethodMap[M]["result"];
      }

      case "collector.discoverProjects":
        return (await collector.discoverExternalProjects()) as DaemonMethodMap[M]["result"];

      case "settings.getSidebarLimit": {
        const raw = store.getSetting("sidebar_history_limit");
        const parsed = raw ? Number.parseInt(raw, 10) : 25;
        return {
          limit: Number.isFinite(parsed) && parsed > 0 ? parsed : 25,
        } as DaemonMethodMap[M]["result"];
      }

      case "settings.setSidebarLimit": {
        const p = params as DaemonMethodMap["settings.setSidebarLimit"]["params"];
        const clamped = Math.max(1, Math.min(500, Math.round(p.limit)));
        store.setSetting("sidebar_history_limit", String(clamped));
        return { limit: clamped } as DaemonMethodMap[M]["result"];
      }

      case "sessions.getEvents": {
        const p = params as DaemonMethodMap["sessions.getEvents"]["params"];
        let session = store.getSession(p.sessionId);
        if (!session) throw new Error(`Session not found: ${p.sessionId}`);
        if (session.status === "running" && !runner.isRunning(session.id)) {
          runner.reconcileOrphanedRunningSessions(session.projectId);
          session = store.getSession(p.sessionId) ?? session;
        }
        if (p.beforeSeq !== undefined || p.limit !== undefined) {
          const page = store.getEventsPage(p.sessionId, {
            afterSeq: p.afterSeq,
            beforeSeq: p.beforeSeq,
            limit: p.limit,
          });
          return {
            session,
            events: page.events,
            hasMoreBefore: page.hasMoreBefore,
          } as DaemonMethodMap[M]["result"];
        }
        const events = store.getEvents(p.sessionId, p.afterSeq ?? 0);
        return {
          session,
          events,
          hasMoreBefore: false,
        } as DaemonMethodMap[M]["result"];
      }

      case "sessions.sendPrompt": {
        const p = params as DaemonMethodMap["sessions.sendPrompt"]["params"];
        lastUserPromptAt.set(p.sessionId, Date.now());
        return (await runner.sendPrompt(
          p.sessionId,
          p.prompt,
          p.permissionMode,
          p.modelId,
          p.images,
        )) as DaemonMethodMap[M]["result"];
      }

      case "sessions.updateQueue": {
        const p = params as DaemonMethodMap["sessions.updateQueue"]["params"];
        return (await runner.updateQueuedPrompt(
          p.sessionId,
          p.action,
          p.itemId,
          p.text,
          p.images,
        )) as DaemonMethodMap[M]["result"];
      }

      case "sessions.setPermissionMode": {
        const p =
          params as DaemonMethodMap["sessions.setPermissionMode"]["params"];
        runner.setPermissionMode(p.sessionId, p.permissionMode);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "sessions.rewind": {
        const p = params as DaemonMethodMap["sessions.rewind"]["params"];
        return (await runner.rewindSession(p)) as DaemonMethodMap[M]["result"];
      }

      case "sessions.respondInput": {
        const p = params as DaemonMethodMap["sessions.respondInput"]["params"];
        runner.respondInput(p.sessionId, p.promptId, p.response, p.approved);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "sessions.pause": {
        const p = params as DaemonMethodMap["sessions.pause"]["params"];
        return (await runner.pauseSession(
          p.sessionId,
          true,
        )) as DaemonMethodMap[M]["result"];
      }

      case "sessions.resume": {
        const p = params as DaemonMethodMap["sessions.resume"]["params"];
        if (p.prompt) lastUserPromptAt.set(p.sessionId, Date.now());
        return (await runner.resumeSession(
          p.sessionId,
          p.prompt,
        )) as DaemonMethodMap[M]["result"];
      }

      case "sessions.abort": {
        const p = params as DaemonMethodMap["sessions.abort"]["params"];
        return runner.abortSession(p.sessionId) as DaemonMethodMap[M]["result"];
      }

      case "chats.search": {
        const p = params as DaemonMethodMap["chats.search"]["params"];
        const caller = p.callerSessionId ? store.getSession(p.callerSessionId) : null;
        const projectId = p.scope === "all" || !caller ? undefined : caller.projectId;
        const limit = Math.max(1, Math.min(p.limit ?? 15, 50));
        const projectNames = new Map(store.listProjects().map((pr) => [pr.id, pr.name]));
        const words = p.query
          .split(/\s+/)
          .map((w) => w.replace(/["*^():]/g, "").trim())
          .filter((w) => w.length > 0)
          .slice(0, 12);
        const seen = new Set<string>(caller ? [caller.id] : []);
        const out: DaemonMethodMap["chats.search"]["result"] = [];
        const add = (r: { sessionId: string; projectId: string; title: string; snippet: string; updatedAt: number }) => {
          if (seen.has(r.sessionId) || out.length >= limit) return;
          seen.add(r.sessionId);
          out.push({ ...r, projectName: projectNames.get(r.projectId) ?? "" });
        };
        if (words.length > 0) {
          // All words first, then any word.
          const quoted = words.map((w) => `"${w}"`);
          for (const r of store.searchSessions(quoted.join(" "), projectId)) add(r);
          if (out.length < limit && words.length > 1) {
            for (const r of store.searchSessions(quoted.join(" OR "), projectId)) add(r);
          }
          // Titles (covers chats with no indexed text, e.g. ChatGPT catalog entries).
          const lw = words.map((w) => w.toLowerCase());
          for (const s of store.listSessions(projectId)) {
            if (out.length >= limit) break;
            const t = s.title.toLowerCase();
            if (lw.every((w) => t.includes(w))) {
              add({ sessionId: s.id, projectId: s.projectId, title: s.title, snippet: "", updatedAt: s.updatedAt });
            }
          }
        }
        return out as DaemonMethodMap[M]["result"];
      }

      case "chats.read": {
        const p = params as DaemonMethodMap["chats.read"]["params"];
        const target = store.getSession(p.sessionId);
        if (!target) throw new Error(`Chat not found: ${p.sessionId}`);
        const project = store.getProject(target.projectId);
        const projectName = project?.name ?? "";
        const externalUrl =
          target.externalSessionId?.startsWith("chatgpt:") &&
          /^chatgpt:[A-Za-z0-9-]{8,64}$/.test(target.externalSessionId)
            ? `https://chatgpt.com/c/${target.externalSessionId.slice(8)}`
            : undefined;
        const all = store
          .getEvents(target.id)
          .filter((ev) => ev.type === "user_message" || ev.type === "assistant_message")
          .map((ev) => ({
            role: (ev.type === "user_message" ? "user" : "assistant") as "user" | "assistant",
            text: String(ev.payload.text ?? "").trim(),
            at: ev.createdAt,
          }))
          .filter((m) => m.text.length > 0);
        const max = Math.max(1, Math.min(p.maxMessages ?? 60, 400));
        let budget = 80_000;
        const picked: typeof all = [];
        for (let i = all.length - 1; i >= 0 && picked.length < max && budget > 0; i--) {
          const m = all[i]!;
          const text = m.text.length > 6000 ? `${m.text.slice(0, 6000)}\n…[truncated]` : m.text;
          budget -= text.length;
          picked.unshift({ ...m, text });
        }

        const caller = p.callerSessionId ? store.getSession(p.callerSessionId) : null;
        if (caller && caller.id !== target.id) {
          // One card per referenced chat per turn.
          const events = store.getEvents(caller.id);
          let alreadyShown = false;
          for (let i = events.length - 1; i >= 0; i--) {
            const ev = events[i]!;
            if (ev.type === "user_message") break;
            if (ev.type === "chat_reference" && ev.payload.sessionId === target.id) {
              alreadyShown = true;
              break;
            }
          }
          if (!alreadyShown) {
            const payload: ChatReferencePayload = {
              sessionId: target.id,
              title: target.title,
              projectId: target.projectId,
              projectName,
              sameProject: caller.projectId === target.projectId,
              ...(externalUrl ? { externalUrl } : {}),
            };
            const ev = store.appendEvent(caller.id, "chat_reference", { ...payload });
            broadcast({ event: "event.appended", data: ev });
          }
        }

        return {
          sessionId: target.id,
          title: target.title,
          projectId: target.projectId,
          projectName,
          updatedAt: target.updatedAt,
          ...(externalUrl ? { externalUrl } : {}),
          totalMessages: all.length,
          messages: picked,
        } as DaemonMethodMap[M]["result"];
      }

      case "sessions.search": {
        const p = params as DaemonMethodMap["sessions.search"]["params"];
        return store.searchSessions(
          p.query,
          p.projectId,
        ) as DaemonMethodMap[M]["result"];
      }

      case "git.changes": {
        const p = params as DaemonMethodMap["git.changes"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const session = p.sessionId ? store.getSession(p.sessionId) : null;
        return (await getProjectChanges(
          project.id,
          project.rootPath,
          session?.touchedFiles ?? [],
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.diff": {
        const p = params as DaemonMethodMap["git.diff"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await getFileDiff(
          project.rootPath,
          p.filePath,
          p.staged,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.stage": {
        const p = params as DaemonMethodMap["git.stage"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        await stageFiles(project.rootPath, p.paths);
        return (await getProjectChanges(
          project.id,
          project.rootPath,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.unstage": {
        const p = params as DaemonMethodMap["git.unstage"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        await unstageFiles(project.rootPath, p.paths);
        return (await getProjectChanges(
          project.id,
          project.rootPath,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.quickReview": {
        const p = params as DaemonMethodMap["git.quickReview"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await runQuickReview(
          project.id,
          project.rootPath,
          p.verifyCommand,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.createPr": {
        const p = params as DaemonMethodMap["git.createPr"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await createGitHubPr(
          project.rootPath,
          p.title,
          p.body,
          p.draft,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.workflow": {
        const p = params as DaemonMethodMap["git.workflow"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await getGitWorkflow(
          project.id,
          project.rootPath,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.publish": {
        const p = params as DaemonMethodMap["git.publish"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await publishChanges(
          project.rootPath,
          p.mode === "pr" ? "pr" : "push",
          p.message,
          p.branchName,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.branchDetail": {
        const p = params as DaemonMethodMap["git.branchDetail"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await getBranchDetail(
          project.rootPath,
          p.branch,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.createBranchPr": {
        const p = params as DaemonMethodMap["git.createBranchPr"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await createBranchPr(
          project.rootPath,
          p.branch,
          p.title,
          p.body,
        )) as DaemonMethodMap[M]["result"];
      }

      case "git.mergePr": {
        const p = params as DaemonMethodMap["git.mergePr"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await mergePr(
          project.rootPath,
          p.number,
          p.method,
        )) as DaemonMethodMap[M]["result"];
      }

      case "pty.create": {
        const p = params as DaemonMethodMap["pty.create"]["params"];
        const account = p.accountId ? store.getAccount(p.accountId) : null;
        const env = account
          ? accounts.resolveEnv(account.provider, account)
          : process.env;
        const ptyId = ptyManager.create({
          cwd: p.cwd,
          cols: p.cols,
          rows: p.rows,
          env,
          command: p.command,
          onData: (id, chunk) =>
            broadcast({ event: "pty.data", data: { ptyId: id, chunk } }),
          onExit: (id, exitCode) =>
            broadcast({ event: "pty.exit", data: { ptyId: id, exitCode } }),
        });
        return { ptyId } as DaemonMethodMap[M]["result"];
      }

      case "pty.write": {
        const p = params as DaemonMethodMap["pty.write"]["params"];
        ptyManager.write(p.ptyId, p.data);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "pty.resize": {
        const p = params as DaemonMethodMap["pty.resize"]["params"];
        ptyManager.resize(p.ptyId, p.cols, p.rows);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "pty.kill": {
        const p = params as DaemonMethodMap["pty.kill"]["params"];
        ptyManager.kill(p.ptyId);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "tools.catalog": {
        const p = params as DaemonMethodMap["tools.catalog"]["params"];
        return (await toolPolicies.getCatalog(
          Boolean(p.refresh),
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.getPolicy": {
        const p = params as DaemonMethodMap["tools.getPolicy"]["params"];
        if (p.rescan && p.projectId) {
          const proj = store.getProject(p.projectId);
          if (proj) toolPolicies.scanProjectTools(proj.id, proj.rootPath, true);
        }
        return (await toolPolicies.getEffectivePolicy(
          p.sessionId,
          p.projectId,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.setGlobal": {
        const p = params as DaemonMethodMap["tools.setGlobal"]["params"];
        return (await toolPolicies.setGlobal(
          p.toolId,
          p.enabled,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.setSessionOverride": {
        const p = params as DaemonMethodMap["tools.setSessionOverride"]["params"];
        return (await toolPolicies.setSessionOverride(
          p.sessionId,
          p.toolId,
          p.enabled,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.resetSession": {
        const p = params as DaemonMethodMap["tools.resetSession"]["params"];
        return (await toolPolicies.resetSession(
          p.sessionId,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.addCustomCli": {
        const p = params as DaemonMethodMap["tools.addCustomCli"]["params"];
        return (await toolPolicies.addCustomCli(
          p,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.removeCustomCli": {
        const p = params as DaemonMethodMap["tools.removeCustomCli"]["params"];
        return (await toolPolicies.removeCustomTool(
          p.toolId,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.addMcpServer": {
        const p = params as DaemonMethodMap["tools.addMcpServer"]["params"];
        return (await toolPolicies.addCustomMcp(
          p,
        )) as DaemonMethodMap[M]["result"];
      }

      case "tools.removeMcpServer": {
        const p = params as DaemonMethodMap["tools.removeMcpServer"]["params"];
        return (await toolPolicies.removeCustomTool(
          p.toolId,
        )) as DaemonMethodMap[M]["result"];
      }

      case "processes.shortcuts": {
        const p = params as DaemonMethodMap["processes.shortcuts"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return (await detectProjectRunners(
          project.id,
          project.rootPath,
        )) as DaemonMethodMap[M]["result"];
      }

      case "processes.list": {
        const p = params as DaemonMethodMap["processes.list"]["params"];
        return processManager.list(p.projectId) as DaemonMethodMap[M]["result"];
      }

      case "processes.logs": {
        const p = params as DaemonMethodMap["processes.logs"]["params"];
        return processManager.getLogs(p.processId) as DaemonMethodMap[M]["result"];
      }

      case "processes.start": {
        const p = params as DaemonMethodMap["processes.start"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const session = p.sessionId ? store.getSession(p.sessionId) : null;
        store.recordProjectRun(
          project.id,
          [p.command, ...(p.args ?? [])].join(" ").trim(),
          p.label ?? null,
          p.runnerKind ?? null,
        );
        return processManager.start({
          projectId: project.id,
          cwd: project.rootPath,
          command: p.command,
          args: p.args,
          label: p.label,
          runnerKind: p.runnerKind,
          category: p.category,
          sessionId: session?.id ?? null,
          sessionTitle: session?.title ?? null,
        }) as DaemonMethodMap[M]["result"];
      }

      case "processes.stop": {
        const p = params as DaemonMethodMap["processes.stop"]["params"];
        return (await processManager.stop(
          p.processId,
        )) as DaemonMethodMap[M]["result"];
      }

      case "processes.restart": {
        const p = params as DaemonMethodMap["processes.restart"]["params"];
        return (await processManager.restart(
          p.processId,
        )) as DaemonMethodMap[M]["result"];
      }

      case "processes.dismissNotice": {
        const p = params as DaemonMethodMap["processes.dismissNotice"]["params"];
        return processManager.dismissNotice(
          p.processId,
        ) as DaemonMethodMap[M]["result"];
      }

      case "processes.setContinuedSession": {
        const p = params as DaemonMethodMap["processes.setContinuedSession"]["params"];
        const session = store.getSession(p.sessionId);
        return processManager.setContinuedSession(
          p.processId,
          p.sessionId,
          p.sessionTitle ?? session?.title ?? null,
        ) as DaemonMethodMap[M]["result"];
      }

      case "processes.remove": {
        const p = params as DaemonMethodMap["processes.remove"]["params"];
        const removed = (p.processIds ?? []).filter((id) =>
          processManager.removeFinished(id),
        );
        return { removed } as DaemonMethodMap[M]["result"];
      }

      case "processes.clearExited": {
        const p = params as DaemonMethodMap["processes.clearExited"]["params"];
        processManager.clearExited(p.projectId);
        return { ok: true } as DaemonMethodMap[M]["result"];
      }

      case "processes.external": {
        const p = params as DaemonMethodMap["processes.external"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const runners = await detectProjectRunners(project.id, project.rootPath);
        return (await detectExternalServers({
          rootPath: project.rootPath,
          shortcuts: runners.shortcuts,
          managedPids: processManager
            .list()
            .filter((m) => m.status === "running" && m.pid != null)
            .map((m) => m.pid as number),
        })) as DaemonMethodMap[M]["result"];
      }

      case "processes.stopExternal": {
        const p = params as DaemonMethodMap["processes.stopExternal"]["params"];
        return { ok: await stopExternalServer(p.stopPid) } as DaemonMethodMap[M]["result"];
      }

      case "models.catalog":
        return modelRouter.getCatalog() as DaemonMethodMap[M]["result"];

      case "models.listTasks":
        return modelRouter.listTasks() as DaemonMethodMap[M]["result"];

      case "models.updateTask": {
        const p = params as DaemonMethodMap["models.updateTask"]["params"];
        return modelRouter.updateTask(p) as DaemonMethodMap[M]["result"];
      }

      case "models.addTask": {
        const p = params as DaemonMethodMap["models.addTask"]["params"];
        return modelRouter.addTask(p) as DaemonMethodMap[M]["result"];
      }

      case "models.removeTask": {
        const p = params as DaemonMethodMap["models.removeTask"]["params"];
        return modelRouter.removeTask(p.taskId) as DaemonMethodMap[M]["result"];
      }

      case "models.listPlans": {
        const cliStatuses = await runner.checkProviders();
        return modelRouter.listPlans(cliStatuses) as DaemonMethodMap[M]["result"];
      }

      case "providers.installCli": {
        const p = params as DaemonMethodMap["providers.installCli"]["params"];
        return (await installProviderCli(p.provider)) as DaemonMethodMap[M]["result"];
      }

      case "models.refreshPlans": {
        const cliStatuses = await runner.checkProviders();
        return (await modelRouter.refreshPlanUsage(
          cliStatuses,
        )) as DaemonMethodMap[M]["result"];
      }

      case "models.updatePlan": {
        const p = params as DaemonMethodMap["models.updatePlan"]["params"];
        const cliStatuses = await runner.checkProviders();
        return modelRouter.updatePlan(p, cliStatuses) as DaemonMethodMap[M]["result"];
      }

      case "imagegen.getSettings":
        return (await imageGenSettings()) as DaemonMethodMap[M]["result"];

      case "imagegen.setSettings": {
        const p = params as DaemonMethodMap["imagegen.setSettings"]["params"];
        if (p.tool && isImageTool(p.tool)) store.setSetting("image_tool", p.tool);
        return (await imageGenSettings()) as DaemonMethodMap[M]["result"];
      }

      case "models.listFallbackGroups":
        return modelRouter.listFallbackGroups() as DaemonMethodMap[M]["result"];

      case "models.saveFallbackGroups": {
        const p = params as DaemonMethodMap["models.saveFallbackGroups"]["params"];
        return modelRouter.saveFallbackGroups(p.groups) as DaemonMethodMap[M]["result"];
      }

      case "models.estimateCost": {
        const p = params as DaemonMethodMap["models.estimateCost"]["params"];
        const cliStatuses = await runner.checkProviders();
        return modelRouter.estimateCost(
          cliStatuses,
          p.draftAssignments,
        ) as DaemonMethodMap[M]["result"];
      }

      case "notes.getProject": {
        const p = params as DaemonMethodMap["notes.getProject"]["params"];
        return aiNotes.getProjectState(
          p.projectId,
          Boolean(p.rescan),
        ) as DaemonMethodMap[M]["result"];
      }

      case "notes.regenerate": {
        const p = params as DaemonMethodMap["notes.regenerate"]["params"];
        const state = aiNotes.regenerateNotes(p.projectId);
        broadcast({ event: "notes.updated", data: state });
        return state as DaemonMethodMap[M]["result"];
      }

      case "notes.proposeChange": {
        const p = params as DaemonMethodMap["notes.proposeChange"]["params"];
        return aiNotes.proposeChange(
          p.projectId,
          p.requestText,
        ) as DaemonMethodMap[M]["result"];
      }

      case "notes.applyChange": {
        const p = params as DaemonMethodMap["notes.applyChange"]["params"];
        const state = aiNotes.applyChange(p);
        broadcast({ event: "notes.updated", data: state });
        return state as DaemonMethodMap[M]["result"];
      }

      case "notes.toggleRule": {
        const p = params as DaemonMethodMap["notes.toggleRule"]["params"];
        const state = aiNotes.toggleRule(p.projectId, p.ruleId, p.active);
        broadcast({ event: "notes.updated", data: state });
        return state as DaemonMethodMap[M]["result"];
      }

      case "notes.removeRule": {
        const p = params as DaemonMethodMap["notes.removeRule"]["params"];
        const state = aiNotes.removeRule(p.projectId, p.ruleId);
        broadcast({ event: "notes.updated", data: state });
        return state as DaemonMethodMap[M]["result"];
      }

      case "audio.transcribe": {
        const p = params as DaemonMethodMap["audio.transcribe"]["params"];
        const res = await transcribeAndClean({
          store,
          router: modelRouter,
          homeDir: paths.homeDir,
          tmpDir: path.join(paths.homeDir, "tmp"),
          audioBase64: p.audioBase64,
          mimeType: p.mimeType,
          context: p.context,
          interim: p.interim,
        });
        if (res.text && !p.interim) {
          const audioModel = modelRouter.getModelForTask("task:audio_transcription");
          store.recordUsage({
            taskId: "task:audio_transcription",
            provider: audioModel?.provider ?? "codex",
            modelId: audioModel?.id ?? "local:whisper",
            tokensUsed: Math.max(10, Math.round(res.text.length / 4)),
            costUsd: 0,
          });
        }
        return res as DaemonMethodMap[M]["result"];
      }

      case "dictation.getStatus":
        return getDictationStatus(store, paths.homeDir, modelRouter) as DaemonMethodMap[M]["result"];

      case "dictation.setSettings": {
        const p = params as DaemonMethodMap["dictation.setSettings"]["params"];
        const before = getDictationSettings(store).whisperModel;
        const after = setDictationSettings(store, p);
        if (after.whisperModel !== before) installDictationModel(store, paths.homeDir);
        return getDictationStatus(store, paths.homeDir, modelRouter) as DaemonMethodMap[M]["result"];
      }

      case "dictation.install": {
        const p = params as DaemonMethodMap["dictation.install"]["params"];
        installDictationModel(store, paths.homeDir, p.model);
        return getDictationStatus(store, paths.homeDir, modelRouter) as DaemonMethodMap[M]["result"];
      }

      case "self.getRepoInfo": {
        const existing = store.getSelfProject();
        return {
          repoPath: existing?.rootPath ?? detectSelfRepoPath(),
          project: existing,
        } as DaemonMethodMap[M]["result"];
      }

      case "self.ensureProject": {
        const p = params as DaemonMethodMap["self.ensureProject"]["params"];
        const proj = await ensureSelfProject(store, p.customPath);
        try {
          toolPolicies.scanProjectTools(proj.id, proj.rootPath, true);
        } catch {
          // Non-fatal
        }
        try {
          aiNotes.getProjectState(proj.id, true);
        } catch {
          // Non-fatal
        }
        return proj as DaemonMethodMap[M]["result"];
      }

      case "fs.listDir": {
        const p = params as DaemonMethodMap["fs.listDir"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const root = path.resolve(project.rootPath);
        const rel = (p.relativePath ?? "").replace(/^[\\/]+/, "");
        const target = rel ? path.resolve(root, rel) : root;
        const rootLower = root.toLowerCase();
        const targetLower = target.toLowerCase();
        if (
          targetLower !== rootLower &&
          !targetLower.startsWith(rootLower + path.sep)
        ) {
          throw new Error("Path escapes project root");
        }
        const dirents = await fs.promises.readdir(target, {
          withFileTypes: true,
        });
        const entries = dirents.map((d) => {
          const full = path.join(target, d.name);
          const relPath = path.relative(root, full).replaceAll("\\", "/");
          // Symlinks / junctions (e.g. pnpm's node_modules) report as neither
          // file nor directory: follow them to find out what they point to.
          let isDir = d.isDirectory();
          if (!isDir && d.isSymbolicLink()) {
            try {
              isDir = fs.statSync(full).isDirectory();
            } catch {
              isDir = false;
            }
          }
          return {
            name: d.name,
            relativePath: relPath,
            kind: isDir ? ("directory" as const) : ("file" as const),
          };
        });
        entries.sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
        });
        return {
          rootPath: root,
          relativePath: rel.replaceAll("\\", "/"),
          entries,
        } as DaemonMethodMap[M]["result"];
      }

      case "fs.readFile": {
        const p = params as DaemonMethodMap["fs.readFile"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const root = path.resolve(project.rootPath);
        const rel = p.relativePath.replace(/^[\\/]+/, "");
        const target = path.resolve(root, rel);
        const rootLower = root.toLowerCase();
        const targetLower = target.toLowerCase();
        if (
          targetLower !== rootLower &&
          !targetLower.startsWith(rootLower + path.sep)
        ) {
          throw new Error("Path escapes project root");
        }
        const st = await fs.promises.stat(target);
        if (!st.isFile()) {
          throw new Error("Target is not a file");
        }
        const MAX_BYTES = 512 * 1024;
        const truncated = st.size > MAX_BYTES;
        const fd = await fs.promises.open(target, "r");
        try {
          const readLen = Math.min(st.size, MAX_BYTES);
          const buf = Buffer.alloc(readLen);
          if (readLen > 0) {
            await fd.read(buf, 0, readLen, 0);
          }
          const probeLen = Math.min(buf.length, 4096);
          let isBinary = false;
          for (let i = 0; i < probeLen; i++) {
            if (buf[i] === 0) {
              isBinary = true;
              break;
            }
          }
          return {
            projectId: project.id,
            relativePath: path.relative(root, target).replaceAll("\\", "/"),
            absolutePath: target,
            content: isBinary ? "" : buf.toString("utf8"),
            size: st.size,
            isBinary,
            truncated,
          } as DaemonMethodMap[M]["result"];
        } finally {
          await fd.close();
        }
      }

      case "fs.writeFile": {
        const p = params as DaemonMethodMap["fs.writeFile"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const root = path.resolve(project.rootPath);
        const rel = p.relativePath.replace(/^[\\/]+/, "");
        const target = path.resolve(root, rel);
        const rootLower = root.toLowerCase();
        const targetLower = target.toLowerCase();
        if (
          targetLower !== rootLower &&
          !targetLower.startsWith(rootLower + path.sep)
        ) {
          throw new Error("Path escapes project root");
        }
        await fs.promises.writeFile(target, p.content, "utf8");
        const st = await fs.promises.stat(target);
        return { ok: true, size: st.size } as DaemonMethodMap[M]["result"];
      }

      case "issues.list": {
        const p = params as DaemonMethodMap["issues.list"]["params"];
        return (await listGitHubIssues(p)) as DaemonMethodMap[M]["result"];
      }

      case "issues.create": {
        const p = params as DaemonMethodMap["issues.create"]["params"];
        return (await createGitHubIssue(p)) as DaemonMethodMap[M]["result"];
      }

      case "issues.updateState": {
        const p = params as DaemonMethodMap["issues.updateState"]["params"];
        return (await updateGitHubIssueState(p)) as DaemonMethodMap[M]["result"];
      }

      case "logos.listAll": {
        return listAllProjectLogos(
          paths,
          store.listProjects(),
        ) as DaemonMethodMap[M]["result"];
      }

      case "logos.scan": {
        const p = params as DaemonMethodMap["logos.scan"]["params"];
        const allProjects = store
          .listProjects()
          .filter((proj) => proj.id !== CHATS_PROJECT_ID);
        const targets = p.projectId
          ? allProjects.filter((proj) => proj.id === p.projectId)
          : allProjects;
        let scannedCount = 0;
        for (const proj of targets) {
          try {
            await scanProjectLogos(paths, proj, targets.length <= 3);
            scannedCount++;
          } catch {
            // Skip unreadable project
          }
        }
        return {
          scannedCount,
          logosByProject: listAllProjectLogos(paths, allProjects),
        } as DaemonMethodMap[M]["result"];
      }

      case "logos.listProjectImages": {
        const p = params as DaemonMethodMap["logos.listProjectImages"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        return {
          images: listProjectImagesForPicker(project, p.query),
        } as DaemonMethodMap[M]["result"];
      }

      case "logos.select": {
        const p = params as DaemonMethodMap["logos.select"]["params"];
        const project = store.getProject(p.projectId);
        if (!project) throw new Error(`Project not found: ${p.projectId}`);
        const view = selectProjectLogo(paths, project, p);
        return {
          projectId: project.id,
          ...view,
        } as DaemonMethodMap[M]["result"];
      }
    }
  };

  const listenOnPort = (portToTry: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address();
        resolve(addr && typeof addr === "object" ? addr.port : portToTry);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(portToTry, "127.0.0.1");
    });

  try {
    boundPort = await listenOnPort(boundPort);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EADDRINUSE" && boundPort !== 0) {
      boundPort = await listenOnPort(0);
    } else {
      throw err;
    }
  }

  const wss = new WebSocketServer({ server });
  const browserBridge = new BrowserBridge();

  wss.on("connection", (ws, req) => {
    if (!isAllowedWsOrigin(req.headers.origin)) {
      ws.close(4003, "Forbidden origin");
      return;
    }
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const reqToken = reqUrl.searchParams.get("token");
    if (!timingSafeTokenEqual(reqToken, token)) {
      ws.close(4001, "Unauthorized");
      return;
    }

    if (reqUrl.pathname === "/browser") {
      browserBridge.attach(ws, reqUrl.searchParams.get("role"));
      return;
    }

    clients.add(ws);
    ws.send(
      JSON.stringify({
        event: "daemon.status",
        data: getStatus(boundPort),
      } satisfies DaemonBroadcast),
    );
    // Replay current live activity banners for active runs so a reloading or
    // reconnecting client immediately shows the real model/label/timer instead of
    // falling back to a generic "Thinking..." placeholder.
    for (const activity of runner.getActiveActivities()) {
      ws.send(
        JSON.stringify({
          event: "session.activity",
          data: activity,
        } satisfies DaemonBroadcast),
      );
    }

    ws.on("message", async (raw) => {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }

      const validated = RpcEnvelopeSchema.safeParse(parsedJson);
      if (!validated.success) {
        const fallbackId =
          parsedJson && typeof parsedJson === "object" && "id" in parsedJson
            ? String((parsedJson as { id: unknown }).id)
            : "unknown";
        const errMsg: RpcErrorEnvelope = {
          id: fallbackId,
          ok: false,
          error: {
            code: "INVALID_REQUEST",
            message: validated.error.issues[0]?.message ?? "Invalid RPC envelope",
          },
        };
        ws.send(JSON.stringify(errMsg));
        return;
      }

      const reqMsg = validated.data as RpcRequestEnvelope;

      try {
        const result = await handleMethod(reqMsg.method, reqMsg.params);
        const resMsg: RpcResponseEnvelope = {
          id: reqMsg.id,
          ok: true,
          result,
        };
        ws.send(JSON.stringify(resMsg));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const errMsg: RpcErrorEnvelope = {
          id: reqMsg.id,
          ok: false,
          error: { code: "RPC_ERROR", message },
        };
        ws.send(JSON.stringify(errMsg));
      }
    });

    ws.on("close", () => {
      clients.delete(ws);
    });
  });

  const statePayload: DaemonStateFile = {
    pid: process.pid,
    port: boundPort,
    token,
    startedAt,
    version: DAEMON_VERSION,
  };
  fs.writeFileSync(
    paths.daemonStatePath,
    JSON.stringify(statePayload, null, 2),
    { mode: 0o600 },
  );

  // Defer background housekeeping & file watchers until after initial UI RPCs
  // (projects.list, sessions.list, fs.listDir) have completed so startup stays instant.
  setTimeout(() => {
    try {
      pruneAndBroadcastNoise();
    } catch {
      // Non-fatal
    }
    void toolPolicies.getCatalog(true);
    if (options?.enableCollector !== false) {
      // Sync authoritative Antigravity/Codex titles & timestamps immediately (<5ms)
      try {
        collector.syncClientMetadata();
      } catch {
        // Non-fatal
      }
      collector.start();
      setTimeout(() => {
        void collector
          .scanAllProjects()
          .catch(() => {
            // Non-fatal
          })
          .then(() => collector.scanChats())
          .catch(() => {
            // Non-fatal
          });
      }, 2500);
    }
    // Pre-process all project overview stats in the background so clicking any project is instant
    setTimeout(() => {
      void prewarmAllProjectOverviews(store, processManager).catch(() => {});
    }, 3500);
    setInterval(() => {
      void prewarmAllProjectOverviews(store, processManager).catch(() => {});
    }, 5 * 60_000);
  }, 1200);

  if (getAutoResume() && runner.getPausedCount() > 0) {
    void runner.resumePaused();
  }

  const close = async (): Promise<void> => {
    browserBridge.close();
    await collector.stop();
    await processManager.stopAll();
    ptyManager.killAll();
    for (const ws of clients) {
      ws.terminate();
    }
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      const raw = fs.readFileSync(paths.daemonStatePath, "utf8");
      const current = JSON.parse(raw) as DaemonStateFile;
      if (current.pid === process.pid) {
        fs.unlinkSync(paths.daemonStatePath);
      }
    } catch {
      // Ignore cleanup errors
    }
    database.close();
  };

  return {
    port: boundPort,
    token,
    paths,
    close,
  };
}
