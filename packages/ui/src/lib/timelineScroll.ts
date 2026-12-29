export interface ScrollAnchorCandidate {
  key: string;
  /** Element's `getBoundingClientRect().top - container.getBoundingClientRect().top` */
  offsetTop: number;
}

/**
 * Returns true when `nextKeys` has prepended older items ahead of `prevHeadKeys`
 * (the previous head item is no longer at index 0, and at least one previous
 * head key now appears further down in `nextKeys`).
 */
export function isPrependTransition(
  prevHeadKeys: readonly string[],
  nextKeys: readonly string[],
): boolean {
  if (prevHeadKeys.length === 0 || nextKeys.length === 0) return false;
  if (prevHeadKeys[0] === nextKeys[0]) return false;
  for (const k of prevHeadKeys) {
    const idx = nextKeys.indexOf(k);
    if (idx > 0) return true;
  }
  return false;
}

/**
 * Computes the `scrollTop` delta needed after a prepend commit so the first
 * surviving anchored element stays at the exact same pixel offset from the
 * scroll container's top edge.
 */
export function computePrependScrollDelta(
  anchors: readonly ScrollAnchorCandidate[],
  measureOffsetTop: (key: string) => number | null,
): number | null {
  for (const anchor of anchors) {
    const newOffset = measureOffsetTop(anchor.key);
    if (newOffset !== null) {
      return newOffset - anchor.offsetTop;
    }
  }
  return null;
}

/**
 * Decides whether a timeline commit should auto-scroll to the bottom.
 * Never scrolls to the bottom when older messages were prepended (or when the
 * tail message key did not change).
 */
export function shouldAutoScrollToBottom(input: {
  isNewSession: boolean;
  wasPrepend: boolean;
  prevTailKey: string | null;
  nextTailKey: string | null;
  distanceFromBottom: number;
  pinThresholdPx?: number;
}): boolean {
  if (input.isNewSession) return true;
  if (input.wasPrepend) return false;
  if (!input.nextTailKey || input.nextTailKey === input.prevTailKey) {
    return false;
  }
  return input.distanceFromBottom < (input.pinThresholdPx ?? 140);
}
