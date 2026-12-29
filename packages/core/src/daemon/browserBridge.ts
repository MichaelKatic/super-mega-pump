import type { WebSocket } from "ws";

/**
 * Relays browser commands from MCP clients (chat sessions) to the single
 * connected Chrome extension, and the replies back.
 *
 * Wire format (JSON over WebSocket at /browser):
 *   client -> bridge:    { id, action, params }
 *   bridge -> extension: { id, action, params }   (id is rewritten to a relay id)
 *   extension -> bridge: { id, ok, result?, error? }
 *   bridge -> client:    { id, ok, result?, error? }
 * Clients may also send { id, action: "status" } to learn whether an extension is attached.
 */
interface Pending {
  client: WebSocket;
  clientId: string;
  timer: NodeJS.Timeout;
}

const COMMAND_TIMEOUT_MS = 60_000;

export class BrowserBridge {
  private extension: WebSocket | null = null;
  private extensionInfo: { version?: string; userAgent?: string } = {};
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;

  isConnected(): boolean {
    return this.extension !== null && this.extension.readyState === 1;
  }

  /** Called by the daemon for each authenticated socket on /browser. */
  attach(ws: WebSocket, role: string | null): void {
    if (role === "extension") this.attachExtension(ws);
    else this.attachClient(ws);
  }

  private attachExtension(ws: WebSocket): void {
    // A newer connection replaces an older one (e.g. service worker restarted).
    if (this.extension && this.extension !== ws) {
      try {
        this.extension.close(4000, "Replaced by a newer extension connection");
      } catch {
        /* ignore */
      }
    }
    this.extension = ws;

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        return;
      }
      if (msg.type === "hello") {
        this.extensionInfo = {
          ...(typeof msg.version === "string" ? { version: msg.version } : {}),
          ...(typeof msg.userAgent === "string" ? { userAgent: msg.userAgent } : {}),
        };
        return;
      }
      if (msg.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
        return;
      }
      const relayId = typeof msg.id === "string" ? msg.id : null;
      if (!relayId) return;
      const entry = this.pending.get(relayId);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(relayId);
      this.reply(entry.client, { ...msg, id: entry.clientId });
    });

    ws.on("close", () => {
      if (this.extension === ws) {
        this.extension = null;
        this.extensionInfo = {};
        this.failAll("The browser extension disconnected.");
      }
    });
  }

  private attachClient(ws: WebSocket): void {
    ws.on("message", (raw) => {
      let msg: { id?: unknown; action?: unknown; params?: unknown };
      try {
        msg = JSON.parse(raw.toString("utf8")) as typeof msg;
      } catch {
        return;
      }
      const clientId = String(msg.id ?? "");
      const action = typeof msg.action === "string" ? msg.action : "";
      if (!action) {
        this.reply(ws, { id: clientId, ok: false, error: "Missing action" });
        return;
      }
      if (action === "status") {
        this.reply(ws, {
          id: clientId,
          ok: true,
          result: { connected: this.isConnected(), ...this.extensionInfo },
        });
        return;
      }
      const ext = this.extension;
      if (!ext || ext.readyState !== 1) {
        this.reply(ws, {
          id: clientId,
          ok: false,
          error:
            "The SMP browser extension is not connected. Install it in Chrome (apps/extension/chrome, 'Load unpacked') and paste the daemon port and token into its options page.",
        });
        return;
      }
      const relayId = `r${this.nextId++}`;
      const timer = setTimeout(() => {
        this.pending.delete(relayId);
        this.reply(ws, { id: clientId, ok: false, error: `Browser command '${action}' timed out.` });
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(relayId, { client: ws, clientId, timer });
      ext.send(JSON.stringify({ id: relayId, action, params: msg.params ?? {} }));
    });

    ws.on("close", () => {
      for (const [relayId, entry] of this.pending) {
        if (entry.client === ws) {
          clearTimeout(entry.timer);
          this.pending.delete(relayId);
        }
      }
    });
  }

  private reply(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === 1) ws.send(JSON.stringify(payload));
  }

  private failAll(error: string): void {
    for (const [relayId, entry] of this.pending) {
      clearTimeout(entry.timer);
      this.reply(entry.client, { id: entry.clientId, ok: false, error });
      this.pending.delete(relayId);
    }
  }

  close(): void {
    this.failAll("Daemon is shutting down.");
    try {
      this.extension?.close();
    } catch {
      /* ignore */
    }
    this.extension = null;
  }
}
