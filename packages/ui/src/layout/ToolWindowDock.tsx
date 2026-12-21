import React, { memo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { ResizeHandle } from "./ResizeHandle.js";
import {
  TOOL_REGISTRY,
  type DockPosition,
  type ToolWindowId,
} from "./toolRegistry.js";
import { readDraggedToolId, startToolDrag } from "./ToolWindowStripe.js";
import {
  useDockLayoutStore,
  type ToolWindowGroup,
} from "./useDockLayoutStore.js";

type DropZone = "merge" | "before" | "after" | null;

const ToolWindowPane: React.FC<{
  dock: DockPosition;
  group: ToolWindowGroup;
  isLastOpenInDock: boolean;
  renderTool: (toolId: ToolWindowId) => React.ReactNode;
}> = memo(({ dock, group, isLastOpenInDock, renderTool }) => {
  const {
    draggingToolId,
    bottomFullWidth,
    setDraggingToolId,
    toggleBottomFullWidth,
    closeGroup,
    selectGroupTool,
    mergeToolIntoGroup,
    splitToolRelativeToGroup,
  } = useDockLayoutStore(
    useShallow((s) => ({
      draggingToolId: s.draggingToolId,
      bottomFullWidth: s.bottomFullWidth,
      setDraggingToolId: s.setDraggingToolId,
      toggleBottomFullWidth: s.toggleBottomFullWidth,
      closeGroup: s.closeGroup,
      selectGroupTool: s.selectGroupTool,
      mergeToolIntoGroup: s.mergeToolIntoGroup,
      splitToolRelativeToGroup: s.splitToolRelativeToGroup,
    })),
  );

  const [dropZone, setDropZone] = useState<DropZone>(null);
  const isVerticalDock = dock === "right";
  const hasMultipleTabs = group.toolIds.length > 1;
  const activeMeta = TOOL_REGISTRY[group.activeToolId];

  const handleBodyDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!draggingToolId) return;
    if (group.toolIds.length === 1 && group.toolIds[0] === draggingToolId) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    if (isVerticalDock) {
      const relY = (e.clientY - rect.top) / Math.max(rect.height, 1);
      setDropZone(relY < 0.35 ? "before" : relY > 0.65 ? "after" : "merge");
    } else {
      const relX = (e.clientX - rect.left) / Math.max(rect.width, 1);
      setDropZone(relX < 0.35 ? "before" : relX > 0.65 ? "after" : "merge");
    }
  };

  const handleDrop = (e: React.DragEvent, forcedZone?: DropZone) => {
    e.preventDefault();
    e.stopPropagation();
    const dragged = readDraggedToolId(e, draggingToolId);
    const zone = forcedZone ?? dropZone ?? "merge";
    setDropZone(null);
    setDraggingToolId(null);
    if (!dragged) return;
    if (zone === "merge") {
      mergeToolIntoGroup(dragged, dock, group.id);
    } else {
      splitToolRelativeToGroup(dragged, dock, group.id, zone);
    }
  };

  return (
    <div
      style={{ flex: `${group.weight} 1 0%` }}
      onDragOver={handleBodyDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDropZone(null);
        }
      }}
      onDrop={(e) => handleDrop(e)}
      className="relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-[#0b0f17]"
    >
      {/* Tool Window Header / Tab Bar */}
      <div
        onDragOver={(e) => {
          if (!draggingToolId) return;
          e.preventDefault();
          e.stopPropagation();
          setDropZone("merge");
        }}
        onDrop={(e) => handleDrop(e, "merge")}
        className={`flex h-[30px] shrink-0 items-center justify-between gap-1 border-b border-slate-800/90 bg-[#0d1117] px-1.5 select-none ${
          dropZone === "merge" ? "ring-1 ring-inset ring-cyan-400" : ""
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto px-0.5 py-0.5">
          {group.toolIds.map((toolId) => {
            const meta = TOOL_REGISTRY[toolId];
            const Icon = meta.icon;
            const isActive = group.activeToolId === toolId;
            // On right (vertical) dock: show icon-only tabs when multiple tools share a window;
            // on bottom dock: show icon + label.
            const iconOnly = isVerticalDock && hasMultipleTabs;

            return (
              <button
                key={toolId}
                type="button"
                draggable
                onDragStart={(e) => startToolDrag(e, toolId, setDraggingToolId)}
                onDragEnd={() => {
                  setDraggingToolId(null);
                  setDropZone(null);
                }}
                onClick={() => selectGroupTool(dock, group.id, toolId)}
                title={`${meta.label} — drag to reorder, merge, or split`}
                className={`inline-flex h-[22px] shrink-0 cursor-grab items-center gap-1.5 rounded px-1.5 text-[11px] font-medium transition active:cursor-grabbing ${
                  isActive
                    ? "bg-[#090b10] text-slate-100 ring-1 ring-slate-700/80"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                <Icon
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isActive ? meta.accentClass : ""
                  }`}
                />
                {!iconOnly && <span className="truncate">{meta.label}</span>}
              </button>
            );
          })}
          {isVerticalDock && hasMultipleTabs && (
            <span className="ml-1 truncate text-[10px] font-medium text-slate-400">
              {activeMeta.label}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {dock === "bottom" && isLastOpenInDock && (
            <button
              type="button"
              onClick={toggleBottomFullWidth}
              title={
                bottomFullWidth
                  ? "Dock bottom panel under chat window"
                  : "Expand bottom panel all the way to right toolbar"
              }
              className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300"
            >
              {bottomFullWidth ? (
                <ChevronLeft className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => closeGroup(dock, group.id)}
            title="Hide tool window"
            className="shrink-0 rounded p-1 text-slate-500 transition hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Tool Body */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {renderTool(group.activeToolId)}
      </div>

      {/* Visual Drop Zone Overlays for splitting above/below or left/right */}
      {dropZone === "before" && (
        <div
          className={`pointer-events-none absolute z-30 border-2 border-cyan-400 bg-cyan-500/15 ${
            isVerticalDock
              ? "inset-x-1 top-1 h-[38%]"
              : "inset-y-1 left-1 w-[38%]"
          }`}
        />
      )}
      {dropZone === "after" && (
        <div
          className={`pointer-events-none absolute z-30 border-2 border-cyan-400 bg-cyan-500/15 ${
            isVerticalDock
              ? "inset-x-1 bottom-1 h-[38%]"
              : "inset-y-1 right-1 w-[38%]"
          }`}
        />
      )}
    </div>
  );
});

export const ToolWindowDock: React.FC<{
  dock: DockPosition;
  sizePx: number;
  renderTool: (toolId: ToolWindowId) => React.ReactNode;
}> = memo(({ dock, sizePx, renderTool }) => {
  const { groups, setGroupWeights } = useDockLayoutStore(
    useShallow((s) => ({
      groups: s.docks[dock],
      setGroupWeights: s.setGroupWeights,
    })),
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const startWeightsRef = useRef<{ a: number; b: number; totalPx: number }>({
    a: 1,
    b: 1,
    totalPx: 300,
  });

  const openGroups = groups.filter((g) => g.open);
  if (openGroups.length === 0) return null;

  const isVerticalDock = dock === "right";

  return (
    <div
      ref={containerRef}
      style={
        isVerticalDock
          ? { width: `${sizePx}px` }
          : { height: `${sizePx}px` }
      }
      className={`flex shrink-0 overflow-hidden bg-[#0b0f17] ${
        isVerticalDock ? "h-full flex-col" : "w-full flex-row"
      }`}
    >
      {openGroups.map((group, idx) => {
        const nextGroup = openGroups[idx + 1];
        return (
          <React.Fragment key={group.id}>
            <ToolWindowPane
              dock={dock}
              group={group}
              isLastOpenInDock={idx === openGroups.length - 1}
              renderTool={renderTool}
            />
            {nextGroup && (
              <ResizeHandle
                orientation={isVerticalDock ? "horizontal" : "vertical"}
                onResizeStart={() => {
                  const rect = containerRef.current?.getBoundingClientRect();
                  const totalPx = isVerticalDock
                    ? (rect?.height ?? 400)
                    : (rect?.width ?? 600);
                  startWeightsRef.current = {
                    a: group.weight,
                    b: nextGroup.weight,
                    totalPx: Math.max(totalPx, 100),
                  };
                }}
                onDragDelta={(deltaPx) => {
                  const { a, b, totalPx } = startWeightsRef.current;
                  const sum = a + b;
                  const deltaWeight = (deltaPx / totalPx) * sum;
                  setGroupWeights(
                    dock,
                    group.id,
                    nextGroup.id,
                    Math.max(0.2, a + deltaWeight),
                    Math.max(0.2, b - deltaWeight),
                  );
                }}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
});
