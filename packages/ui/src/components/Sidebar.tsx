import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Activity,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Compass,
  Folder,
  FolderGit2,
  FolderPlus,
  FolderTree,
  GitBranch,
  Layers,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  PauseCircle,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Star,
  Trash2,
} from "lucide-react";
import {
  CHATS_PROJECT_ID,
  type Project,
  type ProjectFolder,
  type Session,
  type SessionStatus,
} from "@pump/shared";
import { historyLimitOptionsWith } from "../lib/sidebarLimits.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";
import { useThemeStore } from "../store/useThemeStore.js";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { OriginIcon } from "./OriginIcon.js";
import { NewChatProjectPicker } from "./NewChatProjectPicker.js";
import { ProjectLogoImage } from "./ProjectLogoImage.js";
import { SmpBrandText } from "./SettingsModal.js";

function StatusBadge({ status }: { status: SessionStatus }) {
  switch (status) {
    case "running":
      // Shown by the animated icon instead
      return null;
    case "waiting_input":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
          <CircleDot className="h-2.5 w-2.5" />
          input
        </span>
      );
    case "paused_for_update":
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
          <PauseCircle className="h-2.5 w-2.5" />
          paused
        </span>
      );
    case "error":
      return (
        <span className="rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-400">
          error
        </span>
      );
    default:
      return null;
  }
}

function sortSessionsForFolder(list: Session[]): Session[] {
  return [...list].sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    if (a.sortOrder !== b.sortOrder) {
      // Unordered (0) falls back to recency; explicit positive sortOrders come first
      if (a.sortOrder > 0 && b.sortOrder > 0) return a.sortOrder - b.sortOrder;
      if (a.sortOrder > 0) return -1;
      if (b.sortOrder > 0) return 1;
    }
    return b.updatedAt - a.updatedAt;
  });
}

export const Sidebar: React.FC = memo(() => {
  const {
    transport,
    loadingProjects,
    projects: allProjects,
    folders,
    discoveredProjects,
    sidebarHistoryLimit,
    sessions,
    accounts,
    activeProjectId,
    activeSessionId,
    selectProject,
    selectSession,
    openProjectExplorer,
    openProjectOverview,
    addProject,
    createSession,
    toggleStarSession,
    renameSession,
    resetSessionTitle,
    deleteSession,
    moveAndReorderSession,
    createFolder,
    renameFolder,
    deleteFolder,
    renamingFolderId,
    setRenamingFolderId,
    setSidebarHistoryLimit,
    scanActiveProjectHistory,
    discoverExternalProjects,
    setExternalDragSessionId,
  } = usePumpStore(
    useShallow((s) => ({
      transport: s.transport,
      loadingProjects: s.loadingProjects,
      projects: s.projects,
      folders: s.folders,
      discoveredProjects: s.discoveredProjects,
      sidebarHistoryLimit: s.sidebarHistoryLimit,
      sessions: s.sessions,
      accounts: s.accounts,
      activeProjectId: s.activeProjectId,
      activeSessionId: s.activeSessionId,
      selectProject: s.selectProject,
      selectSession: s.selectSession,
      setExternalDragSessionId: s.setExternalDragSessionId,
      openProjectExplorer: s.openProjectExplorer,
      openProjectOverview: s.openProjectOverview,
      addProject: s.addProject,
      createSession: s.createSession,
      toggleStarSession: s.toggleStarSession,
      renameSession: s.renameSession,
      resetSessionTitle: s.resetSessionTitle,
      deleteSession: s.deleteSession,
      moveAndReorderSession: s.moveAndReorderSession,
      createFolder: s.createFolder,
      renameFolder: s.renameFolder,
      deleteFolder: s.deleteFolder,
      renamingFolderId: s.renamingFolderId,
      setRenamingFolderId: s.setRenamingFolderId,
      setSidebarHistoryLimit: s.setSidebarHistoryLimit,
      scanActiveProjectHistory: s.scanActiveProjectHistory,
      discoverExternalProjects: s.discoverExternalProjects,
    })),
  );

  // The built-in Chats project is not a user project; it has its own sidebar tab.
  const projects = useMemo(
    () => allProjects.filter((p) => p.id !== CHATS_PROJECT_ID),
    [allProjects],
  );

  const { openSettingsModal, openIssueModal, openIssueCount } = useThemeStore(
    useShallow((s) => ({
      openSettingsModal: s.openSettingsModal,
      openIssueModal: s.openIssueModal,
      openIssueCount: s.openIssueCount,
    })),
  );

  const {
    showProjectLogos,
    monochromeLogos,
    invertedLogosByProject,
    logosByProject,
    openWorkspaceSettings,
    loadAllLogos,
    scanLogos,
  } = useWorkspaceSettingsStore(
    useShallow((s) => ({
      showProjectLogos: s.showProjectLogos,
      monochromeLogos: s.monochromeLogos,
      invertedLogosByProject: s.invertedLogosByProject,
      logosByProject: s.logosByProject,
      openWorkspaceSettings: s.openWorkspaceSettings,
      loadAllLogos: s.loadAllLogos,
      scanLogos: s.scanLogos,
    })),
  );

  const autoScannedRef = useRef(false);
  useEffect(() => {
    if (!transport) return;
    void loadAllLogos(transport).then(() => {
      if (autoScannedRef.current || !showProjectLogos) return;
      autoScannedRef.current = true;
      const currentLogos = useWorkspaceSettingsStore.getState().logosByProject;
      const missing = projects.some((p) => !currentLogos[p.id]);
      if (missing && projects.length > 0) {
        void scanLogos(transport);
      }
    });
  }, [transport, showProjectLogos, projects.length, loadAllLogos, scanLogos]);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    Array<{ sessionId: string; projectId: string; title: string; snippet: string }>
  >([]);
  const {
    sidebarTab,
    projectGroups,
    projectGroupByProjectId,
    unreadSessionIds,
    activityCategoryLimit,
    expandedSideChatParents,
    toggleSideChatsExpanded,
    setSidebarTab,
    setActivityCategoryLimit,
    createProjectGroup,
    deleteProjectGroup,
    toggleProjectGroupCollapsed,
    assignProjectToGroup,
    markSessionRead,
    markAllSessionsRead,
  } = useSidebarPrefsStore(
    useShallow((s) => ({
      sidebarTab: s.sidebarTab,
      projectGroups: s.projectGroups,
      projectGroupByProjectId: s.projectGroupByProjectId,
      unreadSessionIds: s.unreadSessionIds,
      activityCategoryLimit: s.activityCategoryLimit,
      expandedSideChatParents: s.expandedSideChatParents,
      toggleSideChatsExpanded: s.toggleSideChatsExpanded,
      setSidebarTab: s.setSidebarTab,
      setActivityCategoryLimit: s.setActivityCategoryLimit,
      createProjectGroup: s.createProjectGroup,
      deleteProjectGroup: s.deleteProjectGroup,
      toggleProjectGroupCollapsed: s.toggleProjectGroupCollapsed,
      assignProjectToGroup: s.assignProjectToGroup,
      markSessionRead: s.markSessionRead,
      markAllSessionsRead: s.markAllSessionsRead,
    })),
  );

  const [manualPath, setManualPath] = useState("");
  const [showPathPrompt, setShowPathPrompt] = useState(false);
  const [showNewSectionPrompt, setShowNewSectionPrompt] = useState(false);
  const [newSectionName, setNewSectionName] = useState("");
  const [dragProjectId, setDragProjectId] = useState<string | null>(null);
  const [dragOverSection, setDragOverSection] = useState<string | null>(null);
  const [defaultSectionCollapsed, setDefaultSectionCollapsed] = useState(false);
  const [collapsedActivitySections, setCollapsedActivitySections] = useState<
    Record<string, boolean>
  >({});
  const [activityMounted, setActivityMounted] = useState(
    () => sidebarTab === "activity",
  );
  const projectsScrollRef = useRef<HTMLDivElement | null>(null);
  const activityScrollRef = useRef<HTMLDivElement | null>(null);
  const [showDiscover, setShowDiscover] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [scanningProjectIds, setScanningProjectIds] = useState<
    Record<string, boolean>
  >({});
  const [folderRenameDraft, setFolderRenameDraft] = useState("");
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  // Explicit expand state per project; falls back to "is active" when unset.
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  // Per-project "Show more" offsets so expanding one project doesn't mutate the global limit.
  const [projectExtraLimits, setProjectExtraLimits] = useState<Record<string, number>>({});
  const [dragSessionId, setDragSessionId] = useState<string | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renamingSessionTitle, setRenamingSessionTitle] = useState("");
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);

  const handleSearch = async (q: string) => {
    setSearchQuery(q);
    if (!q.trim() || !transport) {
      setSearchResults([]);
      return;
    }
    const res = await transport.call("sessions.search", { query: q });
    setSearchResults(res);
  };

  const handleAddProjectClick = async () => {
    if (transport?.selectDirectory) {
      await addProject();
    } else {
      setShowPathPrompt((v) => !v);
    }
  };

  const handleDiscoverClick = async () => {
    const next = !showDiscover;
    setShowDiscover(next);
    if (next) {
      setDiscovering(true);
      try {
        await discoverExternalProjects();
      } finally {
        setDiscovering(false);
      }
    }
  };

  const isProjectExpanded = (projectId: string) =>
    expandedProjects[projectId] ?? projectId === activeProjectId;

  // Folder/session actions operate on the active project, so switch first.
  // Switching projects also refreshes git status, runners and notes, which can be
  // slow. Don't make a chat click wait for any of that: kick it off and go on.
  const ensureProjectActive = async (projectId: string) => {
    if (projectId !== activeProjectId) void selectProject(projectId);
  };

  const handleProjectClick = async (projectId: string) => {
    const expanded = isProjectExpanded(projectId);
    if (projectId !== activeProjectId) {
      // Keep the previously active project open while switching.
      setExpandedProjects((prev) => ({
        ...prev,
        ...(activeProjectId ? { [activeProjectId]: isProjectExpanded(activeProjectId) } : {}),
        [projectId]: true,
      }));
      await selectProject(projectId);
    } else {
      setExpandedProjects((prev) => ({ ...prev, [projectId]: !expanded }));
    }
  };

  // Opening a project's overview from its name always expands it (the chevron is the
  // only thing that collapses), and freezes the previously active project's state so
  // it doesn't implicitly collapse when the active project changes.
  const openOverviewAndExpand = (projectId: string, pin: boolean) => {
    setExpandedProjects((prev) => ({
      ...prev,
      ...(activeProjectId && activeProjectId !== projectId
        ? { [activeProjectId]: isProjectExpanded(activeProjectId) }
        : {}),
      [projectId]: true,
    }));
    void openProjectOverview(projectId, { pin });
  };

  const handleNewSession = async (
    folderId: string | null = null,
    projectIdOverride?: string,
  ) => {
    if (projectIdOverride && projectIdOverride !== activeProjectId) {
      setExpandedProjects((prev) => ({
        ...prev,
        [projectIdOverride]: true,
      }));
      await selectProject(projectIdOverride);
    }
    const defaultClaude =
      accounts.find((a) => a.provider === "claude" && a.isDefault)?.id ?? null;
    await createSession("claude", defaultClaude, folderId);
  };

  // A chat with no project context: runs in the built-in Chats project's scratch folder.
  const handleNewChat = async () => {
    const defaultClaude =
      accounts.find((a) => a.provider === "claude" && a.isDefault)?.id ?? null;
    await createSession("claude", defaultClaude, null, CHATS_PROJECT_ID);
  };

  // New chat from the project picker: CHATS_PROJECT_ID means no project folder.
  const handlePickNewChatProject = (projectId: string) => {
    if (projectId === CHATS_PROJECT_ID) void handleNewChat();
    else void handleNewSession(null, projectId);
  };

  const renderNewChatPicker = (
    trigger: (p: {
      ref: React.Ref<HTMLButtonElement>;
      onClick: () => void;
      open: boolean;
    }) => React.ReactNode,
  ) => (
    <NewChatProjectPicker
      projects={projects}
      sessions={sessions}
      onPick={handlePickNewChatProject}
      renderTrigger={trigger}
    />
  );

  const newChatIconTrigger = (p: {
    ref: React.Ref<HTMLButtonElement>;
    onClick: () => void;
    open: boolean;
  }) => (
    <button
      ref={p.ref}
      type="button"
      onClick={p.onClick}
      title="New chat: pick a project"
      className={`rounded p-1 hover:bg-slate-800 hover:text-white ${
        p.open ? "bg-slate-800 text-white" : "text-slate-400"
      }`}
    >
      <MessageSquarePlus className="h-3.5 w-3.5" />
    </button>
  );

  const handleInstantNewFolder = (
    projectId: string,
    parentFolderId: string | null = null,
  ) => {
    setExpandedProjects((prev) => ({ ...prev, [projectId]: true }));
    if (parentFolderId) {
      setCollapsedFolders((prev) => ({ ...prev, [parentFolderId]: false }));
    }
    setFolderRenameDraft("New Folder");
    void createFolder("New Folder", parentFolderId, projectId);
  };

  const commitFolderRename = (folderId: string) => {
    const trimmed = folderRenameDraft.trim();
    setRenamingFolderId(null);
    if (trimmed) {
      void renameFolder(folderId, trimmed);
    }
  };

  const handleDropOnSession = async (
    targetSession: Session,
    folderSessions: Session[],
  ) => {
    if (!dragSessionId || dragSessionId === targetSession.id) return;
    const ids = folderSessions
      .map((s) => s.id)
      .filter((id) => id !== dragSessionId);
    const targetIdx = ids.indexOf(targetSession.id);
    if (targetIdx === -1) {
      ids.push(dragSessionId);
    } else {
      ids.splice(targetIdx, 0, dragSessionId);
    }
    await moveAndReorderSession(dragSessionId, targetSession.folderId, ids);
    setDragSessionId(null);
    setDragOverTarget(null);
  };

  const handleDropOnFolder = async (
    projectId: string,
    folderId: string | null,
  ) => {
    if (!dragSessionId) return;
    const targetList = sortSessionsForFolder(
      sessions.filter(
        (s) =>
          s.projectId === projectId &&
          s.folderId === folderId &&
          s.id !== dragSessionId,
      ),
    );
    const orderedIds = [dragSessionId, ...targetList.map((s) => s.id)];
    await moveAndReorderSession(dragSessionId, folderId, orderedIds);
    setDragSessionId(null);
    setDragOverTarget(null);
  };

  const accountsById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );

  const sessionsByProject = useMemo(() => {
    const map = new Map<string, Session[]>();
    for (const s of sessions) {
      const list = map.get(s.projectId);
      if (list) list.push(s);
      else map.set(s.projectId, [s]);
    }
    return map;
  }, [sessions]);

  const foldersByProject = useMemo(() => {
    const map = new Map<string, ProjectFolder[]>();
    for (const f of folders) {
      const list = map.get(f.projectId);
      if (list) list.push(f);
      else map.set(f.projectId, [f]);
    }
    return map;
  }, [folders]);

  const projectsById = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );

  const { sideChatsByParentId, childSideChatIds } = useMemo(() => {
    const idSet = new Set(sessions.map((s) => s.id));
    const byParent = new Map<string, Session[]>();
    const childIds = new Set<string>();
    for (const s of sessions) {
      if (s.parentSessionId && idSet.has(s.parentSessionId)) {
        childIds.add(s.id);
        const list = byParent.get(s.parentSessionId);
        if (list) list.push(s);
        else byParent.set(s.parentSessionId, [s]);
      }
    }
    for (const list of byParent.values()) {
      list.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    return { sideChatsByParentId: byParent, childSideChatIds: childIds };
  }, [sessions]);

  const groupedProjects = useMemo(() => {
    const latestActivityByProject = new Map<string, number>();
    for (const s of sessions) {
      const prev = latestActivityByProject.get(s.projectId) ?? 0;
      if (s.updatedAt > prev) latestActivityByProject.set(s.projectId, s.updatedAt);
    }
    const sortedProjects = [...projects].sort((a, b) => {
      const aTime = Math.max(a.updatedAt, latestActivityByProject.get(a.id) ?? 0);
      const bTime = Math.max(b.updatedAt, latestActivityByProject.get(b.id) ?? 0);
      return bTime - aTime;
    });
    const validGroupIds = new Set(projectGroups.map((g) => g.id));
    const byGroup = new Map<string, Project[]>();
    const ungrouped: Project[] = [];
    for (const p of sortedProjects) {
      const gid = projectGroupByProjectId[p.id];
      if (gid && validGroupIds.has(gid)) {
        const list = byGroup.get(gid);
        if (list) list.push(p);
        else byGroup.set(gid, [p]);
      } else {
        ungrouped.push(p);
      }
    }
    // Inside a folder projects are listed alphabetically (stable positions); only the
    // ungrouped list at the top level follows activity.
    for (const list of byGroup.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
    }
    return { byGroup, ungrouped };
  }, [projects, sessions, projectGroups, projectGroupByProjectId]);

  const activityBuckets = useMemo(() => {
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    const needsInput: Session[] = [];
    const running: Session[] = [];
    const unread: Session[] = [];
    const everything: Session[] = [];

    for (const s of sorted) {
      if (s.status === "waiting_input") {
        needsInput.push(s);
      } else if (s.status === "running") {
        running.push(s);
      } else {
        const isUnread =
          s.id !== activeSessionId && Boolean(unreadSessionIds[s.id]);
        if (isUnread) {
          unread.push(s);
        } else {
          everything.push(s);
        }
      }
    }
    return { needsInput, running, unread, everything };
  }, [sessions, unreadSessionIds, activeSessionId]);

  const chatSessions = useMemo(
    () =>
      (sessionsByProject.get(CHATS_PROJECT_ID) ?? [])
        .filter((s) => !childSideChatIds.has(s.id))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [sessionsByProject, childSideChatIds],
  );
  const [chatsExtraLimit, setChatsExtraLimit] = useState(0);

  // When the active chat changes (tab click, tab switch, new chat), reveal it in the
  // sidebar: expand its project section, group, folders and side-chat parent, raise the
  // "Show more" limit if it sits past the cut-off, then scroll its row into view.
  const chatsScrollRef = useRef<HTMLDivElement | null>(null);
  // Chats tab: show at least enough rows to fill the visible height, then load more on scroll.
  const [chatsFillCount, setChatsFillCount] = useState(0);
  const chatsSentinelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = chatsScrollRef.current;
    if (!el || sidebarTab !== "chats") return;
    const measure = () => {
      const row = el.querySelector<HTMLElement>("[data-session-id]");
      const rowH = Math.max(20, row?.offsetHeight ?? 28);
      // One extra screen so the scrollbar appears and scrolling triggers loading.
      setChatsFillCount(Math.ceil((el.clientHeight / rowH) * 2));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sidebarTab, chatSessions.length > 0]);
  const chatsVisibleCount = Math.max(
    sidebarHistoryLimit + chatsExtraLimit,
    chatsFillCount,
  );
  useEffect(() => {
    const root = chatsScrollRef.current;
    const target = chatsSentinelRef.current;
    if (!root || !target || sidebarTab !== "chats") return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setChatsExtraLimit(
            (n) => Math.max(n, chatsVisibleCount - sidebarHistoryLimit) + Math.max(sidebarHistoryLimit, 25),
          );
        }
      },
      { root, rootMargin: "0px 0px 300px 0px" },
    );
    io.observe(target);
    return () => io.disconnect();
  }, [sidebarTab, chatsVisibleCount, sidebarHistoryLimit, chatSessions.length]);
  // A chat opened from far below the loaded part of its list. Instead of loading every
  // chat in between, its row is shown on its own below the loaded rows until the user
  // switches to another chat.
  const [farRevealSessionId, setFarRevealSessionId] = useState<string | null>(null);
  const revealedSessionIdRef = useRef<string | null>(null);
  const [scrollRequest, setScrollRequest] = useState<{ id: string; n: number } | null>(
    null,
  );
  useEffect(() => {
    if (!activeSessionId) {
      revealedSessionIdRef.current = null;
      setFarRevealSessionId(null);
      return;
    }
    if (revealedSessionIdRef.current === activeSessionId) return;
    const session = sessions.find((s) => s.id === activeSessionId);
    // The session may not have reached the store yet (brand-new chat); retry when it does.
    if (!session) return;
    revealedSessionIdRef.current = activeSessionId;
    let farReveal: string | null = null;

    const parent =
      session.parentSessionId && childSideChatIds.has(session.id)
        ? sessions.find((s) => s.id === session.parentSessionId)
        : undefined;
    if (parent && !expandedSideChatParents[parent.id]) {
      toggleSideChatsExpanded(parent.id);
    }
    // The row that occupies a slot in the (limited) list: the chat itself, or its parent.
    const listed = parent ?? session;

    if (listed.projectId === CHATS_PROJECT_ID) {
      const idx = chatSessions.findIndex((s) => s.id === listed.id);
      if (idx >= chatsVisibleCount) farReveal = listed.id;
    } else {
      const projectId = listed.projectId;
      setExpandedProjects((prev) =>
        prev[projectId] === true ? prev : { ...prev, [projectId]: true },
      );
      const groupId = projectGroupByProjectId[projectId];
      const group = groupId ? projectGroups.find((g) => g.id === groupId) : undefined;
      if (group) {
        if (group.collapsed) toggleProjectGroupCollapsed(group.id);
      } else {
        setDefaultSectionCollapsed(false);
      }

      const projectFolders = foldersByProject.get(projectId) ?? [];
      const folderChain: string[] = [];
      let folderId = listed.folderId;
      while (folderId && !folderChain.includes(folderId)) {
        folderChain.push(folderId);
        folderId = projectFolders.find((f) => f.id === folderId)?.parentFolderId ?? null;
      }
      if (folderChain.length > 0) {
        setCollapsedFolders((prev) => {
          if (!folderChain.some((id) => prev[id])) return prev;
          const next = { ...prev };
          for (const id of folderChain) delete next[id];
          return next;
        });
      }

      const siblings = sortSessionsForFolder(
        (sessionsByProject.get(projectId) ?? []).filter(
          (s) => (s.folderId ?? null) === (listed.folderId ?? null) && !childSideChatIds.has(s.id),
        ),
      );
      const idx = siblings.findIndex((s) => s.id === listed.id);
      const extra = projectExtraLimits[projectId] ?? 0;
      if (idx >= sidebarHistoryLimit + extra) farReveal = listed.id;
    }
    setFarRevealSessionId(farReveal);
    setScrollRequest((prev) => ({ id: activeSessionId, n: (prev?.n ?? 0) + 1 }));
    // Only re-run for a new active chat, or when its session first arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, sessions]);

  useEffect(() => {
    if (!scrollRequest) return;
    const container =
      sidebarTab === "chats" ? chatsScrollRef.current : projectsScrollRef.current;
    const row = container?.querySelector<HTMLElement>(
      `[data-session-id="${CSS.escape(scrollRequest.id)}"]`,
    );
    row?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [scrollRequest, sidebarTab]);

  const activityAlertCount =
    activityBuckets.needsInput.length + activityBuckets.running.length;

  const renderSessionRow = (
    session: Session,
    siblingList: Session[],
    options?: { nestSideChats?: boolean; isSideChat?: boolean; indent?: boolean },
  ): React.ReactNode => {
    // Conversations have no expand chevron, so their icon would sit left of the project
    // and folder icons. `indent` pushes the row's content right by a chevron (12px) plus
    // its gap (4px) minus the row-padding difference (8px vs 6px) = 14px, which puts the
    // conversation icon in the same column as sibling folder icons, i.e. the same
    // distance from the project icon as a folder icon is.
    const indent = options?.indent === true;
    const active = session.id === activeSessionId;
    const acc = session.accountId ? accountsById.get(session.accountId) : undefined;
    const isDropTarget = dragOverTarget === `sess:${session.id}`;
    const childSideChats =
      options?.nestSideChats !== false
        ? sideChatsByParentId.get(session.id) ?? []
        : [];

    // In the project tree a conversation with side chats starts collapsed; the user
    // expands it with the chevron, or by starting a new side chat from it.
    const collapsible = indent && childSideChats.length > 0;
    const sideChatsShown = !collapsible || Boolean(expandedSideChatParents[session.id]);
    const hiddenChildActive =
      collapsible && !sideChatsShown && childSideChats.some((c) => c.id === activeSessionId);

    const isRenaming = renamingSessionId === session.id;
    const commitRename = () => {
      const trimmed = renamingSessionTitle.trim();
      setRenamingSessionId(null);
      if (trimmed && trimmed !== session.title) {
        void renameSession(session.id, trimmed);
      }
    };

    const isRevertedBranch =
      Boolean(session.isRevertedBranch) ||
      session.title.startsWith("Reverted:") ||
      session.title.startsWith("Reverted branch:");

    const row = (
      <div
        key={session.id}
        data-session-id={session.id}
        draggable={!isRenaming}
        onDragStart={(e) => {
          setDragSessionId(session.id);
          // Lets the workspace tab bar / split zones accept this chat like a tab.
          e.dataTransfer.effectAllowed = "copyMove";
          e.dataTransfer.setData("application/x-smp-session", session.id);
          setExternalDragSessionId(session.id);
        }}
        onDragEnd={() => {
          setDragSessionId(null);
          setDragOverTarget(null);
          setExternalDragSessionId(null);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setDragOverTarget(`sess:${session.id}`);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void handleDropOnSession(session, siblingList);
        }}
        onClick={() => {
          if (isRenaming) return;
          markSessionRead(session.id);
          void selectSession(session.id, { pin: false });
        }}
        onDoubleClick={() => {
          if (isRenaming) return;
          markSessionRead(session.id);
          void selectSession(session.id, { pin: true });
        }}
        className={`group relative flex cursor-pointer items-start justify-between gap-1.5 rounded-md py-1.5 text-left transition ${
          indent ? "pl-[22px] pr-2" : "px-2"
        } ${
          isDropTarget
            ? "border-t-2 border-cyan-400 bg-slate-800/60"
            : active
              ? "bg-cyan-500/10 text-cyan-100 ring-1 ring-cyan-500/30"
              : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
        }`}
      >
        {collapsible && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              toggleSideChatsExpanded(session.id);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            title={
              sideChatsShown
                ? "Hide side chats"
                : `Show ${childSideChats.length} side chat${childSideChats.length === 1 ? "" : "s"}`
            }
            aria-expanded={sideChatsShown}
            className={`absolute left-1.5 top-2 rounded transition hover:bg-slate-700/60 hover:text-violet-200 ${
              !sideChatsShown && hiddenChildActive ? "text-cyan-300" : "text-violet-400"
            }`}
          >
            {sideChatsShown ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
          </button>
        )}
        <div
          className={`min-w-0 flex-1 ${
            isRevertedBranch ? "opacity-55" : ""
          } ${isRenaming ? "" : "group-hover:pr-[66px]"}`}
        >
          <div className="flex items-center gap-1.5">
            {options?.isSideChat &&
              (isRevertedBranch ? (
                <RotateCcw className="h-3 w-3 shrink-0 text-slate-500" />
              ) : (
                <GitBranch className="h-3 w-3 shrink-0 text-violet-400" />
              ))}
            <OriginIcon
              origin={session.originTool}
              working={session.status === "running"}
              unread={!active && Boolean(unreadSessionIds[session.id])}
              starred={session.starred}
            />
            {isRenaming && (
              <input
                autoFocus
                value={renamingSessionTitle}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setRenamingSessionTitle(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setRenamingSessionId(null);
                  }
                }}
                className="min-w-0 flex-1 rounded border border-cyan-500/60 bg-[#090b10] px-1.5 py-0.5 text-xs font-medium text-white outline-none"
              />
            )}
            {isRenaming && session.titleCustom && (
              <button
                type="button"
                // Keep focus in the input so the blur-to-save doesn't fire first
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  setRenamingSessionId(null);
                  void resetSessionTitle(session.id);
                }}
                title="Clear: go back to the default name"
                className="shrink-0 rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300"
              >
                <RotateCcw className="h-3 w-3" />
              </button>
            )}
            {!isRenaming && (
              <span
                className={`truncate text-xs font-medium ${
                  isRevertedBranch ? "italic text-slate-500" : ""
                }`}
              >
                {session.title}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
            <StatusBadge status={session.status} />
            {acc && <span className="truncate">{acc.label}</span>}
          </div>
        </div>

        {!isRenaming && (
        <div className="absolute right-1.5 top-1.5 hidden items-center gap-0.5 group-hover:flex">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRenamingSessionId(session.id);
              setRenamingSessionTitle(session.title);
            }}
            title="Rename conversation"
            className="rounded p-0.5 text-slate-500 transition hover:text-cyan-300"
          >
            <Pencil className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void toggleStarSession(session.id, !session.starred);
            }}
            title={session.starred ? "Unstar (remove from top)" : "Star to pin to top of folder"}
            className={`rounded p-0.5 transition ${
              session.starred
                ? "text-amber-400"
                : "text-slate-500 hover:text-amber-300"
            }`}
          >
            <Star
              className="h-3 w-3"
              fill={session.starred ? "currentColor" : "none"}
            />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void deleteSession(session.id);
            }}
            title="Remove conversation from Super Mega Pump"
            className="rounded p-0.5 text-slate-500 transition hover:text-rose-400"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
        )}
      </div>
    );

    if (childSideChats.length === 0 || !sideChatsShown) return row;

    return (
      <div key={session.id} className="space-y-0.5">
        {row}
        <div
          className={`${indent ? "ml-[26px]" : "ml-3"} space-y-0.5 border-l border-violet-500/30 pl-1.5`}
        >
          {childSideChats.map((child) =>
            renderSessionRow(child, childSideChats, {
              nestSideChats: true,
              isSideChat: true,
            }),
          )}
        </div>
      </div>
    );
  };

  // The temporarily revealed far-down chat, if it belongs to `all` but was cut from
  // `shown` by the list limit. Rendered after the loaded rows, below a "⋯" divider.
  const renderFarRevealRow = (
    shown: Session[],
    all: Session[],
    options?: { indent?: boolean },
  ): React.ReactNode => {
    if (!farRevealSessionId) return null;
    if (shown.some((s) => s.id === farRevealSessionId)) return null;
    const idx = all.findIndex((s) => s.id === farRevealSessionId);
    if (idx < 0) return null;
    const session = all[idx]!;
    return (
      <React.Fragment key={`far-${session.id}`}>
        <div
          className={`flex items-center gap-1.5 py-0.5 text-[10px] text-slate-500 ${
            options?.indent ? "pl-[22px] pr-2" : "px-2"
          }`}
          title="This chat is further down the list. It is shown here until you switch to another chat."
        >
          <span className="h-px flex-1 border-t border-dashed border-slate-700" />
          <span>{idx - shown.length} more above</span>
          <span className="h-px flex-1 border-t border-dashed border-slate-700" />
        </div>
        {renderSessionRow(session, all, options)}
      </React.Fragment>
    );
  };

  const renderFolderTree = (
    projectId: string,
    parentFolderId: string | null,
    allProjectFolders: ProjectFolder[],
    allProjectSessions: Session[],
    limit: number,
    depth = 0,
  ): React.ReactNode => {
    const childFolders = allProjectFolders.filter(
      (f) => f.parentFolderId === parentFolderId,
    );

    return childFolders.map((folder) => {
      const collapsed = Boolean(collapsedFolders[folder.id]);
      const allFolderSessions = sortSessionsForFolder(
        allProjectSessions.filter(
          (s) => s.folderId === folder.id && !childSideChatIds.has(s.id),
        ),
      );
      const folderSessions = allFolderSessions.slice(0, limit);
      const isDropFolder = dragOverTarget === `folder:${folder.id}`;

      return (
        <div
          key={folder.id}
          style={{ marginLeft: depth > 0 ? 10 : 0 }}
          className="space-y-0.5"
        >
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverTarget(`folder:${folder.id}`);
            }}
            onDrop={(e) => {
              e.preventDefault();
              void handleDropOnFolder(projectId, folder.id);
            }}
            className={`group flex items-center justify-between rounded px-1.5 py-1 text-xs ${
              isDropFolder
                ? "bg-cyan-500/20 text-cyan-200"
                : "text-slate-300 hover:bg-slate-800/40"
            }`}
          >
            {renamingFolderId === folder.id ? (
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                <input
                  type="text"
                  autoFocus
                  value={folderRenameDraft}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setFolderRenameDraft(e.target.value)}
                  onBlur={() => commitFolderRename(folder.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      commitFolderRename(folder.id);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenamingFolderId(null);
                    }
                  }}
                  className="min-w-0 flex-1 rounded border border-cyan-500/70 bg-[#090b10] px-1.5 py-0.5 text-xs text-slate-100 focus:outline-none"
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() =>
                  setCollapsedFolders((prev) => ({
                    ...prev,
                    [folder.id]: !prev[folder.id],
                  }))
                }
                onDoubleClick={() => {
                  setFolderRenameDraft(folder.name);
                  setRenamingFolderId(folder.id);
                }}
                className="flex min-w-0 flex-1 items-center gap-1 text-left"
              >
                {collapsed ? (
                  <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                ) : (
                  <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                )}
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                <span className="truncate font-medium">{folder.name}</span>
              </button>
            )}

            <div className="flex items-center gap-0.5 opacity-0 transition group-hover:opacity-100">
              <button
                type="button"
                onClick={() => {
                  setFolderRenameDraft(folder.name);
                  setRenamingFolderId(folder.id);
                }}
                title="Rename folder"
                className="rounded p-0.5 text-slate-400 hover:text-white"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() =>
                  void (async () => {
                    await ensureProjectActive(projectId);
                    await handleNewSession(folder.id);
                  })()
                }
                title="New chat in folder"
                className="rounded p-0.5 text-slate-400 hover:text-cyan-300"
              >
                <Plus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => handleInstantNewFolder(projectId, folder.id)}
                title="New subfolder"
                className="rounded p-0.5 text-slate-400 hover:text-white"
              >
                <FolderPlus className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() =>
                  void (async () => {
                    await ensureProjectActive(projectId);
                    await deleteFolder(folder.id);
                  })()
                }
                title="Delete folder (keeps chats)"
                className="rounded p-0.5 text-slate-500 hover:text-rose-400"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>

          {!collapsed && (
            <div className="ml-2.5 space-y-0.5 border-l pl-1.5">
              {renderFolderTree(
                projectId,
                folder.id,
                allProjectFolders,
                allProjectSessions,
                limit,
                depth + 1,
              )}
              {folderSessions.map((s) =>
                renderSessionRow(s, folderSessions, { indent: true }),
              )}
              {renderFarRevealRow(folderSessions, allFolderSessions, { indent: true })}
            </div>
          )}
        </div>
      );
    });
  };

  return (
    <aside className="flex h-full w-full flex-col bg-[#0d1117]">
      {/* Brand header */}
      <div className="flex items-center justify-between border-b px-3.5 py-3">
        <div>
          <div className="flex items-center gap-2">
            <SmpBrandText className="text-sm" />
          </div>
        </div>
        <div className="flex items-center gap-1.5" data-report-ignore="">
          <button
            type="button"
            onClick={() => openIssueModal({ tab: "report", highlight: null })}
            title="Report an issue"
            aria-label="Report an issue"
            className="inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md border border-transparent px-1.5 text-slate-300 transition hover:border-rose-500/60 hover:text-white"
          >
            <span className="smp-issue-dot inline-flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[11px] font-bold leading-none text-white">
              !
            </span>
            {openIssueCount > 0 && (
              <span className="font-mono text-[10px] text-slate-400">
                {openIssueCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => openSettingsModal("display")}
            title="Settings & Info"
            aria-label="Settings & Info"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-slate-300 transition hover:border-cyan-500/60 hover:text-white"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Global FTS5 Search */}
      <div className="border-b p-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => void handleSearch(e.target.value)}
            placeholder="Search all chats & projects..."
            className="w-full rounded-md border bg-[#090b10] py-1.5 pl-8 pr-2.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          />
        </div>
        {searchResults.length > 0 && (
          <div className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-md border bg-[#090b10] p-1.5">
            {searchResults.map((hit, i) => (
              <button
                key={`${hit.sessionId}-${i}`}
                onClick={async () => {
                  await selectSession(hit.sessionId);
                  setSearchQuery("");
                  setSearchResults([]);
                }}
                className="w-full rounded px-2 py-1 text-left hover:bg-slate-800/70"
              >
                <div className="truncate text-xs font-medium text-slate-200">
                  {hit.title}
                </div>
                <div className="truncate text-[11px] text-slate-400">
                  {hit.snippet}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Projects / Activity Segmented Toggle */}
      <div className="flex items-center gap-1 border-b border-slate-800/80 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setSidebarTab("projects")}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1 text-[11px] font-medium transition ${
            sidebarTab === "projects"
              ? "bg-slate-800 text-white ring-1 ring-cyan-500/30"
              : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
          }`}
        >
          <FolderGit2 className="h-3.5 w-3.5" />
          <span>Projects</span>
        </button>
        <button
          type="button"
          onClick={() => setSidebarTab("chats")}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1 text-[11px] font-medium transition ${
            sidebarTab === "chats"
              ? "bg-slate-800 text-white ring-1 ring-cyan-500/30"
              : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          <span>Chats</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setActivityMounted(true);
            setSidebarTab("activity");
          }}
          className={`flex flex-1 items-center justify-center gap-1.5 rounded-md py-1 text-[11px] font-medium transition ${
            sidebarTab === "activity"
              ? "bg-slate-800 text-white ring-1 ring-cyan-500/30"
              : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
          }`}
        >
          <Activity className="h-3.5 w-3.5" />
          <span>Activity</span>
          {activityAlertCount > 0 && (
            <span className="rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold text-amber-300">
              {activityAlertCount}
            </span>
          )}
        </button>
      </div>

      {/* Mode Header */}
      {sidebarTab === "projects" ? (
        <div className="flex items-center justify-between px-3 pt-2 pb-1">
          <div className="flex items-center gap-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Workspace
            </span>
            <button
              type="button"
              onClick={openWorkspaceSettings}
              title="Workspace Settings (Project Logos & Preferences)"
              className="rounded p-0.5 text-slate-500 transition hover:bg-slate-800 hover:text-cyan-300"
            >
              <Settings className="h-3 w-3" />
            </button>
          </div>
          <div className="flex items-center gap-1">
            <select
              value={sidebarHistoryLimit}
              onChange={(e) => {
                setProjectExtraLimits({});
                void setSidebarHistoryLimit(Number(e.target.value));
              }}
              title="Max conversation history items shown per project"
              className="rounded border bg-[#090b10] px-1 py-0.5 text-[10px] text-slate-400"
            >
              {historyLimitOptionsWith(sidebarHistoryLimit).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowNewSectionPrompt((v) => !v)}
              title="Add a new project section (group)"
              className={`rounded p-1 transition ${
                showNewSectionPrompt
                  ? "bg-cyan-500/20 text-cyan-300"
                  : "text-slate-400 hover:bg-slate-800 hover:text-white"
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void handleDiscoverClick()}
              title="Auto-discover local projects from Claude, Antigravity & Codex"
              className={`rounded p-1 transition ${
                showDiscover
                  ? "bg-cyan-500/20 text-cyan-300"
                  : "text-slate-400 hover:bg-slate-800 hover:text-white"
              }`}
            >
              <Compass className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void handleAddProjectClick()}
              title="Open Project Folder"
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : sidebarTab === "chats" ? (
        <div className="flex items-center justify-between px-3 pt-2 pb-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Chats ({chatSessions.length})
          </span>
          {renderNewChatPicker(newChatIconTrigger)}
        </div>
      ) : (
        <div className="flex items-center justify-between px-3 pt-2 pb-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            All Activity ({sessions.length})
          </span>
          <div className="flex items-center gap-1.5">
            {renderNewChatPicker(newChatIconTrigger)}
            <select
              value={activityCategoryLimit}
              onChange={(e) =>
                setActivityCategoryLimit(Number(e.target.value))
              }
              title="Top items shown per activity category"
              className="rounded border bg-[#090b10] px-1 py-0.5 text-[10px] text-slate-400"
            >
              {historyLimitOptionsWith(activityCategoryLimit).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            {activityBuckets.unread.length > 0 && (
              <button
                type="button"
                onClick={() => markAllSessionsRead()}
                title="Mark all unread conversations as read"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-cyan-400 hover:bg-slate-800"
              >
                <CheckCheck className="h-3 w-3" />
                <span>Mark read</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* New Project Section inline form */}
      {sidebarTab === "projects" && showNewSectionPrompt && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!newSectionName.trim()) return;
            createProjectGroup(newSectionName.trim());
            setNewSectionName("");
            setShowNewSectionPrompt(false);
          }}
          className="mx-2.5 mb-2 flex gap-1"
        >
          <input
            type="text"
            autoFocus
            value={newSectionName}
            onChange={(e) => setNewSectionName(e.target.value)}
            placeholder="New section name (e.g. Work)..."
            className="min-w-0 flex-1 rounded border bg-[#090b10] px-2 py-1 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-cyan-600 px-2 py-1 text-xs font-medium text-white hover:bg-cyan-500"
          >
            Add
          </button>
        </form>
      )}

      {/* Auto-Discovered External Projects */}
      {showDiscover && (
        <div className="mx-2.5 mb-2 max-h-48 space-y-1 overflow-y-auto rounded-lg border bg-[#090b10] p-2 text-xs">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase text-slate-400">
            <span>Detected Local Projects</span>
            {discovering && <span className="text-cyan-400">Scanning...</span>}
          </div>
          {!discovering && discoveredProjects.length === 0 && (
            <p className="py-2 text-center text-[11px] text-slate-500">
              No external tool projects found on disk.
            </p>
          )}
          {discoveredProjects.map((dp) => (
            <div
              key={dp.rootPath}
              className="flex items-center justify-between gap-1.5 rounded border bg-[#0d1117] px-2 py-1"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1">
                  {dp.origins.map((o) => (
                    <OriginIcon key={o} origin={o} />
                  ))}
                  <span className="truncate font-medium text-slate-200">
                    {dp.name}
                  </span>
                </div>
                <div className="truncate text-[10px] text-slate-500">
                  {dp.conversationCount} chats · {dp.rootPath}
                </div>
              </div>
              <button
                onClick={async () => {
                  await addProject(dp.rootPath);
                  setShowDiscover(false);
                }}
                className="shrink-0 rounded bg-cyan-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-cyan-500"
              >
                {dp.alreadyAdded ? "Sync" : "Open"}
              </button>
            </div>
          ))}
        </div>
      )}

      {showPathPrompt && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!manualPath.trim()) return;
            await addProject(manualPath.trim());
            setManualPath("");
            setShowPathPrompt(false);
          }}
          className="mx-2.5 mb-2 flex gap-1"
        >
          <input
            type="text"
            value={manualPath}
            onChange={(e) => setManualPath(e.target.value)}
            placeholder="C:\path\to\project"
            className="min-w-0 flex-1 rounded border bg-[#090b10] px-2 py-1 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded bg-cyan-600 px-2 py-1 text-xs font-medium text-white hover:bg-cyan-500"
          >
            Add
          </button>
        </form>
      )}

      {/* Keep-alive cached Activity view (mounted once visited, toggled via CSS hidden for instant 0ms switch + preserved scroll) */}
      {(activityMounted || sidebarTab === "activity") && (
        <div
          ref={activityScrollRef}
          className={`flex-1 space-y-2.5 overflow-y-auto px-2 pt-1 pb-3 ${
            sidebarTab === "activity" ? "" : "hidden"
          }`}
        >
          {(
            [
              {
                key: "needs_input",
                label: "Needs Input",
                allItems: activityBuckets.needsInput,
                accent: "text-amber-300",
              },
              {
                key: "running",
                label: "Running",
                allItems: activityBuckets.running,
                accent: "text-emerald-400",
              },
              {
                key: "unread",
                label: "Unread",
                allItems: activityBuckets.unread,
                accent: "text-cyan-300",
              },
              {
                key: "idle",
                label: "Idle",
                allItems: activityBuckets.everything,
                accent: "text-slate-400",
              },
            ] as const
          ).map((sec) => {
            const collapsed = Boolean(collapsedActivitySections[sec.key]);
            const visibleItems = sec.allItems.slice(0, activityCategoryLimit);
            const totalCount = sec.allItems.length;
            return (
              <div key={sec.key} className="space-y-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setCollapsedActivitySections((prev) => ({
                      ...prev,
                      [sec.key]: !prev[sec.key],
                    }))
                  }
                  className="flex w-full items-center justify-between rounded px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
                >
                  <span className="flex items-center gap-1">
                    {collapsed ? (
                      <ChevronRight className="h-3 w-3 text-slate-500" />
                    ) : (
                      <ChevronDown className="h-3 w-3 text-slate-500" />
                    )}
                    <span className={sec.accent}>{sec.label}</span>
                  </span>
                  <span className="text-slate-500">{totalCount}</span>
                </button>
                {!collapsed && (
                  <div className="space-y-0.5 pl-1">
                    {visibleItems.length === 0 ? (
                      <div className="px-2 py-1 text-[11px] italic text-slate-600">
                        None
                      </div>
                    ) : (
                      <>
                        {visibleItems.map((s) =>
                          renderSessionRow(s, visibleItems as Session[]),
                        )}
                        {totalCount > activityCategoryLimit && (
                          <div className="px-2 py-0.5 text-[10px] text-slate-500">
                            Showing top {activityCategoryLimit} of {totalCount}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Chats view: conversations with no project folder (new + imported from other tools) */}
      {sidebarTab === "chats" && (
        <div
          ref={chatsScrollRef}
          className="flex-1 space-y-0.5 overflow-y-auto px-2 pt-1 pb-3"
        >
          {chatSessions.length === 0 ? (
            <div className="rounded-lg border border-dashed p-4 text-center">
              <MessageSquare className="mx-auto mb-2 h-6 w-6 text-slate-500" />
              <p className="text-xs text-slate-400">
                Chats without a project folder show up here, including ones from
                Claude Code, Codex and Antigravity that were not started in a project.
              </p>
            </div>
          ) : (
            <>
              {chatSessions
                .slice(0, chatsVisibleCount)
                .map((s) => renderSessionRow(s, chatSessions))}
              {renderFarRevealRow(
                chatSessions.slice(0, chatsVisibleCount),
                chatSessions,
              )}
              {chatSessions.length > chatsVisibleCount && (
                <div
                  ref={chatsSentinelRef}
                  className="flex items-center gap-1.5 px-2 py-1 text-[10px] text-slate-500"
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Loading more chats ({chatSessions.length - chatsVisibleCount} left)
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Keep-alive cached Projects view (stays mounted so switching back from Activity is instant with preserved scroll) */}
      <div
        ref={projectsScrollRef}
        className={`flex-1 space-y-2 overflow-y-auto px-2 pb-3 ${
          sidebarTab === "projects" ? "" : "hidden"
        }`}
      >
            {loadingProjects && projects.length === 0 && (
              <div className="mt-6 flex flex-col items-center justify-center gap-2 rounded-lg border border-slate-800/80 bg-[#0d1117]/60 p-5 text-center">
                <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
                <p className="text-xs text-slate-400">Loading projects…</p>
              </div>
            )}

            {!loadingProjects && projects.length === 0 && (
              <div className="mt-6 rounded-lg border border-dashed p-4 text-center">
                <FolderGit2 className="mx-auto mb-2 h-6 w-6 text-slate-500" />
                <p className="text-xs text-slate-400">
                  Open a project folder (or click the compass above to discover projects from Claude, Antigravity, or Codex).
                </p>
                <button
                  onClick={() => void handleAddProjectClick()}
                  className="mt-2.5 rounded-md bg-cyan-600 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-500"
                >
                  Open Project Folder
                </button>
              </div>
            )}

            {(() => {
              const renderProjectCard = (project: Project) => {
                const isProjectActive = project.id === activeProjectId;
                const allProjectSessions =
                  sessionsByProject.get(project.id) ?? [];
                const projectFolders = foldersByProject.get(project.id) ?? [];
                const extraLimit = projectExtraLimits[project.id] ?? 0;
                const effectiveLimit = sidebarHistoryLimit + extraLimit;
                const allRootSessions = sortSessionsForFolder(
                  allProjectSessions.filter(
                    (s) => !s.folderId && !childSideChatIds.has(s.id),
                  ),
                );
                const rootSessions = allRootSessions.slice(0, effectiveLimit);

                return (
                  <div key={project.id} className="space-y-0.5">
                    <div
                      draggable
                      onDragStart={(e) => {
                        e.stopPropagation();
                        setDragProjectId(project.id);
                        e.dataTransfer.effectAllowed = "move";
                      }}
                      onDragEnd={() => {
                        setDragProjectId(null);
                        setDragOverSection(null);
                      }}
                      onDragOver={(e) => {
                        if (dragProjectId) return;
                        if (isProjectActive) {
                          e.preventDefault();
                          setDragOverTarget(`root:${project.id}`);
                        }
                      }}
                      onDrop={(e) => {
                        if (dragProjectId) return;
                        if (isProjectActive) {
                          e.preventDefault();
                          void handleDropOnFolder(project.id, null);
                        }
                      }}
                      className={`flex items-center justify-between rounded-md px-2 py-1.5 text-xs transition ${
                        dragOverTarget === `root:${project.id}`
                          ? "bg-cyan-500/20 text-white"
                          : isProjectActive
                            ? "bg-slate-800/80 font-medium text-white"
                            : "text-slate-300 hover:bg-slate-800/40"
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedProjects((prev) => ({
                              ...prev,
                              [project.id]: !isProjectExpanded(project.id),
                            }));
                          }}
                          title={
                            isProjectExpanded(project.id)
                              ? "Collapse project conversations"
                              : "Expand project conversations"
                          }
                          className="shrink-0 rounded p-0.5 text-slate-500 transition hover:bg-slate-700/60 hover:text-slate-200"
                        >
                          {isProjectExpanded(project.id) ? (
                            <ChevronDown className="h-3 w-3" />
                          ) : (
                            <ChevronRight className="h-3 w-3" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => openOverviewAndExpand(project.id, false)}
                          onDoubleClick={() => openOverviewAndExpand(project.id, true)}
                          title={`Open ${project.isSelfRepo ? "Super Mega Pump" : project.name} overview`}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          {showProjectLogos &&
                          logosByProject[project.id]?.selectedLogoDataUrl ? (
                            <ProjectLogoImage
                              src={logosByProject[project.id]!.selectedLogoDataUrl!}
                              mono={monochromeLogos}
                              invert={!!invertedLogosByProject[project.id]}
                              className="h-4 w-4 shrink-0 rounded-sm object-contain"
                            />
                          ) : (
                            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                          )}
                          {project.isSelfRepo ? (
                            <SmpBrandText className="truncate text-xs" />
                          ) : (
                            <span className="truncate">
                              {project.name.replace(/\s*\(Self\)\s*$/i, "")}
                            </span>
                          )}
                        </button>
                      </div>

                      <div className="ml-1 flex shrink-0 items-center gap-1">
                        {isProjectActive && (
                          <>
                            <button
                              onClick={() => void openProjectExplorer(project.id)}
                              title="Open File Explorer for this project"
                              className="rounded p-0.5 text-slate-400 hover:text-cyan-300"
                            >
                              <FolderTree className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(scanningProjectIds[project.id])}
                              aria-busy={Boolean(scanningProjectIds[project.id])}
                              onClick={() => {
                                if (scanningProjectIds[project.id]) return;
                                setScanningProjectIds((prev) => ({
                                  ...prev,
                                  [project.id]: true,
                                }));
                                void scanActiveProjectHistory().finally(() => {
                                  setScanningProjectIds((prev) => ({
                                    ...prev,
                                    [project.id]: false,
                                  }));
                                });
                              }}
                              title={
                                scanningProjectIds[project.id]
                                  ? "Refreshing project history…"
                                  : "Rescan Claude, Antigravity & Codex history for this project"
                              }
                              className={
                                scanningProjectIds[project.id]
                                  ? "cursor-not-allowed rounded p-0.5 text-cyan-400 opacity-75"
                                  : "rounded p-0.5 text-slate-400 hover:text-cyan-300"
                              }
                            >
                              <RefreshCw
                                className={`h-3 w-3 ${
                                  scanningProjectIds[project.id] ? "animate-spin" : ""
                                }`}
                              />
                            </button>
                            <button
                              onClick={() => handleInstantNewFolder(project.id, null)}
                              title="New subfolder"
                              className="rounded p-0.5 text-slate-400 hover:text-white"
                            >
                              <FolderPlus className="h-3 w-3" />
                            </button>
                            <button
                              onClick={() => void handleNewSession(null)}
                              title="New AI chat"
                              className="rounded p-0.5 text-cyan-400 hover:bg-cyan-500/15"
                            >
                              <MessageSquarePlus className="h-3.5 w-3.5" />
                            </button>
                          </>
                        )}
                        {!isProjectActive && (
                          <button
                            type="button"
                            onClick={() => void handleNewSession(null, project.id)}
                            title={`New AI chat in ${project.isSelfRepo ? "Super Mega Pump" : project.name}`}
                            className="rounded p-0.5 text-slate-500 transition hover:bg-cyan-500/15 hover:text-cyan-400"
                          >
                            <MessageSquarePlus className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {isProjectExpanded(project.id) && (
                      <div className="ml-2.5 space-y-0.5 border-l pl-1.5">
                        {renderFolderTree(
                          project.id,
                          null,
                          projectFolders,
                          allProjectSessions,
                          effectiveLimit,
                        )}
                        {rootSessions.map((s) =>
                          renderSessionRow(s, rootSessions, { indent: true }),
                        )}
                        {renderFarRevealRow(rootSessions, allRootSessions, {
                          indent: true,
                        })}
                        {allRootSessions.length > effectiveLimit ? (
                          <button
                            type="button"
                            onClick={() =>
                              setProjectExtraLimits((prev) => ({
                                ...prev,
                                [project.id]: (prev[project.id] ?? 0) + 25,
                              }))
                            }
                            className="w-full py-1 text-center text-[10px] text-cyan-400 hover:underline"
                          >
                            Showing {rootSessions.length} of{" "}
                            {allRootSessions.length} · Show more
                          </button>
                        ) : extraLimit > 0 &&
                          allRootSessions.length > sidebarHistoryLimit ? (
                          <button
                            type="button"
                            onClick={() =>
                              setProjectExtraLimits((prev) => {
                                const next = { ...prev };
                                delete next[project.id];
                                return next;
                              })
                            }
                            className="w-full py-1 text-center text-[10px] text-slate-400 hover:text-cyan-400 hover:underline"
                          >
                            Show less
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                );
              };

              return (
                <>
                  {/* 1. Custom Project Sections (appear BEFORE default Projects section) */}
                  {projectGroups.map((group) => {
                    const groupItems = groupedProjects.byGroup.get(group.id) ?? [];
                    const isOver = dragOverSection === group.id;
                    return (
                      <div
                        key={group.id}
                        onDragOver={(e) => {
                          if (!dragProjectId) return;
                          e.preventDefault();
                          setDragOverSection(group.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverSection === group.id) {
                            setDragOverSection(null);
                          }
                        }}
                        onDrop={(e) => {
                          if (!dragProjectId) return;
                          e.preventDefault();
                          assignProjectToGroup(dragProjectId, group.id);
                          setDragProjectId(null);
                          setDragOverSection(null);
                        }}
                        className={`space-y-1 rounded-md p-1 transition ${
                          isOver ? "bg-cyan-500/15 ring-1 ring-cyan-400" : ""
                        }`}
                      >
                        <div className="group flex items-center justify-between px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          <button
                            type="button"
                            onClick={() => toggleProjectGroupCollapsed(group.id)}
                            className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-slate-200"
                          >
                            {group.collapsed ? (
                              <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                            ) : (
                              <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                            )}
                            <Layers className="h-3 w-3 shrink-0 text-violet-400" />
                            <span className="truncate">{group.name}</span>
                            <span className="text-slate-500">
                              ({groupItems.length})
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteProjectGroup(group.id)}
                            title="Delete section (moves projects back to Projects)"
                            className="rounded p-0.5 text-slate-500 opacity-0 transition hover:text-rose-400 group-hover:opacity-100"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>

                        {!group.collapsed && (
                          <div className="space-y-0.5">
                            {groupItems.length === 0 ? (
                              <div className="rounded border border-dashed border-slate-800 px-2 py-1.5 text-center text-[10px] text-slate-500">
                                Drag projects here
                              </div>
                            ) : (
                              groupItems.map(renderProjectCard)
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* 2. Default "Projects" Section (always shown AFTER all custom groups) */}
                  {projects.length > 0 && (
                    <div
                      onDragOver={(e) => {
                        if (!dragProjectId) return;
                        e.preventDefault();
                        setDragOverSection("__default__");
                      }}
                      onDragLeave={() => {
                        if (dragOverSection === "__default__") {
                          setDragOverSection(null);
                        }
                      }}
                      onDrop={(e) => {
                        if (!dragProjectId) return;
                        e.preventDefault();
                        assignProjectToGroup(dragProjectId, null);
                        setDragProjectId(null);
                        setDragOverSection(null);
                      }}
                      className={`space-y-1 rounded-md p-1 transition ${
                        dragOverSection === "__default__"
                          ? "bg-cyan-500/15 ring-1 ring-cyan-400"
                          : ""
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setDefaultSectionCollapsed((c) => !c)}
                        className="flex w-full items-center justify-between px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400 hover:text-slate-200"
                      >
                        <span className="flex items-center gap-1">
                          {defaultSectionCollapsed ? (
                            <ChevronRight className="h-3 w-3 text-slate-500" />
                          ) : (
                            <ChevronDown className="h-3 w-3 text-slate-500" />
                          )}
                          <span>Projects</span>
                        </span>
                        <span className="text-slate-500">
                          {groupedProjects.ungrouped.length}
                        </span>
                      </button>

                      {!defaultSectionCollapsed && (
                        <div className="space-y-0.5">
                          {groupedProjects.ungrouped.map(renderProjectCard)}
                        </div>
                      )}
                    </div>
                  )}
                </>
              );
            })()}
      </div>
    </aside>
  );
});
