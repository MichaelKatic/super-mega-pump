import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export interface ChatGptMessage {
  role: "user" | "assistant";
  text: string;
}

export interface ParsedChatGptConversation {
  externalSessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatGptMessage[];
}

interface RawChatGptNode {
  id?: string;
  parent?: string | null;
  children?: string[];
  message?: {
    id?: string;
    author?: { role?: string };
    create_time?: number | null;
    metadata?: {
      is_visually_hidden_from_conversation?: boolean;
      is_user_system_message?: boolean;
    };
    content?: {
      content_type?: string;
      parts?: unknown[];
      text?: string;
    };
  } | null;
}

interface RawChatGptConversation {
  id?: string;
  conversation_id?: string;
  title?: string | null;
  create_time?: number | null;
  update_time?: number | null;
  current_node?: string | null;
  mapping?: Record<string, RawChatGptNode>;
}

/**
 * Extracts `conversations.json` (or a sharded `conversations-*.json`) from a standard
 * ZIP archive (stored or deflate-compressed) using only Node's built-in `zlib`.
 */
export function extractConversationsJsonFromZip(buf: Buffer): string[] {
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end of the file.
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: end of central directory not found.");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const results: string[] = [];

  let cursor = cdOffset;
  for (let n = 0; n < totalEntries && cursor + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const compressionMethod = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const fileNameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const fileName = buf.toString("utf8", cursor + 46, cursor + 46 + fileNameLen);
    cursor += 46 + fileNameLen + extraLen + commentLen;

    const base = path.posix.basename(fileName.replace(/\\/g, "/")).toLowerCase();
    if (base !== "conversations.json" && !/^conversations-\d+\.json$/.test(base)) {
      continue;
    }
    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) continue;

    const compressed = buf.subarray(dataStart, dataEnd);
    let raw: Buffer;
    if (compressionMethod === 0) {
      raw = compressed;
    } else if (compressionMethod === 8) {
      raw = zlib.inflateRawSync(compressed);
    } else {
      throw new Error(`Unsupported ZIP compression method (${compressionMethod}) for ${fileName}.`);
    }
    results.push(raw.toString("utf8"));
  }

  if (results.length === 0) {
    throw new Error("No conversations.json found inside the selected ZIP archive.");
  }
  return results;
}

function extractChatGptMessageText(content: NonNullable<RawChatGptNode["message"]>["content"]): string {
  if (!content) return "";
  if (typeof content.text === "string" && content.text.trim()) {
    return content.text.trim();
  }
  if (!Array.isArray(content.parts)) return "";

  const out: string[] = [];
  for (const part of content.parts) {
    if (typeof part === "string") {
      if (part.trim()) out.push(part.trim());
    } else if (part && typeof part === "object") {
      const obj = part as Record<string, unknown>;
      if (typeof obj.text === "string" && obj.text.trim()) {
        out.push(obj.text.trim());
      } else if (
        obj.content_type === "image_asset_pointer" ||
        typeof obj.asset_pointer === "string"
      ) {
        out.push("[Image attachment]");
      }
    }
  }
  return out.join("\n").trim();
}

function extractLinearNodes(conv: RawChatGptConversation): RawChatGptNode[] {
  const mapping = conv.mapping;
  if (!mapping || typeof mapping !== "object") return [];

  if (conv.current_node && mapping[conv.current_node]) {
    const chain: RawChatGptNode[] = [];
    const seen = new Set<string>();
    let curId: string | null | undefined = conv.current_node;
    while (curId && !seen.has(curId)) {
      seen.add(curId);
      const node: RawChatGptNode | undefined = mapping[curId];
      if (!node) break;
      chain.push(node);
      curId = node.parent;
    }
    chain.reverse();
    return chain;
  }

  // Fallback when current_node is absent: walk from roots following the latest child.
  const roots = Object.values(mapping).filter((n) => !n.parent || !mapping[n.parent]);
  const chain: RawChatGptNode[] = [];
  const seen = new Set<string>();
  let cur: RawChatGptNode | undefined = roots[0];
  while (cur) {
    const key = cur.id ?? "";
    if (key && seen.has(key)) break;
    if (key) seen.add(key);
    chain.push(cur);
    const kids: string[] = Array.isArray(cur.children) ? cur.children : [];
    const nextId: string | undefined = kids[kids.length - 1];
    cur = nextId ? mapping[nextId] : undefined;
  }
  return chain;
}

function toMs(epochSec: number | null | undefined, fallback: number): number {
  if (typeof epochSec !== "number" || !Number.isFinite(epochSec) || epochSec <= 0) {
    return fallback;
  }
  // ChatGPT exports Unix seconds (with fractional ms); handle already-ms values defensively.
  return epochSec > 1e12 ? Math.round(epochSec) : Math.round(epochSec * 1000);
}

/** Parses one ChatGPT `conversations.json` payload into normalized conversations. */
export function parseChatGptConversationsJson(jsonText: string): ParsedChatGptConversation[] {
  const parsed = JSON.parse(jsonText.replace(/^\uFEFF/, "")) as unknown;
  if (!Array.isArray(parsed)) {
    throw new Error("Expected a JSON array of ChatGPT conversations.");
  }

  const out: ParsedChatGptConversation[] = [];
  const now = Date.now();

  for (const raw of parsed as RawChatGptConversation[]) {
    if (!raw || typeof raw !== "object") continue;
    const rawId =
      (typeof raw.conversation_id === "string" && raw.conversation_id.trim()) ||
      (typeof raw.id === "string" && raw.id.trim()) ||
      null;
    if (!rawId) continue;

    const nodes = extractLinearNodes(raw);
    const messages: ChatGptMessage[] = [];
    for (const node of nodes) {
      const msg = node.message;
      if (!msg) continue;
      if (msg.metadata?.is_visually_hidden_from_conversation) continue;
      if (msg.metadata?.is_user_system_message) continue;
      const role = msg.author?.role;
      if (role !== "user" && role !== "assistant") continue;
      const text = extractChatGptMessageText(msg.content);
      if (!text) continue;
      messages.push({ role, text });
    }

    if (messages.length === 0) continue;

    const createdAt = toMs(raw.create_time, now);
    const updatedAt = Math.max(createdAt, toMs(raw.update_time, createdAt));
    const firstUser = messages.find((m) => m.role === "user")?.text ?? "ChatGPT Conversation";
    const title = (typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : firstUser)
      .replace(/\s+/g, " ")
      .slice(0, 96);

    out.push({
      externalSessionId: `chatgpt:${rawId}`,
      title: title || "ChatGPT Conversation",
      createdAt,
      updatedAt,
      messages,
    });
  }

  return out;
}

/** Reads a ChatGPT `.zip` export or `conversations.json` file from disk. */
export function loadChatGptExportFile(filePath: string): ParsedChatGptConversation[] {
  const buf = fs.readFileSync(filePath);
  const isZip =
    filePath.toLowerCase().endsWith(".zip") ||
    (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50);

  if (isZip) {
    const jsonFiles = extractConversationsJsonFromZip(buf);
    const all: ParsedChatGptConversation[] = [];
    for (const txt of jsonFiles) {
      all.push(...parseChatGptConversationsJson(txt));
    }
    return all;
  }

  return parseChatGptConversationsJson(buf.toString("utf8"));
}

/** A ChatGPT conversation the Codex Desktop app has catalogued locally (title + times only). */
export interface ChatGptCatalogEntry {
  externalSessionId: string;
  conversationId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

/** chatgpt.com URL for a conversation id (with or without the `chatgpt:` prefix). */
export function chatGptConversationUrl(id: string): string | null {
  const raw = id.startsWith("chatgpt:") ? id.slice("chatgpt:".length) : id;
  return /^[A-Za-z0-9-]{8,64}$/.test(raw) ? `https://chatgpt.com/c/${raw}` : null;
}

/**
 * The Codex Desktop app (the "OpenAI.Codex" Store app that also shows ChatGPT chats)
 * keeps a catalog of the user's ChatGPT conversations in `~/.codex/sqlite/codex.db`
 * (`local_thread_catalog` rows with `source_kind = 'chatgpt'`). Message bodies stay on
 * chatgpt.com, so this gives titles and timestamps only; a ChatGPT data export fills in
 * the text later under the same `chatgpt:<id>` external id.
 */
export function loadCodexChatGptCatalog(
  codexSqliteDir: string,
  openDb: (file: string) => {
    prepare(sql: string): { all(): unknown[] };
    close(): void;
  },
): ChatGptCatalogEntry[] {
  const out = new Map<string, ChatGptCatalogEntry>();
  for (const file of ["codex.db", "codex-dev.db"]) {
    const dbPath = path.join(codexSqliteDir, file);
    if (!fs.existsSync(dbPath)) continue;
    let db: ReturnType<typeof openDb> | null = null;
    try {
      db = openDb(dbPath);
      const rows = db
        .prepare(
          `SELECT thread_id AS id, display_title AS title,
                  source_created_at AS createdAt, source_updated_at AS updatedAt
             FROM local_thread_catalog
            WHERE source_kind = 'chatgpt' AND COALESCE(missing_candidate, 0) = 0`,
        )
        .all() as Array<{
        id: string | null;
        title: string | null;
        createdAt: number | string | null;
        updatedAt: number | string | null;
      }>;
      const now = Date.now();
      for (const r of rows) {
        const id = typeof r.id === "string" ? r.id.trim() : "";
        if (!id || !chatGptConversationUrl(id)) continue;
        const num = (v: number | string | null) =>
          typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
        const createdAt = toMs(num(r.createdAt), now);
        const updatedAt = Math.max(createdAt, toMs(num(r.updatedAt), createdAt));
        const title =
          (r.title ?? "").replace(/\s+/g, " ").trim().slice(0, 96) || "ChatGPT Conversation";
        const prev = out.get(id);
        if (!prev || prev.updatedAt < updatedAt) {
          out.set(id, {
            externalSessionId: `chatgpt:${id}`,
            conversationId: id,
            title,
            createdAt,
            updatedAt,
          });
        }
      }
    } catch {
      // Locked, or an older Codex without the catalog table.
    } finally {
      try {
        db?.close();
      } catch {
        /* ignore */
      }
    }
  }
  return [...out.values()];
}
