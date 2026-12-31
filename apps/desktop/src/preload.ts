import { contextBridge, ipcRenderer, webFrame } from "electron";
import type {
  DaemonBroadcast,
  DaemonMethod,
  DaemonMethodMap,
  PumpTransport,
} from "@pump/shared";

const desktopTransport: PumpTransport = {
  call<M extends DaemonMethod>(
    method: M,
    params: DaemonMethodMap[M]["params"],
  ): Promise<DaemonMethodMap[M]["result"]> {
    return ipcRenderer.invoke("pump:rpc", method, params) as Promise<
      DaemonMethodMap[M]["result"]
    >;
  },

  subscribe(listener: (msg: DaemonBroadcast) => void): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      msg: DaemonBroadcast,
    ) => {
      listener(msg);
    };
    ipcRenderer.on("pump:broadcast", handler);
    return () => {
      ipcRenderer.removeListener("pump:broadcast", handler);
    };
  },

  selectDirectory(): Promise<string | null> {
    return ipcRenderer.invoke("pump:selectDirectory") as Promise<string | null>;
  },
};

const desktopApi = {
  ...desktopTransport,
  selectImportFile(): Promise<string | null> {
    return ipcRenderer.invoke("pump:selectImportFile") as Promise<string | null>;
  },
  getRelaunchStatus(): Promise<{ needed: boolean; reason: string | null }> {
    return ipcRenderer.invoke("pump:getRelaunchStatus") as Promise<{
      needed: boolean;
      reason: string | null;
    }>;
  },
  onRelaunchStatus(
    listener: (status: { needed: boolean; reason: string | null }) => void,
  ): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      status: { needed: boolean; reason: string | null },
    ) => {
      listener(status);
    };
    ipcRenderer.on("pump:relaunchStatus", handler);
    return () => {
      ipcRenderer.removeListener("pump:relaunchStatus", handler);
    };
  },
  relaunchApp(): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pump:relaunch") as Promise<{ ok: boolean }>;
  },
  openLink(url: string, mode: "external" | "popup"): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pump:openLink", url, mode) as Promise<{
      ok: boolean;
    }>;
  },
  openPath(
    rootPath: string,
    relativePath: string,
    action: "open" | "openWith" | "reveal",
  ): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke("pump:openPath", rootPath, relativePath, action) as Promise<{
      ok: boolean;
      error?: string;
    }>;
  },
  readUiPref(key: string): Promise<unknown> {
    return ipcRenderer.invoke("pump:readUiPref", key);
  },
  writeUiPref(key: string, value: unknown): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pump:writeUiPref", key, value) as Promise<{
      ok: boolean;
    }>;
  },
  spellIsMisspelled(word: string): boolean {
    try {
      return webFrame.isWordMisspelled(word);
    } catch {
      return false;
    }
  },
  spellSuggest(word: string): string[] {
    try {
      return webFrame.getWordSuggestions(word);
    } catch {
      return [];
    }
  },
  onChatPrefsChanged(
    listener: (prefs: { autoCorrectSpelling: boolean }) => void,
  ): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      prefs: { autoCorrectSpelling: boolean },
    ) => {
      listener(prefs);
    };
    ipcRenderer.on("pump:chatPrefsChanged", handler);
    return () => {
      ipcRenderer.removeListener("pump:chatPrefsChanged", handler);
    };
  },
  dictionaryList(): Promise<string[]> {
    return ipcRenderer.invoke("pump:dictionaryList") as Promise<string[]>;
  },
  dictionaryAdd(word: string): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pump:dictionaryAdd", word) as Promise<{ ok: boolean }>;
  },
  dictionaryRemove(word: string): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pump:dictionaryRemove", word) as Promise<{ ok: boolean }>;
  },
  onOpenSettings(listener: (payload: { category: string }) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: { category: string }) => {
      listener(payload);
    };
    ipcRenderer.on("pump:openSettings", handler);
    return () => {
      ipcRenderer.removeListener("pump:openSettings", handler);
    };
  },
  onQuoteSelection(listener: (payload: { text: string }) => void): () => void {
    const handler = (_event: Electron.IpcRendererEvent, payload: { text: string }) => {
      listener(payload);
    };
    ipcRenderer.on("pump:quoteSelection", handler);
    return () => {
      ipcRenderer.removeListener("pump:quoteSelection", handler);
    };
  },
  readImageDataUrl(filePath: string): Promise<string | null> {
    return ipcRenderer.invoke("pump:readImageDataUrl", filePath) as Promise<
      string | null
    >;
  },
  startNativeSpeech(): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke("pump:speechStart") as Promise<{
      ok: boolean;
      error?: string;
    }>;
  },
  stopNativeSpeech(): Promise<{ ok: boolean }> {
    return ipcRenderer.invoke("pump:speechStop") as Promise<{ ok: boolean }>;
  },
  onNativeSpeechEvent(
    listener: (ev: {
      type: "ready" | "interim" | "final" | "stopped" | "error";
      text?: string;
      message?: string;
    }) => void,
  ): () => void {
    const handler = (
      _event: Electron.IpcRendererEvent,
      ev: {
        type: "ready" | "interim" | "final" | "stopped" | "error";
        text?: string;
        message?: string;
      },
    ) => {
      listener(ev);
    };
    ipcRenderer.on("pump:speechEvent", handler);
    return () => {
      ipcRenderer.removeListener("pump:speechEvent", handler);
    };
  },
};

contextBridge.exposeInMainWorld("pumpDesktop", desktopApi);
