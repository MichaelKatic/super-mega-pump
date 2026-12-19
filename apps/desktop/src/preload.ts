import { contextBridge, ipcRenderer } from "electron";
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

contextBridge.exposeInMainWorld("pumpDesktop", desktopTransport);
