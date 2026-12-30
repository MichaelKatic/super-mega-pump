import { create } from "zustand";
import type { DockPosition, ToolWindowId } from "./toolRegistry.js";

export interface ToolWindowGroup {
  id: string;
  toolIds: ToolWindowId[];
  activeToolId: ToolWindowId;
  open: boolean;
  weight: number;
}

export interface DockSizes {
  sidebarWidth: number;
  rightDockWidth: number;
  bottomDockHeight: number;
}

interface PersistedLayout {
  docks: Record<DockPosition, ToolWindowGroup[]>;
  sizes: DockSizes;
  bottomFullWidth?: boolean;
}

const STORAGE_KEY = "smp-dock-layout-v1";

export function createDefaultDocks(): Record<DockPosition, ToolWindowGroup[]> {
  return {
    right: [
      {
        id: "grp-explorer",
        toolIds: ["explorer"],
        activeToolId: "explorer",
        open: true,
        weight: 1,
      },
      {
        id: "grp-changes",
        toolIds: ["changes"],
        activeToolId: "changes",
        open: false,
        weight: 1,
      },
      {
        id: "grp-notes",
        toolIds: ["notes"],
        activeToolId: "notes",
        open: false,
        weight: 1,
      },
      {
        id: "grp-background",
        toolIds: ["background"],
        activeToolId: "background",
        open: false,
        weight: 1,
      },
    ],
    bottom: [
      {
        id: "grp-run",
        toolIds: ["run"],
        activeToolId: "run",
        open: false,
        weight: 1,
      },
      {
        id: "grp-terminal",
        toolIds: ["terminal"],
        activeToolId: "terminal",
        open: false,
        weight: 1,
      },
    ],
  };
}

export const DEFAULT_SIZES: DockSizes = {
  sidebarWidth: 288,
  rightDockWidth: 360,
  bottomDockHeight: 280,
};

function loadPersisted(): PersistedLayout | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
    if (!parsed.docks?.right || !parsed.docks?.bottom) return null;
    // Layouts saved before a tool window existed get it added to the right dock.
    const docks = parsed.docks;
    const hasBackground = [...docks.right, ...docks.bottom].some((g) =>
      g.toolIds.includes("background"),
    );
    if (!hasBackground) {
      docks.right = [
        ...docks.right,
        {
          id: "grp-background",
          toolIds: ["background"],
          activeToolId: "background",
          open: false,
          weight: 1,
        },
      ];
    }
    return {
      docks,
      sizes: {
        sidebarWidth: parsed.sizes?.sidebarWidth ?? DEFAULT_SIZES.sidebarWidth,
        rightDockWidth:
          parsed.sizes?.rightDockWidth ?? DEFAULT_SIZES.rightDockWidth,
        bottomDockHeight:
          parsed.sizes?.bottomDockHeight ?? DEFAULT_SIZES.bottomDockHeight,
      },
      bottomFullWidth: Boolean(parsed.bottomFullWidth),
    };
  } catch {
    return null;
  }
}

function persistLayout(layout: PersistedLayout): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // ignore storage quota errors
  }
}

function removeToolFromDocks(
  docks: Record<DockPosition, ToolWindowGroup[]>,
  toolId: ToolWindowId,
): Record<DockPosition, ToolWindowGroup[]> {
  const strip = (groups: ToolWindowGroup[]): ToolWindowGroup[] =>
    groups
      .map((g) => {
        if (!g.toolIds.includes(toolId)) return g;
        const remaining = g.toolIds.filter((id) => id !== toolId);
        if (remaining.length === 0) return null;
        return {
          ...g,
          toolIds: remaining,
          activeToolId:
            g.activeToolId === toolId ? remaining[0]! : g.activeToolId,
        };
      })
      .filter((g): g is ToolWindowGroup => g !== null);

  return {
    right: strip(docks.right),
    bottom: strip(docks.bottom),
  };
}

export interface DockLayoutState {
  docks: Record<DockPosition, ToolWindowGroup[]>;
  sizes: DockSizes;
  bottomFullWidth: boolean;
  lastOpenGroupIds: Record<DockPosition, string[]>;
  draggingToolId: ToolWindowId | null;

  setDraggingToolId: (toolId: ToolWindowId | null) => void;
  toggleBottomFullWidth: () => void;
  toggleDockCollapse: (dock: DockPosition) => void;
  toggleTool: (toolId: ToolWindowId) => void;
  openTool: (toolId: ToolWindowId) => void;
  closeGroup: (dock: DockPosition, groupId: string) => void;
  selectGroupTool: (
    dock: DockPosition,
    groupId: string,
    toolId: ToolWindowId,
  ) => void;
  mergeToolIntoGroup: (
    toolId: ToolWindowId,
    targetDock: DockPosition,
    targetGroupId: string,
  ) => void;
  moveToolToDock: (
    toolId: ToolWindowId,
    targetDock: DockPosition,
    insertIndex?: number,
    openAfter?: boolean,
  ) => void;
  splitToolRelativeToGroup: (
    toolId: ToolWindowId,
    targetDock: DockPosition,
    targetGroupId: string,
    placement: "before" | "after",
  ) => void;
  setSidebarWidth: (width: number) => void;
  setRightDockWidth: (width: number) => void;
  setBottomDockHeight: (height: number) => void;
  setGroupWeights: (
    dock: DockPosition,
    groupIdA: string,
    groupIdB: string,
    weightA: number,
    weightB: number,
  ) => void;
  resetLayout: () => void;
}

const initial = loadPersisted();

export const useDockLayoutStore = create<DockLayoutState>((set, get) => {
  const commit = (
    docks: Record<DockPosition, ToolWindowGroup[]>,
    sizes?: DockSizes,
    bottomFullWidth?: boolean,
  ) => {
    const nextSizes = sizes ?? get().sizes;
    const nextFull = bottomFullWidth ?? get().bottomFullWidth;
    persistLayout({ docks, sizes: nextSizes, bottomFullWidth: nextFull });
    set({ docks, sizes: nextSizes, bottomFullWidth: nextFull });
  };

  return {
    docks: initial?.docks ?? createDefaultDocks(),
    sizes: initial?.sizes ?? DEFAULT_SIZES,
    bottomFullWidth: initial?.bottomFullWidth ?? false,
    lastOpenGroupIds: { right: [], bottom: [] },
    draggingToolId: null,

    setDraggingToolId(toolId) {
      set({ draggingToolId: toolId });
    },

    toggleBottomFullWidth() {
      commit(get().docks, get().sizes, !get().bottomFullWidth);
    },

    toggleDockCollapse(dock) {
      const { docks, lastOpenGroupIds } = get();
      const groups = docks[dock];
      if (groups.length === 0) return;
      const openIds = groups.filter((g) => g.open).map((g) => g.id);

      if (openIds.length > 0) {
        // Collapse all open groups in this dock and remember which ones were open
        set({
          lastOpenGroupIds: { ...lastOpenGroupIds, [dock]: openIds },
        });
        commit({
          ...docks,
          [dock]: groups.map((g) => ({ ...g, open: false })),
        });
      } else {
        // Expand previously open groups (or the first group if none remembered)
        const remembered = lastOpenGroupIds[dock].filter((id) =>
          groups.some((g) => g.id === id),
        );
        const toOpen = new Set(
          remembered.length > 0 ? remembered : [groups[0]!.id],
        );
        commit({
          ...docks,
          [dock]: groups.map((g) =>
            toOpen.has(g.id) ? { ...g, open: true } : g,
          ),
        });
      }
    },

    toggleTool(toolId) {
      const { docks } = get();
      const update = (groups: ToolWindowGroup[]) =>
        groups.map((g) => {
          if (!g.toolIds.includes(toolId)) return g;
          if (g.open && g.activeToolId === toolId) {
            return { ...g, open: false };
          }
          return { ...g, open: true, activeToolId: toolId };
        });
      commit({
        right: update(docks.right),
        bottom: update(docks.bottom),
      });
    },

    openTool(toolId) {
      const { docks } = get();
      const update = (groups: ToolWindowGroup[]) =>
        groups.map((g) =>
          g.toolIds.includes(toolId)
            ? { ...g, open: true, activeToolId: toolId }
            : g,
        );
      commit({
        right: update(docks.right),
        bottom: update(docks.bottom),
      });
    },

    closeGroup(dock, groupId) {
      const { docks } = get();
      commit({
        ...docks,
        [dock]: docks[dock].map((g) =>
          g.id === groupId ? { ...g, open: false } : g,
        ),
      });
    },

    selectGroupTool(dock, groupId, toolId) {
      const { docks } = get();
      commit({
        ...docks,
        [dock]: docks[dock].map((g) =>
          g.id === groupId ? { ...g, open: true, activeToolId: toolId } : g,
        ),
      });
    },

    mergeToolIntoGroup(toolId, targetDock, targetGroupId) {
      const { docks } = get();
      // If already in targetGroupId, just activate & open it
      const existing = docks[targetDock].find((g) => g.id === targetGroupId);
      if (!existing) return;
      if (existing.toolIds.includes(toolId)) {
        commit({
          ...docks,
          [targetDock]: docks[targetDock].map((g) =>
            g.id === targetGroupId
              ? { ...g, open: true, activeToolId: toolId }
              : g,
          ),
        });
        return;
      }

      const stripped = removeToolFromDocks(docks, toolId);
      const nextTarget = stripped[targetDock].map((g) =>
        g.id === targetGroupId
          ? {
              ...g,
              toolIds: [...g.toolIds, toolId],
              activeToolId: toolId,
              open: true,
            }
          : g,
      );
      commit({
        ...stripped,
        [targetDock]: nextTarget,
      });
    },

    moveToolToDock(toolId, targetDock, insertIndex, openAfter = true) {
      const { docks } = get();
      const stripped = removeToolFromDocks(docks, toolId);
      const newGroup: ToolWindowGroup = {
        id: `grp-${toolId}-${Date.now()}`,
        toolIds: [toolId],
        activeToolId: toolId,
        open: openAfter,
        weight: 1,
      };
      const list = [...stripped[targetDock]];
      const idx =
        insertIndex !== undefined
          ? Math.max(0, Math.min(insertIndex, list.length))
          : list.length;
      list.splice(idx, 0, newGroup);
      commit({
        ...stripped,
        [targetDock]: list,
      });
    },

    splitToolRelativeToGroup(toolId, targetDock, targetGroupId, placement) {
      const { docks } = get();
      const targetBeforeStrip = docks[targetDock].find(
        (g) => g.id === targetGroupId,
      );
      if (
        targetBeforeStrip &&
        targetBeforeStrip.toolIds.length === 1 &&
        targetBeforeStrip.toolIds[0] === toolId
      ) {
        return;
      }

      const stripped = removeToolFromDocks(docks, toolId);
      const list = [...stripped[targetDock]];
      const targetIdx = list.findIndex((g) => g.id === targetGroupId);
      const insertAt =
        targetIdx < 0
          ? list.length
          : placement === "before"
            ? targetIdx
            : targetIdx + 1;
      const newGroup: ToolWindowGroup = {
        id: `grp-${toolId}-${Date.now()}`,
        toolIds: [toolId],
        activeToolId: toolId,
        open: true,
        weight: 1,
      };
      list.splice(insertAt, 0, newGroup);
      commit({
        ...stripped,
        [targetDock]: list,
      });
    },

    setSidebarWidth(width) {
      const clamped = Math.max(200, Math.min(520, Math.round(width)));
      const sizes = { ...get().sizes, sidebarWidth: clamped };
      persistLayout({ docks: get().docks, sizes });
      set({ sizes });
    },

    setRightDockWidth(width) {
      const clamped = Math.max(240, Math.min(760, Math.round(width)));
      const sizes = { ...get().sizes, rightDockWidth: clamped };
      persistLayout({ docks: get().docks, sizes });
      set({ sizes });
    },

    setBottomDockHeight(height) {
      const clamped = Math.max(150, Math.min(560, Math.round(height)));
      const sizes = { ...get().sizes, bottomDockHeight: clamped };
      persistLayout({ docks: get().docks, sizes });
      set({ sizes });
    },

    setGroupWeights(dock, groupIdA, groupIdB, weightA, weightB) {
      const safeA = Math.max(0.2, weightA);
      const safeB = Math.max(0.2, weightB);
      const { docks } = get();
      commit({
        ...docks,
        [dock]: docks[dock].map((g) => {
          if (g.id === groupIdA) return { ...g, weight: safeA };
          if (g.id === groupIdB) return { ...g, weight: safeB };
          return g;
        }),
      });
    },

    resetLayout() {
      commit(createDefaultDocks(), DEFAULT_SIZES, false);
    },
  };
});
