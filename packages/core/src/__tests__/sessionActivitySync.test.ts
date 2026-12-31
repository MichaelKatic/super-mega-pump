import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { getPumpPaths } from "../db/paths.js";
import { openPumpDatabase } from "../db/database.js";
import { PumpStore } from "../db/repositories.js";
import { AccountProfileManager } from "../accounts/profileManager.js";
import { ToolPolicyManager } from "../tools/toolPolicyManager.js";
import { ProcessManager } from "../processes/processManager.js";
import { ModelRoutingManager } from "../models/modelRouter.js";
import { AiNotesManager } from "../notes/aiNotesManager.js";
import { SessionRunner, type SessionActivityEvent } from "../daemon/sessionRunner.js";
import { startPumpDaemon } from "../daemon/server.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      // ignore on Windows locked handles
    }
  }
});

describe("SessionRunner activity tracking & orphaned running reconciliation", () => {
  it("reconciles orphaned running sessions with no active turn back to idle", () => {
    const home = makeTempDir("pump-reconcile-");
    const repo = makeTempDir("pump-repo-");
    const db = openPumpDatabase(getPumpPaths(home).dbPath);
    try {
      const store = new PumpStore(db);
      const project = store.upsertProject({ name: "Demo", rootPath: repo });
      const session = store.createSession({
        projectId: project.id,
        provider: "claude",
        title: "Stuck chat",
        cwd: repo,
      });
      store.updateSession(session.id, { status: "running" });

      const emittedSessions: Array<{ id: string; status: string }> = [];
      const emittedActivities: SessionActivityEvent[] = [];

      const runner = new SessionRunner(
        store,
        new AccountProfileManager(store, path.join(home, "profiles")),
        new ToolPolicyManager(store, home),
        new ProcessManager(
          () => {},
          () => {},
        ),
        new ModelRoutingManager(store),
        new AiNotesManager(store, () => "Default"),
        () => {},
        (s) => emittedSessions.push({ id: s.id, status: s.status }),
        () => {},
        (a) => emittedActivities.push(a),
      );

      expect(runner.isRunning(session.id)).toBe(false);
      const fixed = runner.reconcileOrphanedRunningSessions(project.id);
      expect(fixed).toHaveLength(1);
      expect(fixed[0]?.status).toBe("idle");
      expect(store.getSession(session.id)?.status).toBe("idle");
      expect(emittedSessions).toContainEqual({ id: session.id, status: "idle" });
      expect(emittedActivities).toContainEqual({
        sessionId: session.id,
        label: null,
      });
    } finally {
      db.close();
    }
  });

  it("reconciles orphaned running sessions on sessions.list and sessions.getEvents over daemon RPC", async () => {
    const home = makeTempDir("pump-daemon-sync-");
    const repo = makeTempDir("pump-repo-sync-");
    const dbPath = getPumpPaths(home).dbPath;

    const seedDb = openPumpDatabase(dbPath);
    const seedStore = new PumpStore(seedDb);
    const project = seedStore.upsertProject({ name: "SyncTest", rootPath: repo });
    const created = seedStore.createSession({
      projectId: project.id,
      provider: "claude",
      accountId: null,
      title: "Orphaned running test",
      cwd: repo,
    });
    seedDb.close();

    const daemon = await startPumpDaemon({
      port: 0,
      homeDir: home,
      enableCollector: false,
    });

    const ws = new WebSocket(
      `ws://127.0.0.1:${daemon.port}?token=${daemon.token}`,
    );
    const replies = new Map<string, Record<string, unknown>>();
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      if (typeof msg.id === "string") replies.set(msg.id, msg);
    });
    await new Promise<void>((resolve) => ws.once("open", () => resolve()));

    const call = async <T,>(id: string, method: string, params: Record<string, unknown>) => {
      ws.send(JSON.stringify({ id, method, params }));
      const deadline = Date.now() + 3000;
      while (!replies.has(id) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const rep = replies.get(id);
      expect(rep?.ok, JSON.stringify(rep)).toBe(true);
      return rep!.result as T;
    };

    try {
      // Simulate an orphaned "running" row in SQLite with no live process
      const db1 = openPumpDatabase(dbPath);
      try {
        new PumpStore(db1).updateSession(created.id, { status: "running" });
      } finally {
        db1.close();
      }

      const listed = await call<Array<{ id: string; status: string }>>(
        "list-1",
        "sessions.list",
        { projectId: project.id },
      );
      const found = listed.find((s) => s.id === created.id);
      expect(found?.status).toBe("idle");

      // Re-mark orphaned running and verify sessions.getEvents reconciles it too
      const db2 = openPumpDatabase(dbPath);
      try {
        new PumpStore(db2).updateSession(created.id, { status: "running" });
      } finally {
        db2.close();
      }
      const evRes = await call<{ session: { id: string; status: string } }>(
        "ev-1",
        "sessions.getEvents",
        { sessionId: created.id, limit: 20 },
      );
      expect(evRes.session.status).toBe("idle");
    } finally {
      ws.close();
      await daemon.close();
    }
  }, 15000);
});
