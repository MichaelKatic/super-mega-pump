import crypto from "node:crypto";
import { asc, and, desc, eq, gt, gte, like, lt } from "drizzle-orm";
import { CHATS_PROJECT_ID } from "@pump/shared";
import type {
  AccountProfile,
  AiNoteRule,
  JournalEvent,
  NormalizedEventType,
  OriginTool,
  Project,
  ProjectFolder,
  ProviderId,
  QueuedPromptItem,
  Session,
  SessionSource,
  SessionStatus,
  TaskModelRule,
} from "@pump/shared";
import type { PumpDatabase } from "./database.js";
import {
  INTERNAL_HELPER_PROMPT_PREFIXES,
  isInternalHelperPrompt,
} from "../collector/noiseFilter.js";
import {
  accounts,
  aiNoteReferences,
  aiNoteRules,
  customTools,
  projectFolders,
  projects,
  projectToolUsage,
  providerPlans,
  sessionEvents,
  sessions,
  settings,
  taskModelRules,
  toolPolicies,
  usageLedger,
} from "./schema.js";

function parseQueuedPrompts(raw: string | null): QueuedPromptItem[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (x): x is QueuedPromptItem =>
              Boolean(x) &&
              typeof x === "object" &&
              typeof (x as QueuedPromptItem).id === "string" &&
              typeof (x as QueuedPromptItem).text === "string",
          )
          .map((x) => ({
            id: x.id,
            text: x.text,
            ...(Array.isArray(x.images) && x.images.length > 0
              ? { images: x.images }
              : {}),
            createdAt: typeof x.createdAt === "number" ? x.createdAt : 0,
          }));
      }
    } catch {
      // fall back to legacy plain string
    }
  }
  return [{ id: "legacy-0", text: raw, createdAt: 0 }];
}

function serializeQueuedPrompts(items: QueuedPromptItem[]): string | null {
  const cleaned = items.filter(
    (i) => i.text.trim().length > 0 || (i.images && i.images.length > 0),
  );
  if (cleaned.length === 0) return null;
  return JSON.stringify(cleaned);
}

function mapSessionRow(row: typeof sessions.$inferSelect): Session {
  let touchedFiles: string[] = [];
  try {
    const parsed = JSON.parse(row.touchedFilesJson);
    if (Array.isArray(parsed)) {
      touchedFiles = parsed.filter((x): x is string => typeof x === "string");
    }
  } catch {
    touchedFiles = [];
  }
  const queuedPrompts = parseQueuedPrompts(row.queuedPrompt);

  return {
    id: row.id,
    projectId: row.projectId,
    folderId: row.folderId,
    provider: row.provider as ProviderId,
    accountId: row.accountId,
    title: row.title,
    titleCustom: Boolean(row.titleCustom),
    cwd: row.cwd,
    externalSessionId: row.externalSessionId,
    source: row.source as SessionSource,
    originTool: (row.originTool || "pump") as OriginTool,
    originMetadataPath: row.originMetadataPath,
    starred: Boolean(row.starred),
    sortOrder: row.sortOrder,
    parentSessionId: row.parentSessionId ?? null,
    branchedFromSeq: row.branchedFromSeq ?? null,
    isRevertedBranch:
      row.title.startsWith("Reverted:") ||
      row.title.startsWith("Reverted branch:"),
    status: row.status as SessionStatus,
    lastEventSeq: row.lastEventSeq,
    queuedPrompt: queuedPrompts[0]?.text ?? null,
    queuedPrompts,
    touchedFiles,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PumpStore {
  constructor(private readonly database: PumpDatabase) {}

  getSetting(key: string): string | null {
    const row = this.database.db
      .select()
      .from(settings)
      .where(eq(settings.key, key))
      .get();
    return row?.value ?? null;
  }

  /** True if a cross-tool imported chat continues in this Claude CLI session id. */
  isContinuationSessionId(externalSessionId: string): boolean {
    if (!externalSessionId) return false;
    const row = this.database.db
      .select()
      .from(settings)
      .where(
        and(
          like(settings.key, "pump_continuation_id:%"),
          eq(settings.value, externalSessionId),
        ),
      )
      .get();
    return Boolean(row);
  }

  setSetting(key: string, value: string): void {
    this.database.db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({
        target: settings.key,
        set: { value },
      })
      .run();
  }

  listProjects(): Project[] {
    const allProjects = this.database.db.select().from(projects).all();
    const maxByProject = new Map<string, number>();
    const aggRows = this.database.sqlite
      .prepare(
        "SELECT project_id AS projectId, MAX(updated_at) AS maxUpdatedAt FROM sessions GROUP BY project_id",
      )
      .all() as Array<{ projectId: string; maxUpdatedAt: number | null }>;
    for (const r of aggRows) {
      if (r.projectId && typeof r.maxUpdatedAt === "number") {
        maxByProject.set(r.projectId, r.maxUpdatedAt);
      }
    }
    return allProjects
      .map((p) => {
        const latestSession = maxByProject.get(p.id) ?? 0;
        return latestSession > p.updatedAt
          ? { ...p, updatedAt: latestSession }
          : p;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  touchProjectActivity(projectId: string, timestamp: number): void {
    this.database.sqlite
      .prepare(
        "UPDATE projects SET updated_at = MAX(updated_at, ?) WHERE id = ?",
      )
      .run(timestamp, projectId);
  }

  getProject(id: string): Project | null {
    return (
      this.database.db
        .select()
        .from(projects)
        .where(eq(projects.id, id))
        .get() ?? null
    );
  }

  upsertProject(input: {
    name: string;
    rootPath: string;
    gitRemote?: string | null;
    defaultBranch?: string | null;
    isSelfRepo?: boolean;
  }): Project {
    const normalizePathKey = (p: string) => {
      const trimmed = p.replace(/[\\/]+$/, "");
      return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
    };
    const targetKey = normalizePathKey(input.rootPath);
    const allExisting = this.database.db.select().from(projects).all();
    const existing =
      allExisting.find((p) => normalizePathKey(p.rootPath) === targetKey) ??
      null;
    const now = Date.now();
    if (existing) {
      const nextIsSelf = input.isSelfRepo ?? existing.isSelfRepo;
      const cleanName = nextIsSelf
        ? "Super Mega Pump"
        : input.name;
      this.database.db
        .update(projects)
        .set({
          name: cleanName,
          gitRemote: input.gitRemote ?? existing.gitRemote,
          defaultBranch: input.defaultBranch ?? existing.defaultBranch,
          isSelfRepo: nextIsSelf,
          updatedAt: now,
        })
        .where(eq(projects.id, existing.id))
        .run();
      return this.getProject(existing.id)!;
    }

    const project: Project = {
      id: crypto.randomUUID(),
      name: input.isSelfRepo ? "Super Mega Pump" : input.name,
      rootPath: input.rootPath,
      gitRemote: input.gitRemote ?? null,
      defaultBranch: input.defaultBranch ?? null,
      isSelfRepo: input.isSelfRepo ?? false,
      createdAt: now,
      updatedAt: now,
    };
    this.database.db.insert(projects).values(project).run();
    return project;
  }

  /**
   * Merge duplicate project rows pointing at the same normalized folder path
   * (for example, case-variant Windows paths like `c:\...` vs `C:\...` for Super Mega Pump).
   */
  deduplicateProjectsByRootPath(): number {
    const normalizePathKey = (p: string) => {
      const trimmed = p.replace(/[\\/]+$/, "");
      return process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
    };
    const all = this.database.db.select().from(projects).all();
    const byKey = new Map<string, Project[]>();
    for (const p of all) {
      const key = normalizePathKey(p.rootPath);
      const list = byKey.get(key);
      if (list) list.push(p);
      else byKey.set(key, [p]);
    }
    let mergedCount = 0;
    for (const group of byKey.values()) {
      if (group.length <= 1) {
        const single = group[0]!;
        if (single.isSelfRepo && single.name !== "Super Mega Pump") {
          this.database.db
            .update(projects)
            .set({ name: "Super Mega Pump" })
            .where(eq(projects.id, single.id))
            .run();
        }
        continue;
      }
      // Prefer the self-repo project, or the one with the most sessions
      const sessionCounts = new Map<string, number>();
      for (const p of group) {
        const row = this.database.sqlite
          .prepare("SELECT COUNT(*) AS cnt FROM sessions WHERE project_id = ?")
          .get(p.id) as { cnt: number };
        sessionCounts.set(p.id, row?.cnt ?? 0);
      }
      group.sort((a, b) => {
        if (a.isSelfRepo !== b.isSelfRepo) return a.isSelfRepo ? -1 : 1;
        return (sessionCounts.get(b.id) ?? 0) - (sessionCounts.get(a.id) ?? 0);
      });
      const keeper = group[0]!;
      const anySelf = group.some((p) => p.isSelfRepo);
      if (anySelf) {
        this.database.db
          .update(projects)
          .set({ isSelfRepo: true, name: "Super Mega Pump" })
          .where(eq(projects.id, keeper.id))
          .run();
      }
      for (const dup of group.slice(1)) {
        this.database.sqlite
          .prepare("UPDATE sessions SET project_id = ? WHERE project_id = ?")
          .run(keeper.id, dup.id);
        this.database.sqlite
          .prepare("UPDATE project_folders SET project_id = ? WHERE project_id = ?")
          .run(keeper.id, dup.id);
        this.database.sqlite
          .prepare("UPDATE session_fts SET project_id = ? WHERE project_id = ?")
          .run(keeper.id, dup.id);
        this.database.sqlite
          .prepare("DELETE FROM projects WHERE id = ?")
          .run(dup.id);
        mergedCount++;
      }
    }
    return mergedCount;
  }

  /**
   * Ensure the built-in "Chats" project (folderless chats) exists. `rootPath` is a
   * scratch directory used as the working directory for new chats.
   */
  ensureChatsProject(rootPath: string): Project {
    const existing = this.getProject(CHATS_PROJECT_ID);
    if (existing) {
      if (existing.rootPath !== rootPath || existing.name !== "Chats") {
        this.database.sqlite
          .prepare("UPDATE projects SET root_path = ?, name = 'Chats' WHERE id = ?")
          .run(rootPath, CHATS_PROJECT_ID);
        return this.getProject(CHATS_PROJECT_ID)!;
      }
      return existing;
    }
    const now = Date.now();
    const project: Project = {
      id: CHATS_PROJECT_ID,
      name: "Chats",
      rootPath,
      gitRemote: null,
      defaultBranch: null,
      isSelfRepo: false,
      createdAt: now,
      updatedAt: now,
    };
    this.database.db.insert(projects).values(project).run();
    return project;
  }

  getSelfProject(): Project | null {
    return (
      this.database.db
        .select()
        .from(projects)
        .where(eq(projects.isSelfRepo, true))
        .get() ?? null
    );
  }

  removeProject(projectId: string): void {
    this.database.sqlite
      .prepare("DELETE FROM session_fts WHERE project_id = ?")
      .run(projectId);
    this.database.db.delete(projects).where(eq(projects.id, projectId)).run();
  }

  listAccounts(provider?: ProviderId): AccountProfile[] {
    const rows = provider
      ? this.database.db
          .select()
          .from(accounts)
          .where(eq(accounts.provider, provider))
          .all()
      : this.database.db.select().from(accounts).all();
    return rows.map((r) => ({
      ...r,
      provider: r.provider as ProviderId,
    }));
  }

  getAccount(id: string): AccountProfile | null {
    const row = this.database.db
      .select()
      .from(accounts)
      .where(eq(accounts.id, id))
      .get();
    if (!row) return null;
    return { ...row, provider: row.provider as ProviderId };
  }

  createAccount(input: {
    id?: string;
    provider: ProviderId;
    label: string;
    configDir: string;
    isDefault?: boolean;
  }): AccountProfile {
    const id = input.id ?? crypto.randomUUID();
    const existingForProvider = this.listAccounts(input.provider);
    const shouldBeDefault = input.isDefault || existingForProvider.length === 0;

    if (shouldBeDefault) {
      this.database.db
        .update(accounts)
        .set({ isDefault: false })
        .where(eq(accounts.provider, input.provider))
        .run();
    }

    const account: AccountProfile = {
      id,
      provider: input.provider,
      label: input.label,
      configDir: input.configDir,
      isDefault: shouldBeDefault,
      createdAt: Date.now(),
    };
    this.database.db.insert(accounts).values(account).run();
    return account;
  }

  setDefaultAccount(accountId: string): AccountProfile {
    const target = this.getAccount(accountId);
    if (!target) {
      throw new Error(`Account not found: ${accountId}`);
    }
    this.database.db
      .update(accounts)
      .set({ isDefault: false })
      .where(eq(accounts.provider, target.provider))
      .run();
    this.database.db
      .update(accounts)
      .set({ isDefault: true })
      .where(eq(accounts.id, accountId))
      .run();
    return this.getAccount(accountId)!;
  }

  deleteAccount(accountId: string): void {
    this.database.db.delete(accounts).where(eq(accounts.id, accountId)).run();
  }

  listSessions(projectId?: string): Session[] {
    const rows = projectId
      ? this.database.db
          .select()
          .from(sessions)
          .where(eq(sessions.projectId, projectId))
          .orderBy(desc(sessions.starred), asc(sessions.sortOrder), desc(sessions.updatedAt))
          .all()
      : this.database.db
          .select()
          .from(sessions)
          .orderBy(desc(sessions.starred), asc(sessions.sortOrder), desc(sessions.updatedAt))
          .all();
    return rows.map(mapSessionRow);
  }

  getSession(sessionId: string): Session | null {
    const row = this.database.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get();
    return row ? mapSessionRow(row) : null;
  }

  findSessionByExternalId(
    provider: ProviderId,
    externalSessionId: string,
  ): Session | null {
    const row = this.database.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.provider, provider),
          eq(sessions.externalSessionId, externalSessionId),
        ),
      )
      .get();
    return row ? mapSessionRow(row) : null;
  }

  findSessionByOriginId(
    originTool: OriginTool,
    externalSessionId: string,
  ): Session | null {
    const row = this.database.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.originTool, originTool),
          eq(sessions.externalSessionId, externalSessionId),
        ),
      )
      .get();
    return row ? mapSessionRow(row) : null;
  }

  createSession(input: {
    projectId: string;
    provider: ProviderId;
    accountId?: string | null;
    folderId?: string | null;
    title: string;
    cwd: string;
    externalSessionId?: string | null;
    source?: SessionSource;
    originTool?: OriginTool;
    originMetadataPath?: string | null;
    starred?: boolean;
    sortOrder?: number;
    /**
     * Put the new session at the top of a manually-ordered list. If any sibling
     * (same project + folder) has an explicit sortOrder, siblings are shifted
     * down by one and the new session takes position 1. Without this, a new
     * chat (sortOrder 0) would sort after every manually-ordered sibling.
     */
    placeAtTop?: boolean;
    parentSessionId?: string | null;
    branchedFromSeq?: number | null;
    status?: SessionStatus;
    createdAt?: number;
    updatedAt?: number;
  }): Session {
    const now = Date.now();
    const id = crypto.randomUUID();
    const updatedAt = input.updatedAt ?? now;
    const folderId = input.folderId ?? null;
    let sortOrder = input.sortOrder ?? 0;
    const tx = this.database.sqlite.transaction(() => {
      if (input.placeAtTop && input.sortOrder === undefined) {
        const shifted = this.database.sqlite
          .prepare(
            `UPDATE sessions SET sort_order = sort_order + 1
             WHERE project_id = ? AND folder_id IS ? AND sort_order > 0`,
          )
          .run(input.projectId, folderId);
        if (shifted.changes > 0) sortOrder = 1;
      }
      this.insertSessionRow(id, input, folderId, sortOrder, now, updatedAt);
    });
    tx();
    this.touchProjectActivity(input.projectId, updatedAt);
    return this.getSession(id)!;
  }

  private insertSessionRow(
    id: string,
    input: Parameters<PumpStore["createSession"]>[0],
    folderId: string | null,
    sortOrder: number,
    now: number,
    updatedAt: number,
  ): void {
    this.database.db
      .insert(sessions)
      .values({
        id,
        projectId: input.projectId,
        folderId,
        provider: input.provider,
        accountId: input.accountId ?? null,
        title: input.title,
        cwd: input.cwd,
        externalSessionId: input.externalSessionId ?? null,
        source: input.source ?? "pump",
        originTool: input.originTool ?? "pump",
        originMetadataPath: input.originMetadataPath ?? null,
        starred: input.starred ?? false,
        sortOrder,
        parentSessionId: input.parentSessionId ?? null,
        branchedFromSeq: input.branchedFromSeq ?? null,
        status: input.status ?? "idle",
        lastEventSeq: 0,
        queuedPrompt: null,
        touchedFilesJson: "[]",
        createdAt: input.createdAt ?? now,
        updatedAt,
      })
      .run();
  }

  updateSession(
    sessionId: string,
    patch: Partial<{
      title: string;
      titleCustom: boolean;
      status: SessionStatus;
      externalSessionId: string | null;
      queuedPrompt: string | null;
      queuedPrompts: QueuedPromptItem[];
      touchedFiles: string[];
      accountId: string | null;
      folderId: string | null;
      starred: boolean;
      sortOrder: number;
      parentSessionId: string | null;
      branchedFromSeq: number | null;
      updatedAt: number;
    }>,
  ): Session {
    const existing = this.getSession(sessionId);
    if (!existing) {
      throw new Error(`Session not found: ${sessionId}`);
    }
    const mergedTouched = patch.touchedFiles
      ? Array.from(new Set([...existing.touchedFiles, ...patch.touchedFiles]))
      : undefined;
    const nextUpdatedAt = patch.updatedAt ?? Date.now();

    this.database.db
      .update(sessions)
      .set({
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.titleCustom !== undefined
          ? { titleCustom: patch.titleCustom }
          : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.externalSessionId !== undefined
          ? { externalSessionId: patch.externalSessionId }
          : {}),
        ...(patch.queuedPrompts !== undefined
          ? { queuedPrompt: serializeQueuedPrompts(patch.queuedPrompts) }
          : patch.queuedPrompt !== undefined
            ? { queuedPrompt: patch.queuedPrompt }
            : {}),
        ...(patch.accountId !== undefined
          ? { accountId: patch.accountId }
          : {}),
        ...(patch.folderId !== undefined ? { folderId: patch.folderId } : {}),
        ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
        ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
        ...(patch.parentSessionId !== undefined
          ? { parentSessionId: patch.parentSessionId }
          : {}),
        ...(patch.branchedFromSeq !== undefined
          ? { branchedFromSeq: patch.branchedFromSeq }
          : {}),
        ...(mergedTouched !== undefined
          ? { touchedFilesJson: JSON.stringify(mergedTouched) }
          : {}),
        updatedAt: nextUpdatedAt,
      })
      .where(eq(sessions.id, sessionId))
      .run();

    this.touchProjectActivity(existing.projectId, nextUpdatedAt);
    return this.getSession(sessionId)!;
  }

  deleteSession(sessionId: string): boolean {
    const existing = this.getSession(sessionId);
    if (!existing) return false;
    const tx = this.database.sqlite.transaction(() => {
      this.database.db
        .delete(sessionEvents)
        .where(eq(sessionEvents.sessionId, sessionId))
        .run();
      this.database.sqlite
        .prepare("DELETE FROM session_fts WHERE session_id = ?")
        .run(sessionId);
      this.database.db
        .delete(toolPolicies)
        .where(eq(toolPolicies.scope, sessionId))
        .run();
      this.database.sqlite
        .prepare("DELETE FROM settings WHERE key = ?")
        .run(`title_auto:${sessionId}`);
      this.database.db.delete(sessions).where(eq(sessions.id, sessionId)).run();
    });
    tx();
    return true;
  }

  pruneNoiseSessionIds(): string[] {
    const all = this.listSessions();
    const toRemove = new Set<string>();
    for (const s of all) {
      if (s.source !== "external_cli") continue;
      const normalizedTitle = s.title.trim().toLowerCase().replace(/[.!?]+$/g, "");
      if (
        normalizedTitle === "reply ok" ||
        normalizedTitle === "ping" ||
        normalizedTitle === "healthcheck" ||
        isInternalHelperPrompt(s.title)
      ) {
        toRemove.add(s.id);
        continue;
      }
      // Remove orphaned Antigravity subagent transcripts previously imported as standalone chats
      if (
        s.originTool === "antigravity" &&
        (normalizedTitle === "antigravity conversation" ||
          normalizedTitle === "antigravity session")
      ) {
        const events = this.getEvents(s.id);
        const hasUserMsg = events.some((e) => e.type === "user_message");
        if (!hasUserMsg) {
          toRemove.add(s.id);
        }
      }
    }

    // Also catch imported internal-helper sessions whose title was later auto-renamed
    // (e.g. SessionTitler renaming its own imported Claude sessions before this fix).
    const likeClauses = INTERNAL_HELPER_PROMPT_PREFIXES.map(
      () => "LOWER(e.payload_json) LIKE ?",
    ).join(" OR ");
    const likeParams = INTERNAL_HELPER_PROMPT_PREFIXES.map(
      (p) => `%"text":"${p.toLowerCase()}%`,
    );
    const helperRows = this.database.sqlite
      .prepare(
        `SELECT s.id AS id, e.payload_json AS payloadJson
         FROM sessions s
         JOIN session_events e ON e.session_id = s.id
         WHERE s.source = 'external_cli'
           AND e.type = 'user_message'
           AND e.seq = (
             SELECT MIN(e2.seq) FROM session_events e2
             WHERE e2.session_id = s.id AND e2.type = 'user_message'
           )
           AND NOT EXISTS (
             SELECT 1 FROM session_events e3
             WHERE e3.session_id = s.id
               AND e3.type = 'user_message'
               AND e3.payload_json NOT LIKE '%"importedFrom"%'
           )
           AND (${likeClauses})`,
      )
      .all(...likeParams) as Array<{ id: string; payloadJson: string }>;

    for (const row of helperRows) {
      if (toRemove.has(row.id)) continue;
      try {
        const payload = JSON.parse(row.payloadJson) as {
          text?: unknown;
          importedFrom?: unknown;
        };
        if (
          typeof payload.text === "string" &&
          payload.importedFrom &&
          isInternalHelperPrompt(payload.text)
        ) {
          toRemove.add(row.id);
        }
      } catch {
        // Ignore malformed payload
      }
    }

    if (toRemove.size === 0) return [];

    const ids = Array.from(toRemove);
    const delEvents = this.database.sqlite.prepare(
      "DELETE FROM session_events WHERE session_id = ?",
    );
    const delFts = this.database.sqlite.prepare(
      "DELETE FROM session_fts WHERE session_id = ?",
    );
    const delPolicies = this.database.sqlite.prepare(
      "DELETE FROM tool_policies WHERE scope = ?",
    );
    const delTitleMarker = this.database.sqlite.prepare(
      "DELETE FROM settings WHERE key = ?",
    );
    const delSession = this.database.sqlite.prepare(
      "DELETE FROM sessions WHERE id = ?",
    );
    const tx = this.database.sqlite.transaction((batch: string[]) => {
      for (const id of batch) {
        delEvents.run(id);
        delFts.run(id);
        delPolicies.run(id);
        delTitleMarker.run(`title_auto:${id}`);
        delSession.run(id);
      }
    });
    tx(ids);
    return ids;
  }

  pruneNoiseSessions(): number {
    return this.pruneNoiseSessionIds().length;
  }

  moveAndReorderSessions(
    sessionId: string,
    folderId: string | null,
    orderedSessionIds: string[],
  ): Session[] {
    const tx = this.database.sqlite.transaction(() => {
      this.database.db
        .update(sessions)
        .set({ folderId })
        .where(eq(sessions.id, sessionId))
        .run();
      orderedSessionIds.forEach((sid, idx) => {
        this.database.db
          .update(sessions)
          .set({ sortOrder: idx + 1 })
          .where(eq(sessions.id, sid))
          .run();
      });
    });
    tx();
    const moved = this.getSession(sessionId);
    return moved ? this.listSessions(moved.projectId) : [];
  }

  listFolders(projectId?: string): ProjectFolder[] {
    return projectId
      ? this.database.db
          .select()
          .from(projectFolders)
          .where(eq(projectFolders.projectId, projectId))
          .orderBy(asc(projectFolders.sortOrder), asc(projectFolders.createdAt))
          .all()
      : this.database.db
          .select()
          .from(projectFolders)
          .orderBy(asc(projectFolders.sortOrder), asc(projectFolders.createdAt))
          .all();
  }

  createFolder(input: {
    projectId: string;
    name: string;
    parentFolderId?: string | null;
  }): ProjectFolder {
    const existing = this.listFolders(input.projectId);
    const folder: ProjectFolder = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      parentFolderId: input.parentFolderId ?? null,
      name: input.name,
      sortOrder: existing.length + 1,
      createdAt: Date.now(),
    };
    this.database.db.insert(projectFolders).values(folder).run();
    return folder;
  }

  renameFolder(folderId: string, name: string): ProjectFolder {
    this.database.db
      .update(projectFolders)
      .set({ name })
      .where(eq(projectFolders.id, folderId))
      .run();
    return this.database.db
      .select()
      .from(projectFolders)
      .where(eq(projectFolders.id, folderId))
      .get()!;
  }

  deleteFolder(folderId: string): void {
    this.database.db
      .delete(projectFolders)
      .where(eq(projectFolders.id, folderId))
      .run();
  }

  appendEvent(
    sessionId: string,
    type: NormalizedEventType,
    payload: Record<string, unknown>,
  ): JournalEvent {
    const tx = this.database.sqlite.transaction((): JournalEvent => {
      const row = this.database.db
        .select()
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get();
      if (!row) {
        throw new Error(`Session not found: ${sessionId}`);
      }
      const nextSeq = row.lastEventSeq + 1;
      const now = Date.now();
      const payloadJson = JSON.stringify(payload);

      const result = this.database.sqlite
        .prepare(
          `INSERT INTO session_events (session_id, seq, type, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(sessionId, nextSeq, type, payloadJson, now);

      this.database.sqlite
        .prepare(
          `UPDATE sessions SET last_event_seq = ?, updated_at = ? WHERE id = ?`,
        )
        .run(nextSeq, now, sessionId);

      if (type === "user_message" || type === "assistant_message") {
        const textVal =
          typeof payload.text === "string" ? payload.text : "";
        if (textVal.trim().length > 0) {
          this.database.sqlite
            .prepare(
              `INSERT INTO session_fts (session_id, project_id, title, content)
               VALUES (?, ?, ?, ?)`,
            )
            .run(sessionId, row.projectId, row.title, textVal);
        }
      }

      return {
        id: Number(result.lastInsertRowid),
        sessionId,
        seq: nextSeq,
        type,
        payload,
        createdAt: now,
      };
    });

    return tx();
  }

  private mapEventRow(row: typeof sessionEvents.$inferSelect): JournalEvent {
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return {
      id: row.id,
      sessionId: row.sessionId,
      seq: row.seq,
      type: row.type as NormalizedEventType,
      payload,
      createdAt: row.createdAt,
    };
  }

  getEvents(sessionId: string, afterSeq = 0): JournalEvent[] {
    const rows = this.database.db
      .select()
      .from(sessionEvents)
      .where(
        and(
          eq(sessionEvents.sessionId, sessionId),
          gt(sessionEvents.seq, afterSeq),
        ),
      )
      .orderBy(asc(sessionEvents.seq))
      .all();

    return rows.map((row) => this.mapEventRow(row));
  }

  getEventsPage(
    sessionId: string,
    opts: { afterSeq?: number; beforeSeq?: number; limit?: number },
  ): { events: JournalEvent[]; hasMoreBefore: boolean } {
    const limit =
      typeof opts.limit === "number" && opts.limit > 0
        ? Math.min(1000, Math.floor(opts.limit))
        : undefined;

    // Backload older messages before a given seq
    if (opts.beforeSeq !== undefined) {
      const fetchLimit = limit ?? 100;
      const rows = this.database.db
        .select()
        .from(sessionEvents)
        .where(
          and(
            eq(sessionEvents.sessionId, sessionId),
            lt(sessionEvents.seq, opts.beforeSeq),
          ),
        )
        .orderBy(desc(sessionEvents.seq))
        .limit(fetchLimit + 1)
        .all();
      const hasMoreBefore = rows.length > fetchLimit;
      const sliced = hasMoreBefore ? rows.slice(0, fetchLimit) : rows;
      sliced.reverse();
      return {
        events: sliced.map((r) => this.mapEventRow(r)),
        hasMoreBefore,
      };
    }

    // Tail-first initial load (most recent N events)
    if (limit !== undefined && !opts.afterSeq) {
      const rows = this.database.db
        .select()
        .from(sessionEvents)
        .where(eq(sessionEvents.sessionId, sessionId))
        .orderBy(desc(sessionEvents.seq))
        .limit(limit + 1)
        .all();
      let hasMoreBefore = rows.length > limit;
      let sliced = hasMoreBefore ? rows.slice(0, limit) : rows;
      // Always reach back to the latest user message, however long the reply after it is.
      if (hasMoreBefore && !sliced.some((r) => r.type === "user_message")) {
        const lastUser = this.database.db
          .select({ seq: sessionEvents.seq })
          .from(sessionEvents)
          .where(
            and(
              eq(sessionEvents.sessionId, sessionId),
              eq(sessionEvents.type, "user_message"),
            ),
          )
          .orderBy(desc(sessionEvents.seq))
          .limit(1)
          .get();
        if (lastUser) {
          sliced = this.database.db
            .select()
            .from(sessionEvents)
            .where(
              and(
                eq(sessionEvents.sessionId, sessionId),
                gte(sessionEvents.seq, lastUser.seq),
              ),
            )
            .orderBy(desc(sessionEvents.seq))
            .all();
          hasMoreBefore = lastUser.seq > 1;
        }
      }
      sliced.reverse();
      return {
        events: sliced.map((r) => this.mapEventRow(r)),
        hasMoreBefore,
      };
    }

    // Incremental forward load (afterSeq)
    const query = this.database.db
      .select()
      .from(sessionEvents)
      .where(
        and(
          eq(sessionEvents.sessionId, sessionId),
          gt(sessionEvents.seq, opts.afterSeq ?? 0),
        ),
      )
      .orderBy(asc(sessionEvents.seq));
    const rows = limit !== undefined ? query.limit(limit).all() : query.all();
    return {
      events: rows.map((r) => this.mapEventRow(r)),
      hasMoreBefore: false,
    };
  }

  searchSessions(
    query: string,
    projectId?: string,
  ): Array<{
    sessionId: string;
    projectId: string;
    title: string;
    snippet: string;
    updatedAt: number;
  }> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const sql = projectId
      ? `SELECT f.session_id as sessionId, f.project_id as projectId, s.title as title,
                snippet(session_fts, 3, '[', ']', '...', 18) as snippet,
                s.updated_at as updatedAt
         FROM session_fts f
         JOIN sessions s ON s.id = f.session_id
         WHERE session_fts MATCH ? AND f.project_id = ?
         ORDER BY rank LIMIT 30`
      : `SELECT f.session_id as sessionId, f.project_id as projectId, s.title as title,
                snippet(session_fts, 3, '[', ']', '...', 18) as snippet,
                s.updated_at as updatedAt
         FROM session_fts f
         JOIN sessions s ON s.id = f.session_id
         WHERE session_fts MATCH ?
         ORDER BY rank LIMIT 30`;

    try {
      const stmt = this.database.sqlite.prepare(sql);
      const rows = projectId
        ? stmt.all(trimmed, projectId)
        : stmt.all(trimmed);
      return rows as Array<{
        sessionId: string;
        projectId: string;
        title: string;
        snippet: string;
        updatedAt: number;
      }>;
    } catch {
      return [];
    }
  }

  getToolPolicies(scope: string): Map<string, boolean> {
    const rows = this.database.db
      .select()
      .from(toolPolicies)
      .where(eq(toolPolicies.scope, scope))
      .all();
    const map = new Map<string, boolean>();
    for (const r of rows) {
      map.set(r.toolId, r.enabled);
    }
    return map;
  }

  setToolPolicy(scope: string, toolId: string, enabled: boolean): void {
    const now = Date.now();
    this.database.db
      .insert(toolPolicies)
      .values({ scope, toolId, enabled, updatedAt: now })
      .onConflictDoUpdate({
        target: [toolPolicies.scope, toolPolicies.toolId],
        set: { enabled, updatedAt: now },
      })
      .run();
  }

  deleteToolPolicy(scope: string, toolId: string): void {
    this.database.db
      .delete(toolPolicies)
      .where(
        and(eq(toolPolicies.scope, scope), eq(toolPolicies.toolId, toolId)),
      )
      .run();
  }

  clearToolPolicies(scope: string): void {
    this.database.db
      .delete(toolPolicies)
      .where(eq(toolPolicies.scope, scope))
      .run();
  }

  listCustomTools(): Array<{
    id: string;
    kind: "cli" | "mcp";
    name: string;
    command: string;
    description: string;
    configJson: string;
    createdAt: number;
  }> {
    return this.database.db
      .select()
      .from(customTools)
      .all()
      .map((r) => ({
        ...r,
        kind: r.kind as "cli" | "mcp",
      }));
  }

  addCustomTool(input: {
    id: string;
    kind: "cli" | "mcp";
    name: string;
    command: string;
    description?: string;
    configJson?: string;
  }): void {
    this.database.db
      .insert(customTools)
      .values({
        id: input.id,
        kind: input.kind,
        name: input.name,
        command: input.command,
        description: input.description ?? "",
        configJson: input.configJson ?? "{}",
        createdAt: Date.now(),
      })
      .onConflictDoUpdate({
        target: customTools.id,
        set: {
          name: input.name,
          command: input.command,
          description: input.description ?? "",
          configJson: input.configJson ?? "{}",
        },
      })
      .run();
  }

  removeCustomTool(id: string): void {
    this.database.db.delete(customTools).where(eq(customTools.id, id)).run();
  }

  listTaskModelRules(): TaskModelRule[] {
    return this.database.db
      .select()
      .from(taskModelRules)
      .orderBy(asc(taskModelRules.sortOrder))
      .all()
      .map((r) => ({
        ...r,
        presetType: r.presetType ?? undefined,
      }));
  }

  upsertTaskModelRule(rule: TaskModelRule): void {
    this.database.db
      .insert(taskModelRules)
      .values({
        id: rule.id,
        taskKey: rule.taskKey,
        label: rule.label,
        description: rule.description,
        presetType: rule.presetType ?? null,
        modelId: rule.modelId,
        locked: rule.locked,
        enabled: rule.enabled,
        sortOrder: rule.sortOrder,
      })
      .onConflictDoUpdate({
        target: taskModelRules.id,
        set: {
          label: rule.label,
          description: rule.description,
          presetType: rule.presetType ?? null,
          modelId: rule.modelId,
          enabled: rule.enabled,
          sortOrder: rule.sortOrder,
        },
      })
      .run();
  }

  deleteTaskModelRule(taskId: string): void {
    this.database.db
      .delete(taskModelRules)
      .where(and(eq(taskModelRules.id, taskId), eq(taskModelRules.locked, false)))
      .run();
  }

  listProviderPlans(): Array<{
    provider: ProviderId;
    planName: string;
    monthlyCostUsd: number;
    utilizationPct: number;
    updatedAt: number;
  }> {
    return this.database.db
      .select()
      .from(providerPlans)
      .all()
      .map((r) => ({
        ...r,
        provider: r.provider as ProviderId,
      }));
  }

  upsertProviderPlan(input: {
    provider: ProviderId;
    planName: string;
    monthlyCostUsd: number;
    utilizationPct?: number;
  }): void {
    const existing = this.database.db
      .select()
      .from(providerPlans)
      .where(eq(providerPlans.provider, input.provider))
      .get();
    this.database.db
      .insert(providerPlans)
      .values({
        provider: input.provider,
        planName: input.planName,
        monthlyCostUsd: input.monthlyCostUsd,
        utilizationPct: input.utilizationPct ?? existing?.utilizationPct ?? 0,
        updatedAt: Date.now(),
      })
      .onConflictDoUpdate({
        target: providerPlans.provider,
        set: {
          planName: input.planName,
          monthlyCostUsd: input.monthlyCostUsd,
          utilizationPct: input.utilizationPct ?? existing?.utilizationPct ?? 0,
          updatedAt: Date.now(),
        },
      })
      .run();
  }

  recordUsage(input: {
    sessionId?: string | null;
    taskId: string;
    provider: ProviderId;
    modelId: string;
    tokensUsed: number;
    costUsd: number;
  }): void {
    this.database.db
      .insert(usageLedger)
      .values({
        sessionId: input.sessionId ?? null,
        taskId: input.taskId,
        provider: input.provider,
        modelId: input.modelId,
        tokensUsed: Math.max(0, Math.round(input.tokensUsed)),
        costMillicents: Math.max(0, Math.round(input.costUsd * 100_000)),
        createdAt: Date.now(),
      })
      .run();
  }

  listUsage(sinceTimestamp = 0): Array<{
    taskId: string;
    provider: ProviderId;
    modelId: string;
    tokensUsed: number;
    costUsd: number;
  }> {
    const rows = this.database.db
      .select()
      .from(usageLedger)
      .where(gt(usageLedger.createdAt, sinceTimestamp))
      .all();
    return rows.map((r) => ({
      taskId: r.taskId,
      provider: r.provider as ProviderId,
      modelId: r.modelId,
      tokensUsed: r.tokensUsed,
      costUsd: r.costMillicents / 100_000,
    }));
  }

  listAiNoteReferences(projectId: string): Array<{
    id: string;
    projectId: string;
    filePath: string;
    relativePath: string;
    sha256: string;
    lastSyncedAt: number;
  }> {
    return this.database.db
      .select()
      .from(aiNoteReferences)
      .where(eq(aiNoteReferences.projectId, projectId))
      .all();
  }

  upsertAiNoteReference(input: {
    id: string;
    projectId: string;
    filePath: string;
    relativePath: string;
    sha256: string;
    lastSyncedAt: number;
  }): void {
    this.database.db
      .insert(aiNoteReferences)
      .values(input)
      .onConflictDoUpdate({
        target: [aiNoteReferences.projectId, aiNoteReferences.filePath],
        set: {
          relativePath: input.relativePath,
          sha256: input.sha256,
          lastSyncedAt: input.lastSyncedAt,
        },
      })
      .run();
  }

  listAiNoteRules(projectId: string): AiNoteRule[] {
    return this.database.db
      .select()
      .from(aiNoteRules)
      .where(eq(aiNoteRules.projectId, projectId))
      .orderBy(asc(aiNoteRules.createdAt))
      .all()
      .map((r) => ({
        ...r,
        sourceType: r.sourceType as AiNoteRule["sourceType"],
      }));
  }

  addAiNoteRule(rule: AiNoteRule): void {
    this.database.db.insert(aiNoteRules).values(rule).run();
  }

  setAiNoteRuleActive(ruleId: string, active: boolean): void {
    this.database.db
      .update(aiNoteRules)
      .set({ active })
      .where(eq(aiNoteRules.id, ruleId))
      .run();
  }

  deleteAiNoteRule(ruleId: string): void {
    this.database.db.delete(aiNoteRules).where(eq(aiNoteRules.id, ruleId)).run();
  }

  recordProjectToolUsage(projectId: string, toolId: string): void {
    const id = `${projectId}::${toolId}`;
    const now = Date.now();
    const existing = this.database.db
      .select()
      .from(projectToolUsage)
      .where(eq(projectToolUsage.id, id))
      .get();
    if (existing) {
      this.database.db
        .update(projectToolUsage)
        .set({
          useCount: existing.useCount + 1,
          lastUsedAt: now,
        })
        .where(eq(projectToolUsage.id, id))
        .run();
    } else {
      this.database.db
        .insert(projectToolUsage)
        .values({
          id,
          projectId,
          toolId,
          useCount: 1,
          detectedInProject: false,
          detectedReason: null,
          lastUsedAt: now,
        })
        .run();
    }
  }

  recordProjectDetectedTools(
    projectId: string,
    detections: Array<{ toolId: string; reason: string }>,
  ): void {
    const tx = this.database.sqlite.transaction(() => {
      for (const d of detections) {
        const id = `${projectId}::${d.toolId}`;
        const existing = this.database.db
          .select()
          .from(projectToolUsage)
          .where(eq(projectToolUsage.id, id))
          .get();
        if (existing) {
          this.database.db
            .update(projectToolUsage)
            .set({
              detectedInProject: true,
              detectedReason: d.reason,
            })
            .where(eq(projectToolUsage.id, id))
            .run();
        } else {
          this.database.db
            .insert(projectToolUsage)
            .values({
              id,
              projectId,
              toolId: d.toolId,
              useCount: 0,
              detectedInProject: true,
              detectedReason: d.reason,
              lastUsedAt: null,
            })
            .run();
        }
      }
    });
    tx();
  }

  listProjectToolUsage(projectId: string): Map<
    string,
    {
      useCount: number;
      detectedInProject: boolean;
      detectedReason: string | null;
      lastUsedAt: number | null;
    }
  > {
    const rows = this.database.db
      .select()
      .from(projectToolUsage)
      .where(eq(projectToolUsage.projectId, projectId))
      .all();
    const map = new Map<
      string,
      {
        useCount: number;
        detectedInProject: boolean;
        detectedReason: string | null;
        lastUsedAt: number | null;
      }
    >();
    for (const r of rows) {
      map.set(r.toolId, {
        useCount: r.useCount,
        detectedInProject: r.detectedInProject,
        detectedReason: r.detectedReason,
        lastUsedAt: r.lastUsedAt,
      });
    }
    return map;
  }

  recordProjectFileActivity(
    projectId: string,
    relativePath: string,
    action: "user_open" | "user_edit" | "ai_edit",
  ): void {
    const normalized = relativePath.replaceAll("\\", "/").replace(/^\/+/, "");
    if (!normalized) return;
    const now = Date.now();
    const openInc = action === "user_open" ? 1 : 0;
    const editInc = action === "user_edit" ? 1 : 0;
    const aiInc = action === "ai_edit" ? 1 : 0;
    this.database.sqlite
      .prepare(
        `INSERT INTO project_file_stats (project_id, relative_path, user_open_count, user_edit_count, ai_edit_count, last_touched_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, relative_path) DO UPDATE SET
           user_open_count = user_open_count + excluded.user_open_count,
           user_edit_count = user_edit_count + excluded.user_edit_count,
           ai_edit_count = ai_edit_count + excluded.ai_edit_count,
           last_touched_at = MAX(last_touched_at, excluded.last_touched_at)`,
      )
      .run(projectId, normalized, openInc, editInc, aiInc, now);
  }

  getProjectFileStats(projectId: string): Array<{
    relativePath: string;
    userOpenCount: number;
    userEditCount: number;
    aiEditCount: number;
    lastTouchedAt: number;
  }> {
    return this.database.sqlite
      .prepare(
        `SELECT
           relative_path AS relativePath,
           user_open_count AS userOpenCount,
           user_edit_count AS userEditCount,
           ai_edit_count AS aiEditCount,
           last_touched_at AS lastTouchedAt
         FROM project_file_stats
         WHERE project_id = ?`,
      )
      .all(projectId) as Array<{
      relativePath: string;
      userOpenCount: number;
      userEditCount: number;
      aiEditCount: number;
      lastTouchedAt: number;
    }>;
  }

  recordProjectRun(
    projectId: string,
    command: string,
    label?: string | null,
    runnerKind?: string | null,
  ): void {
    this.database.sqlite
      .prepare(
        `INSERT INTO project_run_history (project_id, command, label, runner_kind, started_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(projectId, command, label ?? null, runnerKind ?? null, Date.now());
  }

  getProjectRunStats(projectId: string): {
    totalCommands: number;
    byRunner: Record<string, number>;
    recentCommands: Array<{
      command: string;
      label: string | null;
      runnerKind: string | null;
      startedAt: number;
    }>;
  } {
    const countRow = this.database.sqlite
      .prepare(
        "SELECT COUNT(*) AS cnt FROM project_run_history WHERE project_id = ?",
      )
      .get(projectId) as { cnt: number } | undefined;
    const runnerRows = this.database.sqlite
      .prepare(
        `SELECT COALESCE(runner_kind, 'custom') AS kind, COUNT(*) AS cnt
         FROM project_run_history
         WHERE project_id = ?
         GROUP BY COALESCE(runner_kind, 'custom')`,
      )
      .all(projectId) as Array<{ kind: string; cnt: number }>;
    const recentCommands = this.database.sqlite
      .prepare(
        `SELECT command, label, runner_kind AS runnerKind, started_at AS startedAt
         FROM project_run_history
         WHERE project_id = ?
         ORDER BY started_at DESC
         LIMIT 12`,
      )
      .all(projectId) as Array<{
      command: string;
      label: string | null;
      runnerKind: string | null;
      startedAt: number;
    }>;
    const byRunner: Record<string, number> = {};
    for (const r of runnerRows) {
      byRunner[r.kind] = r.cnt;
    }
    return {
      totalCommands: countRow?.cnt ?? 0,
      byRunner,
      recentCommands,
    };
  }

  countProjectMessages(projectId: string): number {
    const row = this.database.sqlite
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM session_events se
         INNER JOIN sessions s ON s.id = se.session_id
         WHERE s.project_id = ?
           AND se.type IN ('user_message', 'assistant_message')`,
      )
      .get(projectId) as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  }

  getCachedProjectOverview(projectId: string): {
    overviewJson: string;
    updatedAt: number;
  } | null {
    const row = this.database.sqlite
      .prepare(
        "SELECT overview_json AS overviewJson, updated_at AS updatedAt FROM project_overview_cache WHERE project_id = ?",
      )
      .get(projectId) as { overviewJson: string; updatedAt: number } | undefined;
    return row ?? null;
  }

  saveCachedProjectOverview(
    projectId: string,
    overviewJson: string,
    updatedAt: number,
  ): void {
    this.database.sqlite
      .prepare(
        `INSERT INTO project_overview_cache (project_id, overview_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(project_id) DO UPDATE SET
           overview_json = excluded.overview_json,
           updated_at = excluded.updated_at`,
      )
      .run(projectId, overviewJson, updatedAt);
  }

  saveCheckpoint(
    sessionId: string,
    eventSeq: number,
    gitRef: string | null,
    gitHead: string | null,
    untrackedFiles: string[],
  ): void {
    this.database.sqlite
      .prepare(
        `INSERT INTO session_checkpoints (session_id, event_seq, git_ref, git_head, untracked_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, event_seq) DO UPDATE SET
           git_ref = excluded.git_ref,
           git_head = excluded.git_head,
           untracked_json = excluded.untracked_json,
           created_at = excluded.created_at`,
      )
      .run(
        sessionId,
        eventSeq,
        gitRef,
        gitHead,
        JSON.stringify(untrackedFiles),
        Date.now(),
      );
  }

  getCheckpoint(
    sessionId: string,
    eventSeq: number,
  ): {
    eventSeq: number;
    gitRef: string | null;
    gitHead: string | null;
    untrackedFiles: string[];
  } | null {
    const row = (this.database.sqlite
      .prepare(
        `SELECT event_seq AS eventSeq, git_ref AS gitRef, git_head AS gitHead, untracked_json AS untrackedJson
         FROM session_checkpoints
         WHERE session_id = ? AND event_seq >= ?
         ORDER BY event_seq ASC
         LIMIT 1`,
      )
      .get(sessionId, eventSeq) ??
      this.database.sqlite
        .prepare(
          `SELECT event_seq AS eventSeq, git_ref AS gitRef, git_head AS gitHead, untracked_json AS untrackedJson
           FROM session_checkpoints
           WHERE session_id = ? AND event_seq <= ?
           ORDER BY event_seq DESC
           LIMIT 1`,
        )
        .get(sessionId, eventSeq)) as
      | {
          eventSeq: number;
          gitRef: string | null;
          gitHead: string | null;
          untrackedJson: string;
        }
      | undefined;
    if (!row) return null;
    let untrackedFiles: string[] = [];
    try {
      const parsed = JSON.parse(row.untrackedJson);
      if (Array.isArray(parsed)) {
        untrackedFiles = parsed.filter((x): x is string => typeof x === "string");
      }
    } catch {
      untrackedFiles = [];
    }
    return {
      eventSeq: row.eventSeq,
      gitRef: row.gitRef,
      gitHead: row.gitHead,
      untrackedFiles,
    };
  }

  truncateEventsAfter(sessionId: string, keepUpToSeq: number): JournalEvent[] {
    this.database.sqlite
      .prepare("DELETE FROM session_events WHERE session_id = ? AND seq > ?")
      .run(sessionId, keepUpToSeq);
    this.database.sqlite
      .prepare("DELETE FROM session_checkpoints WHERE session_id = ? AND event_seq > ?")
      .run(sessionId, keepUpToSeq);
    const maxRow = this.database.sqlite
      .prepare(
        "SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM session_events WHERE session_id = ?",
      )
      .get(sessionId) as { maxSeq: number } | undefined;
    const nextSeq = maxRow?.maxSeq ?? 0;
    this.database.sqlite
      .prepare(
        "UPDATE sessions SET last_event_seq = ?, updated_at = ? WHERE id = ?",
      )
      .run(nextSeq, Date.now(), sessionId);
    return this.getEvents(sessionId);
  }
}
