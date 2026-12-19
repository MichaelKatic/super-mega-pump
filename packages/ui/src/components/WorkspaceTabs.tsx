import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  FilePenLine,
  FolderGit2,
  MessageSquare,
  MessageSquarePlus,
  Plus,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { usePumpStore, type WorkspaceTab } from "../store/usePumpStore.js";
import { FileTabView } from "./FileTabView.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { OriginIcon } from "./OriginIcon.js";
import { ProjectOverviewTabView } from "./ProjectOverviewTabView.js";
import { ScratchTabView } from "./ScratchTabView.js";
import { SessionCanvas } from "./SessionCanvas.js";

type TabLayoutMode = "stacked" | "scrolled";
type TabSizeMode = "small" | "big";

interface WorkspaceTabPrefs {
  layout: TabLayoutMode;
  size: TabSizeMode;
  activeProjectOnly: boolean;
}

const TAB_PREFS_KEY = "smp-workspace-tab-prefs-v1";

function loadTabPrefs(): WorkspaceTabPrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return { layout: "stacked", size: "small", activeProjectOnly: false };
    }
    const raw = window.localStorage.getItem(TAB_PREFS_KEY);
    if (!raw) {
      return { layout: "stacked", size: "small", activeProjectOnly: false };
    }
    const parsed = JSON.parse(raw) as Partial<WorkspaceTabPrefs>;
    return {
      layout: parsed.layout === "scrolled" ? "scrolled" : "stacked",
      size: parsed.size === "big" ? "big" : "small",
      activeProjectOnly: Boolean(parsed.activeProjectOnly),
    };
  } catch {
    return { layout: "stacked", size: "small", activeProjectOnly: false };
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

export const WorkspaceTabs: React.FC = memo(() => {
  const {
    openTabs,
    activeTabId,
    sessions,
    accounts,
    activeProjectId,
    activateTab,
    pinTab,
    closeTab,
    openScratchTab,
    createSession,
  } = usePumpStore(
    useShallow((s) => ({
      openTabs: s.openTabs,
      activeTabId: s.activeTabId,
      sessions: s.sessions,
      accounts: s.accounts,
      activeProjectId: s.activeProjectId,
      activateTab: s.activateTab,
      pinTab: s.pinTab,
      closeTab: s.closeTab,
      openScratchTab: s.openScratchTab,
      createSession: s.createSession,
    })),
  );

  const [prefs, setPrefs] = useState<WorkspaceTabPrefs>(() => loadTabPrefs());
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);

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
        const parsed = fromFile as Partial<WorkspaceTabPrefs>;
        setPrefs({
          layout: parsed.layout === "scrolled" ? "scrolled" : "stacked",
          size: parsed.size === "big" ? "big" : "small",
          activeProjectOnly: Boolean(parsed.activeProjectOnly),
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const updatePrefs = (patch: Partial<WorkspaceTabPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveTabPrefs(next);
      return next;
    });
  };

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

  const sessionsById = useMemo(
    () => new Map(sessions.map((s) => [s.id, s])),
    [sessions],
  );

  const visibleTabs = useMemo(() => {
    if (!prefs.activeProjectOnly || !activeProjectId) return openTabs;
    return openTabs.filter((tab) => {
      if (tab.kind === "chat") {
        const session = sessionsById.get(tab.sessionId);
        return (session?.projectId ?? tab.projectId) === activeProjectId;
      }
      if (tab.kind === "file") {
        return tab.projectId === activeProjectId;
      }
      if (tab.kind === "project") {
        return tab.projectId === activeProjectId;
      }
      return false;
    });
  }, [openTabs, prefs.activeProjectOnly, activeProjectId, sessionsById]);

  const activeTab: WorkspaceTab | null =
    openTabs.find((t) => t.id === activeTabId) ?? null;

  const handleNewChatTab = async () => {
    if (!activeProjectId) return;
    const defaultAcc =
      accounts.find((a) => a.provider === "claude" && a.isDefault)?.id ?? null;
    await createSession("claude", defaultAcc, null);
  };

  const handleTabsWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (prefs.layout !== "scrolled") return;
    const el = tabsScrollRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
    }
  };

  const isBig = prefs.size === "big";
  const isStacked = prefs.layout === "stacked";

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {/* Always-visible IDE Tab Bar */}
      <div className="flex shrink-0 items-stretch border-b border-slate-800/90 bg-[#0b0f17]">
        {/* Tab Configuration Menu (left of tabs) */}
        <div
          ref={menuRef}
          className="relative flex shrink-0 items-start border-r border-slate-800/80 px-1.5 pt-1.5"
        >
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            title="Tab bar settings"
            aria-expanded={menuOpen}
            className={`relative inline-flex h-6 w-6 items-center justify-center rounded transition ${
              menuOpen
                ? "bg-slate-800 text-cyan-300"
                : "text-slate-400 hover:bg-slate-800/80 hover:text-white"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {prefs.activeProjectOnly && (
              <span
                title="Filtering to active project tabs"
                className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-cyan-400"
              />
            )}
          </button>

          {menuOpen && (
            <div className="absolute left-1.5 top-full z-50 mt-1 w-60 rounded-lg border border-slate-700/90 bg-[#0d1117] p-3 text-xs text-slate-200 shadow-2xl">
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

        {/* Open Tabs Container (Stacked multi-row OR Scrolled with scrollbar) */}
        <div
          ref={tabsScrollRef}
          onWheel={handleTabsWheel}
          className={`flex min-w-0 flex-1 items-end gap-1 px-1.5 pt-1 ${
            isStacked
              ? "flex-wrap content-start gap-y-1"
              : "smp-tabs-scroll flex-nowrap overflow-x-auto"
          }`}
        >
          {visibleTabs.map((tab) => {
            const isActive = tab.id === activeTabId;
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
                    : `${tab.title} (Text tab)`;

            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                title={titleTooltip}
                onClick={() => void activateTab(tab.id)}
                onDoubleClick={() => pinTab(tab.id)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    closeTab(tab.id);
                  }
                }}
                className={`group relative flex shrink-0 cursor-pointer select-none items-center gap-1.5 overflow-hidden rounded-t-[8px] border border-b-0 transition ${
                  isBig
                    ? "h-[36px] max-w-[250px] px-3 text-xs"
                    : "h-[28px] max-w-[180px] px-2 text-[11px]"
                } ${
                  isActive
                    ? "border-slate-700/80 bg-[#090b10] text-slate-100"
                    : "border-slate-800/70 bg-[#0d121b] text-slate-400 hover:bg-[#111827] hover:text-slate-200"
                }`}
              >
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
                    />
                  ) : (
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  )
                ) : tab.kind === "file" ? (
                  <FileTypeIcon filename={tab.name} />
                ) : tab.kind === "project" ? (
                  <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                ) : (
                  <FilePenLine className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                )}

                {/* Running indicator for active AI chats */}
                {tab.kind === "chat" && session?.status === "running" && (
                  <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400" />
                )}

                {/* Label (italic when temporary/preview tab, normal when pinned) */}
                <span
                  className={`truncate ${isBig ? "text-xs" : "text-[11px]"} ${
                    tab.pinned ? "font-medium" : "italic opacity-90"
                  }`}
                >
                  {label}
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
          })}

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
            {activeProjectId && (
              <button
                type="button"
                onClick={() => void handleNewChatTab()}
                title="New AI chat tab"
                className="inline-flex h-6 items-center gap-1 rounded px-1.5 text-[11px] text-slate-400 transition hover:bg-slate-800/80 hover:text-cyan-300"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Active Tab Content */}
      {activeTab?.kind === "file" ? (
        <FileTabView
          projectId={activeTab.projectId}
          relativePath={activeTab.relativePath}
        />
      ) : activeTab?.kind === "project" ? (
        <ProjectOverviewTabView projectId={activeTab.projectId} />
      ) : activeTab?.kind === "scratch" ? (
        <ScratchTabView tabId={activeTab.id} title={activeTab.title} />
      ) : (
        <SessionCanvas />
      )}
    </div>
  );
});
