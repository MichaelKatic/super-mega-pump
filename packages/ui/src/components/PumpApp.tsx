import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { AlertTriangle, X } from "lucide-react";
import type { PumpTransport } from "@pump/shared";
import { ResizeHandle } from "../layout/ResizeHandle.js";
import type { ToolWindowId } from "../layout/toolRegistry.js";
import { ToolWindowDock } from "../layout/ToolWindowDock.js";
import {
  readDraggedToolId,
  ToolWindowStripe,
} from "../layout/ToolWindowStripe.js";
import { useDockLayoutStore } from "../layout/useDockLayoutStore.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { AiNotesPanel } from "./AiNotesPanel.js";
import { ExplorerPanel } from "./ExplorerPanel.js";
import { PausedBanner } from "./PausedBanner.js";
import { ReviewPanel } from "./ReviewPanel.js";
import { Sidebar } from "./Sidebar.js";
import { StartupIntro } from "./StartupIntro.js";
import { TopToolbar } from "./TopToolbar.js";
import { WorkspaceTabs } from "./WorkspaceTabs.js";

const AccountsModal = lazy(() =>
  import("./AccountsModal.js").then((m) => ({ default: m.AccountsModal })),
);
const ToolsModal = lazy(() =>
  import("./ToolsModal.js").then((m) => ({ default: m.ToolsModal })),
);
const ModelRoutingModal = lazy(() =>
  import("./ModelRoutingModal.js").then((m) => ({
    default: m.ModelRoutingModal,
  })),
);
const SelfEditModal = lazy(() =>
  import("./SelfEditModal.js").then((m) => ({ default: m.SelfEditModal })),
);
const ProcessesDrawer = lazy(() =>
  import("./ProcessesDrawer.js").then((m) => ({ default: m.ProcessesDrawer })),
);
const TerminalDrawer = lazy(() =>
  import("./TerminalDrawer.js").then((m) => ({ default: m.TerminalDrawer })),
);

export const PumpApp: React.FC<{ transport: PumpTransport }> = ({
  transport,
}) => {
  const {
    initTransport,
    lastError,
    clearError,
    accountsModalOpen,
    toolsModalOpen,
    modelsModalOpen,
    selfEditModalOpen,
    processes,
    projectAiNotes,
  } = usePumpStore(
    useShallow((s) => ({
      initTransport: s.initTransport,
      lastError: s.lastError,
      clearError: s.clearError,
      accountsModalOpen: s.accountsModalOpen,
      toolsModalOpen: s.toolsModalOpen,
      modelsModalOpen: s.modelsModalOpen,
      selfEditModalOpen: s.selfEditModalOpen,
      processes: s.processes,
      projectAiNotes: s.projectAiNotes,
    })),
  );

  const {
    sizes,
    rightGroups,
    bottomGroups,
    bottomFullWidth,
    draggingToolId,
    setDraggingToolId,
    moveToolToDock,
    setSidebarWidth,
    setRightDockWidth,
    setBottomDockHeight,
  } = useDockLayoutStore(
    useShallow((s) => ({
      sizes: s.sizes,
      rightGroups: s.docks.right,
      bottomGroups: s.docks.bottom,
      bottomFullWidth: s.bottomFullWidth,
      draggingToolId: s.draggingToolId,
      setDraggingToolId: s.setDraggingToolId,
      moveToolToDock: s.moveToolToDock,
      setSidebarWidth: s.setSidebarWidth,
      setRightDockWidth: s.setRightDockWidth,
      setBottomDockHeight: s.setBottomDockHeight,
    })),
  );

  const dragStartSizeRef = useRef<number>(0);
  const [edgeDropHover, setEdgeDropHover] = useState<"right" | "bottom" | null>(
    null,
  );

  useEffect(() => {
    const cleanup = initTransport(transport);
    return cleanup;
  }, [initTransport, transport]);

  useEffect(() => {
    if (!draggingToolId) setEdgeDropHover(null);
  }, [draggingToolId]);

  const hasOpenRight = rightGroups.some((g) => g.open);
  const hasOpenBottom = bottomGroups.some((g) => g.open);
  const runningCount = processes.filter((p) => p.status === "running").length;

  const renderToolWindow = useCallback((toolId: ToolWindowId): React.ReactNode => {
    switch (toolId) {
      case "explorer":
        return <ExplorerPanel />;
      case "changes":
        return <ReviewPanel />;
      case "notes":
        return <AiNotesPanel />;
      case "run":
        return (
          <Suspense fallback={null}>
            <ProcessesDrawer />
          </Suspense>
        );
      case "terminal":
        return (
          <Suspense fallback={null}>
            <TerminalDrawer />
          </Suspense>
        );
    }
  }, []);

  const badgeCounts = runningCount > 0 ? { run: runningCount } : undefined;
  const dotAlerts = projectAiNotes?.needsRegeneration
    ? { notes: true }
    : undefined;

  const renderBottomDockSection = () =>
    hasOpenBottom ? (
      <>
        <ResizeHandle
          orientation="horizontal"
          onResizeStart={() => {
            dragStartSizeRef.current = sizes.bottomDockHeight;
          }}
          onDragDelta={(dy) =>
            setBottomDockHeight(dragStartSizeRef.current - dy)
          }
        />
        <ToolWindowDock
          dock="bottom"
          sizePx={sizes.bottomDockHeight}
          renderTool={renderToolWindow}
        />
      </>
    ) : null;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#090b10] text-slate-100">
      <TopToolbar />

      {/* Main Horizontal Workspace: [Full-Height Left Sidebar] | [Workspace + Docks + Stripes] */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Projects & Chats Sidebar (Resizable, runs all the way to the bottom) */}
        <div
          style={{ width: `${sizes.sidebarWidth}px` }}
          className="h-full shrink-0 overflow-hidden"
        >
          <Sidebar />
        </div>
        <ResizeHandle
          orientation="vertical"
          onResizeStart={() => {
            dragStartSizeRef.current = sizes.sidebarWidth;
          }}
          onDragDelta={(dx) => setSidebarWidth(dragStartSizeRef.current + dx)}
        />

        {/* Everything right of the left project sidebar */}
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left-of-right-stripe area: either (Center + Right Dock) above full-width Bottom Dock, or Center (with Bottom Dock) beside Right Dock */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div className="flex min-h-0 flex-1 overflow-hidden">
                {/* Center Column: Banners + IDE Tabs (+ Bottom Dock when not full-width) */}
                <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  {lastError && (
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-1.5 text-xs text-rose-200">
                      <span className="flex min-w-0 items-center gap-2">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                        <span className="truncate">{lastError}</span>
                      </span>
                      <button
                        onClick={clearError}
                        className="rounded p-0.5 text-rose-300 hover:bg-rose-500/20"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                  <PausedBanner />

                  {/* Main IDE Workspace with magnetic right/bottom edge drop zones while dragging a tool */}
                  <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                    <WorkspaceTabs />

                    {draggingToolId && (
                      <>
                        {/* Right-edge magnetic dock drop zone */}
                        <div
                          onDragOver={(e) => {
                            e.preventDefault();
                            setEdgeDropHover("right");
                          }}
                          onDragLeave={() => {
                            if (edgeDropHover === "right") setEdgeDropHover(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const dragged = readDraggedToolId(e, draggingToolId);
                            setEdgeDropHover(null);
                            setDraggingToolId(null);
                            if (dragged) {
                              moveToolToDock(dragged, "right", undefined, true);
                            }
                          }}
                          className={`absolute inset-y-2 right-0 z-40 w-16 rounded-l-lg border-2 border-dashed transition-all ${
                            edgeDropHover === "right"
                              ? "border-cyan-400 bg-cyan-500/20"
                              : "border-cyan-500/40 bg-cyan-500/5"
                          }`}
                        >
                          <div className="flex h-full items-center justify-center text-center text-[10px] font-semibold uppercase tracking-wide text-cyan-200">
                            Dock Right
                          </div>
                        </div>

                        {/* Bottom-edge magnetic dock drop zone */}
                        <div
                          onDragOver={(e) => {
                            e.preventDefault();
                            setEdgeDropHover("bottom");
                          }}
                          onDragLeave={() => {
                            if (edgeDropHover === "bottom") setEdgeDropHover(null);
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const dragged = readDraggedToolId(e, draggingToolId);
                            setEdgeDropHover(null);
                            setDraggingToolId(null);
                            if (dragged) {
                              moveToolToDock(dragged, "bottom", undefined, true);
                            }
                          }}
                          className={`absolute inset-x-2 bottom-0 z-40 h-14 rounded-t-lg border-2 border-dashed transition-all ${
                            edgeDropHover === "bottom"
                              ? "border-cyan-400 bg-cyan-500/20"
                              : "border-cyan-500/40 bg-cyan-500/5"
                          }`}
                        >
                          <div className="flex h-full items-center justify-center text-[10px] font-semibold uppercase tracking-wide text-cyan-200">
                            Dock Bottom
                          </div>
                        </div>
                      </>
                    )}
                  </div>

                  {!bottomFullWidth && renderBottomDockSection()}
                </div>

                {/* Right Tool Dock (stacks vertically when multiple open) */}
                {hasOpenRight && (
                  <>
                    <ResizeHandle
                      orientation="vertical"
                      onResizeStart={() => {
                        dragStartSizeRef.current = sizes.rightDockWidth;
                      }}
                      onDragDelta={(dx) =>
                        setRightDockWidth(dragStartSizeRef.current - dx)
                      }
                    />
                    <ToolWindowDock
                      dock="right"
                      sizePx={sizes.rightDockWidth}
                      renderTool={renderToolWindow}
                    />
                  </>
                )}
              </div>

              {/* Full-width Bottom Dock spanning all the way to the right tool stripe */}
              {bottomFullWidth && renderBottomDockSection()}
            </div>

            {/* Right Vertical Icon-Only Tool Window Stripe */}
            <ToolWindowStripe
              dock="right"
              badgeCounts={badgeCounts}
              dotAlerts={dotAlerts}
            />
          </div>

          {/* Bottom Horizontal Icon + Label Tool Window Stripe (starts after left project sidebar) */}
          <ToolWindowStripe
            dock="bottom"
            badgeCounts={badgeCounts}
            dotAlerts={dotAlerts}
          />
        </div>
      </div>

      <Suspense fallback={null}>
        {accountsModalOpen && <AccountsModal />}
        {toolsModalOpen && <ToolsModal />}
        {modelsModalOpen && <ModelRoutingModal />}
        {selfEditModalOpen && <SelfEditModal />}
      </Suspense>
      <StartupIntro />
    </div>
  );
};
