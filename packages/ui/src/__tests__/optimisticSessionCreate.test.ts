import { beforeEach, describe, expect, it } from "vitest";
import type { DaemonBroadcast, PumpTransport, Session } from "@pump/shared";
import { CHATS_PROJECT_ID } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";

function makeRealSession(id: string, projectId: string, folderId: string | null = null): Session {
  const now = Date.now();
  return {
    id,
    projectId,
    folderId,
    provider: "claude",
    accountId: null,
    title: "New Session",
    cwd: "C:/tmp/chats",
    externalSessionId: null,
    source: "pump",
    originTool: "pump",
    originMetadataPath: null,
    starred: false,
    sortOrder: 0,
    status: "idle",
    lastEventSeq: 0,
    queuedPrompt: null,
    queuedPrompts: [],
    touchedFiles: [],
    createdAt: now,
    updatedAt: now,
  };
}

describe("optimistic createSession deduplication", () => {
  beforeEach(() => {
    usePumpStore.setState({
      sessions: [],
      projects: [
        {
          id: CHATS_PROJECT_ID,
          name: "Chats",
          rootPath: "C:/tmp/chats",
          gitRemote: null,
          defaultBranch: null,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeProjectId: CHATS_PROJECT_ID,
      activeSessionId: null,
      openTabs: [],
      activeTabId: null,
      eventsBySession: {},
    });
  });

  it("never shows two New Session entries when session.updated broadcasts before sessions.create resolves", async () => {
    const listeners = new Set<(msg: DaemonBroadcast) => void>();
    let resolveCreate!: (s: Session) => void;
    const real = makeRealSession("real-sess-1", CHATS_PROJECT_ID);

    const transport: PumpTransport = {
      call: (async (method: string) => {
        if (method === "sessions.create") {
          return new Promise<Session>((resolve) => {
            resolveCreate = resolve;
          });
        }
        if (method === "daemon.status") {
          return {
            pid: 1,
            port: 47831,
            startedAt: 1,
            version: "0.2.0",
            draining: false,
            activeSessions: 0,
            activeSessionIds: [],
            pausedSessions: 0,
            autoResumeOnBoot: false,
          };
        }
        if (method === "settings.getSidebarLimit") return { limit: 20 };
        return [];
      }) as PumpTransport["call"],
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const unsub = usePumpStore.getState().initTransport(transport);
    try {
      const pending = usePumpStore
        .getState()
        .createSession("claude", null, null, CHATS_PROJECT_ID);

      // Immediately after click: 1 optimistic session
      expect(usePumpStore.getState().sessions).toHaveLength(1);
      expect(usePumpStore.getState().sessions[0]?.id).toMatch(/^opt-sess-/);

      // Daemon broadcasts session.updated BEFORE RPC resolves
      for (const l of listeners) {
        l({ event: "session.updated", data: real });
      }

      // Still only 1 session (no duplicate flash!)
      expect(usePumpStore.getState().sessions).toHaveLength(1);

      // Now RPC resolves -> optimistic session is swapped for the real one
      resolveCreate(real);
      const created = await pending;
      expect(created?.id).toBe("real-sess-1");
      expect(usePumpStore.getState().sessions.map((s) => s.id)).toEqual([
        "real-sess-1",
      ]);
      expect(usePumpStore.getState().activeSessionId).toBe("real-sess-1");
    } finally {
      unsub();
    }
  });
});
