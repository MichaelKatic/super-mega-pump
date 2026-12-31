import type { ManagedProcess } from "@pump/shared";
import { createHmrStore } from "./hmrStore.js";

const STORAGE_KEY = "smp:background-panel-scope:v1";

export type BackgroundScope = "all" | "chat";

export interface TemporaryBackgroundProcess {
  process: ManagedProcess;
  /** Cached output logs from before the process was closed, when available. */
  logs?: string;
  /** Chat session that surfaced this closed process; cleared on chat switch. */
  forSessionId: string;
}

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
  /** Process ID most recently focused from a chat's "Started background process" message. */
  focusedProcessId: string | null;
  focusNonce: number;
  /** Closed process shown temporarily in the Background panel until switching chats or closing it. */
  temporaryProcess: TemporaryBackgroundProcess | null;
  focusProcess: (processId: string, temp?: TemporaryBackgroundProcess | null) => void;
  dismissTemporaryProcess: (processId?: string) => void;
  clearTemporaryForSession: (nextSessionId: string | null) => void;
}

export const useBackgroundPanelStore = createHmrStore<State>("backgroundPanel", (set) => ({
  scope: load(),
  setScope: (scope) => {
    try {
      localStorage.setItem(STORAGE_KEY, scope);
    } catch {
      // ignore
    }
    set({ scope });
  },
  focusedProcessId: null,
  focusNonce: 0,
  temporaryProcess: null,
  focusProcess: (processId, temp = null) =>
    set((state) => ({
      focusedProcessId: processId,
      focusNonce: state.focusNonce + 1,
      temporaryProcess: temp,
    })),
  dismissTemporaryProcess: (processId) =>
    set((state) => {
      if (!state.temporaryProcess) return state;
      if (processId && state.temporaryProcess.process.id !== processId) return state;
      return {
        temporaryProcess: null,
        focusedProcessId:
          state.focusedProcessId === state.temporaryProcess.process.id
            ? null
            : state.focusedProcessId,
      };
    }),
  clearTemporaryForSession: (nextSessionId) =>
    set((state) => {
      if (!state.temporaryProcess) return state;
      if (state.temporaryProcess.forSessionId === nextSessionId) return state;
      return {
        temporaryProcess: null,
        focusedProcessId:
          state.focusedProcessId === state.temporaryProcess.process.id
            ? null
            : state.focusedProcessId,
      };
    }),
}), Boolean(import.meta.hot));
