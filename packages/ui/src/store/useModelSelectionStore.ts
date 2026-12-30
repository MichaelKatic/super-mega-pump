import { create } from "zustand";

const STORAGE_KEY = "smp:model-selection:v1";

export type ModelSelectionScope = "all" | "chat";

interface Persisted {
  scope: ModelSelectionScope;
  globalModelId: string;
  perChat: Record<string, string>;
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Persisted>;
      return {
        scope: p.scope === "chat" ? "chat" : "all",
        globalModelId: typeof p.globalModelId === "string" ? p.globalModelId : "auto",
        perChat: p.perChat && typeof p.perChat === "object" ? p.perChat : {},
      };
    }
  } catch {
    // ignore
  }
  return { scope: "all", globalModelId: "auto", perChat: {} };
}

function save(s: Persisted): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // ignore
  }
}

interface State extends Persisted {
  setScope: (scope: ModelSelectionScope) => void;
  /** Applies the choice per the current scope (global, or for `chatKey`). */
  select: (chatKey: string, modelId: string) => void;
}

export const useModelSelectionStore = create<State>((set, get) => ({
  ...load(),
  setScope(scope) {
    const { globalModelId, perChat } = get();
    save({ scope, globalModelId, perChat });
    set({ scope });
  },
  select(chatKey, modelId) {
    const { scope, globalModelId, perChat } = get();
    const next =
      scope === "all"
        ? { scope, globalModelId: modelId, perChat }
        : { scope, globalModelId, perChat: { ...perChat, [chatKey]: modelId } };
    save(next);
    set(next);
  },
}));
