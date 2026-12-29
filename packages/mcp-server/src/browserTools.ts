import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServer, McpToolResult } from "./protocol.js";

function readDaemonState(): { port: number; token: string } | null {
  try {
    const home = process.env.PUMP_HOME_DIR ?? path.join(os.homedir(), ".super-mega-pump");
    const parsed = JSON.parse(fs.readFileSync(path.join(home, "daemon.json"), "utf8")) as {
      port?: number;
      token?: string;
    };
    if (typeof parsed.port === "number" && typeof parsed.token === "string") {
      return { port: parsed.port, token: parsed.token };
    }
  } catch {
    /* fall through */
  }
  return null;
}

interface BridgeReply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

let socket: WebSocket | null = null;
let socketReady: Promise<WebSocket> | null = null;
let seq = 1;
const waiting = new Map<string, (r: BridgeReply) => void>();

function connect(): Promise<WebSocket> {
  if (socket && socket.readyState === 1) return Promise.resolve(socket);
  if (socketReady) return socketReady;
  socketReady = new Promise<WebSocket>((resolve, reject) => {
    const state = readDaemonState();
    if (!state) {
      socketReady = null;
      reject(new Error("Super Mega Pump daemon is not running (no daemon.json)."));
      return;
    }
    const ws = new WebSocket(
      `ws://127.0.0.1:${state.port}/browser?role=client&token=${encodeURIComponent(state.token)}`,
    );
    ws.onopen = () => {
      socket = ws;
      resolve(ws);
    };
    ws.onerror = () => {
      socketReady = null;
      reject(new Error("Could not reach the Super Mega Pump daemon."));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as BridgeReply;
        const cb = waiting.get(msg.id);
        if (cb) {
          waiting.delete(msg.id);
          cb(msg);
        }
      } catch {
        /* ignore */
      }
    };
    ws.onclose = () => {
      if (socket === ws) socket = null;
      socketReady = null;
      for (const [id, cb] of waiting) {
        waiting.delete(id);
        cb({ id, ok: false, error: "Connection to the daemon closed." });
      }
    };
  });
  return socketReady;
}

async function call(action: string, params: Record<string, unknown> = {}): Promise<BridgeReply> {
  const ws = await connect();
  const id = String(seq++);
  return new Promise<BridgeReply>((resolve) => {
    waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, action, params }));
  });
}

function fail(message: string): McpToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Runs an extension action and shapes the reply into an MCP result. */
async function run(action: string, params: Record<string, unknown> = {}): Promise<McpToolResult> {
  let reply: BridgeReply;
  try {
    reply = await call(action, params);
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  if (!reply.ok) return fail(reply.error ?? "Browser command failed.");
  const result = reply.result as Record<string, unknown> | string | undefined;
  if (result && typeof result === "object" && typeof result.imageBase64 === "string") {
    const { imageBase64, ...rest } = result;
    const content: McpToolResult["content"] = [
      { type: "image", data: imageBase64 as string, mimeType: "image/png" },
    ];
    if (Object.keys(rest).length > 0) {
      content.push({ type: "text", text: JSON.stringify(rest) });
    }
    return { content };
  }
  return {
    content: [
      {
        type: "text",
        text: typeof result === "string" ? result : JSON.stringify(result ?? { ok: true }, null, 2),
      },
    ],
  };
}

const tabId = { type: "number", description: "Target tab id from browser_tabs. Defaults to the active tab." };

export function registerBrowserMcpTools(server: McpServer): void {
  const tool = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    action: string,
  ) =>
    server.registerTool({
      name,
      description,
      inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
      handler: (args) => run(action, args),
    });

  server.registerTool({
    name: "browser_status",
    description:
      "Check whether the SMP Chrome extension is connected. Call this first; browser_* tools fail until it is.",
    inputSchema: { type: "object", properties: {} },
    async handler() {
      return run("status");
    },
  });

  tool(
    "browser_tabs",
    "List open Chrome tabs (id, windowId, title, url, active).",
    {},
    [],
    "tabs.list",
  );
  tool(
    "browser_open_tab",
    "Open a URL in a new tab (becomes the working tab; the user's current tab is not disturbed unless activate is true).",
    {
      url: { type: "string" },
      activate: { type: "boolean", description: "Bring the tab to the front. Default false." },
    },
    ["url"],
    "tabs.create",
  );
  tool("browser_close_tab", "Close a tab.", { tabId }, ["tabId"], "tabs.close");
  tool(
    "browser_navigate",
    "Navigate a tab to a URL (or 'back' / 'forward' / 'reload') and wait for it to load.",
    { url: { type: "string" }, tabId },
    ["url"],
    "navigate",
  );
  tool(
    "browser_read_page",
    "Read a page: returns its visible text and a list of interactive elements, each with a ref like 'e12'. Use the refs with browser_click, browser_type, etc. Refs go stale after navigation; re-read.",
    {
      tabId,
      filter: {
        type: "string",
        enum: ["interactive", "all"],
        description: "'interactive' (default) lists only links, buttons and inputs.",
      },
      maxChars: { type: "number", description: "Cap on text length. Default 20000." },
    },
    [],
    "read",
  );
  tool(
    "browser_screenshot",
    "Take a PNG screenshot of the tab's viewport.",
    { tabId },
    [],
    "screenshot",
  );
  tool(
    "browser_click",
    "Click an element by ref (preferred) or at viewport x/y coordinates.",
    {
      ref: { type: "string" },
      x: { type: "number" },
      y: { type: "number" },
      button: { type: "string", enum: ["left", "right", "middle"] },
      doubleClick: { type: "boolean" },
      tabId,
    },
    [],
    "click",
  );
  tool(
    "browser_type",
    "Focus an element by ref and type text into it (replaces existing value when clear is true).",
    {
      ref: { type: "string" },
      text: { type: "string" },
      clear: { type: "boolean", description: "Select all and replace. Default true." },
      submit: { type: "boolean", description: "Press Enter afterwards." },
      tabId,
    },
    ["text"],
    "type",
  );
  tool(
    "browser_key",
    "Press a key or chord on the page, e.g. 'Enter', 'Escape', 'Tab', 'ArrowDown', 'Control+a'.",
    { key: { type: "string" }, tabId },
    ["key"],
    "key",
  );
  tool(
    "browser_scroll",
    "Scroll the page, or scroll a ref into view.",
    {
      direction: { type: "string", enum: ["up", "down", "left", "right"] },
      amount: { type: "number", description: "Pixels. Default 600." },
      ref: { type: "string", description: "Scroll this element into view instead." },
      tabId,
    },
    [],
    "scroll",
  );
  tool(
    "browser_select",
    "Choose an option in a <select> by ref, matching option value or visible label.",
    { ref: { type: "string" }, value: { type: "string" }, tabId },
    ["ref", "value"],
    "select",
  );
  tool(
    "browser_evaluate",
    "Run a JavaScript expression in the page and return its JSON-serialisable result. Use for data extraction when read_page is not enough.",
    { expression: { type: "string" }, tabId },
    ["expression"],
    "evaluate",
  );
  tool(
    "browser_wait",
    "Wait for text to appear on the page, or just wait a number of milliseconds.",
    {
      text: { type: "string" },
      ms: { type: "number", description: "Max wait (default 10000) or fixed delay if no text." },
      tabId,
    },
    [],
    "wait",
  );
}
