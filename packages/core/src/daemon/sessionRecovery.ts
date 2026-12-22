import type { JournalEvent, ProviderId, Session } from "@pump/shared";
import {
  loadTranscriptMessages,
  normalizeForMatch,
  type ScraperRoots,
  type TranscriptMessage,
} from "../collector/multiToolCollector.js";
import type { PumpStore } from "../db/repositories.js";
import { getAllContinuationIds } from "./continuation.js";

/**
 * Pure matcher: given what Pump has journaled for a chat and the provider's own
 * transcript, return the assistant messages that were produced after the last
 * user message but never made it into Pump's journal (daemon stopped mid-turn).
 *
 * Deliberately conservative:
 * - only assistant text is recovered (user messages Pump sent are already in
 *   the journal; synthetic resume prompts must not be re-imported);
 * - if the last Pump user message can't be located in the transcript, nothing
 *   is returned rather than guessing.
 */
export function findMissingAssistantMessages(
  pumpEvents: JournalEvent[],
  external: TranscriptMessage[],
): string[] {
  const pump = pumpEvents.filter(
    (e) => e.type === "user_message" || e.type === "assistant_message",
  );
  let lastUserIdx = -1;
  for (let i = pump.length - 1; i >= 0; i--) {
    if (pump[i]!.type === "user_message" && String(pump[i]!.payload.text ?? "").trim()) {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return [];
  const anchorText = normalizeForMatch(String(pump[lastUserIdx]!.payload.text));

  // Collapse adjacent duplicates (Codex logs user text twice).
  const ext: TranscriptMessage[] = [];
  for (const m of external) {
    const prev = ext[ext.length - 1];
    if (
      prev &&
      prev.role === m.role &&
      normalizeForMatch(prev.text) === normalizeForMatch(m.text)
    ) {
      continue;
    }
    ext.push(m);
  }

  let anchorIdx = -1;
  for (let i = ext.length - 1; i >= 0; i--) {
    const m = ext[i]!;
    if (m.role !== "user") continue;
    const t = normalizeForMatch(m.text);
    // Providers may wrap the prompt (preambles, attachment notes), so allow containment.
    if (t === anchorText || (anchorText && t.includes(anchorText)) || (t && anchorText.includes(t))) {
      anchorIdx = i;
      break;
    }
  }
  if (anchorIdx < 0) return [];

  const have = new Map<string, number>();
  for (const e of pump.slice(lastUserIdx + 1)) {
    if (e.type !== "assistant_message") continue;
    const key = normalizeForMatch(String(e.payload.text ?? ""));
    have.set(key, (have.get(key) ?? 0) + 1);
  }

  const missing: string[] = [];
  for (const m of ext.slice(anchorIdx + 1)) {
    if (m.role !== "assistant" || !m.text.trim()) continue;
    const key = normalizeForMatch(m.text);
    const n = have.get(key) ?? 0;
    if (n > 0) {
      have.set(key, n - 1);
      continue;
    }
    missing.push(m.text);
  }
  return missing;
}

/** Candidate (provider, id) pairs whose transcript may hold this chat's latest turn. */
export function transcriptCandidates(
  session: Session,
  continuationIds: Partial<Record<ProviderId, string>>,
): Array<{ provider: ProviderId; id: string }> {
  const out: Array<{ provider: ProviderId; id: string }> = [];
  for (const [provider, id] of Object.entries(continuationIds) as Array<[ProviderId, string]>) {
    if (id) out.push({ provider, id });
  }
  const isImported = session.originTool !== "pump" && session.originTool !== "claude_code";
  if (session.externalSessionId && !isImported) {
    out.push({ provider: session.provider, id: session.externalSessionId });
  }
  return out;
}

/**
 * Append assistant messages found in the provider's own log but missing from
 * Pump's journal. Returns the appended events (caller broadcasts them).
 */
export async function recoverSessionFromTranscript(
  store: PumpStore,
  sessionId: string,
  roots?: ScraperRoots,
): Promise<JournalEvent[]> {
  const session = store.getSession(sessionId);
  if (!session) return [];
  const continuationIds = getAllContinuationIds(store, sessionId);

  // Try each provider's transcript; the matcher only returns messages that follow
  // the chat's last user message, so a transcript from an older turn yields nothing.
  for (const cand of transcriptCandidates(session, continuationIds)) {
    let messages: TranscriptMessage[] | null = null;
    try {
      messages = await loadTranscriptMessages(cand.provider, cand.id, session.cwd, roots);
    } catch {
      messages = null;
    }
    if (!messages || messages.length === 0) continue;

    const missing = findMissingAssistantMessages(store.getEvents(sessionId), messages);
    if (missing.length === 0) continue;
    const appended: JournalEvent[] = [];
    for (const text of missing) {
      appended.push(
        store.appendEvent(sessionId, "assistant_message", {
          text,
          provider: cand.provider,
          recoveredFromTranscript: true,
        }),
      );
    }
    return appended;
  }
  return [];
}
