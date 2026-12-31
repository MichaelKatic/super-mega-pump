export interface WorkGroupToolItem {
  kind: "tool";
  key: string;
  toolName: string;
  input: unknown;
  result?: string;
  isError?: boolean;
  startedAt?: number;
  finishedAt?: number;
  model?: string;
  provider?: string;
}

export interface WorkGroupNoteItem {
  kind: "note";
  key: string;
  seq?: number;
  text: string;
  thinking?: string;
  model?: string;
  provider?: string;
}

export type WorkGroupEntry = WorkGroupToolItem | WorkGroupNoteItem;

export interface WorkGroupDisplayItem {
  kind: "tool_group";
  key: string;
  entries: WorkGroupEntry[];
}

interface AssistantLikeItem {
  kind: "assistant";
  key: string;
  seq?: number;
  text: string;
  thinking?: string;
  model?: string;
  provider?: string;
  backgroundProcess?: unknown;
}

type GroupableItem =
  | WorkGroupToolItem
  | AssistantLikeItem
  | { kind: string; key: string };

function isMidTurnAssistant(item: GroupableItem): item is AssistantLikeItem {
  return item.kind === "assistant" && !(item as AssistantLikeItem).backgroundProcess;
}

function modelsConflict(
  a: { provider?: string; model?: string } | undefined,
  b: { provider?: string; model?: string } | undefined,
): boolean {
  if (!a || !b) return false;
  if (a.provider && b.provider && a.provider !== b.provider) return true;
  if (a.model && b.model && a.model !== b.model) return true;
  return false;
}

/**
 * Returns true if a tool item appears later in the same turn (before any user
 * message, question, approval, error, or background-process card).
 */
function hasFollowingToolInTurn<T extends GroupableItem>(
  items: T[],
  startIndex: number,
): WorkGroupToolItem | null {
  for (let j = startIndex; j < items.length; j++) {
    const next = items[j]!;
    if (next.kind === "tool") return next as WorkGroupToolItem;
    if (isMidTurnAssistant(next)) continue;
    // Hit a turn boundary (user, question, approval, error, backgroundProcess, etc.)
    return null;
  }
  return null;
}

/**
 * Groups consecutive tool calls AND any mid-turn assistant status notes that
 * precede further tool calls in the same turn into a single collapsible
 * `tool_group` ("Work done"), while keeping the final assistant response and
 * interactive cards outside.
 *
 * Splits into a separate `tool_group` if the provider or model changes mid-turn
 * (e.g. after automatic heavy-analysis escalation).
 */
export function groupConsecutiveTools<T extends GroupableItem>(
  items: T[],
): Array<T | WorkGroupDisplayItem> {
  const out: Array<T | WorkGroupDisplayItem> = [];
  let currentEntries: WorkGroupEntry[] = [];

  const lastEntryWithModel = (): { provider?: string; model?: string } | undefined => {
    for (let k = currentEntries.length - 1; k >= 0; k--) {
      const e = currentEntries[k]!;
      if (e.provider || e.model) return e;
    }
    return undefined;
  };

  const flushGroup = () => {
    if (currentEntries.length === 0) return;
    out.push({
      kind: "tool_group",
      key: `tool-group-${currentEntries[0]!.key}`,
      entries: currentEntries,
    });
    currentEntries = [];
  };

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;

    if (item.kind === "tool") {
      const tool = item as WorkGroupToolItem;
      if (modelsConflict(lastEntryWithModel(), tool)) {
        flushGroup();
      }
      currentEntries.push(tool);
      continue;
    }

    if (isMidTurnAssistant(item)) {
      const nextTool = hasFollowingToolInTurn(items, i + 1);
      if (nextTool) {
        const ref = lastEntryWithModel();
        if (modelsConflict(ref, item) || modelsConflict(ref, nextTool)) {
          flushGroup();
        }
        currentEntries.push({
          kind: "note",
          key: item.key,
          seq: item.seq,
          text: item.text,
          thinking: item.thinking,
          model: item.model,
          provider: item.provider,
        });
        continue;
      }
    }

    flushGroup();
    out.push(item);
  }

  flushGroup();
  return out;
}
