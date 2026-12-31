import { describe, expect, it, vi } from "vitest";
import {
  IconAnimationSyncCoordinator,
  SYNC_STEP_MS,
  computeSyncedStartTime,
  indexScreenPoints,
  type ScreenPoint,
} from "../lib/iconAnimationSync.js";

describe("indexScreenPoints", () => {
  it("returns an empty map for no points", () => {
    expect(indexScreenPoints([]).size).toBe(0);
  });

  it("indexes a horizontal row (tabs) left-to-right", () => {
    const points: ScreenPoint[] = [
      { id: 3, x: 540, y: 48 },
      { id: 1, x: 280, y: 46 },
      { id: 4, x: 670, y: 47 },
      { id: 2, x: 410, y: 49 },
    ];
    const map = indexScreenPoints(points);

    expect(map.get(1)).toEqual({ verticalIndex: 0, horizontalIndex: 0, sequenceIndex: 0 });
    expect(map.get(2)).toEqual({ verticalIndex: 0, horizontalIndex: 1, sequenceIndex: 1 });
    expect(map.get(3)).toEqual({ verticalIndex: 0, horizontalIndex: 2, sequenceIndex: 2 });
    expect(map.get(4)).toEqual({ verticalIndex: 0, horizontalIndex: 3, sequenceIndex: 3 });
  });

  it("indexes a vertical column (sidebar) top-to-bottom even with folder/side-chat indentation", () => {
    const points: ScreenPoint[] = [
      { id: 1, x: 30, y: 120 }, // root chat
      { id: 2, x: 44, y: 148 }, // folder-indented chat
      { id: 3, x: 62, y: 176 }, // side chat
      { id: 4, x: 30, y: 204 }, // root chat
    ];
    const map = indexScreenPoints(points);

    expect(map.get(1)).toEqual({ verticalIndex: 0, horizontalIndex: 0, sequenceIndex: 0 });
    expect(map.get(2)).toEqual({ verticalIndex: 1, horizontalIndex: 0, sequenceIndex: 1 });
    expect(map.get(3)).toEqual({ verticalIndex: 2, horizontalIndex: 0, sequenceIndex: 2 });
    expect(map.get(4)).toEqual({ verticalIndex: 3, horizontalIndex: 0, sequenceIndex: 3 });
  });

  it("keeps narrowly spaced icons on the same row in distinct horizontal indices", () => {
    const points: ScreenPoint[] = [
      { id: 1, x: 200, y: 48 },
      { id: 2, x: 224, y: 48 },
      { id: 3, x: 248, y: 48 },
    ];
    const map = indexScreenPoints(points);

    expect(map.get(1)?.horizontalIndex).toBe(0);
    expect(map.get(2)?.horizontalIndex).toBe(1);
    expect(map.get(3)?.horizontalIndex).toBe(2);
    expect(map.get(1)?.sequenceIndex).toBe(0);
    expect(map.get(2)?.sequenceIndex).toBe(1);
    expect(map.get(3)?.sequenceIndex).toBe(2);
  });

  it("creates a diagonal wave across a 2D grid", () => {
    const points: ScreenPoint[] = [
      { id: 1, x: 100, y: 100 },
      { id: 2, x: 250, y: 100 },
      { id: 3, x: 400, y: 100 },
      { id: 4, x: 100, y: 200 },
      { id: 5, x: 250, y: 200 },
      { id: 6, x: 400, y: 200 },
    ];
    const map = indexScreenPoints(points);

    expect(map.get(1)?.sequenceIndex).toBe(0);
    expect(map.get(2)?.sequenceIndex).toBe(1);
    expect(map.get(3)?.sequenceIndex).toBe(2);
    expect(map.get(4)?.sequenceIndex).toBe(1);
    expect(map.get(5)?.sequenceIndex).toBe(2);
    expect(map.get(6)?.sequenceIndex).toBe(3);
  });

  it("flows in sequence across sidebar, tabs, and split panes simultaneously", () => {
    const points: ScreenPoint[] = [
      // Sidebar
      { id: 10, x: 30, y: 130 },
      { id: 11, x: 44, y: 158 },
      { id: 12, x: 62, y: 186 },
      { id: 13, x: 30, y: 214 },
      // Top tabs across two split panes
      { id: 20, x: 280, y: 48 },
      { id: 21, x: 410, y: 48 },
      { id: 22, x: 540, y: 48 },
      { id: 23, x: 870, y: 48 },
      // Chat headers
      { id: 30, x: 284, y: 84 },
      { id: 31, x: 874, y: 84 },
    ];
    const map = indexScreenPoints(points);

    // Tabs progress left-to-right in steps of 1
    expect([20, 21, 22, 23].map((id) => map.get(id)?.sequenceIndex)).toEqual([0, 1, 2, 3]);
    // Sidebar progresses top-to-bottom in steps of 1
    expect([10, 11, 12, 13].map((id) => map.get(id)?.sequenceIndex)).toEqual([1, 2, 3, 4]);
    // Headers follow their respective pane's first tab
    expect(map.get(30)?.sequenceIndex).toBe(1);
    expect(map.get(31)?.sequenceIndex).toBe(4);
  });

  it("normalizes sequenceIndex to 0 so sidebar phases stay stable when a tab starts working", () => {
    const sidebarOnly: ScreenPoint[] = [
      { id: 1, x: 30, y: 120 },
      { id: 2, x: 30, y: 148 },
      { id: 3, x: 30, y: 176 },
    ];
    const before = indexScreenPoints(sidebarOnly);
    const withTab = indexScreenPoints([
      ...sidebarOnly,
      { id: 10, x: 280, y: 48 },
    ]);

    expect([1, 2, 3].map((id) => before.get(id)?.sequenceIndex)).toEqual([0, 1, 2]);
    expect([1, 2, 3].map((id) => withTab.get(id)?.sequenceIndex)).toEqual([0, 1, 2]);
    expect(withTab.get(10)?.sequenceIndex).toBe(0);
  });
});

describe("computeSyncedStartTime", () => {
  it("staggers consecutive indices by stepMs and stays negative for immediate playback", () => {
    const s0 = computeSyncedStartTime(0, 2000, 120);
    const s1 = computeSyncedStartTime(1, 2000, 120);
    const s2 = computeSyncedStartTime(2, 2000, 120);

    expect(s0).toBe(-2000);
    expect(s1).toBe(-1880);
    expect(s2).toBe(-1760);

    // At any shared clock time t, index k+1 lags index k by exactly stepMs.
    const t = 5000;
    const phase = (start: number) => ((t - start) % 2000 + 2000) % 2000;
    expect(phase(s0) - phase(s1)).toBe(120);
    expect(phase(s1) - phase(s2)).toBe(120);
  });

  it("wraps seamlessly across duration boundaries", () => {
    const duration = 1800;
    const step = 120;
    // 14 * 120 = 1680, 15 * 120 = 1800 (exact wrap), 16 * 120 = 1920
    const s14 = computeSyncedStartTime(14, duration, step);
    const s15 = computeSyncedStartTime(15, duration, step);
    const s16 = computeSyncedStartTime(16, duration, step);

    expect(s14).toBe(-120);
    expect(s15).toBe(-1800);
    expect(s16).toBe(-1680);

    const t = 9000;
    const phase = (start: number) => ((t - start) % duration + duration) % duration;
    const diff = (a: number, b: number) => ((a - b) % duration + duration) % duration;
    expect(diff(phase(s14), phase(s15))).toBe(step);
    expect(diff(phase(s15), phase(s16))).toBe(step);
  });
});

interface MockAnimation {
  animationName: string;
  startTime: number | null;
  timeline: object;
  effect: { getComputedTiming: () => { duration: number; iterations: number } };
}

function makeMockElement(opts: {
  x: number;
  y: number;
  width?: number;
  height?: number;
  connected?: boolean;
  animations?: MockAnimation[];
}): HTMLElement {
  const width = opts.width ?? 16;
  const height = opts.height ?? 16;
  const rect: DOMRect = {
    left: opts.x - width / 2,
    top: opts.y - height / 2,
    right: opts.x + width / 2,
    bottom: opts.y + height / 2,
    width,
    height,
    x: opts.x - width / 2,
    y: opts.y - height / 2,
    toJSON: () => ({}),
  };
  return {
    isConnected: opts.connected ?? true,
    parentElement: null,
    getBoundingClientRect: () => rect,
    getAnimations: () => opts.animations ?? [],
  } as unknown as HTMLElement;
}

function makeAnim(
  animationName: string,
  duration: number,
  iterations: number = Infinity,
): MockAnimation {
  return {
    animationName,
    startTime: 12345,
    timeline: {},
    effect: { getComputedTiming: () => ({ duration, iterations }) },
  };
}

describe("IconAnimationSyncCoordinator", () => {
  it("syncs jump, star-spin, and color-wipe animations by screen position and skips one-shots", () => {
    const coordinator = new IconAnimationSyncCoordinator({ stepMs: SYNC_STEP_MS });

    const tab1Jump = makeAnim("smp-icon-jump", 2000);
    const tab1Star = makeAnim("smp-star-spin", 2000);
    const tab1Wipe = makeAnim("smp-icon-color-wipe", 1800);
    const oneShot = makeAnim("smp-icon-jump", 2000, 1);
    const unrelated = makeAnim("smp-other-anim", 1000);

    const tab2Jump = makeAnim("smp-icon-jump", 2000);
    const tab2Wipe = makeAnim("smp-icon-color-wipe", 1800);

    const hiddenJump = makeAnim("smp-icon-jump", 2000);

    const elTab2 = makeMockElement({ x: 410, y: 48, animations: [tab2Jump, tab2Wipe] });
    const elTab1 = makeMockElement({
      x: 280,
      y: 48,
      animations: [tab1Jump, tab1Star, tab1Wipe, oneShot, unrelated],
    });
    const elHidden = makeMockElement({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      animations: [hiddenJump],
    });

    // Register out of screen order (tab2 before tab1) to prove screen position drives index.
    const unreg2 = coordinator.register(elTab2);
    const unreg1 = coordinator.register(elTab1);
    const unregHidden = coordinator.register(elHidden);

    const result = coordinator.syncNow();
    expect(result.size).toBe(2);

    // Tab 1 (leftmost) -> sequenceIndex 0
    expect(tab1Jump.startTime).toBe(computeSyncedStartTime(0, 2000, SYNC_STEP_MS));
    expect(tab1Star.startTime).toBe(computeSyncedStartTime(0, 2000, SYNC_STEP_MS));
    expect(tab1Wipe.startTime).toBe(computeSyncedStartTime(0, 1800, SYNC_STEP_MS));
    // One-shot and unrelated animations remain untouched
    expect(oneShot.startTime).toBe(12345);
    expect(unrelated.startTime).toBe(12345);

    // Tab 2 (right of Tab 1) -> sequenceIndex 1
    expect(tab2Jump.startTime).toBe(computeSyncedStartTime(1, 2000, SYNC_STEP_MS));
    expect(tab2Wipe.startTime).toBe(computeSyncedStartTime(1, 1800, SYNC_STEP_MS));

    // Hidden zero-size element was excluded
    expect(hiddenJump.startTime).toBe(12345);

    unreg1();
    unreg2();
    unregHidden();
    expect(coordinator.size).toBe(0);
  });

  it("re-indexes remaining icons when an icon unregisters", () => {
    const coordinator = new IconAnimationSyncCoordinator({ stepMs: 100 });
    const a1 = makeAnim("smp-icon-jump", 2000);
    const a2 = makeAnim("smp-icon-jump", 2000);
    const spy = vi.fn();

    const el1 = makeMockElement({ x: 30, y: 100, animations: [a1] });
    const el2 = makeMockElement({ x: 30, y: 130, animations: [a2] });

    const unreg1 = coordinator.register(el1);
    const unreg2 = coordinator.register(el2);
    coordinator.syncNow();
    expect(a1.startTime).toBe(-2000);
    expect(a2.startTime).toBe(-1900);

    unreg1();
    coordinator.syncNow();
    expect(a2.startTime).toBe(-2000);

    unreg2();
    spy();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(coordinator.size).toBe(0);
  });
});
