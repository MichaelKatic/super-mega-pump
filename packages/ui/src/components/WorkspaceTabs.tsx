import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  FilePenLine,
  FolderGit2,
  Globe,
  MessageSquare,
  MessageSquarePlus,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { CHATS_PROJECT_ID } from "@pump/shared";
import { ResizeHandle } from "../layout/ResizeHandle.js";
import { usePumpStore, type WorkspaceTab } from "../store/usePumpStore.js";
import { TabStripScroller } from "./TabStripScroller.js";
import { FileTabView } from "./FileTabView.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { NewChatProjectPicker } from "./NewChatProjectPicker.js";
import { OriginIcon } from "./OriginIcon.js";
import { ProjectLogoImage } from "./ProjectLogoImage.js";
import { SmpBrandText } from "./SettingsModal.js";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";
import { ProjectOverviewTabView } from "./ProjectOverviewTabView.js";
import { ScratchTabView } from "./ScratchTabView.js";
import { SessionCanvas } from "./SessionCanvas.js";
import { WebTabView } from "./WebTabView.js";

type TabLayoutMode = "stacked" | "scrolled";
type TabSizeMode = "small" | "big";
type SplitEdge = "left" | "right" | "top" | "bottom";

const TAB_DRAG_MIME = "application/x-smp-tab";
const SESSION_DRAG_MIME = "application/x-smp-session";

interface WorkspaceTabPrefs {
  layout: TabLayoutMode;
  size: TabSizeMode;
  activeProjectOnly: boolean;
  /** When true, every tab has the same fixed width (see `tabWidth`). */
  lockTabWidth: boolean;
  tabWidth: TabWidthMode;
}

type TabWidthMode = "small" | "medium" | "big";

const TAB_WIDTH_PX: Record<TabWidthMode, number> = {
  small: 120,
  medium: 170,
  big: 230,
};

const DEFAULT_TAB_PREFS: WorkspaceTabPrefs = {
  layout: "stacked",
  size: "small",
  activeProjectOnly: false,
  lockTabWidth: false,
  tabWidth: "medium",
};

function normalizeTabPrefs(parsed: Partial<WorkspaceTabPrefs>): WorkspaceTabPrefs {
  return {
    layout: parsed.layout === "scrolled" ? "scrolled" : "stacked",
    size: parsed.size === "big" ? "big" : "small",
    activeProjectOnly: Boolean(parsed.activeProjectOnly),
    lockTabWidth: Boolean(parsed.lockTabWidth),
    tabWidth:
      parsed.tabWidth === "small" || parsed.tabWidth === "big"
        ? parsed.tabWidth
        : "medium",
  };
}

const TAB_PREFS_KEY = "smp-workspace-tab-prefs-v1";

function loadTabPrefs(): WorkspaceTabPrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return DEFAULT_TAB_PREFS;
    }
    const raw = window.localStorage.getItem(TAB_PREFS_KEY);
    if (!raw) return DEFAULT_TAB_PREFS;
    return normalizeTabPrefs(JSON.parse(raw) as Partial<WorkspaceTabPrefs>);
  } catch {
    return DEFAULT_TAB_PREFS;
  }
}

function saveTabPrefs(prefs: WorkspaceTabPrefs): void {
  try {
    if (typeof window === "undefined") return;
    const bridge = (
      window as unknown as {
        pumpDesktop?: {
          writeUiPref?: (key: string, value: unknown) => Promise<unknown> | void;
        };
      }
    ).pumpDesktop;
    void Promise.resolve(bridge?.writeUiPref?.(TAB_PREFS_KEY, prefs)).catch(
      () => {},
    );
    window.localStorage?.setItem(TAB_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

function renderTabBody(tab: WorkspaceTab | null): React.ReactNode {
  if (!tab) return <SessionCanvas />;
  switch (tab.kind) {
    case "file":
      return (
        <FileTabView
          projectId={tab.projectId}
          relativePath={tab.relativePath}
        />
      );
    case "project":
      return <ProjectOverviewTabView projectId={tab.projectId} />;
    case "scratch":
      return <ScratchTabView tabId={tab.id} title={tab.title} />;
    case "web":
      return <WebTabView tabId={tab.id} url={tab.url} />;
    case "chat":
    default:
      return <SessionCanvas />;
  }
}

export const WorkspaceTabs: React.FC = memo(() => {
  const unreadSessionIds = useSidebarPrefsStore((s) => s.unreadSessionIds);
  const { showProjectLogos, monochromeLogos, invertedLogosByProject, logosByProject } =
    useWorkspaceSettingsStore(
      useShallow((s) => ({
        showProjectLogos: s.showProjectLogos,
        monochromeLogos: s.monochromeLogos,
        invertedLogosByProject: s.invertedLogosByProject,
        logosByProject: s.logosByProject,
      })),
    );
  const projects = usePumpStore((s) => s.projects);
  const {
    openTabs,
    activeTabId,
    splitPane,
    sessions,
    accounts,
    activeProjectId,
    activateTab,
    activateSplitTab,
    pinTab,
    closeTab,
    openScratchTab,
    createSession,
    reorderTabs,
    splitTabToEdge,
    moveTabToPane,
    setSplitRatio,
    closeSplitPane,
    selectSession,
    externalDragSessionId,
  } = usePumpStore(
    useShallow((s) => ({
      openTabs: s.openTabs,
      activeTabId: s.activeTabId,
      splitPane: s.splitPane,
      sessions: s.sessions,
      accounts: s.accounts,
      activeProjectId: s.activeProjectId,
      activateTab: s.activateTab,
      activateSplitTab: s.activateSplitTab,
      pinTab: s.pinTab,
      closeTab: s.closeTab,
      openScratchTab: s.openScratchTab,
      createSession: s.createSession,
      reorderTabs: s.reorderTabs,
      splitTabToEdge: s.splitTabToEdge,
      selectSession: s.selectSession,
      externalDragSessionId: s.externalDragSessionId,
      moveTabToPane: s.moveTabToPane,
      setSplitRatio: s.setSplitRatio,
      closeSplitPane: s.closeSplitPane,
    })),
  );

  const [prefs, setPrefs] = useState<WorkspaceTabPrefs>(() => loadTabPrefs());
  const [menuOpen, setMenuOpen] = useState(false);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [tabDropTarget, setTabDropTarget] = useState<{
    tabId: string;
    position: "before" | "after";
  } | null>(null);
  const [splitEdgeHover, setSplitEdgeHover] = useState<SplitEdge | null>(null);
  const [tabMenu, setTabMenu] = useState<{
    x: number;
    y: number;
    tabId: string;
    pane: "primary" | "split";
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const dragRatioStartRef = useRef<number>(0.5);

  useEffect(() => {
    const bridge = (
      window as unknown as {
        pumpDesktop?: { readUiPref?: (key: string) => Promise<unknown> };
      }
    ).pumpDesktop;
    if (!bridge?.readUiPref) return;
    let cancelled = false;
    void bridge
      .readUiPref(TAB_PREFS_KEY)
      .then((fromFile) => {
        if (cancelled || !fromFile || typeof fromFile !== "object") return;
        setPrefs(normalizeTabPrefs(fromFile as Partial<WorkspaceTabPrefs>));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [tabMenu]);

  const updatePrefs = (patch: Partial<WorkspaceTabPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveTabPrefs(next);
      return next;
    });
  };

  const sessionsById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions],
  );

  const splitTabIdSet = useMemo(
    () => new Set(splitPane?.tabIds ?? []),
    [splitPane],
  );

  const filterByProject = useCallback(
    (tabs: WorkspaceTab[]) => {
      if (!prefs.activeProjectOnly || !activeProjectId) return tabs;
      return tabs.filter((tab) => {
        if (tab.kind === "chat") {
          const sess = sessionsById.get(tab.sessionId);
          return (sess?.projectId ?? tab.projectId) === activeProjectId;
        }
        if (tab.kind === "file" || tab.kind === "project") {
          return tab.projectId === activeProjectId;
        }
        return true;
      });
    },
    [prefs.activeProjectOnly, activeProjectId, sessionsById],
  );

  const primaryTabs = useMemo(
    () => filterByProject(openTabs.filter((t) => !splitTabIdSet.has(t.id))),
    [openTabs, splitTabIdSet, filterByProject],
  );

  const splitTabs = useMemo(() => {
    if (!splitPane) return [];
    const byId = new Map(openTabs.map((t) => [t.id, t]));
    const ordered = splitPane.tabIds
      .map((id) => byId.get(id))
      .filter((t): t is WorkspaceTab => Boolean(t));
    return filterByProject(ordered);
  }, [openTabs, splitPane, filterByProject]);

  const activePrimaryTab: WorkspaceTab | null = useMemo(() => {
    if (activeTabId) {
      const found = primaryTabs.find((t) => t.id === activeTabId);
      if (found) return found;
    }
    return primaryTabs[0] ?? null;
  }, [primaryTabs, activeTabId]);

  const activeSplitTabObj: WorkspaceTab | null = useMemo(() => {
    if (!splitPane) return null;
    if (splitPane.activeTabId) {
      const found = splitTabs.find((t) => t.id === splitPane.activeTabId);
      if (found) return found;
    }
    return splitTabs[0] ?? null;
  }, [splitPane, splitTabs]);

  const pickerProjects = useMemo(
    () => projects.filter((p) => p.id !== CHATS_PROJECT_ID),
    [projects],
  );

  const handlePickNewChatProject = async (projectId: string) => {
    const defaultClaude =
      accounts.find((a) => a.provider === "claude" && a.isDefault)?.id ?? null;
    const projectChanged = projectId !== activeProjectId;
    await createSession("claude", defaultClaude, null, projectId);
    if (projectChanged && projectId !== CHATS_PROJECT_ID) {
      const s = usePumpStore.getState();
      void s.refreshChanges();
      void s.refreshRunnersAndProcesses();
      void s.refreshProjectNotes(false);
    }
  };

  const handleTabsWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (prefs.layout !== "scrolled") return;
    const el = tabsScrollRef.current;
    if (!el) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  };

  // A chat dragged from the sidebar behaves like dragging its (possibly not yet open) tab.
  const sidebarDragTabId = externalDragSessionId
    ? `chat:${externalDragSessionId}`
    : null;
  const effectiveDragTabId = draggingTabId ?? sidebarDragTabId;

  const readDraggedTabId = (e: React.DragEvent): string | null => {
    return e.dataTransfer.getData(TAB_DRAG_MIME) || effectiveDragTabId;
  };

  /**
   * Like readDraggedTabId, but for drops: if the payload is a sidebar chat, open
   * (pin) its tab first so the move/reorder/split actions can find it.
   */
  const takeDroppedTabId = (e: React.DragEvent): string | null => {
    const sid = e.dataTransfer.getData(SESSION_DRAG_MIME) || externalDragSessionId;
    if (externalDragSessionId) {
      usePumpStore.getState().setExternalDragSessionId(null);
    }
    if (sid && !e.dataTransfer.getData(TAB_DRAG_MIME)) {
      void selectSession(sid, { pin: true });
      return `chat:${sid}`;
    }
    return readDraggedTabId(e);
  };

  const isBig = prefs.size === "big";
  const isStacked = prefs.layout === "stacked";

  const renderTabPill = (
    tab: WorkspaceTab,
    isActive: boolean,
    pane: "primary" | "split",
  ) => {
    const session =
      tab.kind === "chat" ? sessionsById.get(tab.sessionId) ?? null : null;
    const label =
      tab.kind === "chat"
        ? (session?.title ?? "Chat")
        : tab.kind === "file"
          ? tab.name
          : tab.kind === "project"
            ? `${tab.name} Overview`
            : tab.title;
    const titleTooltip =
      tab.kind === "chat"
        ? `${label}${tab.pinned ? "" : " (Preview — double-click or send a message to pin)"}`
        : tab.kind === "file"
          ? `${tab.relativePath}${tab.pinned ? "" : " (Preview — double-click or edit to pin)"}`
          : tab.kind === "project"
            ? `Project overview: ${tab.name}`
            : tab.kind === "web"
              ? tab.url
              : `${tab.title} (Text tab)`;

    const dropPos =
      tabDropTarget?.tabId === tab.id ? tabDropTarget.position : null;

    return (
      <div
        key={tab.id}
        role="tab"
        aria-selected={isActive}
        title={titleTooltip}
        draggable
        onDragStart={(e) => {
          setDraggingTabId(tab.id);
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData(TAB_DRAG_MIME, tab.id);
        }}
        onDragEnd={() => {
          setDraggingTabId(null);
          setTabDropTarget(null);
          setSplitEdgeHover(null);
        }}
        onDragOver={(e) => {
          const dragged = readDraggedTabId(e);
          if (!dragged || dragged === tab.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const pos = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
          setTabDropTarget((prev) =>
            prev?.tabId === tab.id && prev.position === pos
              ? prev
              : { tabId: tab.id, position: pos },
          );
        }}
        onDragLeave={() => {
          setTabDropTarget((prev) => (prev?.tabId === tab.id ? null : prev));
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          const dragged = takeDroppedTabId(e);
          const pos = tabDropTarget?.position ?? "before";
          setDraggingTabId(null);
          setTabDropTarget(null);
          setSplitEdgeHover(null);
          if (dragged && dragged !== tab.id) {
            reorderTabs(dragged, tab.id, pos);
          }
        }}
        onClick={() => {
          if (pane === "split") {
            activateSplitTab(tab.id);
          } else {
            void activateTab(tab.id);
          }
        }}
        onDoubleClick={() => pinTab(tab.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setTabMenu({
            x: e.clientX,
            y: e.clientY,
            tabId: tab.id,
            pane,
          });
        }}
        onMouseDown={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            closeTab(tab.id);
          }
        }}
        data-tab-pill=""
        style={
          prefs.lockTabWidth
            ? {
                width: TAB_WIDTH_PX[prefs.tabWidth],
                minWidth: TAB_WIDTH_PX[prefs.tabWidth],
                maxWidth: TAB_WIDTH_PX[prefs.tabWidth],
              }
            : undefined
        }
        className={`group relative flex shrink-0 cursor-pointer select-none items-center gap-1.5 overflow-hidden rounded-t-[8px] border border-b-0 transition ${
          isBig
            ? "h-[36px] max-w-[250px] px-3 text-xs"
            : "h-[28px] max-w-[180px] px-2 text-[11px]"
        } ${
          isActive
            ? "border-slate-700/80 bg-[#090b10] text-slate-100"
            : "border-slate-800/70 bg-[#0d121b] text-slate-400 hover:bg-[#111827] hover:text-slate-200"
        } ${draggingTabId === tab.id ? "opacity-50" : ""}`}
      >
        {/* Drag-and-drop reorder insertion marker */}
        {dropPos === "before" && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-0 z-20 w-[2.5px] bg-cyan-400"
          />
        )}
        {dropPos === "after" && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 z-20 w-[2.5px] bg-cyan-400"
          />
        )}

        {/* Active top gradient highlight clipped smoothly to the curved top corners */}
        {isActive && (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-[2.5px] bg-gradient-to-r from-cyan-400 via-violet-500 to-rose-400"
          />
        )}

        {/* Kind icon */}
        {tab.kind === "chat" ? (
          session ? (
            <OriginIcon
              origin={session.originTool}
              working={session.status === "running"}
              unread={!isActive && Boolean(unreadSessionIds[session.id])}
              starred={session.starred}
            />
          ) : (
            <MessageSquare className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          )
        ) : tab.kind === "file" ? (
          <FileTypeIcon filename={tab.name} />
        ) : tab.kind === "project" ? (
          showProjectLogos && logosByProject[tab.projectId]?.selectedLogoDataUrl ? (
            <ProjectLogoImage
              src={logosByProject[tab.projectId]!.selectedLogoDataUrl!}
              mono={monochromeLogos}
              invert={!!invertedLogosByProject[tab.projectId]}
              className="h-4 w-4 shrink-0 rounded-sm object-contain"
            />
          ) : (
            <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          )
        ) : tab.kind === "web" ? (
          <Globe className="h-3.5 w-3.5 shrink-0 text-sky-400" />
        ) : (
          <FilePenLine className="h-3.5 w-3.5 shrink-0 text-amber-300" />
        )}

        {/* Label */}
        <span
          className={`truncate ${isBig ? "text-xs" : "text-[11px]"} ${
            tab.pinned ? "font-medium" : "italic opacity-90"
          }`}
        >
          {tab.kind === "project" &&
          projects.find((p) => p.id === tab.projectId)?.isSelfRepo ? (
            <>
              <SmpBrandText />
              {" Overview"}
            </>
          ) : tab.kind === "project" ? (
            `${tab.name.replace(/\s*\(Self\)\s*$/i, "")} Overview`
          ) : (
            label
          )}
        </span>

        {/* Unsaved file indicator */}
        {tab.kind === "file" && tab.dirty && (
          <span
            title="Unsaved changes"
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400"
          />
        )}

        {/* Close button */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            closeTab(tab.id);
          }}
          title="Close tab"
          className={`ml-0.5 rounded p-0.5 transition ${
            isActive
              ? "text-slate-400 hover:bg-slate-800 hover:text-white"
              : "text-slate-500 opacity-0 hover:bg-slate-800 hover:text-white group-hover:opacity-100"
          }`}
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    );
  };

  const renderTabContextMenu = () => {
    if (!tabMenu) return null;
    const paneTabs = tabMenu.pane === "split" ? splitTabs : primaryTabs;
    const idx = paneTabs.findIndex((t) => t.id === tabMenu.tabId);
    if (idx < 0) return null;
    const closeMany = (tabs: WorkspaceTab[]) => {
      for (const t of tabs) closeTab(t.id);
    };
    // Idle chat tabs: chats that aren't working or waiting on the user. Busy chats
    // and non-chat tabs (files, projects, web) stay open.
    const idleChatTabs = paneTabs.filter((t) => {
      if (t.kind !== "chat") return false;
      const sess = sessionsById.get(t.sessionId);
      if (!sess) return false;
      return (
        sess.status !== "running" &&
        sess.status !== "waiting_input" &&
        sess.status !== "paused_for_update"
      );
    });
    const items: Array<{ label: string; disabled?: boolean; run: () => void }> = [
      { label: "Close", run: () => closeTab(tabMenu.tabId) },
      {
        label: "Close others",
        disabled: paneTabs.length < 2,
        run: () => closeMany(paneTabs.filter((t) => t.id !== tabMenu.tabId)),
      },
      { label: "Close all", run: () => closeMany(paneTabs) },
      {
        label: "Close idle chats",
        disabled: idleChatTabs.length === 0,
        run: () => closeMany(idleChatTabs),
      },
      ...(isStacked
        ? []
        : [
            {
              label: "Close all to left",
              disabled: idx === 0,
              run: () => closeMany(paneTabs.slice(0, idx)),
            },
            {
              label: "Close all to right",
              disabled: idx === paneTabs.length - 1,
              run: () => closeMany(paneTabs.slice(idx + 1)),
            },
          ]),
    ];
    const left = Math.min(tabMenu.x, window.innerWidth - 180);
    const top = Math.min(tabMenu.y, window.innerHeight - (items.length * 28 + 16));
    return (
      <div
        style={{ left, top }}
        onMouseDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
        className="fixed z-[80] w-44 rounded-lg border border-slate-700/90 bg-[#0d1117] p-1 text-xs shadow-2xl"
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            disabled={item.disabled}
            onClick={() => {
              setTabMenu(null);
              item.run();
            }}
            className="block w-full rounded px-2.5 py-1.5 text-left text-slate-200 transition hover:bg-slate-800 disabled:cursor-default disabled:text-slate-600 disabled:hover:bg-transparent"
          >
            {item.label}
          </button>
        ))}
      </div>
    );
  };

  const renderPrimaryPane = () => (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Primary IDE Tab Strip */}
      <div
        onDragOver={(e) => {
          if (
            sidebarDragTabId ||
            (draggingTabId && splitPane?.tabIds.includes(draggingTabId))
          ) {
            e.preventDefault();
          }
        }}
        onDrop={(e) => {
          const fromSidebar = Boolean(sidebarDragTabId);
          const dragged = takeDroppedTabId(e);
          if (
            dragged &&
            (fromSidebar || splitPane?.tabIds.includes(dragged))
          ) {
            e.preventDefault();
            if (splitPane?.tabIds.includes(dragged)) {
              moveTabToPane(dragged, "primary");
            }
            setDraggingTabId(null);
            setTabDropTarget(null);
          }
        }}
        className="flex shrink-0 items-stretch border-b border-slate-800/90 bg-[#0b0f17]"
      >
        {/* Tab Bar Settings Menu (left of tabs) */}
        <div
          ref={menuRef}
          className="relative flex shrink-0 items-center border-r border-slate-800/80 px-1.5"
        >
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            title="Tab bar settings"
            className={`rounded p-1 transition ${
              menuOpen
                ? "bg-cyan-500/20 text-cyan-300"
                : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>

          {menuOpen && (
            <div className="absolute left-1 top-full z-50 mt-1.5 w-60 rounded-lg border border-slate-700/90 bg-[#0d1117] p-3 text-xs shadow-2xl">
              <div className="mb-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Tab Settings
              </div>

              {/* Layout: Stacked vs Scrolled */}
              <div className="mb-3 space-y-1.5">
                <div className="text-[11px] font-medium text-slate-300">
                  Tab Layout
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#090b10] p-0.5">
                  <button
                    type="button"
                    onClick={() => updatePrefs({ layout: "stacked" })}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                      isStacked
                        ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Stacked
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ layout: "scrolled" })}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                      !isStacked
                        ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Scrolled
                  </button>
                </div>
              </div>

              {/* Tab Size: Small vs Big */}
              <div className="mb-3 space-y-1.5">
                <div className="text-[11px] font-medium text-slate-300">
                  Tab Size
                </div>
                <div className="grid grid-cols-2 gap-1 rounded-md border border-slate-800 bg-[#090b10] p-0.5">
                  <button
                    type="button"
                    onClick={() => updatePrefs({ size: "small" })}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                      !isBig
                        ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Small
                  </button>
                  <button
                    type="button"
                    onClick={() => updatePrefs({ size: "big" })}
                    className={`rounded px-2 py-1 text-[11px] font-medium transition ${
                      isBig
                        ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    Big
                  </button>
                </div>
              </div>

              {/* Lock tab widths */}
              <label className="mb-3 flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-800/80 bg-[#090b10]/70 px-2.5 py-2 hover:border-slate-700">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-slate-200">
                    Lock tab sizing
                  </div>
                  <div className="text-[10px] leading-tight text-slate-500">
                    Make every tab the same width
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.lockTabWidth}
                  onClick={() => updatePrefs({ lockTabWidth: !prefs.lockTabWidth })}
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
                    prefs.lockTabWidth ? "bg-cyan-500" : "bg-slate-700"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 transform rounded-full bg-white transition ${
                      prefs.lockTabWidth ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </label>

              {prefs.lockTabWidth && (
                <div className="mb-3 space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-300">
                    Tab Width
                  </div>
                  <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-800 bg-[#090b10] p-0.5">
                    {(["small", "medium", "big"] as const).map((w) => (
                      <button
                        key={w}
                        type="button"
                        onClick={() => updatePrefs({ tabWidth: w })}
                        className={`rounded px-2 py-1 text-[11px] font-medium capitalize transition ${
                          prefs.tabWidth === w
                            ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {w}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Active Project Only toggle */}
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-slate-800/80 bg-[#090b10]/70 px-2.5 py-2 hover:border-slate-700">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-slate-200">
                    Active project only
                  </div>
                  <div className="text-[10px] leading-tight text-slate-500">
                    Show only open chats & files for the selected project
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={prefs.activeProjectOnly}
                  onClick={() =>
                    updatePrefs({ activeProjectOnly: !prefs.activeProjectOnly })
                  }
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition ${
                    prefs.activeProjectOnly ? "bg-cyan-500" : "bg-slate-700"
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 transform rounded-full bg-white transition ${
                      prefs.activeProjectOnly ? "translate-x-3.5" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </label>
            </div>
          )}
        </div>

        {/* Open Tabs Container */}
        <TabStripScroller
          innerRef={tabsScrollRef}
          onWheel={handleTabsWheel}
          className={`flex items-end gap-1 px-1.5 pt-1 ${
            isStacked
              ? "flex-wrap content-start gap-y-1"
              : "smp-tabs-scroll flex-nowrap overflow-x-auto"
          }`}
        >
          {primaryTabs.map((tab) =>
            renderTabPill(tab, tab.id === activePrimaryTab?.id, "primary"),
          )}

          {/* New Text Tab (+) and New Chat Tab buttons */}
          <div className="flex shrink-0 items-center gap-0.5 pb-1 pl-0.5">
            <button
              type="button"
              onClick={openScratchTab}
              title="New text editor tab"
              className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-slate-400 transition hover:bg-slate-800/80 hover:text-white"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <NewChatProjectPicker
              projects={pickerProjects}
              sessions={sessions}
              onPick={(projectId) => void handlePickNewChatProject(projectId)}
              renderTrigger={(p) => (
                <button
                  ref={p.ref}
                  type="button"
                  onClick={p.onClick}
                  title="New AI chat tab: pick a project"
                  className={`inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] transition hover:bg-slate-800/80 hover:text-cyan-300 ${
                    p.open ? "bg-slate-800/80 text-cyan-300" : "text-slate-400"
                  }`}
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                </button>
              )}
            />
          </div>
        </TabStripScroller>
      </div>

      {/* Primary Pane Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {renderTabBody(activePrimaryTab)}
      </div>
    </div>
  );

  const renderSplitPane = () => {
    if (!splitPane) return null;
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div
          onDragOver={(e) => {
            if (
              effectiveDragTabId &&
              !splitPane.tabIds.includes(effectiveDragTabId)
            ) {
              e.preventDefault();
            }
          }}
          onDrop={(e) => {
            const dragged = takeDroppedTabId(e);
            if (dragged && !splitPane.tabIds.includes(dragged)) {
              e.preventDefault();
              moveTabToPane(dragged, "split");
              setDraggingTabId(null);
              setTabDropTarget(null);
            }
          }}
          className="flex shrink-0 items-end justify-between gap-1 border-b border-slate-800/90 bg-[#0b0f17] px-1.5 pt-1"
        >
          <TabStripScroller
            className={`flex items-end gap-1 ${
              isStacked
                ? "flex-wrap content-start gap-y-1"
                : "smp-tabs-scroll flex-nowrap overflow-x-auto"
            }`}
          >
            {splitTabs.map((tab) =>
              renderTabPill(tab, tab.id === activeSplitTabObj?.id, "split"),
            )}
          </TabStripScroller>
          <button
            type="button"
            onClick={closeSplitPane}
            title="Merge split pane back into main tabs"
            className="mb-1 shrink-0 rounded px-1.5 py-0.5 text-[10px] text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            Unsplit
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {renderTabBody(activeSplitTabObj)}
        </div>
      </div>
    );
  };

  const canSplit = Boolean(
    effectiveDragTabId &&
      (draggingTabId
        ? openTabs.length > 1
        : openTabs.some((t) => t.id !== effectiveDragTabId)),
  );

  return (
    <div
      ref={splitContainerRef}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#090b10]"
    >
      {splitPane ? (
        <div
          className={`flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            splitPane.direction === "horizontal" ? "flex-row" : "flex-col"
          }`}
        >
          <div
            style={{
              flexBasis: `${Math.round(splitPane.ratio * 100)}%`,
            }}
            className="flex min-h-0 min-w-0 shrink-0 grow-0 overflow-hidden"
          >
            {splitPane.placement === "first"
              ? renderSplitPane()
              : renderPrimaryPane()}
          </div>
          <ResizeHandle
            orientation={
              splitPane.direction === "horizontal" ? "vertical" : "horizontal"
            }
            onResizeStart={() => {
              dragRatioStartRef.current = splitPane.ratio;
            }}
            onDragDelta={(delta) => {
              const container = splitContainerRef.current;
              if (!container) return;
              const total =
                splitPane.direction === "horizontal"
                  ? container.clientWidth
                  : container.clientHeight;
              if (total <= 0) return;
              setSplitRatio(dragRatioStartRef.current + delta / total);
            }}
          />
          <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
            {splitPane.placement === "first"
              ? renderPrimaryPane()
              : renderSplitPane()}
          </div>
        </div>
      ) : (
        renderPrimaryPane()
      )}

      {renderTabContextMenu()}

      {/* Drag-a-tab-to-edge split drop zones */}
      {canSplit && (
        <>
          {(["left", "right", "top", "bottom"] as SplitEdge[]).map((edge) => {
            const posClass =
              edge === "left"
                ? "inset-y-10 left-1 w-20 rounded-r-lg"
                : edge === "right"
                  ? "inset-y-10 right-1 w-20 rounded-l-lg"
                  : edge === "top"
                    ? "inset-x-24 top-10 h-14 rounded-b-lg"
                    : "inset-x-24 bottom-1 h-14 rounded-t-lg";
            const label =
              edge === "left"
                ? "Split Left"
                : edge === "right"
                  ? "Split Right"
                  : edge === "top"
                    ? "Split Top"
                    : "Split Bottom";
            const active = splitEdgeHover === edge;
            return (
              <div
                key={edge}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  if (splitEdgeHover !== edge) setSplitEdgeHover(edge);
                }}
                onDragLeave={() => {
                  if (splitEdgeHover === edge) setSplitEdgeHover(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const dragged = takeDroppedTabId(e);
                  setDraggingTabId(null);
                  setTabDropTarget(null);
                  setSplitEdgeHover(null);
                  if (dragged) {
                    splitTabToEdge(dragged, edge);
                  }
                }}
                className={`absolute z-40 flex items-center justify-center border-2 border-dashed text-center text-[10px] font-semibold uppercase tracking-wide text-cyan-200 transition-all ${posClass} ${
                  active
                    ? "border-cyan-400 bg-cyan-500/25 shadow-lg"
                    : "border-cyan-500/40 bg-cyan-500/5"
                }`}
              >
                {label}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
});
