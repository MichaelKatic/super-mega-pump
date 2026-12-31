import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManagedProcess, Session } from "@pump/shared";
import type { TemporaryBackgroundProcess } from "../store/useBackgroundPanelStore.js";

let mockBgPanelState = {
  scope: "chat" as "all" | "chat",
  setScope: (v: "all" | "chat") => {
    mockBgPanelState.scope = v;
  },
  focusedProcessId: null as string | null,
  focusNonce: 0,
  temporaryProcess: null as TemporaryBackgroundProcess | null,
  focusProcess: vi.fn(),
  dismissTemporaryProcess: vi.fn(),
  clearTemporaryForSession: vi.fn(),
};

let mockPumpState = {
  processes: [] as ManagedProcess[],
  processLogs: {} as Record<string, string>,
  sessions: [] as Session[],
  activeSessionId: null as string | null,
  stopProcess: vi.fn(),
  selectProcess: vi.fn(),
  selectSession: vi.fn(),
  removeProcesses: vi.fn(),
};

vi.mock("../store/usePumpStore.js", () => ({
  usePumpStore: (selector: (s: typeof mockPumpState) => unknown) => selector(mockPumpState),
}));

vi.mock("../store/useBackgroundPanelStore.js", () => ({
  useBackgroundPanelStore: (selector: (s: typeof mockBgPanelState) => unknown) =>
    selector(mockBgPanelState),
}));

import { BackgroundPanel } from "../components/BackgroundPanel.js";

function makeSession(overrides: Partial<Session> & Pick<Session, "id" | "title">): Session {
  return {
    projectId: "p1",
    folderId: null,
    provider: "claude",
    accountId: null,
    cwd: "/tmp",
    externalSessionId: null,
    source: "pump",
    originTool: "pump",
    originMetadataPath: null,
    starred: false,
    sortOrder: 0,
    status: "completed",
    lastEventSeq: 1,
    queuedPrompt: null,
    queuedPrompts: [],
    touchedFiles: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeBgProcess(
  overrides: Partial<ManagedProcess> & Pick<ManagedProcess, "id" | "commandLine">,
): ManagedProcess {
  return {
    projectId: "p1",
    sessionId: "s-parent",
    sessionTitle: "Parent chat",
    label: overrides.commandLine,
    command: "pnpm",
    args: ["check"],
    cwd: "/tmp",
    runnerKind: "pnpm",
    category: "test",
    origin: "chat_agent",
    pid: null,
    status: "exited",
    exitCode: 0,
    urls: [],
    background: true,
    startedAt: 1000,
    stoppedAt: 5000,
    ...overrides,
  };
}

describe("BackgroundPanel jump-to-chat button & temporary closed process", () => {
  afterEach(() => {
    mockBgPanelState = {
      scope: "chat",
      setScope: (v) => {
        mockBgPanelState.scope = v;
      },
      focusedProcessId: null,
      focusNonce: 0,
      temporaryProcess: null,
      focusProcess: vi.fn(),
      dismissTemporaryProcess: vi.fn(),
      clearTemporaryForSession: vi.fn(),
    };
    mockPumpState = {
      processes: [],
      processLogs: {},
      sessions: [],
      activeSessionId: null,
      stopProcess: vi.fn(),
      selectProcess: vi.fn(),
      selectSession: vi.fn(),
      removeProcesses: vi.fn(),
    };
  });

  it("shows jump-to-chat or jump-to-side-chat buttons in All chats mode", () => {
    mockBgPanelState.scope = "all";
    mockPumpState.activeSessionId = "s-other";
    mockPumpState.sessions = [
      makeSession({ id: "s-parent", title: "Parent chat" }),
      makeSession({
        id: "s-side",
        title: "Background: pnpm check",
        parentSessionId: "s-parent",
      }),
    ];
    mockPumpState.processes = [
      makeBgProcess({ id: "proc-1", commandLine: "pnpm test", startedAt: 2000 }),
      makeBgProcess({
        id: "proc-2",
        commandLine: "pnpm check",
        startedAt: 1000,
        continuedSessionId: "s-side",
        continuedSessionTitle: "Background: pnpm check",
      }),
    ];

    const html = renderToStaticMarkup(<BackgroundPanel />);
    expect(html).toContain('aria-label="Jump to chat"');
    expect(html).toContain('title="Jump to chat: Parent chat"');
    expect(html).toContain('aria-label="Jump to side chat"');
    expect(html).toContain('title="Jump to side chat: Background: pnpm check"');
  });

  it("falls back to the starting chat if the continued side chat was deleted", () => {
    mockBgPanelState.scope = "all";
    mockPumpState.activeSessionId = "s-other";
    mockPumpState.sessions = [makeSession({ id: "s-parent", title: "Parent chat" })];
    mockPumpState.processes = [
      makeBgProcess({
        id: "proc-2",
        commandLine: "pnpm check",
        continuedSessionId: "s-deleted-side",
        continuedSessionTitle: "Background: pnpm check",
      }),
    ];

    const html = renderToStaticMarkup(<BackgroundPanel />);
    expect(html).toContain('aria-label="Jump to chat"');
    expect(html).toContain('title="Jump to chat: Parent chat"');
    expect(html).not.toContain('aria-label="Jump to side chat"');
  });

  it("hides the jump button in This chat mode", () => {
    mockBgPanelState.scope = "chat";
    mockPumpState.activeSessionId = "s-parent";
    mockPumpState.sessions = [
      makeSession({ id: "s-parent", title: "Parent chat" }),
      makeSession({
        id: "s-side",
        title: "Background: pnpm check",
        parentSessionId: "s-parent",
      }),
    ];
    mockPumpState.processes = [
      makeBgProcess({ id: "proc-1", commandLine: "pnpm test" }),
      makeBgProcess({
        id: "proc-2",
        commandLine: "pnpm check",
        continuedSessionId: "s-side",
        continuedSessionTitle: "Background: pnpm check",
      }),
    ];

    const html = renderToStaticMarkup(<BackgroundPanel />);
    expect(html).toContain("pnpm test");
    expect(html).not.toContain('aria-label="Jump to chat"');
    expect(html).not.toContain('aria-label="Jump to side chat"');
  });

  it("shows a temporarily surfaced closed process for the current chat and hides it on another chat", () => {
    mockBgPanelState.scope = "chat";
    mockPumpState.activeSessionId = "s-parent";
    mockPumpState.sessions = [makeSession({ id: "s-parent", title: "Parent chat" })];
    mockBgPanelState.temporaryProcess = {
      process: makeBgProcess({ id: "proc-closed", commandLine: "pnpm build" }),
      logs: "build ok",
      forSessionId: "s-parent",
    };

    const htmlSameChat = renderToStaticMarkup(<BackgroundPanel />);
    expect(htmlSameChat).toContain("pnpm build");
    expect(htmlSameChat).toContain('data-bg-temp="true"');
    expect(htmlSameChat).toContain(">closed<");

    // Switching to another chat hides it immediately even before the effect clears store state.
    mockPumpState.activeSessionId = "s-other";
    const htmlOtherChat = renderToStaticMarkup(<BackgroundPanel />);
    expect(htmlOtherChat).not.toContain("pnpm build");
    expect(htmlOtherChat).not.toContain('data-bg-temp="true"');
  });
});
