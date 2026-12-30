import React, { memo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
} from "lucide-react";
import {
  TOOL_REGISTRY,
  type DockPosition,
  type ToolWindowId,
} from "./toolRegistry.js";
import { useDockLayoutStore } from "./useDockLayoutStore.js";

const DRAG_MIME = "application/x-smp-tool";

export function readDraggedToolId(
  e: React.DragEvent,
  fallback: ToolWindowId | null,
): ToolWindowId | null {
  const raw = e.dataTransfer.getData(DRAG_MIME) || fallback;
  if (raw && raw in TOOL_REGISTRY) return raw as ToolWindowId;
  return null;
}

export function startToolDrag(
  e: React.DragEvent,
  toolId: ToolWindowId,
  setDragging: (id: ToolWindowId | null) => void,
): void {
  e.dataTransfer.setData(DRAG_MIME, toolId);
  e.dataTransfer.effectAllowed = "move";
  setDragging(toolId);
}

export const ToolWindowStripe: React.FC<{
  dock: DockPosition;
  badgeCounts?: Partial<Record<ToolWindowId, number>>;
  dotAlerts?: Partial<Record<ToolWindowId, boolean>>;
}> = memo(({ dock, badgeCounts, dotAlerts }) => {
  const {
    groups,
    draggingToolId,
    setDraggingToolId,
    toggleDockCollapse,
    toggleTool,
    mergeToolIntoGroup,
    moveToolToDock,
  } = useDockLayoutStore(
    useShallow((s) => ({
      groups: s.docks[dock],
      draggingToolId: s.draggingToolId,
      setDraggingToolId: s.setDraggingToolId,
      toggleDockCollapse: s.toggleDockCollapse,
      toggleTool: s.toggleTool,
      mergeToolIntoGroup: s.mergeToolIntoGroup,
      moveToolToDock: s.moveToolToDock,
    })),
  );

  const [hoverToolId, setHoverToolId] = useState<ToolWindowId | null>(null);
  const [hoverEmpty, setHoverEmpty] = useState(false);

  const isVertical = dock === "right";
  const anyOpen = groups.some((g) => g.open);
  const CollapseIcon = isVertical
    ? anyOpen
      ? ChevronRight
      : ChevronLeft
    : anyOpen
      ? ChevronDown
      : ChevronUp;

  return (
    <div
      onDragOver={(e) => {
        if (!draggingToolId) return;
        e.preventDefault();
        setHoverEmpty(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHoverEmpty(false);
          setHoverToolId(null);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        const dragged = readDraggedToolId(e, draggingToolId);
        setHoverEmpty(false);
        setHoverToolId(null);
        setDraggingToolId(null);
        if (dragged) {
          moveToolToDock(dragged, dock, groups.length, true);
        }
      }}
      className={`flex shrink-0 select-none items-center bg-[#0b0f17] transition-colors ${
        isVertical
          ? "w-[36px] flex-col gap-1 border-l border-slate-800/90 py-2"
          : "h-[28px] flex-row gap-1 border-t border-slate-800/90 px-2"
      } ${hoverEmpty && !hoverToolId ? "ring-1 ring-inset ring-cyan-500/50" : ""}`}
    >
      {/* First item: Collapse / Expand entire dock */}
      <button
        type="button"
        onClick={() => toggleDockCollapse(dock)}
        title={
          anyOpen
            ? `Collapse ${isVertical ? "right" : "bottom"} tool windows`
            : `Expand ${isVertical ? "right" : "bottom"} tool windows`
        }
        className={`inline-flex shrink-0 items-center justify-center rounded text-slate-400 transition hover:bg-slate-800 hover:text-white ${
          isVertical ? "h-6 w-7" : "h-[22px] w-6"
        }`}
      >
        <CollapseIcon className="h-3.5 w-3.5" />
      </button>

      {groups.length > 0 && (
        <span
          aria-hidden
          className={
            isVertical
              ? "my-0.5 h-px w-5 shrink-0 bg-slate-700/80"
              : "mx-0.5 h-3.5 w-px shrink-0 bg-slate-700/80"
          }
        />
      )}

      {groups.map((group, groupIdx) => (
        <React.Fragment key={group.id}>
          {/* Separator bar between distinct stacked/side-by-side groups */}
          {groupIdx > 0 && (
            <span
              aria-hidden
              className={
                isVertical
                  ? "my-1 h-px w-5 shrink-0 bg-slate-700/90"
                  : "mx-1 h-3.5 w-px shrink-0 bg-slate-700/90"
              }
            />
          )}

          {/* Tools within the same group sit together without a separator */}
          <div
            className={`flex items-center gap-0.5 ${
              isVertical ? "flex-col" : "flex-row"
            }`}
          >
            {group.toolIds.map((toolId) => {
              const meta = TOOL_REGISTRY[toolId];
              const Icon = meta.icon;
              const isActive = group.open && group.activeToolId === toolId;
              const isInOpenGroup = group.open;
              const badge = badgeCounts?.[toolId] ?? 0;
              const hasDot = Boolean(dotAlerts?.[toolId]);
              const isDropMergeTarget =
                hoverToolId === toolId &&
                draggingToolId !== null &&
                draggingToolId !== toolId;

              return (
                <button
                  key={toolId}
                  type="button"
                  draggable
                  onDragStart={(e) => startToolDrag(e, toolId, setDraggingToolId)}
                  onDragEnd={() => {
                    setDraggingToolId(null);
                    setHoverToolId(null);
                    setHoverEmpty(false);
                  }}
                  onDragOver={(e) => {
                    if (!draggingToolId || draggingToolId === toolId) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setHoverToolId(toolId);
                    setHoverEmpty(false);
                  }}
                  onDragLeave={(e) => {
                    e.stopPropagation();
                    if (hoverToolId === toolId) setHoverToolId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const dragged = readDraggedToolId(e, draggingToolId);
                    setHoverToolId(null);
                    setHoverEmpty(false);
                    setDraggingToolId(null);
                    if (dragged && dragged !== toolId) {
                      mergeToolIntoGroup(dragged, dock, group.id);
                    }
                  }}
                  onClick={() => toggleTool(toolId)}
                  title={`${meta.label} — ${meta.title} (drag onto another tool to group, or onto another bar to move)`}
                  className={`relative inline-flex shrink-0 items-center justify-center rounded transition ${
                    isVertical
                      ? "h-7 w-7"
                      : "h-[22px] gap-1.5 px-2 text-[11px] font-medium"
                  } ${
                    isDropMergeTarget
                      ? "bg-cyan-500/25 text-white ring-2 ring-cyan-400"
                      : isActive
                        ? "bg-slate-800 text-white ring-1 ring-cyan-500/40"
                        : isInOpenGroup
                          ? "bg-slate-800/50 text-slate-200 hover:bg-slate-800 hover:text-white"
                          : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                  }`}
                >
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isActive ? meta.accentClass : ""
                    }`}
                  />
                  {!isVertical && <span>{meta.label}</span>}
                  {badge > 0 && (
                    <span
                      className={
                        isVertical
                          ? "absolute -right-0.5 -top-0.5 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-emerald-500 px-0.5 text-[9px] font-bold text-slate-950"
                          : "rounded-full bg-emerald-500/20 px-1 text-[10px] text-emerald-300"
                      }
                    >
                      {badge}
                    </span>
                  )}
                  {hasDot && (
                    <span
                      className={`absolute top-1 h-1.5 w-1.5 rounded-full bg-amber-400 ${
                        isVertical && badge > 0 ? "left-1" : "right-1"
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </React.Fragment>
      ))}
    </div>
  );
});
