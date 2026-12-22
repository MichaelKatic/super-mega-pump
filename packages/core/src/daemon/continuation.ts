import type { ProviderId } from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";

/**
 * A chat can be continued by a provider other than the one that owns its
 * `externalSessionId` (imported chats, or picking a Gemini model in a Claude chat).
 * Each provider's own CLI session id is kept separately: passing a Claude session
 * id to `agy --conversation` fails with "conversation not found".
 */
const PROVIDERS: ProviderId[] = ["claude", "codex", "agy", "ollama"];

export function continuationKey(sessionId: string, provider: ProviderId): string {
  return `pump_continuation_id:${sessionId}:${provider}`;
}

function legacyKey(sessionId: string): string {
  return `pump_continuation_id:${sessionId}`;
}

export function getContinuationId(
  store: PumpStore,
  sessionId: string,
  provider: ProviderId,
): string | null {
  const v = store.getSetting(continuationKey(sessionId, provider));
  if (v) return v;
  // The pre-per-provider single key was written by the Claude continuation path.
  if (provider === "claude") return store.getSetting(legacyKey(sessionId)) || null;
  return null;
}

export function setContinuationId(
  store: PumpStore,
  sessionId: string,
  provider: ProviderId,
  externalSessionId: string,
): void {
  store.setSetting(continuationKey(sessionId, provider), externalSessionId);
}

export function getAllContinuationIds(
  store: PumpStore,
  sessionId: string,
): Partial<Record<ProviderId, string>> {
  const out: Partial<Record<ProviderId, string>> = {};
  for (const p of PROVIDERS) {
    const id = getContinuationId(store, sessionId, p);
    if (id) out[p] = id;
  }
  return out;
}

export function clearContinuationIds(store: PumpStore, sessionId: string): void {
  store.setSetting(legacyKey(sessionId), "");
  for (const p of PROVIDERS) store.setSetting(continuationKey(sessionId, p), "");
}
