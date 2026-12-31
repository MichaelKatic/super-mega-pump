import { beforeEach, describe, expect, it } from "vitest";
import {
  createDefaultDocks,
  DEFAULT_SIZES,
  useDockLayoutStore,
} from "../layout/useDockLayoutStore.js";

describe("JetBrains-style dock layout store", () => {
  beforeEach(() => {
    useDockLayoutStore.setState({
      docks: createDefaultDocks(),
      sizes: { ...DEFAULT_SIZES },
      draggingToolId: null,
    });
  });

  it("opens Explorer by default on the right dock and places Run + Terminal on the bottom dock", () => {
    const { docks } = useDockLayoutStore.getState();
    const explorerGroup = docks.right.find((g) => g.toolIds.includes("explorer"));
    expect(explorerGroup?.open).toBe(true);
    expect(docks.right.map((g) => g.activeToolId)).toEqual([
      "explorer",
      "changes",
      "notes",
      "background",
    ]);
    expect(docks.bottom.map((g) => g.activeToolId)).toEqual(["run", "terminal"]);
  });

  it("merges tools into a shared tabbed window when dropped onto another tool group", () => {
    const store = useDockLayoutStore.getState();
    store.mergeToolIntoGroup("notes", "right", "grp-explorer");

    const { docks } = useDockLayoutStore.getState();
    const explorerGroup = docks.right.find((g) => g.id === "grp-explorer");
    expect(explorerGroup?.toolIds).toEqual(["explorer", "notes"]);
    expect(explorerGroup?.activeToolId).toBe("notes");
    expect(explorerGroup?.open).toBe(true);
    // Original standalone notes group is removed
    expect(docks.right.some((g) => g.id === "grp-notes")).toBe(false);
  });

  it("moves tools interchangeably between right and bottom docks and splits relative to existing groups", () => {
    const store = useDockLayoutStore.getState();
    // Move terminal from bottom to right dock, split before explorer
    store.splitToolRelativeToGroup("terminal", "right", "grp-explorer", "before");

    let { docks } = useDockLayoutStore.getState();
    expect(docks.right[0]?.toolIds).toEqual(["terminal"]);
    expect(docks.right[0]?.open).toBe(true);
    expect(docks.right[1]?.id).toBe("grp-explorer");
    expect(docks.bottom.map((g) => g.activeToolId)).toEqual(["run"]);

    // Move explorer to bottom dock
    useDockLayoutStore.getState().moveToolToDock("explorer", "bottom");
    docks = useDockLayoutStore.getState().docks;
    expect(docks.bottom.some((g) => g.toolIds.includes("explorer"))).toBe(true);
    expect(docks.right.some((g) => g.toolIds.includes("explorer"))).toBe(false);
  });

  it("clamps resizable pane dimensions cleanly", () => {
    const store = useDockLayoutStore.getState();
    store.setSidebarWidth(50);
    store.setRightDockWidth(9999);
    store.setBottomDockHeight(10);

    const { sizes } = useDockLayoutStore.getState();
    expect(sizes.sidebarWidth).toBe(200);
    expect(sizes.rightDockWidth).toBe(760);
    expect(sizes.bottomDockHeight).toBe(150);
  });

  it("toggles bottom full-width mode and collapses/expands entire docks while remembering open groups", () => {
    const store = useDockLayoutStore.getState();
    expect(store.bottomFullWidth).toBe(false);
    store.toggleBottomFullWidth();
    expect(useDockLayoutStore.getState().bottomFullWidth).toBe(true);
    useDockLayoutStore.getState().toggleBottomFullWidth();
    expect(useDockLayoutStore.getState().bottomFullWidth).toBe(false);

    // Open both explorer and changes on right dock, then collapse and restore
    useDockLayoutStore.getState().openTool("changes");
    expect(
      useDockLayoutStore
        .getState()
        .docks.right.filter((g) => g.open)
        .map((g) => g.id),
    ).toEqual(["grp-explorer", "grp-changes"]);

    useDockLayoutStore.getState().toggleDockCollapse("right");
    expect(
      useDockLayoutStore.getState().docks.right.some((g) => g.open),
    ).toBe(false);

    useDockLayoutStore.getState().toggleDockCollapse("right");
    expect(
      useDockLayoutStore
        .getState()
        .docks.right.filter((g) => g.open)
        .map((g) => g.id),
    ).toEqual(["grp-explorer", "grp-changes"]);
  });
});
