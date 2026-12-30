import React, { memo, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";
import { useBackgroundPanelStore } from "../store/useBackgroundPanelStore.js";

function formatElapsed(from: number, to: number | null): string {
  const s = Math.max(0, Math.round(((to ?? Date.now()) - from) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Commands AI chats handed to the background runner, with a toggle for just the open chat. */
export const BackgroundPanel: React.FC = memo(() => {
  const { processes, processLogs, activeSessionId, stopProcess, selectProcess, removeProcesses } =
    usePumpStore(
      useShallow((s) => ({
        processes: s.processes,
        processLogs: s.processLogs,
        activeSessionId: s.activeSessionId,
        stopProcess: s.stopProcess,
        selectProcess: s.selectProcess,
        removeProcesses: s.removeProcesses,
      })),
    );
  const scope = useBackgroundPanelStore((s) => s.scope);
  const setScope = useBackgroundPanelStore((s) => s.setScope);
  const [openId, setOpenId] = useState<string | null>(null);

  const items = useMemo(
    () =>
      processes
        .filter((p) => p.background)
        .filter((p) => (scope === "chat" ? p.sessionId === activeSessionId : true))
        .sort((a, b) => {
          if ((a.status === "running") !== (b.status === "running")) {
            return a.status === "running" ? -1 : 1;
          }
          return b.startedAt - a.startedAt;
        }),
    [processes, scope, activeSessionId],
  );
  const finishedIds = items.filter((p) => p.status !== "running").map((p) => p.id);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      <div className="flex items-center justify-between gap-2 border-b bg-[#0d1117] px-2 py-1.5 text-xs">
        <span className="font-medium text-slate-300">Background processes</span>
        <div className="ml-auto" />
        {finishedIds.length > 0 && (
          <button
            onClick={() => void removeProcesses(finishedIds)}
            title={`Remove ${finishedIds.length} finished process${finishedIds.length === 1 ? "" : "es"} from the list`}
            className="rounded px-1.5 py-0.5 text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            Clear finished
          </button>
        )}
        <div className="flex rounded border bg-[#090b10] p-0.5 text-[10px]">
          {(["chat", "all"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setScope(s)}
              className={`rounded px-2 py-0.5 ${
                scope === s ? "bg-slate-800 text-white" : "text-slate-400"
              }`}
            >
              {s === "chat" ? "This chat" : "All chats"}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">
        {items.length === 0 && (
          <div className="mt-6 px-4 text-center text-xs text-slate-500">
            {scope === "chat"
              ? "No background processes for this chat."
              : "No background processes yet."}
          </div>
        )}
        {items.map((p) => {
          const running = p.status === "running";
          const open = openId === p.id;
          return (
            <div key={p.id} className="rounded-md border border-slate-800 bg-[#0d1117] text-xs">
              <div className="flex items-center gap-2 px-2 py-1.5">
                <button
                  onClick={() => {
                    setOpenId(open ? null : p.id);
                    if (!open) void selectProcess(p.id);
                  }}
                  className="text-slate-500 hover:text-slate-200"
                  title="Output"
                >
                  {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                </button>
                {running ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
                ) : p.status === "exited" ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                )}
                <div className="min-w-0 flex-1">
                  <code title={p.commandLine} className="block truncate font-mono text-[11px] text-slate-200">
                    {p.commandLine}
                  </code>
                  <div className="truncate text-[10px] text-slate-500">
                    {running ? "running" : p.status === "exited" ? "finished" : `${p.status} (exit ${p.exitCode ?? "?"})`}
                    {" · "}
                    {formatElapsed(p.startedAt, p.stoppedAt)}
                    {scope === "all" && p.sessionTitle ? ` · ${p.sessionTitle}` : ""}
                  </div>
                </div>
                {running && (
                  <button
                    onClick={() => void stopProcess(p.id)}
                    title="Stop tracking (does not kill the command)"
                    className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                )}
                {!running && (
                  <button
                    onClick={() => {
                      if (open) setOpenId(null);
                      void removeProcesses([p.id]);
                    }}
                    title="Close (remove from the list)"
                    aria-label="Close"
                    className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {open && (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap border-t border-slate-800 bg-[#06080c] p-2 font-mono text-[10px] leading-relaxed text-slate-300">
                  {processLogs[p.id] || "(no output yet)"}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
