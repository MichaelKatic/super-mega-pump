import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefCallback,
} from "react";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export interface ScreenPoint {
  id: number;
  x: number;
  y: number;
}

export interface ScreenGridIndex {
  verticalIndex: number;
  horizontalIndex: number;
  /** Combined sequence index driving the screen-space animation wave. */
  sequenceIndex: number;
}

export interface ScreenIndexOptions {
  /** Max vertical distance (px) from a row's anchor to share the same vertical index. */
  rowTolerancePx?: number;
  /** Max horizontal distance (px) from a column's anchor to share the same horizontal index. */
  colTolerancePx?: number;
}

/** Half a standard sidebar row (~28px): groups tabs/headers on the same line, separates stacked rows. */
export const SYNC_ROW_TOLERANCE_PX = 14;
/** Accommodates sidebar folder/side-chat indentation (~14-50px) while keeping separate panes distinct. */
export const SYNC_COL_TOLERANCE_PX = 56;
/** Phase lag (ms) between consecutive screen-space sequence indices. */
export const SYNC_STEP_MS = 120;

const SYNCED_ANIMATION_NAMES = new Set([
  "smp-icon-jump",
  "smp-star-spin",
  "smp-icon-color-wipe",
]);

const FALLBACK_RESYNC_INTERVAL_MS = 350;

/**
 * Maps screen-space points into discrete vertical (top-to-bottom) and horizontal
 * (left-to-right) indices, then combines them into a normalized sequence index so
 * animations flow smoothly across rows and columns in unison.
 *
 * Points on the same vertical row never share a horizontal index even if they sit
 * closer than `colTolerancePx`, ensuring narrow horizontal rows (e.g. cramped tabs)
 * always progress left-to-right.
 */
export function indexScreenPoints(
  points: readonly ScreenPoint[],
  opts?: ScreenIndexOptions,
): Map<number, ScreenGridIndex> {
  const result = new Map<number, ScreenGridIndex>();
  if (points.length === 0) return result;

  const rowTolerance = opts?.rowTolerancePx ?? SYNC_ROW_TOLERANCE_PX;
  const colTolerance = opts?.colTolerancePx ?? SYNC_COL_TOLERANCE_PX;

  // 1. Assign vertical (row) indices top-to-bottom.
  const byY = [...points].sort((a, b) => a.y - b.y || a.x - b.x || a.id - b.id);
  const verticalIndex = new Map<number, number>();
  let currentRow = 0;
  let rowAnchorY = byY[0]!.y;
  for (let i = 0; i < byY.length; i++) {
    const pt = byY[i]!;
    if (i > 0 && pt.y - rowAnchorY > rowTolerance) {
      currentRow += 1;
      rowAnchorY = pt.y;
    }
    verticalIndex.set(pt.id, currentRow);
  }

  // 2. Assign horizontal (column) indices left-to-right.
  const byX = [...points].sort((a, b) => a.x - b.x || a.y - b.y || a.id - b.id);
  const horizontalIndex = new Map<number, number>();
  let currentCol = 0;
  let colAnchorX = byX[0]!.x;
  let colRows = new Set<number>([verticalIndex.get(byX[0]!.id)!]);
  horizontalIndex.set(byX[0]!.id, 0);

  for (let i = 1; i < byX.length; i++) {
    const pt = byX[i]!;
    const vIdx = verticalIndex.get(pt.id)!;
    if (pt.x - colAnchorX > colTolerance || colRows.has(vIdx)) {
      currentCol += 1;
      colAnchorX = pt.x;
      colRows = new Set([vIdx]);
    } else {
      colRows.add(vIdx);
    }
    horizontalIndex.set(pt.id, currentCol);
  }

  // 3. Combine vertical + horizontal index and normalize so the earliest visible
  //    icon(s) start at 0 (prevents unrelated regions from shifting existing phases).
  let minRaw = Infinity;
  for (const pt of points) {
    const raw = verticalIndex.get(pt.id)! + horizontalIndex.get(pt.id)!;
    if (raw < minRaw) minRaw = raw;
  }

  for (const pt of points) {
    const v = verticalIndex.get(pt.id)!;
    const h = horizontalIndex.get(pt.id)!;
    result.set(pt.id, {
      verticalIndex: v,
      horizontalIndex: h,
      sequenceIndex: v + h - minRaw,
    });
  }

  return result;
}

/**
 * Computes a shared-timeline `Animation.startTime` (always in `[-durationMs, 0)`)
 * so that all looping icons stay phase-locked to `document.timeline` with `stepMs`
 * lag per sequence index and are immediately active even at `t = 0`.
 */
export function computeSyncedStartTime(
  sequenceIndex: number,
  durationMs: number,
  stepMs: number = SYNC_STEP_MS,
): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  const rawOffset = sequenceIndex * stepMs;
  const modOffset = ((rawOffset % durationMs) + durationMs) % durationMs;
  return modOffset - durationMs;
}

function isElementVisibleOnScreen(el: HTMLElement, rect: DOMRect): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (typeof window !== "undefined") {
    if (
      rect.bottom <= 0 ||
      rect.top >= window.innerHeight ||
      rect.right <= 0 ||
      rect.left >= window.innerWidth
    ) {
      return false;
    }
  }

  // Exclude icons scrolled outside an overflow-clipped ancestor (e.g. off-screen
  // sidebar rows or horizontally scrolled tabs) so they don't skew visible indices.
  let parent = el.parentElement;
  while (
    parent &&
    typeof document !== "undefined" &&
    parent !== document.body &&
    parent !== document.documentElement
  ) {
    const overflowsY = parent.scrollHeight > parent.clientHeight + 1;
    const overflowsX = parent.scrollWidth > parent.clientWidth + 1;
    if ((overflowsY || overflowsX) && typeof window !== "undefined") {
      const style = window.getComputedStyle(parent);
      const clipsY =
        overflowsY &&
        (style.overflowY === "hidden" ||
          style.overflowY === "auto" ||
          style.overflowY === "scroll" ||
          style.overflowY === "clip");
      const clipsX =
        overflowsX &&
        (style.overflowX === "hidden" ||
          style.overflowX === "auto" ||
          style.overflowX === "scroll" ||
          style.overflowX === "clip");
      if (clipsY || clipsX) {
        const parentRect = parent.getBoundingClientRect();
        if (clipsY && (rect.bottom <= parentRect.top || rect.top >= parentRect.bottom)) {
          return false;
        }
        if (clipsX && (rect.right <= parentRect.left || rect.left >= parentRect.right)) {
          return false;
        }
      }
    }
    parent = parent.parentElement;
  }

  return true;
}

function applySyncedAnimations(
  el: HTMLElement,
  sequenceIndex: number,
  stepMs: number,
): void {
  if (typeof el.getAnimations !== "function") return;
  const animations = el.getAnimations({ subtree: true });
  for (const anim of animations) {
    const cssAnim = anim as CSSAnimation;
    if (!cssAnim.animationName || !SYNCED_ANIMATION_NAMES.has(cssAnim.animationName)) {
      continue;
    }
    const timing = anim.effect?.getComputedTiming?.();
    if (!timing || timing.iterations !== Infinity) continue;
    const duration = typeof timing.duration === "number" ? timing.duration : 0;
    if (duration <= 0) continue;
    if (!anim.timeline) continue;
    const targetStartTime = computeSyncedStartTime(sequenceIndex, duration, stepMs);
    const currentStart = typeof anim.startTime === "number" ? anim.startTime : null;
    if (currentStart === null || Math.abs(currentStart - targetStartTime) > 0.5) {
      anim.startTime = targetStartTime;
    }
  }
}

export class IconAnimationSyncCoordinator {
  private nextId = 1;
  private entries = new Map<number, HTMLElement>();
  private rafId: number | null = null;
  private microtaskQueued = false;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private listenersAttached = false;
  private readonly stepMs: number;
  private readonly indexOpts?: ScreenIndexOptions;

  constructor(opts?: ScreenIndexOptions & { stepMs?: number }) {
    this.stepMs = opts?.stepMs ?? SYNC_STEP_MS;
    this.indexOpts = opts;
  }

  private readonly handleLayoutEvent = (): void => {
    this.scheduleSync();
  };

  private readonly handleVisibilityChange = (): void => {
    if (typeof document !== "undefined" && !document.hidden) {
      this.scheduleSync();
    }
  };

  private attachListeners(): void {
    if (this.listenersAttached || typeof window === "undefined") return;
    this.listenersAttached = true;
    window.addEventListener("resize", this.handleLayoutEvent, { passive: true });
    window.addEventListener("scroll", this.handleLayoutEvent, {
      capture: true,
      passive: true,
    });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibilityChange);
    }
    this.intervalId = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      this.scheduleSync();
    }, FALLBACK_RESYNC_INTERVAL_MS);
  }

  private detachListeners(): void {
    if (!this.listenersAttached || typeof window === "undefined") return;
    this.listenersAttached = false;
    window.removeEventListener("resize", this.handleLayoutEvent);
    window.removeEventListener("scroll", this.handleLayoutEvent, { capture: true });
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  register(el: HTMLElement): () => void {
    const id = this.nextId++;
    this.entries.set(id, el);
    if (this.entries.size === 1) {
      this.attachListeners();
    }
    this.scheduleImmediateSync();

    return () => {
      if (!this.entries.delete(id)) return;
      if (this.entries.size === 0) {
        this.detachListeners();
      } else {
        this.scheduleImmediateSync();
      }
    };
  }

  /**
   * Coalesced pre-paint sync (used on mount/unmount/state changes) so newly
   * animating icons lock onto the shared wave before the browser's first paint.
   */
  scheduleImmediateSync(): void {
    if (this.entries.size === 0 || this.microtaskQueued) return;
    if (typeof queueMicrotask !== "function") {
      this.scheduleSync();
      return;
    }
    this.microtaskQueued = true;
    queueMicrotask(() => {
      this.microtaskQueued = false;
      if (this.entries.size > 0) {
        this.syncNow();
      }
    });
  }

  scheduleSync(): void {
    if (this.entries.size === 0 || this.rafId !== null) return;
    if (typeof requestAnimationFrame !== "function") {
      this.syncNow();
      return;
    }
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.syncNow();
    });
  }

  /**
   * Maps all visible registered icons to screen space, computes their vertical &
   * horizontal indices, and synchronizes all matching CSS animations in each icon's
   * subtree to the shared timeline.
   */
  syncNow(): Map<number, ScreenGridIndex> {
    if (this.entries.size === 0) return new Map();

    // Measure all positions first (single layout read phase before any writes).
    const points: ScreenPoint[] = [];
    for (const [id, el] of this.entries) {
      if (!el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      if (!isElementVisibleOnScreen(el, rect)) continue;
      points.push({
        id,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      });
    }

    const indexed = indexScreenPoints(points, this.indexOpts);
    for (const [id, gridIdx] of indexed) {
      const el = this.entries.get(id);
      if (!el) continue;
      applySyncedAnimations(el, gridIdx.sequenceIndex, this.stepMs);
    }

    return indexed;
  }

  get size(): number {
    return this.entries.size;
  }

  dispose(): void {
    this.entries.clear();
    this.detachListeners();
  }
}

export const iconAnimationSync = new IconAnimationSyncCoordinator();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    iconAnimationSync.dispose();
  });
}

/**
 * Registers an icon's non-transformed wrapper element with the global screen-space
 * animation coordinator while `active` is true. Pass a `syncKey` when inner
 * animations may be added/removed while staying active (e.g. unread -> working,
 * or starring a working chat).
 */
export function useSyncedIconAnimation(
  active: boolean,
  syncKey?: string,
): RefCallback<HTMLElement> {
  const nodeRef = useRef<HTMLElement | null>(null);
  const unregisterRef = useRef<(() => void) | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  const refCallback = useCallback((node: HTMLElement | null) => {
    if (nodeRef.current === node) return;
    unregisterRef.current?.();
    unregisterRef.current = null;
    nodeRef.current = node;
    if (node && activeRef.current) {
      unregisterRef.current = iconAnimationSync.register(node);
    }
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (active) {
      const node = nodeRef.current;
      if (node && !unregisterRef.current) {
        unregisterRef.current = iconAnimationSync.register(node);
      } else if (node) {
        iconAnimationSync.scheduleImmediateSync();
      }
    } else {
      unregisterRef.current?.();
      unregisterRef.current = null;
    }
  }, [active, syncKey]);

  useIsomorphicLayoutEffect(() => {
    return () => {
      unregisterRef.current?.();
      unregisterRef.current = null;
    };
  }, []);

  return refCallback;
}
