import type {
  JournalEvent,
  ModelCatalogEntry,
  ModelRoutingInfo,
  ProviderId,
} from "@pump/shared";
import type { WorkGroupDisplayItem } from "./workGroups.js";

export interface LiveActivityState {
  label: string;
  model?: string | null;
  startedAt: number;
  candidates?: ProviderId[];
  routing?: ModelRoutingInfo;
}

export interface LiveActivityDisplay {
  show: boolean;
  provider: ProviderId | undefined;
  model: string | undefined;
  label: string;
  startedAt: number | undefined;
  candidates?: ProviderId[];
  routing?: ModelRoutingInfo;
}

/**
 * Finds the most recent model and provider recorded in a session's events
 * (scanning backwards so cross-provider turns show the actual active brand).
 */
export function findLatestSessionModelAndProvider(
  events: JournalEvent[],
): { model?: string; provider?: ProviderId } {
  let model: string | undefined;
  let provider: ProviderId | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    const p = events[i]?.payload;
    if (!p) continue;
    if (!model && typeof p.model === "string" && p.model.trim()) {
      model = p.model.trim();
    }
    if (!provider && typeof p.provider === "string" && p.provider.trim()) {
      provider = p.provider.trim() as ProviderId;
    }
    if (model && provider) break;
  }
  return { model, provider };
}

/**
 * Returns the timestamp of the current turn's start (latest `session_started`
 * at/after the last `user_message`, or the `user_message` itself), so a reload
 * or cleared activity entry still shows a sane elapsed duration.
 */
export function findCurrentTurnStartedAt(
  events: JournalEvent[],
): number | undefined {
  let lastUserIdx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type === "user_message") {
      lastUserIdx = i;
      break;
    }
  }
  if (lastUserIdx < 0) return undefined;
  for (let i = events.length - 1; i >= lastUserIdx; i--) {
    const ev = events[i];
    if (ev?.type === "session_started" && typeof ev.createdAt === "number") {
      return ev.createdAt;
    }
  }
  return events[lastUserIdx]?.createdAt;
}

/**
 * Returns true when the last visible item is a `tool_group`, or when the
 * preceding `tool_group` still has an unfinished tool call and is only followed
 * by non-blocking cards such as a `chat_ref` emitted mid-tool.
 */
export function hasActiveTrailingToolGroup(
  visibleItems: Array<{ kind: string } | WorkGroupDisplayItem>,
): boolean {
  const last = visibleItems[visibleItems.length - 1];
  if (!last) return false;
  if (last.kind === "tool_group") return true;
  for (let i = visibleItems.length - 1; i >= 0; i--) {
    const item = visibleItems[i]!;
    if (item.kind === "chat_ref") continue;
    if (item.kind === "tool_group") {
      const group = item as WorkGroupDisplayItem;
      return group.entries.some(
        (e) => e.kind === "tool" && e.result === undefined,
      );
    }
    break;
  }
  return false;
}

/**
 * Resolves the fallback model, provider, label, and start timestamp for the
 * live activity indicator so a missing in-memory `liveActivity` never snaps
 * back to a bare "Thinking..." row with the session's default Claude icon when
 * another model/provider is actually running.
 */
export function resolveLiveActivityDisplay(params: {
  sessionStatus?: string;
  sessionProvider?: ProviderId;
  sessionUpdatedAt?: number;
  liveActivity?: LiveActivityState;
  lastSessionModel?: string;
  selectedModelId?: string;
  modelCatalog: ModelCatalogEntry[];
  events: JournalEvent[];
  visibleItems: Array<{ kind: string } | WorkGroupDisplayItem>;
}): LiveActivityDisplay {
  const {
    sessionStatus,
    sessionProvider,
    sessionUpdatedAt,
    liveActivity,
    lastSessionModel,
    selectedModelId,
    modelCatalog,
    events,
    visibleItems,
  } = params;

  const latestFromEvents = findLatestSessionModelAndProvider(events);
  const pickedFromComposer =
    selectedModelId && selectedModelId !== "auto"
      ? modelCatalog.find((m) => m.id === selectedModelId)?.displayName
      : undefined;

  const resolvedModel =
    liveActivity?.model ||
    lastSessionModel ||
    latestFromEvents.model ||
    pickedFromComposer ||
    undefined;

  const resolvedProvider = latestFromEvents.provider ?? sessionProvider;

  const show =
    sessionStatus === "running" && !hasActiveTrailingToolGroup(visibleItems);

  const label =
    liveActivity?.label ??
    (resolvedModel ? `Thinking · ${resolvedModel}` : "Thinking...");

  const startedAt =
    liveActivity?.startedAt ??
    findCurrentTurnStartedAt(events) ??
    sessionUpdatedAt;

  return {
    show,
    provider: resolvedProvider,
    model: resolvedModel,
    label,
    startedAt,
    candidates: liveActivity?.candidates,
    routing: liveActivity?.routing,
  };
}
