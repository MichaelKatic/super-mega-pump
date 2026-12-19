import React from "react";
import { createRoot } from "react-dom/client";
import type {
  DaemonBroadcast,
  DaemonMethod,
  DaemonMethodMap,
  PumpTransport,
  RpcErrorEnvelope,
  RpcResponseEnvelope,
} from "@pump/shared";
import { PumpApp } from "./index.js";
import "./styles.css";

function createWebSocketTransport(wsUrl: string): PumpTransport {
  const listeners = new Set<(msg: DaemonBroadcast) => void>();
  const pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  let ws: WebSocket | null = null;
  let readyPromise: Promise<WebSocket> | null = null;

  const connect = (): Promise<WebSocket> => {
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve(ws);
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      socket.onopen = () => {
        ws = socket;
        readyPromise = null;
        resolve(socket);
      };
      socket.onerror = () => {
        readyPromise = null;
        reject(new Error("WebSocket connection failed"));
      };
      socket.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as
          | RpcResponseEnvelope
          | RpcErrorEnvelope
          | DaemonBroadcast;
        if ("id" in msg) {
          const entry = pending.get(msg.id);
          if (!entry) return;
          pending.delete(msg.id);
          if (msg.ok) entry.resolve(msg.result);
          else entry.reject(new Error(msg.error.message));
        } else {
          for (const l of listeners) l(msg);
        }
      };
    });
    return readyPromise;
  };

  return {
    async call<M extends DaemonMethod>(
      method: M,
      params: DaemonMethodMap[M]["params"],
    ) {
      const socket = await connect();
      const id = crypto.randomUUID();
      return new Promise<DaemonMethodMap[M]["result"]>((resolve, reject) => {
        pending.set(id, {
          resolve: resolve as (v: unknown) => void,
          reject,
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      void connect();
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const params = new URLSearchParams(window.location.search);
const wsUrl =
  params.get("ws") ??
  `ws://127.0.0.1:47831?token=${encodeURIComponent(params.get("token") ?? "")}`;

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <PumpApp transport={createWebSocketTransport(wsUrl)} />
  </React.StrictMode>,
);
