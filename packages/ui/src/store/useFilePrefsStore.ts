import { create } from "zustand";
import { usePumpStore } from "./usePumpStore.js";

/** What a click on a file in the explorer does. */
export type FileOpenMode = "tab" | "system";
/** What a click on a folder in the explorer does. */
export type FolderOpenMode = "expand" | "system";
/** Explicit actions available from the right-click menu. */
export type PathOpenAction = "open" | "openWith" | "reveal";

const STORAGE_KEY = "smp-file-prefs-v1";

interface DesktopFileBridge {
  readUiPref?: (key: string) => Promise<unknown>;
  writeUiPref?: (key: string, value: unknown) => Promise<{ ok: boolean }>;
  openPath?: (
    rootPath: string,
    relativePath: string,
    action: PathOpenAction,
  ) => Promise<{ ok: boolean; error?: string }>;
}

function getBridge(): DesktopFileBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { pumpDesktop?: DesktopFileBridge }).pumpDesktop;
}

interface StoredPrefs {
  defaultFileAction: FileOpenMode;
  defaultFolderAction: FolderOpenMode;
}

const DEFAULTS: StoredPrefs = {
  defaultFileAction: "tab",
  defaultFolderAction: "expand",
};

function sanitize(raw: unknown): Partial<StoredPrefs> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<StoredPrefs> = {};
  if (r.defaultFileAction === "tab" || r.defaultFileAction === "system") {
    out.defaultFileAction = r.defaultFileAction;
  }
  if (r.defaultFolderAction === "expand" || r.defaultFolderAction === "system") {
    out.defaultFolderAction = r.defaultFolderAction;
  }
  return out;
}

function loadInitial(): StoredPrefs {
  if (typeof window === "undefined") return { ...DEFAULTS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULTS, ...sanitize(JSON.parse(raw)) };
  } catch {
    // ignore
  }
  return { ...DEFAULTS };
}

function save(prefs: StoredPrefs): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore
    }
  }
  const bridge = getBridge();
  if (bridge?.writeUiPref) {
    void bridge.writeUiPref(STORAGE_KEY, prefs).catch(() => {});
  }
}

interface FilePrefsState extends StoredPrefs {
  fileSettingsOpen: boolean;
  setDefaultFileAction: (mode: FileOpenMode) => void;
  setDefaultFolderAction: (mode: FolderOpenMode) => void;
  setFileSettingsOpen: (open: boolean) => void;
}

export const useFilePrefsStore = create<FilePrefsState>((set, get) => ({
  ...loadInitial(),
  fileSettingsOpen: false,

  setDefaultFileAction(mode) {
    set({ defaultFileAction: mode });
    save({
      defaultFileAction: mode,
      defaultFolderAction: get().defaultFolderAction,
    });
  },

  setDefaultFolderAction(mode) {
    set({ defaultFolderAction: mode });
    save({
      defaultFileAction: get().defaultFileAction,
      defaultFolderAction: mode,
    });
  },

  setFileSettingsOpen(open) {
    set({ fileSettingsOpen: open });
  },
}));

/** Ask the desktop shell to open/reveal a project path. Returns false when unsupported or failed. */
export async function openProjectPathExternally(
  projectId: string,
  relativePath: string,
  action: PathOpenAction,
): Promise<boolean> {
  const project = usePumpStore.getState().projects.find((p) => p.id === projectId);
  const bridge = getBridge();
  if (!project || !bridge?.openPath) return false;
  try {
    const res = await bridge.openPath(project.rootPath, relativePath, action);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  const bridge = getBridge();
  if (bridge?.readUiPref) {
    void bridge
      .readUiPref(STORAGE_KEY)
      .then((diskVal) => {
        const parsed = sanitize(diskVal);
        if (Object.keys(parsed).length > 0) useFilePrefsStore.setState(parsed);
      })
      .catch(() => {});
  }
}
