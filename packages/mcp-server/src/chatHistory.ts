import { DaemonRpc } from "./chatWait.js";
import type { McpServer, McpToolResult } from "./protocol.js";

/**
 * Chat history lookup for agents: search the user's other SMP chats and read one for
 * context. Reading a chat makes the daemon add a "Using context from chat …" card (with a
 * link) to the calling chat, so the user always sees where outside context came from.
 * Used by the `smp_search_chats` / `smp_read_chat` MCP tools and `smp chats` CLI commands.
 */

interface SearchHit {
  sessionId: string;
  title: string;
  projectId: string;
  projectName: string;
  snippet: string;
  updatedAt: number;
}

interface ReadResult {
  sessionId: string;
  title: string;
  projectId: string;
  projectName: string;
  updatedAt: number;
  externalUrl?: string;
  totalMessages: number;
  messages: Array<{ role: "user" | "assistant"; text: string; at: number }>;
}

async function withRpc<T>(fn: (rpc: DaemonRpc) => Promise<T>): Promise<T> {
  const rpc = new DaemonRpc();
  try {
    await rpc.open();
    return await fn(rpc);
  } finally {
    rpc.close();
  }
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function searchChats(options: {
  callerSessionId?: string;
  query: string;
  scope?: "project" | "all";
  limit?: number;
}): Promise<string> {
  const hits = await withRpc((rpc) =>
    rpc.call<SearchHit[]>("chats.search", {
      callerSessionId: options.callerSessionId,
      query: options.query,
      scope: options.scope ?? "project",
      limit: options.limit,
    }),
  );
  if (hits.length === 0) {
    return `No chats matched "${options.query}"${options.scope === "all" ? "" : " in this project (try scope \"all\")"}.`;
  }
  return [
    `${hits.length} chat(s) matched. Read one with smp_read_chat (chatId) before relying on it.`,
    ...hits.map(
      (h) =>
        `- chatId ${h.sessionId} | "${h.title}" | project: ${h.projectName || "?"} | updated ${day(h.updatedAt)}${
          h.snippet ? `\n  ${h.snippet.replace(/\s+/g, " ").slice(0, 240)}` : ""
        }`,
    ),
  ].join("\n");
}

export async function readChat(options: {
  callerSessionId?: string;
  chatId: string;
  maxMessages?: number;
}): Promise<string> {
  const r = await withRpc((rpc) =>
    rpc.call<ReadResult>("chats.read", {
      callerSessionId: options.callerSessionId,
      sessionId: options.chatId,
      maxMessages: options.maxMessages,
    }),
  );
  const head = [
    `Chat "${r.title}" (project: ${r.projectName || "?"}, chatId ${r.sessionId}, updated ${day(r.updatedAt)}).`,
    `The user now sees a "Using context from chat" card linking to it. When you use this context, name the chat by its title.`,
  ];
  if (r.messages.length === 0) {
    head.push(
      r.externalUrl
        ? `Its messages are not stored locally; they are on ChatGPT: ${r.externalUrl} (the user can import a ChatGPT data export to bring them in).`
        : "It has no messages.",
    );
    return head.join("\n");
  }
  if (r.messages.length < r.totalMessages) {
    head.push(`Showing the last ${r.messages.length} of ${r.totalMessages} messages.`);
  }
  return [
    ...head,
    "",
    ...r.messages.map((m) => `### ${m.role === "user" ? "User" : "AI"} (${day(m.at)})\n${m.text}`),
  ].join("\n");
}

const errorResult = (err: unknown): McpToolResult => ({
  content: [{ type: "text", text: `Chat history lookup failed: ${err instanceof Error ? err.message : String(err)}` }],
  isError: true,
});

export function registerChatHistoryMcpTools(server: McpServer): void {
  server.registerTool({
    name: "smp_search_chats",
    description:
      "Search the user's other Super Mega Pump chats (chat history) by keywords. Use it whenever the user refers to another or earlier chat (\"the chat where I reported X\", \"what we decided in the other chat\") or when earlier chats would give useful context. Default scope is chats in this project; use scope \"all\" for every project (includes imported Claude Code, Codex, Antigravity and ChatGPT chats). Returns chat ids, titles and snippets; then call smp_read_chat.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords to look for in chat titles and messages." },
        scope: {
          type: "string",
          enum: ["project", "all"],
          description: "\"project\" (default): chats in this project. \"all\": every project.",
        },
        limit: { type: "number", description: "Max results (default 15, max 50)." },
      },
      required: ["query"],
    },
    async handler(args): Promise<McpToolResult> {
      try {
        const text = await searchChats({
          callerSessionId: process.env.SMP_SESSION_ID,
          query: String(args.query ?? ""),
          scope: args.scope === "all" ? "all" : "project",
          limit: typeof args.limit === "number" ? args.limit : undefined,
        });
        return { content: [{ type: "text", text }] };
      } catch (err) {
        return errorResult(err);
      }
    },
  });

  server.registerTool({
    name: "smp_read_chat",
    description:
      "Read another Super Mega Pump chat's messages (most recent last) to use as context. The user automatically sees a \"Using context from chat …\" card that links to it, so always use this tool rather than reading SMP's database directly. Get chatId from smp_search_chats.",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "The chat's id (from smp_search_chats)." },
        maxMessages: { type: "number", description: "How many recent messages to return (default 60)." },
      },
      required: ["chatId"],
    },
    async handler(args): Promise<McpToolResult> {
      try {
        const text = await readChat({
          callerSessionId: process.env.SMP_SESSION_ID,
          chatId: String(args.chatId ?? ""),
          maxMessages: typeof args.maxMessages === "number" ? args.maxMessages : undefined,
        });
        return { content: [{ type: "text", text }] };
      } catch (err) {
        return errorResult(err);
      }
    },
  });
}
