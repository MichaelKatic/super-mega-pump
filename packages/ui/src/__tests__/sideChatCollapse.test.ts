import { beforeEach, describe, expect, it } from "vitest";
import { usePumpStore } from "../store/usePumpStore.js";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";

describe("side chats are collapsed by default", () => {
  beforeEach(() => {
    useSidebarPrefsStore.setState({ expandedSideChatParents: {} });
  });

  it("starts with every parent collapsed", () => {
    expect(useSidebarPrefsStore.getState().expandedSideChatParents).toEqual({});
  });

  it("the user can expand and collapse a parent independently of others", () => {
    const { toggleSideChatsExpanded } = useSidebarPrefsStore.getState();
    toggleSideChatsExpanded("a");
    toggleSideChatsExpanded("b");
    expect(useSidebarPrefsStore.getState().expandedSideChatParents).toEqual({ a: true, b: true });
    toggleSideChatsExpanded("a");
    expect(useSidebarPrefsStore.getState().expandedSideChatParents).toEqual({ b: true });
  });

  it("expandSideChats only ever expands, never toggles closed", () => {
    const { expandSideChats } = useSidebarPrefsStore.getState();
    expandSideChats("a");
    expandSideChats("a");
    expect(useSidebarPrefsStore.getState().expandedSideChatParents).toEqual({ a: true });
  });

  it("starting a side chat expands its parent (and only that parent)", async () => {
    const created = {
      id: "side-1",
      projectId: "p1",
      parentSessionId: "parent-1",
      updatedAt: 1,
      title: "Side chat",
    };
    usePumpStore.setState({
      sessions: [],
      projects: [],
      transport: {
        call: async (method: string) => {
          if (method === "sessions.createSideChat") return created;
          throw new Error(`unexpected ${method}`); // selectSession's follow-up calls are irrelevant here
        },
        subscribe: () => () => {},
      } as never,
    });

    await usePumpStore
      .getState()
      .createSideChat("parent-1", 3, "user", "hello")
      .catch(() => {});

    expect(useSidebarPrefsStore.getState().expandedSideChatParents).toEqual({ "parent-1": true });
    expect(usePumpStore.getState().sessions.some((s) => s.id === "side-1")).toBe(true);
  });

  it("a failed side-chat creation leaves the parent collapsed", async () => {
    usePumpStore.setState({
      transport: {
        call: async () => {
          throw new Error("daemon down");
        },
        subscribe: () => () => {},
      } as never,
    });
    await usePumpStore.getState().createSideChat("parent-2", null, "user", "x").catch(() => {});
    expect(useSidebarPrefsStore.getState().expandedSideChatParents).toEqual({});
  });
});
