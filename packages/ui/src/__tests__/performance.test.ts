import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import type {
  DaemonMethod,
  DaemonMethodMap,
  JournalEvent,
  ProjectFolder,
  PumpTransport,
  Session,
} from "@pump/shared";
import { buildDisplayItems } from "../components/SessionCanvas.js";
import { loadUiCache, saveUiCacheNow } from "../store/uiCache.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";

function makeSession(idx: number, projectId = "proj-1", folderId: string | null = null): Session {
  return {
    id: `sess-${idx}`,
    projectId,
    folderId,
    provider: "claude",
    accountId: null,
    title: `Conversation #${idx}`,
    cwd: "C:/repo",
    externalSessionId: null,
    source: "pump",
    originTool: "pump",
    originMetadataPath: null,
    starred: false,
    sortOrder: idx,
    status: "idle",
    lastEventSeq: 0,
    queuedPrompt: null,
    touchedFiles: [],
    createdAt: 1_700_000_000_000 + idx,
    updatedAt: 1_700_000_000_000 + idx,
  };
}

function makeFolder(idx: number, projectId = "proj-1"): ProjectFolder {
  return {
    id: `folder-${idx}`,
    projectId,
    parentFolderId: null,
    name: `Folder ${idx}`,
    sortOrder: idx,
    createdAt: 1_700_000_000_000 + idx,
  };
}

function createMockTransport(options?: { delayMs?: number; failMethods?: Set<string> }) {
  const calls: Array<{ method: DaemonMethod; params: unknown }> = [];
  const delayMs = options?.delayMs ?? 0;
  const failMethods = options?.failMethods ?? new Set<string>();

  const transport: PumpTransport = {
    async call<M extends DaemonMethod>(
      method: M,
      params: DaemonMethodMap[M]["params"],
    ): Promise<DaemonMethodMap[M]["result"]> {
      calls.push({ method, params });
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      if (failMethods.has(method)) {
        throw new Error(`Simulated failure for ${method}`);
      }
      if (method === "sessions.star") {
        const p = params as DaemonMethodMap["sessions.star"]["params"];
        const existing = usePumpStore.getState().sessions.find((s) => s.id === p.sessionId);
        return {
          ...(existing ?? makeSession(0)),
          id: p.sessionId,
          starred: p.starred,
        } as DaemonMethodMap[M]["result"];
      }
      if (method === "sessions.delete" || method === "folders.delete") {
        return { ok: true } as DaemonMethodMap[M]["result"];
      }
      if (method === "sessions.move") {
        const p = params as DaemonMethodMap["sessions.move"]["params"];
        return usePumpStore
          .getState()
          .sessions.filter((s) => p.orderedSessionIds.includes(s.id)) as DaemonMethodMap[M]["result"];
      }
      if (method === "folders.rename") {
        const p = params as DaemonMethodMap["folders.rename"]["params"];
        const existing = usePumpStore.getState().folders.find((f) => f.id === p.folderId);
        return {
          ...(existing ?? makeFolder(0)),
          id: p.folderId,
          name: p.name,
        } as DaemonMethodMap[M]["result"];
      }
      if (method === "settings.setSidebarLimit") {
        const p = params as DaemonMethodMap["settings.setSidebarLimit"]["params"];
        return { limit: p.limit } as DaemonMethodMap[M]["result"];
      }
      if (method === "fs.readFile") {
        const p = params as DaemonMethodMap["fs.readFile"]["params"];
        return {
          projectId: p.projectId,
          relativePath: p.relativePath,
          absolutePath: `C:/repo/${p.relativePath}`,
          content: "export const ok = true;\n",
          size: 24,
          isBinary: false,
          truncated: false,
        } as DaemonMethodMap[M]["result"];
      }
      return {} as DaemonMethodMap[M]["result"];
    },
    subscribe() {
      return () => {};
    },
  };

  return { transport, calls };
}

describe("UI responsiveness & performance regression budgets", () => {
  beforeEach(() => {
    const sessions = Array.from({ length: 500 }, (_, i) => makeSession(i));
    const folders = Array.from({ length: 50 }, (_, i) => makeFolder(i));
    usePumpStore.setState({
      sessions,
      folders,
      activeProjectId: "proj-1",
      activeSessionId: "sess-0",
      openTabs: [
        {
          id: "chat:sess-0",
          kind: "chat",
          sessionId: "sess-0",
          projectId: "proj-1",
          pinned: true,
        },
      ],
      activeTabId: "chat:sess-0",
      fileContentsByKey: {},
      fileDraftsByKey: {},
      scratchContentById: {},
      scratchCounter: 0,
      lastError: null,
    });
  });

  it("favoriting (toggleStarSession) updates UI optimistically in <10ms even with a 150ms daemon and issues 1 RPC", async () => {
    const { transport, calls } = createMockTransport({ delayMs: 150 });
    usePumpStore.setState({ transport });

    const t0 = performance.now();
    const pending = usePumpStore.getState().toggleStarSession("sess-42", true);
    const optimisticMs = performance.now() - t0;

    // UI must already reflect starred=true BEFORE the 150ms RPC resolves
    const starredImmediately = usePumpStore
      .getState()
      .sessions.find((s) => s.id === "sess-42")?.starred;
    expect(starredImmediately).toBe(true);
    expect(optimisticMs).toBeLessThan(10);

    await pending;
    // Must NEVER trigger a redundant sessions.list refetch
    expect(calls.map((c) => c.method)).toEqual(["sessions.star"]);
  });

  it("rolls back optimistic favorite cleanly when RPC fails", async () => {
    const { transport } = createMockTransport({
      delayMs: 10,
      failMethods: new Set(["sessions.star"]),
    });
    usePumpStore.setState({ transport });

    const pending = usePumpStore.getState().toggleStarSession("sess-7", true);
    expect(
      usePumpStore.getState().sessions.find((s) => s.id === "sess-7")?.starred,
    ).toBe(true);

    await pending;
    expect(
      usePumpStore.getState().sessions.find((s) => s.id === "sess-7")?.starred,
    ).toBe(false);
  });

  it("deleteSession, moveAndReorderSession, renameFolder, and deleteFolder update UI in <10ms with zero full-list refetches", async () => {
    const { transport, calls } = createMockTransport({ delayMs: 120 });
    usePumpStore.setState({ transport });

    const tDel = performance.now();
    const pDel = usePumpStore.getState().deleteSession("sess-0");
    const delMs = performance.now() - tDel;
    expect(delMs).toBeLessThan(10);
    expect(usePumpStore.getState().sessions.some((s) => s.id === "sess-0")).toBe(false);
    expect(usePumpStore.getState().openTabs.some((t) => t.id === "chat:sess-0")).toBe(false);

    const tMove = performance.now();
    const pMove = usePumpStore
      .getState()
      .moveAndReorderSession("sess-5", "folder-1", ["sess-5", "sess-4", "sess-3"]);
    const moveMs = performance.now() - tMove;
    expect(moveMs).toBeLessThan(10);
    expect(
      usePumpStore.getState().sessions.find((s) => s.id === "sess-5")?.folderId,
    ).toBe("folder-1");

    const tRen = performance.now();
    const pRen = usePumpStore.getState().renameFolder("folder-1", "Renamed");
    const renMs = performance.now() - tRen;
    expect(renMs).toBeLessThan(10);
    expect(
      usePumpStore.getState().folders.find((f) => f.id === "folder-1")?.name,
    ).toBe("Renamed");

    const tDelF = performance.now();
    const pDelF = usePumpStore.getState().deleteFolder("folder-1");
    const delFMs = performance.now() - tDelF;
    expect(delFMs).toBeLessThan(10);
    expect(
      usePumpStore.getState().folders.some((f) => f.id === "folder-1"),
    ).toBe(false);

    await Promise.all([pDel, pMove, pRen, pDelF]);
    const methods = calls.map((c) => c.method);
    expect(methods).not.toContain("sessions.list");
    expect(methods).not.toContain("folders.list");
  });

  it("sustains 100 rapid favorites across 500 sessions in <35ms", () => {
    const { transport } = createMockTransport({ delayMs: 0 });
    usePumpStore.setState({ transport });

    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      void usePumpStore.getState().toggleStarSession(`sess-${i}`, i % 2 === 0);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(35);
  });

  it("handles 100 tab operations and 200 editor keystrokes within strict budgets", () => {
    const tTabs0 = performance.now();
    for (let i = 0; i < 50; i++) {
      usePumpStore.getState().openScratchTab();
    }
    const tabs = usePumpStore.getState().openTabs;
    for (let i = 0; i < 25; i++) {
      usePumpStore.getState().pinTab(tabs[i]!.id);
      usePumpStore.getState().closeTab(tabs[tabs.length - 1 - i]!.id);
    }
    const tabsMs = performance.now() - tTabs0;
    expect(tabsMs).toBeLessThan(30);

    const activeScratch = usePumpStore
      .getState()
      .openTabs.find((t) => t.kind === "scratch")!;
    const tType0 = performance.now();
    let buf = "";
    for (let i = 0; i < 200; i++) {
      buf += "a";
      usePumpStore.getState().updateScratchContent(activeScratch.id, buf);
    }
    const typingMs = performance.now() - tType0;
    expect(typingMs).toBeLessThan(35);
  });

  it("builds display items for a 1,000-event conversation in <25ms", () => {
    const events: JournalEvent[] = [];
    for (let i = 1; i <= 1000; i++) {
      const type =
        i % 20 === 0
          ? "user_message"
          : i % 10 === 0
            ? "assistant_message"
            : "text_delta";
      events.push({
        id: i,
        sessionId: "sess-0",
        seq: i,
        type,
        payload: { text: `chunk-${i} ` },
        createdAt: 1_700_000_000_000 + i,
      });
    }

    const t0 = performance.now();
    const items = buildDisplayItems(events);
    const elapsedMs = performance.now() - t0;

    expect(items.length).toBeGreaterThan(50);
    expect(elapsedMs).toBeLessThan(25);
  });

  it("refreshAll() finishes initial startup in <25ms even when checkProviders and tools.getPolicy take 500ms", async () => {
    const slowBootTransport: PumpTransport = {
      async call<M extends DaemonMethod>(
        method: M,
      ): Promise<DaemonMethodMap[M]["result"]> {
        if (method === "daemon.checkProviders" || method === "tools.getPolicy") {
          await new Promise((r) => setTimeout(r, 500));
          return (method === "daemon.checkProviders" ? [] : null) as DaemonMethodMap[M]["result"];
        }
        if (method === "projects.list") {
          return [
            {
              id: "proj-1",
              name: "super-mega-pump",
              rootPath: "C:/repo",
              gitRemote: null,
              defaultBranch: "main",
              createdAt: 1,
              updatedAt: 1,
            },
          ] as DaemonMethodMap[M]["result"];
        }
        if (method === "sessions.list") {
          return [makeSession(0)] as DaemonMethodMap[M]["result"];
        }
        if (method === "folders.list" || method === "accounts.list" || method === "processes.list") {
          return [] as DaemonMethodMap[M]["result"];
        }
        if (method === "settings.getSidebarLimit") {
          return { limit: 25 } as DaemonMethodMap[M]["result"];
        }
        if (method === "sessions.getEvents") {
          return { session: makeSession(0), events: [] } as DaemonMethodMap[M]["result"];
        }
        return {} as DaemonMethodMap[M]["result"];
      },
      subscribe() {
        return () => {};
      },
    };

    usePumpStore.setState({
      transport: slowBootTransport,
      loadingProjects: true,
      projects: [],
      sessions: [],
    });

    const t0 = performance.now();
    await usePumpStore.getState().refreshAll();
    const bootMs = performance.now() - t0;

    expect(usePumpStore.getState().loadingProjects).toBe(false);
    expect(usePumpStore.getState().projects).toHaveLength(1);
    expect(bootMs).toBeLessThan(25);
  });

  it("UI cache serializes & hydrates 20 projects + 200 sessions + explorer dirs in <15ms", () => {
    const backing = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => backing.get(k) ?? null,
        setItem: (k: string, v: string) => backing.set(k, v),
      },
    };

    try {
      const projects = Array.from({ length: 20 }, (_, i) => ({
        id: `proj-${i}`,
        name: `Project ${i}`,
        rootPath: `C:/repo-${i}`,
        gitRemote: null,
        defaultBranch: "main",
        createdAt: 1,
        updatedAt: 1,
      }));
      const sessions = Array.from({ length: 200 }, (_, i) =>
        makeSession(i, `proj-${i % 20}`),
      );

      const tSave0 = performance.now();
      saveUiCacheNow({
        projects,
        folders: [makeFolder(0, "proj-0")],
        sessions,
        accounts: [],
        providers: [],
        activeProjectId: "proj-0",
        activeSessionId: "sess-0",
        sidebarHistoryLimit: 25,
        openTabs: [
          {
            id: "chat:sess-0",
            kind: "chat",
            sessionId: "sess-0",
            projectId: "proj-0",
            pinned: true,
          },
        ],
        activeTabId: "chat:sess-0",
        fsEntriesByKey: {
          "proj-0:": [
            { name: "src", relativePath: "src", kind: "directory" },
            { name: "package.json", relativePath: "package.json", kind: "file", size: 420 },
          ],
        },
        fileContentsByKey: {
          "proj-0:package.json": {
            projectId: "proj-0",
            relativePath: "package.json",
            absolutePath: "C:/repo-0/package.json",
            content: '{"name":"demo"}',
            size: 15,
            isBinary: false,
            truncated: false,
          },
        },
        eventsBySession: {},
      });
      const saveMs = performance.now() - tSave0;

      const tLoad0 = performance.now();
      const loaded = loadUiCache();
      const loadMs = performance.now() - tLoad0;

      expect(loaded?.projects).toHaveLength(20);
      expect(loaded?.sessions).toHaveLength(200);
      expect(loaded?.fsEntriesByKey["proj-0:"]).toHaveLength(2);
      expect(loaded?.fileContentsByKey["proj-0:package.json"]?.content).toBe(
        '{"name":"demo"}',
      );
      expect(saveMs + loadMs).toBeLessThan(15);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it("toggles between Projects and Activity 100 times in <10ms without blocking localStorage writes", () => {
    const t0 = performance.now();
    for (let i = 0; i < 100; i++) {
      useSidebarPrefsStore
        .getState()
        .setSidebarTab(i % 2 === 0 ? "activity" : "projects");
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(10);
  });

  it("sendPrompt appends user message optimistically in <10ms even with a 200ms daemon", async () => {
    const session = makeSession(1, "proj-1");
    const { transport } = createMockTransport({ delayMs: 200 });

    usePumpStore.setState({
      transport,
      sessions: [session],
      activeProjectId: "proj-1",
      activeSessionId: session.id,
      eventsBySession: { [session.id]: [] },
    });

    const t0 = performance.now();
    const pending = usePumpStore.getState().sendPrompt("Hello instant world");
    const syncMs = performance.now() - t0;

    expect(syncMs).toBeLessThan(10);
    const immediateEvents =
      usePumpStore.getState().eventsBySession[session.id] ?? [];
    expect(immediateEvents).toHaveLength(1);
    expect(immediateEvents[0]?.type).toBe("user_message");
    expect(immediateEvents[0]?.payload.text).toBe("Hello instant world");
    expect(usePumpStore.getState().sessions[0]?.status).toBe("running");

    await pending;
  });

  it("createSession and respondInput update UI optimistically in <10ms even with a 200ms daemon", async () => {
    const session = makeSession(1, "proj-1");
    const { transport } = createMockTransport({ delayMs: 200 });

    usePumpStore.setState({
      transport,
      sessions: [session],
      activeProjectId: "proj-1",
      activeSessionId: session.id,
      eventsBySession: { [session.id]: [] },
    });

    // 1. Optimistic Approve (respondInput)
    const tApprove = performance.now();
    const approvePending = usePumpStore
      .getState()
      .respondInput("req-1", "Approved", true);
    const approveMs = performance.now() - tApprove;
    expect(approveMs).toBeLessThan(10);
    const evsAfterApprove =
      usePumpStore.getState().eventsBySession[session.id] ?? [];
    expect(evsAfterApprove.some((e) => e.payload.inResponseTo === "req-1")).toBe(
      true,
    );

    // 2. Optimistic New Conversation (createSession)
    const tCreate = performance.now();
    const createPending = usePumpStore.getState().createSession("claude", null);
    const createMs = performance.now() - tCreate;
    expect(createMs).toBeLessThan(10);
    expect(usePumpStore.getState().activeSessionId).toMatch(/^opt-sess-/);

    await Promise.all([approvePending, createPending]);
  });
});
