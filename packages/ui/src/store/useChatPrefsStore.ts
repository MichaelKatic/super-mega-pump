import { create } from "zustand";

const STORAGE_KEY = "smp:chat-prefs:v1";
/** Key in the desktop ui-prefs file; the Electron main process reads it too. */
export const DESKTOP_AUTOCORRECT_KEY = "chat.autoCorrectSpelling";

interface DesktopBridge {
  readUiPref?: (key: string) => Promise<unknown>;
  writeUiPref?: (key: string, value: unknown) => Promise<{ ok: boolean }>;
  onChatPrefsChanged?: (
    listener: (prefs: { autoCorrectSpelling: boolean }) => void,
  ) => () => void;
}

function bridge(): DesktopBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { pumpDesktop?: DesktopBridge }).pumpDesktop;
}

function loadLocal(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return Boolean((JSON.parse(raw) as { autoCorrectSpelling?: boolean }).autoCorrectSpelling);
  } catch {
    // ignore
  }
  return false;
}

function saveLocal(autoCorrectSpelling: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ autoCorrectSpelling }));
  } catch {
    // ignore
  }
}

interface ChatPrefsState {
  autoCorrectSpelling: boolean;
  setAutoCorrectSpelling: (on: boolean) => void;
}

export const useChatPrefsStore = create<ChatPrefsState>((set) => ({
  autoCorrectSpelling: loadLocal(),
  setAutoCorrectSpelling(on) {
    saveLocal(on);
    void bridge()?.writeUiPref?.(DESKTOP_AUTOCORRECT_KEY, on);
    set({ autoCorrectSpelling: on });
  },
}));

// Desktop: the ui-prefs file is the source of truth (the native right-click
// menu toggles it too), so sync from it on startup and on change events.
const b = bridge();
if (b?.readUiPref) {
  void b
    .readUiPref(DESKTOP_AUTOCORRECT_KEY)
    .then((v) => {
      if (typeof v === "boolean") {
        saveLocal(v);
        useChatPrefsStore.setState({ autoCorrectSpelling: v });
      }
    })
    .catch(() => {});
}
b?.onChatPrefsChanged?.((prefs) => {
  saveLocal(prefs.autoCorrectSpelling);
  useChatPrefsStore.setState({ autoCorrectSpelling: prefs.autoCorrectSpelling });
});
