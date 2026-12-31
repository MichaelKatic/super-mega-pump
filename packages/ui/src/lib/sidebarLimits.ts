const HISTORY_LIMIT_OPTIONS = [1, 3, 5, 10, 25, 50, 100, 250] as const;

export function historyLimitOptionsWith(current: number): number[] {
  if (
    !Number.isFinite(current) ||
    current < 1 ||
    (HISTORY_LIMIT_OPTIONS as readonly number[]).includes(current)
  ) {
    return [...HISTORY_LIMIT_OPTIONS];
  }
  return [...HISTORY_LIMIT_OPTIONS, Math.round(current)].sort((a, b) => a - b);
}
