import type http from "node:http";
import { McpServer } from "./protocol.js";
import { registerBrowserMcpTools } from "./browserTools.js";
import { registerChatWaitMcpTools } from "./chatWait.js";
import { registerChatHistoryMcpTools } from "./chatHistory.js";
import {
  registerBuiltinAdapterTools,
  registerClientMcpTools,
  registerImageMcpTools,
} from "./tools.js";

export const MCP_SERVER_VERSION = "0.1.0";

export type SmpMcpMode = "client" | "tools" | "images" | "browser" | "chats";

export { readChat, searchChats } from "./chatHistory.js";

export {
  describeChatWait,
  waitForOtherChats,
  type ChatWaitOutcome,
  type ChatWaitScope,
} from "./chatWait.js";

export {
  McpServer,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpToolDefinition,
  type McpToolResult,
} from "./protocol.js";

export function createSmpMcpServer(mode: SmpMcpMode = "client"): McpServer {
  const server = new McpServer({
    name:
      mode === "tools"
        ? "super-mega-pump-tools"
        : mode === "browser"
          ? "smp-browser"
          : mode === "chats"
            ? "smp-chats"
            : "super-mega-pump",
    version: MCP_SERVER_VERSION,
  });

  if (mode === "tools") {
    registerBuiltinAdapterTools(server);
  } else if (mode === "browser") {
    registerBrowserMcpTools(server);
  } else if (mode === "chats") {
    registerChatWaitMcpTools(server);
    registerChatHistoryMcpTools(server);
  } else if (mode === "images") {
    // The small set handed to chat sessions: just image generation.
    registerImageMcpTools(server);
  } else {
    registerClientMcpTools(server);
  }

  return server;
}

export async function startSmpMcpServer(options?: {
  mode?: SmpMcpMode;
  transport?: "stdio" | "http";
  port?: number;
  host?: string;
}): Promise<http.Server | void> {
  const mode = options?.mode ?? "client";
  const transport = options?.transport ?? "stdio";
  const server = createSmpMcpServer(mode);

  if (transport === "http") {
    const port = options?.port ?? 47832;
    const host = options?.host ?? "127.0.0.1";
    const httpServer = await server.serveHttp(port, host);
    process.stderr.write(
      `smp-mcp: listening on http://${host}:${port}/mcp (mode=${mode})\n`,
    );
    return httpServer;
  }

  process.stderr.write(`smp-mcp: serving over stdio (mode=${mode})\n`);
  await server.serveStdio();
}
