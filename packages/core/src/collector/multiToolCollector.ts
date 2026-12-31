import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import chokidar, { type FSWatcher } from "chokidar";
import { CHATS_PROJECT_ID } from "@pump/shared";
import type {
  DiscoveredExternalProject,
  ImportPrefs,
  ImportSettingsSnapshot,
  ImportToolId,
  OriginTool,
  Project,
  ProviderId,
  Session,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import {
  applyPrefsToRoots,
  detectImportTools,
  readImportPrefs,
  writeImportPrefs,
} from "./importPrefs.js";
import { loadChatGptExportFile, loadCodexChatGptCatalog } from "./chatgptImport.js";
import { isInternalHelperPrompt } from "./noiseFilter.js";
import { inspectGitRepo } from "../git/gitService.js";

export interface ScraperRoots {
  claudeProjectsDir: string;
  antigravityBrainDir: string;
  antigravityCliBrainDir?: string;
  codexSessionsDir: string;
  geminiTmpDir: string;
}

export function getDefaultScraperRoots(): ScraperRoots {
  const home = os.homedir();
  return {
    claudeProjectsDir: path.join(home, ".claude", "projects"),
    antigravityBrainDir: path.join(home, ".gemini", "antigravity", "brain"),
    antigravityCliBrainDir: path.join(home, ".gemini", "antigravity-cli", "brain"),
    codexSessionsDir:
      process.env.CODEX_HOME
        ? path.join(process.env.CODEX_HOME, "sessions")
        : path.join(home, ".codex", "sessions"),
    geminiTmpDir: path.join(home, ".gemini", "tmp"),
  };
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function pathBelongsToProject(candidatePath: string, projectRoot: string): boolean {
  const cand = normalizePathKey(candidatePath);
  const root = normalizePathKey(projectRoot);
  if (cand === root) return true;
  const sep = process.platform === "win32" ? "\\" : "/";
  return cand.startsWith(root + sep);
}

function isTempProjectPath(p: string): boolean {
  const norm = p.replaceAll("\\", "/").toLowerCase();
  const tmpNorm = os.tmpdir().replaceAll("\\", "/").toLowerCase();
  return (
    (tmpNorm.length > 1 && norm.startsWith(tmpNorm)) ||
    norm.includes("/appdata/local/temp/") ||
    norm.startsWith("/tmp/") ||
    norm.startsWith("/private/tmp/")
  );
}

function countDirEntriesQuick(dir: string, limit = 500): number {
  try {
    const entries = fs.readdirSync(dir);
    return Math.min(entries.length, limit + 1);
  } catch {
    return 0;
  }
}

async function capRecentFilesPerDir(
  files: string[],
  maxPerDir = 150,
): Promise<string[]> {
  if (files.length <= maxPerDir) return files;
  const byDir = new Map<string, string[]>();
  for (const f of files) {
    const dir = path.dirname(f);
    let arr = byDir.get(dir);
    if (!arr) {
      arr = [];
      byDir.set(dir, arr);
    }
    arr.push(f);
  }
  const out: string[] = [];
  for (const dirFiles of byDir.values()) {
    if (dirFiles.length <= maxPerDir) {
      out.push(...dirFiles);
      continue;
    }
    const withMtime: Array<{ file: string; mtimeMs: number }> = [];
    const CHUNK = 64;
    for (let i = 0; i < dirFiles.length; i += CHUNK) {
      const slice = dirFiles.slice(i, i + CHUNK);
      const stats = await Promise.all(
        slice.map(async (file) => {
          try {
            const st = await fs.promises.stat(file);
            return { file, mtimeMs: st.mtimeMs };
          } catch {
            return { file, mtimeMs: 0 };
          }
        }),
      );
      withMtime.push(...stats);
    }
    withMtime.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < Math.min(maxPerDir, withMtime.length); i++) {
      out.push(withMtime[i]!.file);
    }
  }
  return out;
}

async function walkFiles(
  dir: string,
  predicate: (file: string) => boolean,
  maxDepth = 4,
): Promise<string[]> {
  const out: string[] = [];
  const visit = async (cur: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) {
        await visit(full, depth + 1);
      } else if (e.isFile() && predicate(full)) {
        out.push(full);
      }
    }
  };
  await visit(dir, 0);
  return out;
}

function extractTextBlocks(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) {
    if (b && typeof b === "object") {
      const obj = b as Record<string, unknown>;
      if (typeof obj.text === "string") parts.push(obj.text);
    }
  }
  return parts.join("\n").trim();
}

export interface ImportedImage {
  name: string;
  mimeType: string;
  savedPath: string;
}

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
};

/**
 * Images the user attached to an Antigravity message. The request text can be empty when only
 * an image was sent; the files are listed in the message's metadata block.
 */
export function extractAntigravityUserImages(raw: string): ImportedImage[] {
  const block = raw.match(/The user has uploaded \d+ image\(s\):\s*([\s\S]*?)(?:\r?\n\s*\r?\n|You can embed|<\/ADDITIONAL_METADATA>|$)/i);
  if (!block?.[1]) return [];
  const images: ImportedImage[] = [];
  for (const line of block[1].split(/\r?\n/)) {
    const m = line.match(/^\s*-\s+(.+?)\s*$/);
    if (!m) continue;
    const filePath = m[1]!.replace(/\//g, path.sep);
    const mimeType = IMAGE_MIME[path.extname(filePath).slice(1).toLowerCase()];
    if (mimeType) images.push({ name: path.basename(filePath), mimeType, savedPath: filePath });
  }
  return images;
}

function cleanAntigravityUserPrompt(raw: string): string {
  const match = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (match && match[1]) {
    return match[1].trim();
  }
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "")
    .trim();
}

function extractPathsFromText(text: string): string[] {
  const found: string[] = [];
  // Windows paths e.g. C:\Stuff\Workspace\project or c:/Stuff/Workspace/project
  const winMatches = text.match(/[a-zA-Z]:[\\/][^\s"'`<>|)\]]+/g);
  if (winMatches) {
    for (const m of winMatches) {
      found.push(m.replace(/\\+$/, ""));
    }
  }
  // file:/// URLs
  const fileUrls = text.match(/file:\/\/\/[^\s"'`<>|)\]]+/g);
  if (fileUrls) {
    for (const u of fileUrls) {
      try {
        let p = decodeURIComponent(u.replace(/^file:\/\//i, ""));
        if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
        found.push(p.split("#")[0]!);
      } catch {
        // Ignore invalid URI
      }
    }
  }
  return found;
}

interface SubagentTranscriptEntry {
  role: "assistant" | "tool" | "system";
  text: string;
}

interface SubagentSpawnRecord {
  conversationId: string;
  role: string;
  typeName: string;
  prompt: string;
  transcript: SubagentTranscriptEntry[];
}

type ParsedMessageItem =
  | { role: "user" | "assistant"; text: string; images?: ImportedImage[] }
  | { role: "subagent"; text: string; subagent: SubagentSpawnRecord };

interface ParsedExternalConversation {
  originTool: OriginTool;
  provider: ProviderId;
  externalSessionId: string;
  cwd: string;
  title: string;
  hasExplicitTitle?: boolean;
  metadataPath: string;
  createdAt: number;
  updatedAt: number;
  messages: ParsedMessageItem[];
}

interface AntigravitySummaryMeta {
  title: string;
  lastModifiedAt: number | null;
  workspacePaths: string[];
}

interface AgMetaCacheEntry {
  loadedAt: number;
  meta: Map<string, AntigravitySummaryMeta>;
}

interface TitleCacheEntry {
  loadedAt: number;
  titles: Map<string, string>;
}

const TITLE_CACHE_TTL_MS = 15_000;
const antigravityMetaCache = new Map<string, AgMetaCacheEntry>();
const codexTitleCache = new Map<string, TitleCacheEntry>();

function parseWorkspaceUriToPath(uri: string): string | null {
  if (!uri || typeof uri !== "string") return null;
  if (!uri.toLowerCase().startsWith("file://")) return uri;
  try {
    let p = decodeURIComponent(uri.replace(/^file:\/\//i, ""));
    if (/^\/[a-zA-Z]:/.test(p)) p = p.slice(1);
    return p;
  } catch {
    return null;
  }
}

function parseIsoOrSqliteTs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== "string") return null;
  // Handle SQLite format: "2026-12-19 19:50:14.824396+00:00"
  const normalized = raw.includes(" ") && !raw.includes("T") ? raw.replace(" ", "T") : raw;
  const ts = Date.parse(normalized);
  return Number.isFinite(ts) ? ts : null;
}

function loadAntigravityMeta(
  antigravityBrainDir: string,
): Map<string, AntigravitySummaryMeta> {
  const dbPath = path.join(
    path.dirname(antigravityBrainDir),
    "conversation_summaries.db",
  );
  const cached = antigravityMetaCache.get(dbPath);
  if (cached && Date.now() - cached.loadedAt < TITLE_CACHE_TTL_MS) {
    return cached.meta;
  }
  const meta = new Map<string, AntigravitySummaryMeta>();
  if (fs.existsSync(dbPath)) {
    try {
      const db = new Database(dbPath, { readonly: true, fileMustExist: true });
      try {
        const rows = db
          .prepare(
            "SELECT conversation_id AS id, title, last_modified_time AS lastMod, workspace_uris AS ws FROM conversation_summaries",
          )
          .all() as Array<{
          id: string;
          title: string | null;
          lastMod: string | null;
          ws: string | null;
        }>;
        for (const r of rows) {
          if (!r.id) continue;
          const workspacePaths: string[] = [];
          if (r.ws) {
            try {
              const parsedWs = JSON.parse(r.ws) as unknown;
              if (Array.isArray(parsedWs)) {
                for (const u of parsedWs) {
                  if (typeof u === "string") {
                    const p = parseWorkspaceUriToPath(u);
                    if (p) workspacePaths.push(p);
                  }
                }
              }
            } catch {
              // ignore invalid json
            }
          }
          meta.set(r.id, {
            title: (r.title ?? "").trim(),
            lastModifiedAt: parseIsoOrSqliteTs(r.lastMod),
            workspacePaths,
          });
        }
      } finally {
        db.close();
      }
    } catch {
      // Ignore if locked or schema differs
    }
  }
  antigravityMetaCache.set(dbPath, { loadedAt: Date.now(), meta });
  return meta;
}

function loadCodexTitles(codexSessionsDir: string): Map<string, string> {
  const sqliteDir = path.join(path.dirname(codexSessionsDir), "sqlite");
  const cached = codexTitleCache.get(sqliteDir);
  if (cached && Date.now() - cached.loadedAt < TITLE_CACHE_TTL_MS) {
    return cached.titles;
  }
  const titles = new Map<string, string>();
  if (fs.existsSync(sqliteDir)) {
    for (const file of ["codex.db", "codex-dev.db"]) {
      const dbPath = path.join(sqliteDir, file);
      if (!fs.existsSync(dbPath)) continue;
      try {
        const db = new Database(dbPath, { readonly: true, fileMustExist: true });
        try {
          const rows = db
            .prepare(
              "SELECT thread_id AS id, display_title AS title FROM local_thread_catalog WHERE display_title IS NOT NULL AND display_title != ''",
            )
            .all() as Array<{ id: string; title: string }>;
          for (const r of rows) {
            if (r.id && r.title?.trim()) {
              titles.set(r.id, r.title.trim());
            }
          }
        } finally {
          db.close();
        }
      } catch {
        // Ignore if locked or table absent
      }
    }
  }
  codexTitleCache.set(sqliteDir, { loadedAt: Date.now(), titles });
  return titles;
}

export function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 160);
}

function unquoteArg(val: unknown): string {
  if (typeof val !== "string") return "";
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // fall through
    }
  }
  return trimmed;
}

async function readAntigravitySubagentTranscript(
  brainDir: string,
  childConversationId: string,
): Promise<SubagentTranscriptEntry[]> {
  const childPath = path.join(
    brainDir,
    childConversationId,
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  let raw: string;
  try {
    raw = await fs.promises.readFile(childPath, "utf8");
  } catch {
    return [];
  }

  const out: SubagentTranscriptEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      const content = typeof entry.content === "string" ? entry.content.trim() : "";
      if (entry.type === "PLANNER_RESPONSE" && content) {
        out.push({ role: "assistant", text: content });
      } else if (entry.type === "GENERIC" && content) {
        out.push({ role: "tool", text: content.slice(0, 1200) });
      }
    } catch {
      // skip malformed line
    }
  }
  return out;
}

function isNoiseProbePrompt(text: string): boolean {
  const normalized = text.trim().toLowerCase().replace(/[.!?]+$/g, "");
  return (
    normalized === "reply ok" ||
    normalized === "ping" ||
    normalized === "healthcheck" ||
    normalized === "ok"
  );
}

function cleanCodexUserText(raw: string): string {
  // Strip injected XML context blocks like <recommended_plugins>...</recommended_plugins>,
  // <environment_context>...</environment_context>, <INSTRUCTIONS>...</INSTRUCTIONS>, etc.
  let cleaned = raw
    .replace(
      /<(recommended_plugins|environment_context|instructions|permissions instructions|collaboration_mode|user_instructions|turn_aborted)[^>]*>[\s\S]*?<\/\1>/gi,
      "",
    )
    .trim();
  // If the entire text started with an unclosed XML wrapper block, skip it for title purposes
  if (/^<(recommended_plugins|environment_context|instructions|permissions\s+instructions|collaboration_mode)\b/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function encodeClaudeProjectDirName(projectRoot: string): string {
  // Claude Code encodes non-alphanumeric path chars (colons, slashes, spaces, dots, underscores) as "-"
  // e.g. "C:\Users\me\Desktop\christmas planning" -> "C--Users-me-Desktop-christmas-planning"
  return path.resolve(projectRoot).replace(/[^a-zA-Z0-9-]/g, "-");
}

/**
 * Finds the encoded `~/.claude/projects` directories for a project root, including
 * sessions started in subdirectories and `.claude/worktrees/*` under that project.
 */
export function findClaudeProjectDirsForRoot(
  claudeProjectsDir: string,
  projectRoot: string,
): Array<{ dir: string; isExactRoot: boolean }> {
  const encodedRoot = encodeClaudeProjectDirName(projectRoot);
  const encodedLower =
    process.platform === "win32" ? encodedRoot.toLowerCase() : encodedRoot;
  const out: Array<{ dir: string; isExactRoot: boolean }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(claudeProjectsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const nameKey = process.platform === "win32" ? e.name.toLowerCase() : e.name;
    if (nameKey === encodedLower) {
      out.unshift({ dir: path.join(claudeProjectsDir, e.name), isExactRoot: true });
    } else if (nameKey.startsWith(encodedLower + "-")) {
      out.push({ dir: path.join(claudeProjectsDir, e.name), isExactRoot: false });
    }
  }
  return out;
}

const MAX_TRANSCRIPT_READ_BYTES = 12 * 1024 * 1024; // 12 MB cap so 150-260 MB transcripts never stall the daemon

async function readBoundedTextFile(
  filePath: string,
  size: number,
  maxBytes = MAX_TRANSCRIPT_READ_BYTES,
): Promise<string> {
  if (size <= maxBytes) {
    return fs.promises.readFile(filePath, "utf8");
  }
  // For huge transcripts (>12 MB), read 64 KB head (for cwd/metadata) + 2 MB tail (for recent messages)
  const headLen = Math.min(64 * 1024, size);
  const tailLen = Math.min(2 * 1024 * 1024, Math.max(0, size - headLen));
  const fd = await fs.promises.open(filePath, "r");
  try {
    const headBuf = Buffer.alloc(headLen);
    await fd.read(headBuf, 0, headLen, 0);
    if (tailLen <= 0) return headBuf.toString("utf8");
    const tailBuf = Buffer.alloc(tailLen);
    await fd.read(tailBuf, 0, tailLen, size - tailLen);
    return headBuf.toString("utf8") + "\n" + tailBuf.toString("utf8");
  } finally {
    await fd.close();
  }
}

async function parseClaudeFile(
  filePath: string,
  fallbackCwd?: string,
): Promise<ParsedExternalConversation | null> {
  let raw: string;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
    raw = await readBoundedTextFile(filePath, stat.size);
  } catch {
    return null;
  }

  let cwd: string | null = fallbackCwd ?? null;
  let externalSessionId = path.basename(filePath, ".jsonl");
  const messages: Array<{ role: "user" | "assistant"; text: string }> = [];
  let firstTs = stat.birthtimeMs || stat.mtimeMs;
  let lastTs = stat.mtimeMs;
  let hasSdkProbeOrigin = false;
  let hasSidechainFlag = false;
  let isSdkCli = false;
  let explicitTitle: string | null = null;
  let summaryTitle: string | null = null;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (entry.isSidechain === true) {
        hasSidechainFlag = true;
      }
      if (entry.entrypoint === "sdk-cli") {
        isSdkCli = true;
      }
      if (!cwd && typeof entry.cwd === "string") cwd = entry.cwd;
      if (
        entry.type === "custom-title" &&
        typeof entry.customTitle === "string" &&
        entry.customTitle.trim()
      ) {
        explicitTitle = entry.customTitle.trim();
      } else if (
        entry.type === "summary" &&
        typeof entry.summary === "string" &&
        entry.summary.trim()
      ) {
        summaryTitle = entry.summary.trim();
      } else if (
        !explicitTitle &&
        typeof entry.customTitle === "string" &&
        entry.customTitle.trim()
      ) {
        explicitTitle = entry.customTitle.trim();
      }
      if (
        !cwd &&
        entry.attachment &&
        typeof entry.attachment === "object" &&
        (entry.attachment as Record<string, unknown>).type === "environment"
      ) {
        const snap = (entry.attachment as Record<string, unknown>).snapshot as
          | Record<string, unknown>
          | undefined;
        if (snap && typeof snap.workingDirectory === "string") {
          cwd = snap.workingDirectory;
        }
      }
      if (entry.promptSource === "sdk" || entry.turnOrigin === "sdk") {
        hasSdkProbeOrigin = true;
      }
      if (typeof entry.sessionId === "string") externalSessionId = entry.sessionId;
      if (typeof entry.timestamp === "string") {
        const ts = Date.parse(entry.timestamp);
        if (Number.isFinite(ts)) {
          if (messages.length === 0) firstTs = ts;
          lastTs = ts;
        }
      }
      if (entry.type === "user" && entry.message && typeof entry.message === "object") {
        const msg = entry.message as Record<string, unknown>;
        const text = extractTextBlocks(msg.content);
        if (text) messages.push({ role: "user", text });
      } else if (
        entry.type === "assistant" &&
        entry.message &&
        typeof entry.message === "object"
      ) {
        const msg = entry.message as Record<string, unknown>;
        const text = extractTextBlocks(msg.content);
        if (text) messages.push({ role: "assistant", text });
      }
    } catch {
      // Skip malformed partial lines
    }
  }

  if (!cwd || messages.length === 0) return null;
  const userMessages = messages.filter((m) => m.role === "user");
  if (
    userMessages.length > 0 &&
    userMessages.length <= 1 &&
    isNoiseProbePrompt(userMessages[0]!.text) &&
    (hasSdkProbeOrigin || messages.length <= 2)
  ) {
    return null;
  }
  // Our own internal one-shot CLI helpers (`claude --print`) must never be imported as chats.
  if (userMessages.length >= 1 && isInternalHelperPrompt(userMessages[0]!.text)) {
    return null;
  }
  if (hasSidechainFlag) return null;
  if (isSdkCli && cwd && isTempProjectPath(cwd)) return null;
  const firstUser = userMessages[0]?.text ?? "Claude CLI Session";
  const resolvedExplicit = explicitTitle ?? summaryTitle;
  const title = (resolvedExplicit ?? firstUser)
    .slice(0, 96)
    .replace(/\s+/g, " ")
    .trim();

  return {
    originTool: "claude_code",
    provider: "claude",
    externalSessionId,
    cwd,
    title: title || "Claude Code Session",
    hasExplicitTitle: Boolean(resolvedExplicit),
    metadataPath: filePath,
    createdAt: firstTs,
    updatedAt: lastTs,
    messages,
  };
}

async function parseAntigravityTranscript(
  transcriptPath: string,
  knownProjectRoots: string[],
): Promise<ParsedExternalConversation | null> {
  let raw: string;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(transcriptPath);
    raw = await fs.promises.readFile(transcriptPath, "utf8");
  } catch {
    return null;
  }

  const fullPath = path.join(path.dirname(transcriptPath), "transcript_full.jsonl");
  const fullByStep = new Map<number, string>();
  if (fs.existsSync(fullPath)) {
    try {
      const fullStat = await fs.promises.stat(fullPath);
      const fullRaw = await readBoundedTextFile(fullPath, fullStat.size);
      for (const line of fullRaw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const entry = JSON.parse(line) as Record<string, unknown>;
        if (
          typeof entry.step_index === "number" &&
          typeof entry.content === "string"
        ) {
          fullByStep.set(entry.step_index, entry.content);
        }
      }
    } catch {
      // Fall back to compact transcript
    }
  }

  // brain/<conversation-id>/.system_generated/logs/transcript.jsonl
  const logsDir = path.dirname(transcriptPath);
  const sysDir = path.dirname(logsDir);
  const convDir = path.dirname(sysDir);
  const brainDir = path.dirname(convDir);
  const conversationId = path.basename(convDir);

  const messages: ParsedMessageItem[] = [];
  const pendingSubagents: Array<{ role: string; typeName: string; prompt: string }> = [];
  const candidatePaths: string[] = [];
  let hasUserInput = false;
  let firstTs = stat.birthtimeMs || stat.mtimeMs;
  let lastTs = stat.mtimeMs;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      if (typeof entry.created_at === "string") {
        const ts = Date.parse(entry.created_at);
        if (Number.isFinite(ts)) {
          if (messages.length === 0) firstTs = ts;
          lastTs = ts;
        }
      }

      const stepIdx = typeof entry.step_index === "number" ? entry.step_index : -1;
      const content =
        (stepIdx >= 0 ? fullByStep.get(stepIdx) : undefined) ??
        (typeof entry.content === "string" ? entry.content : "");

      if (content) {
        candidatePaths.push(...extractPathsFromText(content));
      }

      if (Array.isArray(entry.tool_calls)) {
        for (const tc of entry.tool_calls) {
          if (tc && typeof tc === "object") {
            const tcObj = tc as Record<string, unknown>;
            const argsObj =
              tcObj.args && typeof tcObj.args === "object"
                ? (tcObj.args as Record<string, unknown>)
                : null;
            const argsStr = JSON.stringify(tcObj.args ?? "");
            candidatePaths.push(...extractPathsFromText(argsStr));
            if (tcObj.name === "invoke_subagent" && argsObj) {
              pendingSubagents.push({
                role: unquoteArg(argsObj.Role) || "Subagent",
                typeName: unquoteArg(argsObj.TypeName) || "subagent",
                prompt: unquoteArg(argsObj.Prompt),
              });
            }
          }
        }
      }

      if (entry.type === "USER_INPUT" && content) {
        // `<USER_REQUEST></USER_REQUEST>` with nothing inside is an image-only message.
        const requested = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
        const cleaned = requested ? requested[1]!.trim() : cleanAntigravityUserPrompt(content);
        const images = extractAntigravityUserImages(content);
        if (cleaned || images.length > 0) {
          hasUserInput = true;
          messages.push({
            role: "user",
            text: cleaned,
            ...(images.length > 0 ? { images } : {}),
          });
        }
      } else if (entry.type === "PLANNER_RESPONSE" && content) {
        messages.push({ role: "assistant", text: content.trim() });
      } else if (
        entry.type === "GENERIC" &&
        content &&
        content.includes("Created the following subagent:")
      ) {
        const idMatch = content.match(/"conversationId"\s*:\s*"([^"]+)"/);
        if (idMatch?.[1]) {
          const childId = idMatch[1];
          const meta = pendingSubagents.shift() ?? {
            role: "Subagent",
            typeName: "subagent",
            prompt: "",
          };
          const transcript = await readAntigravitySubagentTranscript(
            brainDir,
            childId,
          );
          messages.push({
            role: "subagent",
            text: `Spawned ${meta.role} (${meta.typeName})`,
            subagent: {
              conversationId: childId,
              role: meta.role,
              typeName: meta.typeName,
              prompt: meta.prompt,
              transcript,
            },
          });
        }
      }
    } catch {
      // Skip malformed line
    }
  }

  // Subagent transcripts have no human USER_INPUT — skip importing them as standalone sidebar chats
  // since they are already nested inside their parent conversation's invoke_subagent notifications.
  if (!hasUserInput || messages.length === 0) return null;

  const agMeta = loadAntigravityMeta(brainDir).get(conversationId);
  if (agMeta?.workspacePaths.length) {
    candidatePaths.unshift(...agMeta.workspacePaths);
  }
  if (agMeta?.lastModifiedAt && agMeta.lastModifiedAt > lastTs) {
    lastTs = agMeta.lastModifiedAt;
  } else if (agMeta?.lastModifiedAt) {
    // Prefer Antigravity's authoritative last_modified_time for exact ordering parity
    lastTs = agMeta.lastModifiedAt;
  }

  // Match against known project roots first
  let matchedCwd: string | null = null;
  for (const root of knownProjectRoots) {
    if (
      candidatePaths.some((cp) => pathBelongsToProject(cp, root)) ||
      raw.toLowerCase().includes(root.toLowerCase())
    ) {
      matchedCwd = root;
      break;
    }
  }

  // Fallback for project discovery: pick an existing workspace path mentioned in tool calls
  if (!matchedCwd) {
    for (const cp of candidatePaths) {
      if (
        !cp.toLowerCase().includes(".gemini") &&
        fs.existsSync(cp)
      ) {
        try {
          const st = fs.statSync(cp);
          matchedCwd = st.isDirectory() ? cp : path.dirname(cp);
          break;
        } catch {
          // Ignore inaccessible
        }
      }
    }
  }

  // No folder context at all: still a chat. "" marks it as a folderless chat so the
  // collector files it under the built-in Chats project.
  const explicitAgTitle = agMeta?.title || null;
  const firstUser =
    messages.find((m) => m.role === "user" && m.text)?.text ?? "Antigravity Conversation";
  const title = (explicitAgTitle ?? firstUser)
    .slice(0, 96)
    .replace(/\s+/g, " ")
    .trim();

  return {
    originTool: "antigravity",
    provider: "agy",
    externalSessionId: conversationId,
    cwd: matchedCwd ?? "",
    title: title || "Antigravity Session",
    hasExplicitTitle: Boolean(explicitAgTitle),
    metadataPath: transcriptPath,
    createdAt: firstTs,
    updatedAt: lastTs,
    messages,
  };
}

async function parseCodexFile(
  filePath: string,
  codexSessionsDir?: string,
): Promise<ParsedExternalConversation | null> {
  let raw: string;
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
    raw = await readBoundedTextFile(filePath, stat.size);
  } catch {
    return null;
  }

  let cwd: string | null = null;
  let externalSessionId = path.basename(filePath, ".jsonl");
  const messages: Array<{ role: "user" | "assistant"; text: string }> = [];
  let firstTs = stat.birthtimeMs || stat.mtimeMs;
  let lastTs = stat.mtimeMs;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line) as Record<string, unknown>;
      const payload =
        entry.payload && typeof entry.payload === "object"
          ? (entry.payload as Record<string, unknown>)
          : {};

      if (entry.type === "session_meta") {
        if (typeof payload.id === "string") externalSessionId = payload.id;
        if (typeof payload.cwd === "string") cwd = payload.cwd;
        if (typeof payload.timestamp === "string") {
          const ts = Date.parse(payload.timestamp);
          if (Number.isFinite(ts)) firstTs = ts;
        }
      } else if (entry.type === "response_item" && payload.type === "message") {
        const role = payload.role === "user" ? "user" : payload.role === "assistant" ? "assistant" : null;
        const text = extractTextBlocks(payload.content);
        if (role && text) messages.push({ role, text });
      } else if (entry.type === "event_msg") {
        if (payload.type === "user_message" && typeof payload.message === "string") {
          messages.push({ role: "user", text: payload.message.trim() });
        } else if (
          payload.type === "agent_message" &&
          typeof payload.message === "string"
        ) {
          messages.push({ role: "assistant", text: payload.message.trim() });
        }
      }
    } catch {
      // Skip malformed line
    }
  }

  if (!cwd || messages.length === 0) return null;
  const userMessages = messages
    .filter((m) => m.role === "user")
    .map((m) => cleanCodexUserText(m.text))
    .filter(Boolean);
  if (userMessages.length === 1 && isNoiseProbePrompt(userMessages[0]!) && messages.length <= 2) {
    return null;
  }
  if (userMessages.length >= 1 && isInternalHelperPrompt(userMessages[0]!)) {
    return null;
  }
  const cxTitles = codexSessionsDir ? loadCodexTitles(codexSessionsDir) : null;
  const explicitCxTitle = cxTitles?.get(externalSessionId) ?? null;
  const firstUser = userMessages[0] ?? "Codex Session";
  const title = (explicitCxTitle ?? firstUser)
    .slice(0, 96)
    .replace(/\s+/g, " ")
    .trim();

  return {
    originTool: "codex",
    provider: "codex",
    externalSessionId,
    cwd,
    title: title || "Codex Session",
    hasExplicitTitle: Boolean(explicitCxTitle),
    metadataPath: filePath,
    createdAt: firstTs,
    updatedAt: lastTs,
    messages,
  };
}

export class MultiToolCollector {
  private watchers: FSWatcher[] = [];
  private fileStatCache = new Map<string, string>();
  private metaSyncTimer: ReturnType<typeof setInterval> | null = null;

  private async isFileUnchanged(filePath: string): Promise<string | null> {
    try {
      const st = await fs.promises.stat(filePath);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (this.fileStatCache.get(filePath) === sig) return null;
      return sig;
    } catch {
      return null;
    }
  }

  constructor(
    private readonly store: PumpStore,
    private readonly onSessionUpdated: (session: Session) => void,
    rootsOverride?: ScraperRoots,
  ) {
    this.baseRoots = rootsOverride ?? getDefaultScraperRoots();
    // Per-tool import choices only apply to the real default roots (tests pass their own).
    this.usePrefs = rootsOverride === undefined;
    this.importPrefs = this.usePrefs ? readImportPrefs() : null;
  }

  private readonly baseRoots: ScraperRoots;
  private readonly usePrefs: boolean;
  private importPrefs: ImportPrefs | null;

  private get roots(): ScraperRoots {
    return this.importPrefs ? applyPrefsToRoots(this.baseRoots, this.importPrefs) : this.baseRoots;
  }

  getImportSettings(): ImportSettingsSnapshot {
    const prefs = this.importPrefs ?? readImportPrefs();
    return {
      tools: detectImportTools(this.baseRoots, prefs),
      autoImportNew: prefs.autoImportNew,
      configured: prefs.configured,
    };
  }

  /** Persist new import choices, rebuild the watchers, and import newly enabled tools now. */
  async setImportSettings(update: {
    tools?: Partial<Record<ImportToolId, boolean>>;
    autoImportNew?: boolean;
  }): Promise<ImportSettingsSnapshot> {
    const cur = readImportPrefs();
    const next: ImportPrefs = {
      version: 1,
      tools: { ...cur.tools, ...(update.tools ?? {}) },
      autoImportNew: update.autoImportNew ?? cur.autoImportNew,
      configured: true,
    };
    writeImportPrefs(next);
    if (this.usePrefs) this.importPrefs = next;
    if (this.watchers.length > 0) {
      await this.stop();
      this.start();
    }
    void this.scanChats()
      .then(() => this.scanAllProjects())
      .catch(() => {});
    return this.getImportSettings();
  }

  start(): void {
    if (this.watchers.length > 0) return;

    const watchIfExists = (
      dir: string,
      ext: string,
      handler: (file: string) => void,
    ) => {
      if (!fs.existsSync(dir)) return;
      const w = chokidar.watch(dir, {
        ignoreInitial: true,
        depth: 4,
        usePolling: false,
        ignored: /(^|[\\/])(steps|scratch|browser_sandbox|\.user_uploaded|node_modules|\.git)([\\/]|$)/,
        awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 250 },
      });
      w.on("add", (f) => {
        if (f.endsWith(ext)) handler(f);
      });
      w.on("change", (f) => {
        if (f.endsWith(ext)) handler(f);
      });
      this.watchers.push(w);
    };

    // Watch the encoded Claude folders (root + subdirectories/worktrees) of the user's real
    // (non-Temp) projects (depth: 1), skipping any folder with >500 files so chokidar stays fast.
    const watchedClaudeDirs = new Set<string>();
    for (const proj of this.store.listProjects()) {
      if (proj.id === CHATS_PROJECT_ID || isTempProjectPath(proj.rootPath)) continue;
      for (const { dir: encodedDir, isExactRoot } of findClaudeProjectDirsForRoot(
        this.roots.claudeProjectsDir,
        proj.rootPath,
      )) {
        const key = normalizePathKey(encodedDir);
        if (watchedClaudeDirs.has(key)) continue;
        if (fs.existsSync(encodedDir) && countDirEntriesQuick(encodedDir, 500) <= 500) {
          watchedClaudeDirs.add(key);
          const w = chokidar.watch(encodedDir, {
            ignoreInitial: true,
            depth: 1,
            usePolling: false,
            awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 250 },
          });
          const ingestClaude = (f: string) => {
            if (!f.endsWith(".jsonl")) return;
            void parseClaudeFile(f, isExactRoot ? proj.rootPath : undefined)
              .then((parsed) =>
                parsed && pathBelongsToProject(parsed.cwd, proj.rootPath)
                  ? this.ingestParsed(parsed, proj)
                  : undefined,
              )
              .catch((err) => {
                console.error("[collector] claude ingest error:", err);
              });
          };
          w.on("add", ingestClaude);
          w.on("change", ingestClaude);
          this.watchers.push(w);
        }
      }
    }
    for (const brainDir of this.getAntigravityBrainDirs()) {
      watchIfExists(brainDir, "transcript.jsonl", (f) => {
        const roots = this.store.listProjects().map((p) => p.rootPath);
        void parseAntigravityTranscript(f, roots)
          .then((parsed) => (parsed ? this.ingestParsed(parsed) : undefined))
          .catch((err) => {
            console.error("[collector] antigravity ingest error:", err);
          });
      });
    }
    watchIfExists(this.roots.codexSessionsDir, ".jsonl", (f) => {
      void parseCodexFile(f, this.roots.codexSessionsDir)
        .then((parsed) => (parsed ? this.ingestParsed(parsed) : undefined))
        .catch((err) => {
          console.error("[collector] codex ingest error:", err);
        });
    });

    // Keep chats from other tools (no project context) in sync
    if (!this.chatScanTimer) {
      this.chatScanTimer = setInterval(() => {
        void this.scanChats().catch(() => {});
      }, 60_000);
    }

    // Periodically sync authoritative titles & timestamps from Antigravity/Codex SQLite DBs (<5ms)
    if (!this.metaSyncTimer) {
      this.metaSyncTimer = setInterval(() => {
        try {
          this.syncClientMetadata();
        } catch {
          // Non-fatal
        }
      }, 15_000);
    }
  }

  async stop(): Promise<void> {
    if (this.chatScanTimer) {
      clearInterval(this.chatScanTimer);
      this.chatScanTimer = null;
    }
    if (this.metaSyncTimer) {
      clearInterval(this.metaSyncTimer);
      this.metaSyncTimer = null;
    }
    await Promise.all(this.watchers.map((w) => w.close()));
    this.watchers = [];
  }

  private getAntigravityBrainDirs(): string[] {
    const dirs = [this.roots.antigravityBrainDir, this.roots.antigravityCliBrainDir].filter(
      (d): d is string => Boolean(d),
    );
    const seen = new Set<string>();
    const out: string[] = [];
    for (const d of dirs) {
      const key = normalizePathKey(d);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(d);
    }
    return out;
  }

  /**
   * Fast (<5ms) metadata pass that syncs authoritative conversation titles and
   * timestamps from Antigravity's conversation_summaries.db and Codex's SQLite
   * catalog onto existing imported sessions (never overwriting SMP-renamed titles).
   */
  syncClientMetadata(projectId?: string): number {
    const agMeta = new Map<string, AntigravitySummaryMeta>();
    for (const dir of this.getAntigravityBrainDirs()) {
      for (const [k, v] of loadAntigravityMeta(dir)) {
        if (!agMeta.has(k)) agMeta.set(k, v);
      }
    }
    const cxTitles = loadCodexTitles(this.roots.codexSessionsDir);
    const sessions = this.store.listSessions(projectId);
    let updatedCount = 0;

    for (const s of sessions) {
      if (s.source === "pump" || !s.externalSessionId) continue;
      if (s.externalSessionId.includes("#branch-")) continue;

      if (s.originTool === "antigravity") {
        const meta = agMeta.get(s.externalSessionId);
        if (!meta) continue;
        const patch: Partial<{ title: string; updatedAt: number }> = {};
        if (!s.titleCustom && meta.title && s.title !== meta.title) {
          patch.title = meta.title.slice(0, 96);
        }
        if (
          meta.lastModifiedAt &&
          Math.abs(meta.lastModifiedAt - s.updatedAt) > 1000
        ) {
          const events = this.store.getEvents(s.id);
          const hasNativeSmp = events.some(
            (ev) =>
              (ev.type === "user_message" || ev.type === "assistant_message") &&
              !ev.payload.importedFrom,
          );
          if (!hasNativeSmp) {
            patch.updatedAt = meta.lastModifiedAt;
          } else if (meta.lastModifiedAt > s.updatedAt) {
            patch.updatedAt = meta.lastModifiedAt;
          }
        }
        if (patch.title !== undefined || patch.updatedAt !== undefined) {
          const updated = this.store.updateSession(s.id, {
            ...patch,
            updatedAt: patch.updatedAt ?? s.updatedAt,
          });
          this.onSessionUpdated(updated);
          updatedCount++;
        }
      } else if (s.originTool === "codex") {
        const title = cxTitles.get(s.externalSessionId);
        if (!s.titleCustom && title && s.title !== title) {
          const updated = this.store.updateSession(s.id, {
            title: title.slice(0, 96),
            updatedAt: s.updatedAt,
          });
          this.onSessionUpdated(updated);
          updatedCount++;
        }
      }
    }
    return updatedCount;
  }

  /** Set by the daemon: called after a chat was imported or gained new messages. */
  onSessionImported?: (session: Session) => void;

  private async ingestParsed(
    parsed: ParsedExternalConversation,
    explicitProject?: Project,
  ): Promise<"imported" | "updated" | "skipped"> {
    const result = await this.ingestParsedInner(parsed, explicitProject);
    if (result !== "skipped" && this.onSessionImported) {
      const session = this.store.findSessionByOriginId(
        parsed.originTool,
        parsed.externalSessionId,
      );
      if (session) this.onSessionImported(session);
    }
    return result;
  }

  /**
   * File a conversation that has no project context (cwd outside every tracked project
   * and not in a git repo, or no folder at all) under the built-in Chats project.
   */
  private async ingestAsChat(
    parsed: ParsedExternalConversation,
  ): Promise<"imported" | "updated" | "skipped"> {
    const chats = this.store.getProject(CHATS_PROJECT_ID);
    if (!chats) return "skipped";
    return this.ingestParsedInner(parsed, chats);
  }

  /** Whether `cwd` is a real, existing folder outside any git repo (cached). */
  private async isNonProjectCwd(cwd: string): Promise<boolean> {
    if (cwd === "") return true;
    const key = normalizePathKey(cwd);
    const cached = this.nonProjectCwdCache.get(key);
    if (cached !== undefined) return cached;
    let result = false;
    if (fs.existsSync(cwd) && !isTempProjectPath(cwd)) {
      result = !(await inspectGitRepo(cwd)).isGitRepo;
    }
    this.nonProjectCwdCache.set(key, result);
    return result;
  }

  /**
   * Imports the ChatGPT conversations the Codex Desktop app lists locally (titles and
   * times; the text stays on chatgpt.com until a ChatGPT export is imported). Skipped
   * when Codex importing is turned off, and when codex.db hasn't changed since last time.
   */
  async ingestChatGptCatalog(
    chats: Project,
  ): Promise<{ importedCount: number; updatedCount: number; total: number }> {
    const out = { importedCount: 0, updatedCount: 0, total: 0 };
    const sqliteDir = path.join(path.dirname(this.roots.codexSessionsDir), "sqlite");
    const dbFile = path.join(sqliteDir, "codex.db");
    const sigs: string[] = [];
    for (const f of [dbFile, `${dbFile}-wal`]) {
      try {
        const st = await fs.promises.stat(f);
        sigs.push(`${st.mtimeMs}:${st.size}`);
      } catch {
        sigs.push("-");
      }
    }
    if (sigs[0] === "-") return out;
    const sig = sigs.join("|");
    if (this.chatStatCache.get(dbFile) === sig) return out;

    const entries = loadCodexChatGptCatalog(
      sqliteDir,
      (file) => new Database(file, { readonly: true, fileMustExist: true }),
    );
    out.total = entries.length;
    for (const e of entries) {
      const res = await this.ingestParsed(
        {
          originTool: "codex",
          provider: "codex",
          externalSessionId: e.externalSessionId,
          cwd: "",
          title: e.title,
          hasExplicitTitle: true,
          metadataPath: dbFile,
          createdAt: e.createdAt,
          updatedAt: e.updatedAt,
          messages: [],
        },
        chats,
      );
      if (res === "imported") out.importedCount++;
      else if (res === "updated") out.updatedCount++;
      await yieldToEventLoop();
    }
    this.chatStatCache.set(dbFile, sig);
    return out;
  }

  private nonProjectCwdCache = new Map<string, boolean>();
  private chatStatCache = new Map<string, string>();
  private chatScanTimer: ReturnType<typeof setInterval> | null = null;

  private async chatFileChanged(filePath: string): Promise<string | null> {
    try {
      const st = await fs.promises.stat(filePath);
      const sig = `${st.mtimeMs}:${st.size}`;
      return this.chatStatCache.get(filePath) === sig ? null : sig;
    } catch {
      return null;
    }
  }
  private scanningChats = false;

  /**
   * Import chats from other tools that do not belong to any tracked project (no git
   * repo / no folder) into the built-in Chats project. Cheap after the first run
   * thanks to the per-file stat cache.
   */
  async scanChats(): Promise<{ importedCount: number; updatedCount: number }> {
    const out = { importedCount: 0, updatedCount: 0 };
    const chats = this.store.getProject(CHATS_PROJECT_ID);
    if (!chats || this.scanningChats) return out;
    this.scanningChats = true;
    try {
      const projects = this.store.listProjects();
      const trackedRoots = projects.filter((p) => p.id !== CHATS_PROJECT_ID);
      const roots = trackedRoots.map((p) => p.rootPath);
      const isTracked = (cwd: string) =>
        cwd !== "" && roots.some((r) => pathBelongsToProject(cwd, r));
      const record = (res: "imported" | "updated" | "skipped") => {
        if (res === "imported") out.importedCount++;
        else if (res === "updated") out.updatedCount++;
      };
      const handle = async (parsed: ParsedExternalConversation | null) => {
        if (!parsed || isTracked(parsed.cwd)) return;
        if (!(await this.isNonProjectCwd(parsed.cwd))) return;
        record(await this.ingestParsed(parsed, chats));
      };

      // Claude Code: folders that are not tracked projects.
      const trackedDirs = new Set(
        trackedRoots.map((p) => encodeClaudeProjectDirName(p.rootPath)),
      );
      let claudeDirs: string[] = [];
      try {
        claudeDirs = (
          await fs.promises.readdir(this.roots.claudeProjectsDir, {
            withFileTypes: true,
          })
        )
          .filter((d) => d.isDirectory() && !trackedDirs.has(d.name))
          .map((d) => d.name);
      } catch {
        // No Claude Code data on this machine
      }
      for (const name of claudeDirs) {
        if (/-temp-|-tmp-|appdata-local-temp/i.test(name)) continue;
        const dir = path.join(this.roots.claudeProjectsDir, name);
        const files = await capRecentFilesPerDir(
          await walkFiles(dir, (f) => f.endsWith(".jsonl"), 1),
          40,
        );
        for (const file of files) {
          const sig = await this.chatFileChanged(file);
          if (sig) {
            await handle(await parseClaudeFile(file));
            this.chatStatCache.set(file, sig);
          }
          await yieldToEventLoop();
        }
      }

      // Antigravity (desktop IDE + CLI)
      for (const brainDir of this.getAntigravityBrainDirs()) {
        for (const file of await walkFiles(
          brainDir,
          (f) => path.basename(f) === "transcript.jsonl",
          4,
        )) {
          const sig = await this.chatFileChanged(file);
          if (sig) {
            await handle(await parseAntigravityTranscript(file, roots));
            this.chatStatCache.set(file, sig);
          }
          await yieldToEventLoop();
        }
      }

      // Codex
      for (const file of await walkFiles(
        this.roots.codexSessionsDir,
        (f) => f.endsWith(".jsonl"),
        5,
      )) {
        const sig = await this.chatFileChanged(file);
        if (sig) {
          await handle(await parseCodexFile(file, this.roots.codexSessionsDir));
          this.chatStatCache.set(file, sig);
        }
        await yieldToEventLoop();
      }

      // ChatGPT conversations catalogued by the Codex Desktop app.
      const cg = await this.ingestChatGptCatalog(chats);
      out.importedCount += cg.importedCount;
      out.updatedCount += cg.updatedCount;
    } finally {
      this.scanningChats = false;
    }
    return out;
  }

  private async ingestParsedInner(
    parsed: ParsedExternalConversation,
    explicitProject?: Project,
  ): Promise<"imported" | "updated" | "skipped"> {
    let project = explicitProject;
    if (!project) {
      const existingProjects = this.store.listProjects();
      project = existingProjects.find(
        (p) =>
          p.id !== CHATS_PROJECT_ID &&
          parsed.cwd !== "" &&
          pathBelongsToProject(parsed.cwd, p.rootPath),
      );
      if (!project) {
        if (parsed.cwd === "") return this.ingestAsChat(parsed);
        if (!fs.existsSync(parsed.cwd)) return "skipped";
        const info = await inspectGitRepo(parsed.cwd);
        // Not inside a git repo: a chat with no project context, not a project.
        if (!info.isGitRepo && !isTempProjectPath(parsed.cwd)) {
          return this.ingestAsChat(parsed);
        }
        project = this.store.upsertProject({
          name: info.name,
          rootPath: info.rootPath,
          gitRemote: info.gitRemote,
          defaultBranch: info.defaultBranch,
        });
      }
    }

    // A Claude CLI run spawned to continue an imported (Antigravity/Codex/...)
    // chat writes its own transcript; it belongs to that chat, not a new one.
    if (this.store.isContinuationSessionId(parsed.externalSessionId)) {
      return "skipped";
    }

    let session =
      this.store.findSessionByOriginId(
        parsed.originTool,
        parsed.externalSessionId,
      ) ??
      this.store.findSessionByExternalId(
        parsed.provider,
        parsed.externalSessionId,
      );

    let resultKind: "imported" | "updated" | "skipped" = "skipped";
    if (!session) {
      // Guard against stale project references after deduplication or project removal
      if (!this.store.getProject(project.id)) return "skipped";
      session = this.store.createSession({
        projectId: project.id,
        provider: parsed.provider,
        accountId: null,
        title: parsed.title,
        cwd:
          project.id === CHATS_PROJECT_ID && parsed.cwd
            ? parsed.cwd
            : project.rootPath,
        externalSessionId: parsed.externalSessionId,
        source: "external_cli",
        originTool: parsed.originTool,
        originMetadataPath: parsed.metadataPath,
        status: "completed",
        createdAt: parsed.createdAt,
        updatedAt: parsed.updatedAt,
      });
      resultKind = "imported";
    } else if (session.source === "pump") {
      return "skipped";
    } else if (
      !session.titleCustom &&
      parsed.title &&
      session.title !== parsed.title &&
      (parsed.hasExplicitTitle ||
        session.title.startsWith("<") ||
        session.title === "Codex Session" ||
        session.title === "Claude Code Session" ||
        session.title === "Antigravity Session" ||
        session.title === "Antigravity Conversation")
    ) {
      session = this.store.updateSession(session.id, {
        title: parsed.title,
        updatedAt: Math.max(session.updatedAt, parsed.updatedAt),
      });
      resultKind = "updated";
    }

    const appendParsedMessage = (targetSessionId: string, m: ParsedMessageItem) => {
      if (m.role === "subagent") {
        this.store.appendEvent(targetSessionId, "tool_call", {
          toolId: m.subagent.conversationId,
          toolName: "invoke_subagent",
          input: m.subagent,
          importedFrom: parsed.originTool,
        });
      } else {
        this.store.appendEvent(
          targetSessionId,
          m.role === "user" ? "user_message" : "assistant_message",
          {
            text: m.text,
            importedFrom: parsed.originTool,
            ...("images" in m && m.images?.length ? { images: m.images } : {}),
          },
        );
      }
    };

    const existingEvents = this.store.getEvents(session.id);
    const existingMsgEvents = existingEvents.filter(
      (ev) =>
        ev.type === "user_message" ||
        ev.type === "assistant_message" ||
        (ev.type === "tool_call" && ev.payload.toolName === "invoke_subagent"),
    );

    const hasNativeSmpContinuation = existingMsgEvents.some(
      (ev) => !ev.payload.importedFrom,
    );

    if (hasNativeSmpContinuation) {
      // Find the common prefix between the synced session and the external transcript
      let commonLen = 0;
      const maxCheck = Math.min(existingMsgEvents.length, parsed.messages.length);
      while (commonLen < maxCheck) {
        const ev = existingMsgEvents[commonLen]!;
        const ext = parsed.messages[commonLen]!;
        const evRole =
          ev.type === "user_message"
            ? "user"
            : ev.type === "assistant_message"
              ? "assistant"
              : "subagent";
        if (evRole !== ext.role) break;
        if (evRole !== "subagent") {
          const evNorm = normalizeForMatch(String(ev.payload.text ?? ""));
          const extNorm = normalizeForMatch(ext.text);
          if (evNorm !== extNorm) break;
        }
        commonLen++;
      }

      const divergedInSmp = existingMsgEvents
        .slice(commonLen)
        .some((ev) => !ev.payload.importedFrom);
      const hasNewExternal = parsed.messages.length > commonLen;

      if (divergedInSmp && hasNewExternal) {
        // Both SMP and the external tool continued past the common prefix:
        // create or update a side chat branched from the last common message.
        const branchEvent =
          commonLen > 0 ? existingMsgEvents[commonLen - 1] : existingMsgEvents[0];
        const branchSeq = branchEvent?.seq ?? null;
        const branchExtId = `${parsed.externalSessionId}#branch-${branchSeq ?? 0}`;
        const originLabel =
          parsed.originTool === "antigravity"
            ? "Antigravity"
            : parsed.originTool === "claude_code"
              ? "Claude"
              : parsed.originTool === "codex"
                ? "Codex"
                : parsed.originTool;

        let branchSession = this.store.findSessionByOriginId(
          parsed.originTool,
          branchExtId,
        );
        const branchSeedMsg =
          commonLen > 0 ? parsed.messages[commonLen - 1] : undefined;
        const branchMessages: ParsedMessageItem[] = branchSeedMsg
          ? [branchSeedMsg, ...parsed.messages.slice(commonLen)]
          : parsed.messages.slice(commonLen);

        if (!branchSession) {
          branchSession = this.store.createSession({
            projectId: project.id,
            folderId: session.folderId,
            provider: parsed.provider,
            accountId: session.accountId,
            parentSessionId: session.id,
            branchedFromSeq: branchSeq,
            title: `${originLabel} branch: ${parsed.title}`.slice(0, 96),
            cwd: project.rootPath,
            externalSessionId: branchExtId,
            source: "external_cli",
            originTool: parsed.originTool,
            originMetadataPath: parsed.metadataPath,
            status: "completed",
            createdAt: parsed.updatedAt,
            updatedAt: parsed.updatedAt,
          });
          for (const m of branchMessages) {
            appendParsedMessage(branchSession.id, m);
          }
          const updatedBranch = this.store.updateSession(branchSession.id, {
            updatedAt: parsed.updatedAt,
          });
          this.onSessionUpdated(updatedBranch);
          return "updated";
        } else {
          const existingBranchEvents = this.store.getEvents(branchSession.id);
          if (branchMessages.length > existingBranchEvents.length) {
            for (
              let i = existingBranchEvents.length;
              i < branchMessages.length;
              i++
            ) {
              appendParsedMessage(branchSession.id, branchMessages[i]!);
            }
            const updatedBranch = this.store.updateSession(branchSession.id, {
              updatedAt: Math.max(branchSession.updatedAt, parsed.updatedAt),
            });
            this.onSessionUpdated(updatedBranch);
            return "updated";
          }
          return resultKind;
        }
      }
    }

    if (parsed.messages.length > existingMsgEvents.length) {
      for (let i = existingMsgEvents.length; i < parsed.messages.length; i++) {
        appendParsedMessage(session.id, parsed.messages[i]!);
      }
      if (resultKind !== "imported") resultKind = "updated";
      // Preserve the client's true updatedAt (appendEvent bumps updatedAt to Date.now())
      const updated = this.store.updateSession(session.id, {
        updatedAt: hasNativeSmpContinuation
          ? Math.max(session.updatedAt, parsed.updatedAt)
          : parsed.updatedAt,
      });
      this.onSessionUpdated(updated);
    } else if (
      !hasNativeSmpContinuation &&
      Math.abs(parsed.updatedAt - session.updatedAt) > 1000
    ) {
      // Repair historical imported timestamps that were previously stamped with Date.now()
      const updated = this.store.updateSession(session.id, {
        updatedAt: parsed.updatedAt,
      });
      this.onSessionUpdated(updated);
      if (resultKind === "skipped") resultKind = "updated";
    } else if (parsed.updatedAt > session.updatedAt) {
      const updated = this.store.updateSession(session.id, {
        updatedAt: parsed.updatedAt,
      });
      this.onSessionUpdated(updated);
      if (resultKind === "skipped") resultKind = "updated";
    } else if (resultKind !== "skipped") {
      this.onSessionUpdated(session);
    }

    return resultKind;
  }

  /**
   * Imports conversations from an official ChatGPT export (`.zip` or `conversations.json`)
   * into the built-in Chats project. Re-importing a newer export updates existing chats
   * without duplicating them.
   */
  async importChatGptExport(filePath: string): Promise<{
    importedCount: number;
    updatedCount: number;
    skippedCount: number;
    totalParsed: number;
  }> {
    const chats = this.store.getProject(CHATS_PROJECT_ID);
    if (!chats) {
      throw new Error("Built-in Chats project is unavailable.");
    }
    const conversations = loadChatGptExportFile(filePath);
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const conv of conversations) {
      const parsed: ParsedExternalConversation = {
        originTool: "codex",
        provider: "codex",
        externalSessionId: conv.externalSessionId,
        cwd: "",
        title: conv.title,
        hasExplicitTitle: true,
        metadataPath: filePath,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        messages: conv.messages,
      };
      const res = await this.ingestParsed(parsed, chats);
      if (res === "imported") importedCount++;
      else if (res === "updated") updatedCount++;
      else skippedCount++;
      await yieldToEventLoop();
    }

    return {
      importedCount,
      updatedCount,
      skippedCount,
      totalParsed: conversations.length,
    };
  }

  async scanForProject(
    project: Project,
  ): Promise<{ importedCount: number; updatedCount: number }> {
    this.store.pruneNoiseSessions();
    let importedCount = 0;
    let updatedCount = this.syncClientMetadata(project.id);
    const roots = [project.rootPath];

    const record = (res: "imported" | "updated" | "skipped") => {
      if (res === "imported") importedCount++;
      else if (res === "updated") updatedCount++;
    };

    // 1. Claude Code — scan the project's encoded folder AND subdirectory/worktree folders under it
    const matchedClaudeDirs = findClaudeProjectDirsForRoot(
      this.roots.claudeProjectsDir,
      project.rootPath,
    );
    if (matchedClaudeDirs.length > 0) {
      for (const { dir, isExactRoot } of matchedClaudeDirs) {
        const files = await capRecentFilesPerDir(
          await walkFiles(dir, (f) => f.endsWith(".jsonl"), 2),
          350,
        );
        for (const file of files) {
          const parsed = await parseClaudeFile(
            file,
            isExactRoot ? project.rootPath : undefined,
          );
          if (parsed && pathBelongsToProject(parsed.cwd, project.rootPath)) {
            record(await this.ingestParsed(parsed, project));
          }
          await yieldToEventLoop();
        }
      }
    } else {
      const claudeFiles = await capRecentFilesPerDir(
        await walkFiles(this.roots.claudeProjectsDir, (f) => f.endsWith(".jsonl"), 3),
        150,
      );
      for (const file of claudeFiles) {
        const parsed = await parseClaudeFile(file);
        if (parsed && pathBelongsToProject(parsed.cwd, project.rootPath)) {
          record(await this.ingestParsed(parsed, project));
        }
        await yieldToEventLoop();
      }
    }

    // 2. Antigravity (desktop IDE + CLI)
    for (const brainDir of this.getAntigravityBrainDirs()) {
      for (const file of await walkFiles(
        brainDir,
        (f) => path.basename(f) === "transcript.jsonl",
        4,
      )) {
        const parsed = await parseAntigravityTranscript(file, roots);
        if (parsed && pathBelongsToProject(parsed.cwd, project.rootPath)) {
          record(await this.ingestParsed(parsed, project));
        }
        await yieldToEventLoop();
      }
    }

    // 3. OpenAI Codex
    for (const file of await walkFiles(this.roots.codexSessionsDir, (f) => f.endsWith(".jsonl"), 5)) {
      const parsed = await parseCodexFile(file, this.roots.codexSessionsDir);
      if (parsed && pathBelongsToProject(parsed.cwd, project.rootPath)) {
        record(await this.ingestParsed(parsed, project));
      }
      await yieldToEventLoop();
    }

    return { importedCount, updatedCount };
  }

  /**
   * Single-pass background scan across all known projects (avoids N× redundant
   * filesystem walks & JSONL parses when there are many projects).
   */
  async scanAllProjects(): Promise<{ importedCount: number; updatedCount: number }> {
    const projects = this.store.listProjects();
    if (projects.length === 0) return { importedCount: 0, updatedCount: 0 };
    const roots = projects.map((p) => p.rootPath);
    let importedCount = 0;
    let updatedCount = 0;

    const matchProject = (cwd: string): Project | undefined =>
      projects.find((p) => pathBelongsToProject(cwd, p.rootPath));

    const record = (res: "imported" | "updated" | "skipped") => {
      if (res === "imported") importedCount++;
      else if (res === "updated") updatedCount++;
    };

    // 1. Claude Code — walk encoded root + subdirectory/worktree folders belonging to real
    // (non-Temp) tracked projects so unrelated Temp / batch-job folders with 20,000+ files are skipped.
    for (const proj of projects) {
      if (proj.id === CHATS_PROJECT_ID || isTempProjectPath(proj.rootPath)) continue;
      for (const { dir: encodedDir, isExactRoot } of findClaudeProjectDirsForRoot(
        this.roots.claudeProjectsDir,
        proj.rootPath,
      )) {
        const projClaudeFiles = await capRecentFilesPerDir(
          await walkFiles(encodedDir, (f) => f.endsWith(".jsonl"), 1),
          350,
        );
        for (const file of projClaudeFiles) {
          const sig = await this.isFileUnchanged(file);
          if (sig) {
            const parsed = await parseClaudeFile(
              file,
              isExactRoot ? proj.rootPath : undefined,
            );
            this.fileStatCache.set(file, sig);
            if (parsed && pathBelongsToProject(parsed.cwd, proj.rootPath)) {
              record(await this.ingestParsed(parsed, proj));
            }
          }
          await yieldToEventLoop();
        }
      }
    }

    // 2. Antigravity (desktop IDE + CLI, walk once)
    for (const brainDir of this.getAntigravityBrainDirs()) {
      for (const file of await walkFiles(
        brainDir,
        (f) => path.basename(f) === "transcript.jsonl",
        4,
      )) {
        const sig = await this.isFileUnchanged(file);
        if (sig) {
          const parsed = await parseAntigravityTranscript(file, roots);
          this.fileStatCache.set(file, sig);
          const proj = parsed ? matchProject(parsed.cwd) : undefined;
          if (parsed && proj) {
            record(await this.ingestParsed(parsed, proj));
          }
        }
        await yieldToEventLoop();
      }
    }

    // 3. OpenAI Codex (walk once)
    for (const file of await walkFiles(
      this.roots.codexSessionsDir,
      (f) => f.endsWith(".jsonl"),
      5,
    )) {
      const sig = await this.isFileUnchanged(file);
      if (sig) {
        const parsed = await parseCodexFile(file, this.roots.codexSessionsDir);
        this.fileStatCache.set(file, sig);
        const proj = parsed ? matchProject(parsed.cwd) : undefined;
        if (parsed && proj) {
          record(await this.ingestParsed(parsed, proj));
        }
      }
      await yieldToEventLoop();
    }

    return { importedCount, updatedCount };
  }

  async discoverExternalProjects(): Promise<DiscoveredExternalProject[]> {
    const existingProjects = this.store.listProjects();
    const knownRoots = existingProjects.map((p) => p.rootPath);

    // Deduplicate raw CWDs first so inspectGitRepo only runs once per unique directory
    const rawHits = new Map<
      string,
      { rawCwd: string; origins: Set<OriginTool>; count: number }
    >();

    const recordRawHit = (rawCwd: string, origin: OriginTool) => {
      if (!fs.existsSync(rawCwd)) return;
      const key = normalizePathKey(rawCwd);
      const entry = rawHits.get(key) ?? {
        rawCwd,
        origins: new Set<OriginTool>(),
        count: 0,
      };
      entry.origins.add(origin);
      entry.count++;
      rawHits.set(key, entry);
    };

    const discoverClaudeFiles = await capRecentFilesPerDir(
      await walkFiles(this.roots.claudeProjectsDir, (f) => f.endsWith(".jsonl"), 3),
      150,
    );
    for (const file of discoverClaudeFiles) {
      const parsed = await parseClaudeFile(file);
      if (parsed) recordRawHit(parsed.cwd, "claude_code");
      await yieldToEventLoop();
    }

    for (const brainDir of this.getAntigravityBrainDirs()) {
      for (const file of await walkFiles(
        brainDir,
        (f) => path.basename(f) === "transcript.jsonl",
        4,
      )) {
        const parsed = await parseAntigravityTranscript(file, knownRoots);
        if (parsed) recordRawHit(parsed.cwd, "antigravity");
        await yieldToEventLoop();
      }
    }

    for (const file of await walkFiles(this.roots.codexSessionsDir, (f) => f.endsWith(".jsonl"), 5)) {
      const parsed = await parseCodexFile(file);
      if (parsed) recordRawHit(parsed.cwd, "codex");
      await yieldToEventLoop();
    }

    const byRoot = new Map<
      string,
      { rootPath: string; origins: Set<OriginTool>; count: number }
    >();

    for (const raw of rawHits.values()) {
      const info = await inspectGitRepo(raw.rawCwd);
      const key = normalizePathKey(info.rootPath);
      const entry = byRoot.get(key) ?? {
        rootPath: info.rootPath,
        origins: new Set<OriginTool>(),
        count: 0,
      };
      for (const o of raw.origins) entry.origins.add(o);
      entry.count += raw.count;
      byRoot.set(key, entry);
    }

    const existingKeys = new Set(knownRoots.map(normalizePathKey));
    return Array.from(byRoot.entries())
      .map(([key, entry]) => ({
        rootPath: entry.rootPath,
        name: path.basename(entry.rootPath),
        origins: Array.from(entry.origins),
        conversationCount: entry.count,
        alreadyAdded: existingKeys.has(key),
      }))
      .sort((a, b) => b.conversationCount - a.conversationCount);
  }
}


export interface TranscriptMessage {
  role: "user" | "assistant";
  text: string;
}

/**
 * Locate a provider's own on-disk transcript for an external session id and
 * return its user/assistant text messages in order. Used to recover turns that
 * were cut off when the daemon stopped. Returns null if no transcript is found.
 */
export async function loadTranscriptMessages(
  provider: ProviderId,
  externalSessionId: string,
  cwd: string,
  roots: ScraperRoots = getDefaultScraperRoots(),
): Promise<TranscriptMessage[] | null> {
  if (!externalSessionId || externalSessionId.includes("#branch-")) return null;
  let parsed: ParsedExternalConversation | null = null;

  if (provider === "claude") {
    const direct = path.join(
      roots.claudeProjectsDir,
      encodeClaudeProjectDirName(cwd),
      `${externalSessionId}.jsonl`,
    );
    let file: string | null = fs.existsSync(direct) ? direct : null;
    if (!file) {
      const found = await walkFiles(
        roots.claudeProjectsDir,
        (f) => path.basename(f) === `${externalSessionId}.jsonl`,
        2,
      );
      file = found[0] ?? null;
    }
    if (file) parsed = await parseClaudeFile(file, cwd);
  } else if (provider === "codex") {
    const found = await walkFiles(
      roots.codexSessionsDir,
      (f) => f.endsWith(".jsonl") && path.basename(f).includes(externalSessionId),
      5,
    );
    if (found[0]) parsed = await parseCodexFile(found[0], roots.codexSessionsDir);
  } else if (provider === "agy") {
    for (const brainDir of [roots.antigravityBrainDir, roots.antigravityCliBrainDir]) {
      if (!brainDir) continue;
      const file = path.join(
        brainDir,
        externalSessionId,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      );
      if (fs.existsSync(file)) {
        parsed = await parseAntigravityTranscript(file, [cwd]);
        break;
      }
    }
  }

  if (!parsed) return null;
  const out: TranscriptMessage[] = [];
  for (const m of parsed.messages) {
    if (m.role === "subagent") continue;
    out.push({ role: m.role, text: m.text });
  }
  return out;
}
