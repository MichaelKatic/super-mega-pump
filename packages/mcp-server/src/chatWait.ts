import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServer, McpToolResult } from "./protocol.js";

/**
 * "Wait for the other chats": lets a chat hold off until the other chats in its project
 * (or in every project) have finished their turns. Used by the `smp_wait_for_chats` MCP
 * tool and the `smp wait-chats` CLI command, so any provider can use it.
 */

export type ChatWaitScope = "project" | "all";

interface BusyChat {
  id: string;
  title: string;
  status: string;
  projectName: string;
}

interface StatusResult {
  busy: BusyChat[];
  waiting: Array<{ id: string; title: string; projectName: string }>;
}

export interface ChatWaitOutcome {
  status: "done" | "still_waiting" | "error";
  waitedSeconds: number;
  /** Chats still working when the wait ended (empty when done). */
  busy: BusyChat[];
  /** Chats that finished while we waited. */
  finished: string[];
  error?: string;
}

const POLL_MS = 3000;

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

/** Minimal RPC client over the daemon's main WebSocket (broadcast events are ignored). */
export class DaemonRpc {
  private ws: WebSocket | null = null;
  private seq = 1;
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  async open(): Promise<void> {
    const state = readDaemonState();
    if (!state) throw new Error("Super Mega Pump is not running (no daemon.json).");
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${state.port}/?token=${encodeURIComponent(state.token)}`);
      ws.onopen = () => {
        this.ws = ws;
        resolve();
      };
      ws.onerror = () => reject(new Error("Could not reach the Super Mega Pump daemon."));
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            id?: string;
            ok?: boolean;
            result?: unknown;
            error?: { message?: string };
          };
          if (!msg.id) return;
          const p = this.pending.get(msg.id);
          if (!p) return;
          this.pending.delete(msg.id);
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(msg.error?.message ?? "Daemon call failed."));
        } catch {
          /* ignore */
        }
      };
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null;
        for (const [id, p] of this.pending) {
          this.pending.delete(id);
          p.reject(new Error("Connection to the daemon closed."));
        }
      };
    });
  }

  call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(new Error("Not connected to the daemon."));
    const id = `wait-${this.seq++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitForOtherChats(options: {
  sessionId: string;
  scope?: ChatWaitScope;
  maxWaitSeconds?: number;
  onProgress?: (busy: BusyChat[]) => void;
}): Promise<ChatWaitOutcome> {
  const started = Date.now();
  const maxMs = Math.max(5, Math.min(options.maxWaitSeconds ?? 900, 3600)) * 1000;
  const scope = options.scope ?? "project";
  const seenBusy = new Map<string, string>();
  const rpc = new DaemonRpc();
  const waited = () => Math.round((Date.now() - started) / 1000);
  let lastBusy: BusyChat[] = [];
  let clearPolls = 0;
  try {
    await rpc.open();
    for (;;) {
      const res = await rpc.call<StatusResult>("sessions.otherChatsStatus", {
        sessionId: options.sessionId,
        scope,
        markWaiting: true,
      });
      lastBusy = res.busy;
      for (const b of res.busy) seenBusy.set(b.id, b.title);
      options.onProgress?.(res.busy);
      // Two clear polls in a row: a chat that just finished may start its queued follow-up.
      clearPolls = res.busy.length === 0 ? clearPolls + 1 : 0;
      if (clearPolls >= 2) {
        await rpc
          .call("sessions.otherChatsStatus", { sessionId: options.sessionId, scope, markWaiting: false })
          .catch(() => {});
        return { status: "done", waitedSeconds: waited(), busy: [], finished: [...seenBusy.values()] };
      }
      if (Date.now() - started >= maxMs) {
        const stillBusy = new Set(res.busy.map((b) => b.id));
        return {
          status: "still_waiting",
          waitedSeconds: waited(),
          busy: res.busy,
          finished: [...seenBusy].filter(([id]) => !stillBusy.has(id)).map(([, t]) => t),
        };
      }
      await sleep(POLL_MS);
    }
  } catch (err) {
    return {
      status: "error",
      waitedSeconds: waited(),
      busy: lastBusy,
      finished: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    rpc.close();
  }
}

export function describeChatWait(outcome: ChatWaitOutcome, scope: ChatWaitScope): string {
  const where = scope === "all" ? "in any project" : "in this project";
  const list = (items: BusyChat[]) =>
    items.map((b) => `"${b.title}"${scope === "all" && b.projectName ? ` (${b.projectName})` : ""}`).join(", ");
  if (outcome.status === "error") {
    return `Could not check the other chats: ${outcome.error}`;
  }
  const finished = outcome.finished.length
    ? ` Finished while waiting: ${outcome.finished.map((t) => `"${t}"`).join(", ")}.`
    : "";
  if (outcome.status === "done") {
    return `All other chats ${where} are done (waited ${outcome.waitedSeconds}s).${finished} You can continue now; re-read any files they may have changed before editing.`;
  }
  return `Still waiting after ${outcome.waitedSeconds}s. Working ${where}: ${list(outcome.busy)}.${finished} Call smp_wait_for_chats again to keep waiting.`;
}

export function registerChatWaitMcpTools(server: McpServer): void {
  server.registerTool({
    name: "smp_wait_for_chats",
    description:
      "Wait until the user's other Super Mega Pump chats have finished their current work, then return. Use it whenever the user asks you to wait for, or not start until, other chats/agents are done (e.g. \"don't do this until the other chats finish\", \"wait for the other chat, then continue\"). Call it at the point where you need to pause: before starting, or mid-task before the step that depends on them. Default scope is chats in this project; use scope \"all\" for every project. Blocks for up to maxWaitSeconds (default 900); if it returns still_waiting, call it again. Chats that are themselves waiting don't count, so chats waiting on each other won't deadlock.",
    inputSchema: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["project", "all"],
          description: "\"project\" (default): other chats in this project. \"all\": chats in every project.",
        },
        maxWaitSeconds: {
          type: "number",
          description: "How long to block before returning still_waiting (default 900, max 3600).",
        },
      },
    },
    async handler(args): Promise<McpToolResult> {
      const sessionId = process.env.SMP_SESSION_ID;
      if (!sessionId) {
        return {
          content: [{ type: "text", text: "This chat's session id is unknown (SMP_SESSION_ID missing)." }],
          isError: true,
        };
      }
      const scope: ChatWaitScope = args.scope === "all" ? "all" : "project";
      const outcome = await waitForOtherChats({
        sessionId,
        scope,
        maxWaitSeconds: typeof args.maxWaitSeconds === "number" ? args.maxWaitSeconds : undefined,
      });
      return {
        content: [{ type: "text", text: describeChatWait(outcome, scope) }],
        ...(outcome.status === "error" ? { isError: true } : {}),
      };
    },
  });
}
