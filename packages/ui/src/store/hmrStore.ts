import {
  create,
  type StateCreator,
  type StoreApi,
  type UseBoundStore,
} from "zustand";

type HotStoreRegistry = Record<string, UseBoundStore<StoreApi<unknown>>>;

function getHotRegistry(): HotStoreRegistry | null {
  if (typeof window === "undefined") return null;
  const w = window as Window & { __smpHmrStores?: HotStoreRegistry };
  if (!w.__smpHmrStores) {
    w.__smpHmrStores = {};
  }
  return w.__smpHmrStores;
}

/**
 * Creates a Zustand store that preserves its single instance across Vite HMR.
 *
 * Without this, an HMR reload of a store module creates a brand-new Zustand
 * instance with empty/initial state (e.g. `transport: null`), which can leave
 * some components (such as Sidebar) subscribed to one store instance while
 * other components (such as WorkspaceTabs/SessionCanvas) subscribe to another.
 *
 * When `isHot` is true (Vite dev HMR only — never in production or unit tests),
 * re-evaluating the module reuses the existing store instance, preserves all
 * live state, initializes any newly added state keys, and hot-swaps action
 * methods so updated handlers take effect immediately.
 */
export function createHmrStore<T extends object>(
  key: string,
  initializer: StateCreator<T, [], []>,
  isHot: boolean,
): UseBoundStore<StoreApi<T>> {
  const registry = isHot ? getHotRegistry() : null;
  const existing = registry?.[key] as UseBoundStore<StoreApi<T>> | undefined;
  if (existing) {
    const fresh = initializer(existing.setState, existing.getState, existing);
    const current = existing.getState();
    const patch: Partial<T> = {};
    for (const [k, v] of Object.entries(fresh)) {
      if (typeof v === "function" || !(k in current)) {
        (patch as Record<string, unknown>)[k] = v;
      }
    }
    existing.setState(patch);
    return existing;
  }
  const store = create<T>(initializer);
  if (registry) {
    registry[key] = store as UseBoundStore<StoreApi<unknown>>;
  }
  return store;
}
