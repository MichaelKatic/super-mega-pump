import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";

export interface PumpDatabase {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
  close: () => void;
}

export function openPumpDatabase(dbPath: string): PumpDatabase {
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 15000");

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      root_path TEXT NOT NULL UNIQUE,
      git_remote TEXT,
      default_branch TEXT,
      is_self_repo INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      label TEXT NOT NULL,
      config_dir TEXT NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_folders (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_folder_id TEXT,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      folder_id TEXT REFERENCES project_folders(id) ON DELETE SET NULL,
      provider TEXT NOT NULL,
      account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      title_custom INTEGER NOT NULL DEFAULT 0,
      cwd TEXT NOT NULL,
      external_session_id TEXT,
      source TEXT NOT NULL DEFAULT 'pump',
      origin_tool TEXT NOT NULL DEFAULT 'pump',
      origin_metadata_path TEXT,
      starred INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      parent_session_id TEXT,
      branched_from_seq INTEGER,
      status TEXT NOT NULL DEFAULT 'idle',
      last_event_seq INTEGER NOT NULL DEFAULT 0,
      queued_prompt TEXT,
      touched_files_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_session_events_session_seq
      ON session_events(session_id, seq);

    CREATE INDEX IF NOT EXISTS idx_session_events_session_type
      ON session_events(session_id, type);

    CREATE INDEX IF NOT EXISTS idx_sessions_project_updated
      ON sessions(project_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS tool_policies (
      scope TEXT NOT NULL,
      tool_id TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_policies_scope_tool
      ON tool_policies(scope, tool_id);

    CREATE TABLE IF NOT EXISTS custom_tools (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      command TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_model_rules (
      id TEXT PRIMARY KEY,
      task_key TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      preset_type TEXT,
      model_id TEXT NOT NULL,
      locked INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS provider_plans (
      provider TEXT PRIMARY KEY,
      plan_name TEXT NOT NULL,
      monthly_cost_usd INTEGER NOT NULL DEFAULT 0,
      utilization_pct INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      task_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      model_id TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      cost_millicents INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_note_references (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      last_synced_at INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_note_refs_proj_file
      ON ai_note_references(project_id, file_path);

    CREATE TABLE IF NOT EXISTS ai_note_rules (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      request_text TEXT NOT NULL,
      rule_summary TEXT NOT NULL,
      source_type TEXT NOT NULL DEFAULT 'user_request',
      source_ref TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS session_fts USING fts5(
      session_id UNINDEXED,
      project_id UNINDEXED,
      title,
      content
    );
  `);

  // Migrate existing projects & sessions tables if columns were added after initial DB creation
  const projectCols = sqlite
    .prepare("PRAGMA table_info(projects)")
    .all() as Array<{ name: string }>;
  if (!projectCols.some((c) => c.name === "is_self_repo")) {
    sqlite.exec("ALTER TABLE projects ADD COLUMN is_self_repo INTEGER NOT NULL DEFAULT 0;");
  }

  const sessionCols = sqlite
    .prepare("PRAGMA table_info(sessions)")
    .all() as Array<{ name: string }>;
  const existingSessionCols = new Set(sessionCols.map((c) => c.name));
  if (!existingSessionCols.has("folder_id")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN folder_id TEXT;");
  }
  if (!existingSessionCols.has("origin_tool")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN origin_tool TEXT NOT NULL DEFAULT 'pump';");
  }
  if (!existingSessionCols.has("origin_metadata_path")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN origin_metadata_path TEXT;");
  }
  if (!existingSessionCols.has("starred")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN starred INTEGER NOT NULL DEFAULT 0;");
  }
  if (!existingSessionCols.has("sort_order")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;");
  }
  if (!existingSessionCols.has("parent_session_id")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;");
  }
  if (!existingSessionCols.has("branched_from_seq")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN branched_from_seq INTEGER;");
  }
  if (!existingSessionCols.has("title_custom")) {
    sqlite.exec("ALTER TABLE sessions ADD COLUMN title_custom INTEGER NOT NULL DEFAULT 0;");
  }

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS project_tool_usage (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      tool_id TEXT NOT NULL,
      use_count INTEGER NOT NULL DEFAULT 0,
      detected_in_project INTEGER NOT NULL DEFAULT 0,
      detected_reason TEXT,
      last_used_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_project_tool_usage_proj_tool
      ON project_tool_usage(project_id, tool_id);

    CREATE TABLE IF NOT EXISTS project_file_stats (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      relative_path TEXT NOT NULL,
      user_open_count INTEGER NOT NULL DEFAULT 0,
      user_edit_count INTEGER NOT NULL DEFAULT 0,
      ai_edit_count INTEGER NOT NULL DEFAULT 0,
      last_touched_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, relative_path)
    );

    CREATE TABLE IF NOT EXISTS project_run_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      command TEXT NOT NULL,
      label TEXT,
      runner_kind TEXT,
      started_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_project_run_history_proj
      ON project_run_history(project_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS project_overview_cache (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      overview_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_checkpoints (
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      event_seq INTEGER NOT NULL,
      git_ref TEXT,
      git_head TEXT,
      untracked_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (session_id, event_seq)
    );
  `);

  const db = drizzle(sqlite, { schema });

  return {
    sqlite,
    db,
    close: () => sqlite.close(),
  };
}
