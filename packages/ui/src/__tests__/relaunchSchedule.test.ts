import { describe, expect, it } from "vitest";
import type { Session } from "@pump/shared";
import {
  formatScheduledRelaunchTooltip,
  getRelaunchWaitingSessions,
  pickNextWaitingSession,
} from "../lib/relaunchSchedule.js";

function makeSession(
  overrides: Partial<Session> & Pick<Session, "id" | "title" | "status">,
): Session {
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
    lastEventSeq: 1,
    queuedPrompt: null,
    queuedPrompts: [],
    touchedFiles: [],
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe("relaunchSchedule helpers", () => {
  it("uses daemonActiveIds when available and falls back to running/waiting_input statuses", () => {
    const sessions = [
      makeSession({ id: "s1", title: "Chat A", status: "running" }),
      makeSession({ id: "s2", title: "Chat B", status: "waiting_input" }),
      makeSession({ id: "s3", title: "Chat C", status: "completed" }),
    ];

    expect(getRelaunchWaitingSessions(sessions, ["s2"]).map((s) => s.id)).toEqual(["s2"]);
    expect(getRelaunchWaitingSessions(sessions, []).map((s) => s.id)).toEqual([]);
    expect(getRelaunchWaitingSessions(sessions, null).map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("picks a waiting conversation and cycles when already viewing one", () => {
    const s1 = makeSession({ id: "s1", title: "Chat A", status: "running" });
    const s2 = makeSession({ id: "s2", title: "Chat B", status: "running" });

    expect(pickNextWaitingSession([s1, s2], null)?.id).toBe("s1");
    expect(pickNextWaitingSession([s1, s2], "s-other")?.id).toBe("s1");
    expect(pickNextWaitingSession([s1, s2], "s1")?.id).toBe("s2");
    expect(pickNextWaitingSession([s1, s2], "s2")?.id).toBe("s1");
    expect(pickNextWaitingSession([], "s1")).toBeNull();
  });

  it("formats hover tooltip describing the waiting conversations", () => {
    const s1 = makeSession({ id: "s1", title: "Model discovery", status: "running" });
    const s2 = makeSession({ id: "s2", title: "Approve edit", status: "waiting_input" });

    const single = formatScheduledRelaunchTooltip([s1], 1);
    expect(single).toContain("Model discovery");
    expect(single).toContain("Click to jump");

    const multi = formatScheduledRelaunchTooltip([s1, s2], 2);
    expect(multi).toContain("waiting for 2 conversations");
    expect(multi).toContain("• Model discovery");
    expect(multi).toContain("• Approve edit (waiting for your input)");

    const fallback = formatScheduledRelaunchTooltip([], 2);
    expect(fallback).toContain("waiting for 2 active chats");
  });
});
