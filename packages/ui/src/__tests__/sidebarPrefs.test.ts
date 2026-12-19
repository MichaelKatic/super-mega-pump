import { beforeEach, describe, expect, it } from "vitest";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";

describe("Sidebar preferences store (project sections, activity tab, unread)", () => {
  beforeEach(() => {
    useSidebarPrefsStore.setState({
      sidebarTab: "projects",
      projectGroups: [],
      projectGroupByProjectId: {},
      unreadSessionIds: {},
    });
  });

  it("creates custom project sections, assigns projects, and returns them to Projects on delete", () => {
    const store = useSidebarPrefsStore.getState();
    const work = store.createProjectGroup("Work");
    expect(work?.name).toBe("Work");

    useSidebarPrefsStore.getState().assignProjectToGroup("proj-1", work!.id);
    expect(useSidebarPrefsStore.getState().projectGroupByProjectId["proj-1"]).toBe(
      work!.id,
    );

    // Deleting the group moves projects back to the default Projects section
    useSidebarPrefsStore.getState().deleteProjectGroup(work!.id);
    expect(useSidebarPrefsStore.getState().projectGroups).toHaveLength(0);
    expect(
      useSidebarPrefsStore.getState().projectGroupByProjectId["proj-1"],
    ).toBeUndefined();
  });

  it("switches between Projects and Activity tabs and defaults sessions to idle until SMP work marks them unread", () => {
    const store = useSidebarPrefsStore.getState();
    store.setSidebarTab("activity");
    expect(useSidebarPrefsStore.getState().sidebarTab).toBe("activity");

    // Sessions default to idle (not unread)
    expect(useSidebarPrefsStore.getState().unreadSessionIds["sess-1"]).toBeUndefined();

    // Marking unread after SMP work
    store.markSessionUnread("sess-1");
    expect(useSidebarPrefsStore.getState().unreadSessionIds["sess-1"]).toBe(true);

    // Viewing clears unread state
    useSidebarPrefsStore.getState().markSessionRead("sess-1");
    expect(useSidebarPrefsStore.getState().unreadSessionIds["sess-1"]).toBeUndefined();

    // Mark all read clears multiple unread sessions
    useSidebarPrefsStore.getState().markSessionUnread("sess-2");
    useSidebarPrefsStore.getState().markSessionUnread("sess-3");
    useSidebarPrefsStore.getState().markAllSessionsRead();
    expect(Object.keys(useSidebarPrefsStore.getState().unreadSessionIds)).toHaveLength(0);
  });
});
