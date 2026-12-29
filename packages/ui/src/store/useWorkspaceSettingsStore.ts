import { create } from "zustand";
import type { PumpTransport } from "@pump/shared";

export interface ProjectLogoCandidate {
  id: string;
  label: string;
  sourcePath: string;
  dataUrl: string;
}

export interface SavedCommand {
  commandLine: string;
  label: string;
  category: "server" | "test" | "build" | "other";
}

export interface ProjectLogoState {
  selectedLogoDataUrl: string | null;
  selectedLogoId: string | null;
  candidates: ProjectLogoCandidate[];
}

const PREFS_KEY = "smp:workspace-settings:v1";
const LOGOS_CACHE_KEY = "smp:project-logos-cache:v1";

interface PersistedWorkspacePrefs {
  showProjectLogos: boolean;
  monochromeLogos: boolean;
  invertedLogosByProject: Record<string, boolean>;
  starredRunsByProject: Record<string, string[]>;
  savedCommandsByProject: Record<string, SavedCommand[]>;
}

function loadPrefs(): PersistedWorkspacePrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PersistedWorkspacePrefs>;
      return {
        showProjectLogos: parsed.showProjectLogos !== false,
        monochromeLogos: parsed.monochromeLogos === true,
        invertedLogosByProject:
          parsed.invertedLogosByProject &&
          typeof parsed.invertedLogosByProject === "object"
            ? parsed.invertedLogosByProject
            : {},
        starredRunsByProject:
          parsed.starredRunsByProject &&
          typeof parsed.starredRunsByProject === "object"
            ? parsed.starredRunsByProject
            : {},
        savedCommandsByProject:
          parsed.savedCommandsByProject &&
          typeof parsed.savedCommandsByProject === "object"
            ? parsed.savedCommandsByProject
            : {},
      };
    }
  } catch {
    // ignore
  }
  return {
    showProjectLogos: true,
    monochromeLogos: false,
    invertedLogosByProject: {},
    starredRunsByProject: {},
    savedCommandsByProject: {},
  };
}

function savePrefs(prefs: PersistedWorkspacePrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function snapshotPrefs(s: PersistedWorkspacePrefs): PersistedWorkspacePrefs {
  return {
    showProjectLogos: s.showProjectLogos,
    monochromeLogos: s.monochromeLogos,
    invertedLogosByProject: s.invertedLogosByProject,
    starredRunsByProject: s.starredRunsByProject,
    savedCommandsByProject: s.savedCommandsByProject,
  };
}

function loadCachedLogos(): Record<string, ProjectLogoState> {
  try {
    const raw = localStorage.getItem(LOGOS_CACHE_KEY);
    if (raw) {
      return JSON.parse(raw) as Record<string, ProjectLogoState>;
    }
  } catch {
    // ignore
  }
  return {};
}

function saveCachedLogos(logos: Record<string, ProjectLogoState>): void {
  try {
    // Cache selected logos (keep payload compact for localStorage)
    const compact: Record<string, ProjectLogoState> = {};
    for (const [pid, val] of Object.entries(logos)) {
      compact[pid] = {
        selectedLogoDataUrl: val.selectedLogoDataUrl,
        selectedLogoId: val.selectedLogoId,
        candidates: val.candidates.slice(0, 6),
      };
    }
    localStorage.setItem(LOGOS_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // ignore quota errors
  }
}

interface WorkspaceSettingsStore {
  showProjectLogos: boolean;
  monochromeLogos: boolean;
  invertedLogosByProject: Record<string, boolean>;
  workspaceSettingsOpen: boolean;
  logosByProject: Record<string, ProjectLogoState>;
  scanningLogos: boolean;
  starredRunsByProject: Record<string, string[]>;
  savedCommandsByProject: Record<string, SavedCommand[]>;
  setShowProjectLogos: (show: boolean) => void;
  setMonochromeLogos: (on: boolean) => void;
  toggleInvertedLogo: (projectId: string) => void;
  openWorkspaceSettings: () => void;
  closeWorkspaceSettings: () => void;
  loadAllLogos: (transport: PumpTransport | null) => Promise<void>;
  scanLogos: (
    transport: PumpTransport | null,
    projectId?: string,
  ) => Promise<number>;
  selectLogo: (
    transport: PumpTransport | null,
    params: {
      projectId: string;
      candidateId?: string;
      projectRelativePath?: string;
      customImage?: { name: string; mimeType: string; base64: string };
      clear?: boolean;
    },
  ) => Promise<void>;
  toggleStarredRun: (projectId: string, runKey: string) => void;
  addSavedCommand: (projectId: string, command: SavedCommand) => void;
  removeSavedCommand: (projectId: string, commandLine: string) => void;
}

const initialPrefs = loadPrefs();

export const useWorkspaceSettingsStore = create<WorkspaceSettingsStore>(
  (set, get) => ({
    showProjectLogos: initialPrefs.showProjectLogos,
    monochromeLogos: initialPrefs.monochromeLogos,
    invertedLogosByProject: initialPrefs.invertedLogosByProject,
    workspaceSettingsOpen: false,
    logosByProject: loadCachedLogos(),
    scanningLogos: false,
    starredRunsByProject: initialPrefs.starredRunsByProject,
    savedCommandsByProject: initialPrefs.savedCommandsByProject,

    setShowProjectLogos(show) {
      set({ showProjectLogos: show });
      savePrefs(snapshotPrefs(get()));
    },

    setMonochromeLogos(on) {
      set({ monochromeLogos: on });
      savePrefs(snapshotPrefs(get()));
    },

    toggleInvertedLogo(projectId) {
      set((state) => ({
        invertedLogosByProject: {
          ...state.invertedLogosByProject,
          [projectId]: !state.invertedLogosByProject[projectId],
        },
      }));
      savePrefs(snapshotPrefs(get()));
    },

    openWorkspaceSettings() {
      set({ workspaceSettingsOpen: true });
    },

    closeWorkspaceSettings() {
      set({ workspaceSettingsOpen: false });
    },

    async loadAllLogos(transport) {
      if (!transport) return;
      try {
        const all = await transport.call("logos.listAll", {});
        saveCachedLogos(all);
        set({ logosByProject: all });
      } catch {
        // Non-fatal if daemon hasn't been restarted yet
      }
    },

    async scanLogos(transport, projectId) {
      if (!transport) return 0;
      set({ scanningLogos: true });
      try {
        const res = await transport.call("logos.scan", { projectId });
        saveCachedLogos(res.logosByProject);
        set({ logosByProject: res.logosByProject });
        return res.scannedCount;
      } finally {
        set({ scanningLogos: false });
      }
    },

    async selectLogo(transport, params) {
      if (!transport) return;
      const res = await transport.call("logos.select", params);
      set((state) => {
        const next = {
          ...state.logosByProject,
          [res.projectId]: {
            selectedLogoDataUrl: res.selectedLogoDataUrl,
            selectedLogoId: res.selectedLogoId,
            candidates: res.candidates,
          },
        };
        saveCachedLogos(next);
        return { logosByProject: next };
      });
    },

    toggleStarredRun(projectId, runKey) {
      set((state) => {
        const existing = state.starredRunsByProject[projectId] ?? [];
        const has = existing.includes(runKey);
        const nextList = has
          ? existing.filter((k) => k !== runKey)
          : [runKey, ...existing];
        const nextMap = {
          ...state.starredRunsByProject,
          [projectId]: nextList,
        };
        savePrefs({
          ...snapshotPrefs(state),
          starredRunsByProject: nextMap,
        });
        return { starredRunsByProject: nextMap };
      });
    },

    addSavedCommand(projectId, command) {
      set((state) => {
        const existing = state.savedCommandsByProject[projectId] ?? [];
        if (existing.some((c) => c.commandLine === command.commandLine)) return state;
        const next = {
          ...state.savedCommandsByProject,
          [projectId]: [...existing, command],
        };
        savePrefs({ ...snapshotPrefs(state), savedCommandsByProject: next });
        return { savedCommandsByProject: next };
      });
    },

    removeSavedCommand(projectId, commandLine) {
      set((state) => {
        const next = {
          ...state.savedCommandsByProject,
          [projectId]: (state.savedCommandsByProject[projectId] ?? []).filter(
            (c) => c.commandLine !== commandLine,
          ),
        };
        savePrefs({ ...snapshotPrefs(state), savedCommandsByProject: next });
        return { savedCommandsByProject: next };
      });
    },
  }),
);
