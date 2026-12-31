import type { Session } from "@pump/shared";

/**
 * Resolves the conversations currently blocking a daemon relaunch.
 * Prefers exact `activeSessionIds` from the daemon when available, and falls back
 * to sessions with active statuses when connected to an older daemon build.
 */
export function getRelaunchWaitingSessions(
  sessions: readonly Session[],
  daemonActiveIds: readonly string[] | null,
): Session[] {
  if (daemonActiveIds) {
    if (daemonActiveIds.length === 0) return [];
    const byId = new Map<string, Session>();
    for (const s of sessions) byId.set(s.id, s);
    const matched: Session[] = [];
    for (const id of daemonActiveIds) {
      const s = byId.get(id);
      if (s) matched.push(s);
    }
    return matched;
  }
  return sessions.filter(
    (s) => s.status === "running" || s.status === "waiting_input",
  );
}

/**
 * Picks which waiting conversation to focus when the user clicks the "Scheduled" pill.
 * Cycles to the next waiting conversation if the currently active one is already in the list.
 */
export function pickNextWaitingSession(
  waitingSessions: readonly Session[],
  activeSessionId: string | null,
): Session | null {
  if (waitingSessions.length === 0) return null;
  if (!activeSessionId) return waitingSessions[0]!;
  const currentIdx = waitingSessions.findIndex((s) => s.id === activeSessionId);
  if (currentIdx === -1) return waitingSessions[0]!;
  return waitingSessions[(currentIdx + 1) % waitingSessions.length]!;
}

/** Hover tooltip explaining what a scheduled relaunch is waiting on. */
export function formatScheduledRelaunchTooltip(
  waitingSessions: readonly Session[],
  daemonActiveCount: number,
): string {
  if (waitingSessions.length === 1) {
    const only = waitingSessions[0]!;
    const suffix = only.status === "waiting_input" ? " (waiting for your input)" : "";
    return `Relaunch scheduled — waiting for:\n• ${only.title}${suffix}\n\nClick to jump to this conversation`;
  }
  if (waitingSessions.length > 1) {
    const lines = waitingSessions.slice(0, 6).map((s) => {
      const suffix = s.status === "waiting_input" ? " (waiting for your input)" : "";
      return `• ${s.title}${suffix}`;
    });
    if (waitingSessions.length > 6) {
      lines.push(`• +${waitingSessions.length - 6} more`);
    }
    return `Relaunch scheduled — waiting for ${waitingSessions.length} conversations:\n${lines.join("\n")}\n\nClick to jump to a waiting conversation`;
  }
  const n = Math.max(1, daemonActiveCount);
  return `Relaunch scheduled — waiting for ${n} active chat${n === 1 ? "" : "s"} to finish`;
}
