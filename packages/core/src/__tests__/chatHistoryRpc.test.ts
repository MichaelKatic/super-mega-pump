import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { getPumpPaths } from "../db/paths.js";
import { openPumpDatabase, PumpStore, startPumpDaemon } from "../index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      /* Windows handle lag */
    }
  }
});

describe("chats.search / chats.read RPC", () => {
  it("finds a chat in another project, returns its messages and adds one reference card to the caller", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "pump-chathist-"));
    dirs.push(home);
    const rootA = fs.mkdtempSync(path.join(os.tmpdir(), "pump-pa-"));
    const rootB = fs.mkdtempSync(path.join(os.tmpdir(), "pump-pb-"));
    dirs.push(rootA, rootB);

    const db = openPumpDatabase(getPumpPaths(home).dbPath);
    const store = new PumpStore(db);
    const projA = store.upsertProject({ name: "Alpha", rootPath: rootA });
    const projB = store.upsertProject({ name: "Bravo", rootPath: rootB });
    const caller = store.createSession({ projectId: projA.id, provider: "claude", accountId: null, title: "Caller", cwd: rootA });
    const target = store.createSession({ projectId: projB.id, provider: "claude", accountId: null, title: "ChatGPT import bug", cwd: rootB });
    store.appendEvent(target.id, "user_message", { text: "chats didn't import all my chatgpt chats" });
    store.appendEvent(target.id, "assistant_message", { text: "The Codex catalog holds them." });
    store.appendEvent(caller.id, "user_message", { text: "find the chat where I reported this" });
    db.sqlite.close();

    const d = await startPumpDaemon({ port: 0, homeDir: home, enableCollector: false });
    const ws = new WebSocket(`ws://127.0.0.1:${d.port}?token=${d.token}`);
    const replies = new Map<string, Record<string, unknown>>();
    const appended: Array<{ sessionId: string; type: string; payload: Record<string, unknown> }> = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (typeof msg.id === "string") replies.set(msg.id, msg);
      else if (msg.event === "event.appended") appended.push(msg.data as never);
    });
    await new Promise<void>((r) => ws.once("open", () => r()));
    const call = async (id: string, method: string, params: Record<string, unknown>) => {
      ws.send(JSON.stringify({ id, method, params }));
      const deadline = Date.now() + 3000;
      while (!replies.has(id) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
      const rep = replies.get(id);
      expect(rep?.ok, JSON.stringify(rep)).toBe(true);
      return rep!.result as never;
    };

    try {
      const projectOnly = (await call("s1", "chats.search", { callerSessionId: caller.id, query: "chatgpt import" })) as unknown[];
      expect(projectOnly).toHaveLength(0);
      const all = (await call("s2", "chats.search", {
        callerSessionId: caller.id,
        query: "chatgpt import",
        scope: "all",
      })) as Array<{ sessionId: string; projectName: string }>;
      expect(all.map((h) => h.sessionId)).toEqual([target.id]);
      expect(all[0]!.projectName).toBe("Bravo");

      const read = (await call("r1", "chats.read", { callerSessionId: caller.id, sessionId: target.id })) as {
        messages: Array<{ role: string; text: string }>;
      };
      expect(read.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
      await call("r2", "chats.read", { callerSessionId: caller.id, sessionId: target.id });
      await new Promise((r) => setTimeout(r, 100));

      const refs = appended.filter((e) => e.type === "chat_reference");
      expect(refs).toHaveLength(1);
      expect(refs[0]!.sessionId).toBe(caller.id);
      expect(refs[0]!.payload).toMatchObject({ sessionId: target.id, title: "ChatGPT import bug", projectName: "Bravo", sameProject: false });
    } finally {
      ws.close();
      await d.close();
    }
  }, 20000);
});
