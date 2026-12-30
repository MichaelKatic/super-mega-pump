import { create } from "zustand";

const STORAGE_KEY = "smp:background-panel-scope:v1";

export type BackgroundScope = "all" | "chat";

function load(): BackgroundScope {
  try {
    return localStorage.getItem(STORAGE_KEY) === "all" ? "all" : "chat";
  } catch {
    return "chat";
  }
}

interface State {
  /** One app-wide choice: every chat's Background panel shows the same scope. */
  scope: BackgroundScope;
  setScope: (scope: BackgroundScope) => void;
}

export const useBackgroundPanelStore = create<State>((set) => ({
  scope: load(),
  setScope: (scope) => {
    try {
      localStorage.setItem(STORAGE_KEY, scope);
    } catch {
      // ignore
    }
    set({ scope });
  },
}));
