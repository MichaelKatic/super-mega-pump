import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  rootPath: text("root_path").notNull().unique(),
  gitRemote: text("git_remote"),
  defaultBranch: text("default_branch"),
  isSelfRepo: integer("is_self_repo", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  provider: text("provider").notNull(),
  label: text("label").notNull(),
  configDir: text("config_dir").notNull(),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});

export const projectFolders = sqliteTable("project_folders", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  parentFolderId: text("parent_folder_id"),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  folderId: text("folder_id").references(() => projectFolders.id, {
    onDelete: "set null",
  }),
  provider: text("provider").notNull(),
  accountId: text("account_id").references(() => accounts.id, {
    onDelete: "set null",
  }),
  title: text("title").notNull(),
  titleCustom: integer("title_custom", { mode: "boolean" }).notNull().default(false),
  cwd: text("cwd").notNull(),
  externalSessionId: text("external_session_id"),
  source: text("source").notNull().default("pump"),
  originTool: text("origin_tool").notNull().default("pump"),
  originMetadataPath: text("origin_metadata_path"),
  starred: integer("starred", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  parentSessionId: text("parent_session_id"),
  branchedFromSeq: integer("branched_from_seq"),
  status: text("status").notNull().default("idle"),
  lastEventSeq: integer("last_event_seq").notNull().default(0),
  queuedPrompt: text("queued_prompt"),
  touchedFilesJson: text("touched_files_json").notNull().default("[]"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

export const sessionEvents = sqliteTable(
  "session_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    type: text("type").notNull(),
    payloadJson: text("payload_json").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_session_events_session_seq").on(table.sessionId, table.seq),
  ],
);

export const toolPolicies = sqliteTable(
  "tool_policies",
  {
    scope: text("scope").notNull(),
    toolId: text("tool_id").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_tool_policies_scope_tool").on(table.scope, table.toolId),
  ],
);

export const customTools = sqliteTable("custom_tools", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  name: text("name").notNull(),
  command: text("command").notNull(),
  description: text("description").notNull().default(""),
  configJson: text("config_json").notNull().default("{}"),
  createdAt: integer("created_at").notNull(),
});

export const taskModelRules = sqliteTable("task_model_rules", {
  id: text("id").primaryKey(),
  taskKey: text("task_key").notNull().unique(),
  label: text("label").notNull(),
  description: text("description").notNull().default(""),
  presetType: text("preset_type"),
  modelId: text("model_id").notNull(),
  locked: integer("locked", { mode: "boolean" }).notNull().default(false),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const providerPlans = sqliteTable("provider_plans", {
  provider: text("provider").primaryKey(),
  planName: text("plan_name").notNull(),
  monthlyCostUsd: integer("monthly_cost_usd").notNull().default(0),
  utilizationPct: integer("utilization_pct").notNull().default(0),
  updatedAt: integer("updated_at").notNull(),
});

export const usageLedger = sqliteTable("usage_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sessionId: text("session_id"),
  taskId: text("task_id").notNull(),
  provider: text("provider").notNull(),
  modelId: text("model_id").notNull(),
  tokensUsed: integer("tokens_used").notNull().default(0),
  costMillicents: integer("cost_millicents").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

export const aiNoteReferences = sqliteTable(
  "ai_note_references",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    filePath: text("file_path").notNull(),
    relativePath: text("relative_path").notNull(),
    sha256: text("sha256").notNull(),
    lastSyncedAt: integer("last_synced_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_ai_note_refs_proj_file").on(table.projectId, table.filePath),
  ],
);

export const aiNoteRules = sqliteTable("ai_note_rules", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  requestText: text("request_text").notNull(),
  ruleSummary: text("rule_summary").notNull(),
  sourceType: text("source_type").notNull().default("user_request"),
  sourceRef: text("source_ref"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: integer("created_at").notNull(),
});

export const projectToolUsage = sqliteTable(
  "project_tool_usage",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    toolId: text("tool_id").notNull(),
    useCount: integer("use_count").notNull().default(0),
    detectedInProject: integer("detected_in_project", { mode: "boolean" })
      .notNull()
      .default(false),
    detectedReason: text("detected_reason"),
    lastUsedAt: integer("last_used_at"),
  },
  (table) => [
    uniqueIndex("idx_project_tool_usage_proj_tool").on(
      table.projectId,
      table.toolId,
    ),
  ],
);
