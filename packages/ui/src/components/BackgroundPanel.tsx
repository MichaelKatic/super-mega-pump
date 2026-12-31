import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Loader2,
  MessageSquare,
  Square,
  X,
  XCircle,
} from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";
import { useBackgroundPanelStore } from "../store/useBackgroundPanelStore.js";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";

function formatElapsed(from: number, to: number | null): string {
  const s = Math.max(0, Math.round(((to ?? Date.now()) - from) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

/** Commands AI chats handed to the background runner, with a toggle for just the open chat. */
export const BackgroundPanel: React.FC = memo(() => {
  const {
    processes,
    processLogs,
    sessions,
    activeSessionId,
    stopProcess,
    selectProcess,
    selectSession,
    removeProcesses,
  } = usePumpStore(
    useShallow((s) => ({
      processes: s.processes,
      processLogs: s.processLogs,
      sessions: s.sessions,
      activeSessionId: s.activeSessionId,
      stopProcess: s.stopProcess,
      selectProcess: s.selectProcess,
      selectSession: s.selectSession,
      removeProcesses: s.removeProcesses,
    })),
  );
  const {
    scope,
    setScope,
    focusedProcessId,
    focusNonce,
    temporaryProcess,
    dismissTemporaryProcess,
    clearTemporaryForSession,
  } = useBackgroundPanelStore(
    useShallow((s) => ({
      scope: s.scope,
      setScope: s.setScope,
      focusedProcessId: s.focusedProcessId,
      focusNonce: s.focusNonce,
      temporaryProcess: s.temporaryProcess,
      dismissTemporaryProcess: s.dismissTemporaryProcess,
      clearTemporaryForSession: s.clearTemporaryForSession,
    })),
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  useEffect(() => {
    clearTemporaryForSession(activeSessionId);
  }, [activeSessionId, clearTemporaryForSession]);

  const sessionById = useMemo(() => {
    const map = new Map<string, (typeof sessions)[number]>();
    for (const s of sessions) map.set(s.id, s);
    return map;
  }, [sessions]);

  const activeTemp =
    temporaryProcess &&
    temporaryProcess.forSessionId === activeSessionId &&
    !processes.some((p) => p.id === temporaryProcess.process.id)
      ? temporaryProcess
      : null;

  const items = useMemo(() => {
    const list = processes
      .filter((p) => p.background)
      .filter((p) =>
        scope === "chat"
          ? p.sessionId === activeSessionId || p.continuedSessionId === activeSessionId
          : true,
      );
    if (activeTemp) {
      list.push(activeTemp.process);
    }
    return list.sort((a, b) => {
      if ((a.status === "running") !== (b.status === "running")) {
        return a.status === "running" ? -1 : 1;
      }
      return b.startedAt - a.startedAt;
    });
  }, [processes, scope, activeSessionId, activeTemp]);

  useEffect(() => {
    if (!focusedProcessId || focusNonce === 0) return;
    setOpenId(focusedProcessId);
    setHighlightedId(focusedProcessId);
    const el = rowRefs.current.get(focusedProcessId);
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    const timer = setTimeout(() => {
      setHighlightedId((cur) => (cur === focusedProcessId ? null : cur));
    }, 2000);
    return () => clearTimeout(timer);
  }, [focusedProcessId, focusNonce]);

  const liveFinishedIds = items
    .filter((p) => p.status !== "running" && p.id !== activeTemp?.process.id)
    .map((p) => p.id);
  const canClearFinished = liveFinishedIds.length > 0 || activeTemp !== null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      <div className="flex items-center justify-between gap-2 border-b bg-[#0d1117] px-2 py-1.5 text-xs">
        <span className="font-medium text-slate-300">Background processes</span>
        <div className="ml-auto" />
        {canClearFinished && (
          <button
            onClick={() => {
              if (liveFinishedIds.length > 0) void removeProcesses(liveFinishedIds);
              if (activeTemp) dismissTemporaryProcess(activeTemp.process.id);
            }}
            title={`Remove ${liveFinishedIds.length + (activeTemp ? 1 : 0)} finished process${
              liveFinishedIds.length + (activeTemp ? 1 : 0) === 1 ? "" : "es"
            } from the list`}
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
          const isTemp = activeTemp?.process.id === p.id;
          const running = !isTemp && p.status === "running";
          const open = openId === p.id;
          const highlighted = highlightedId === p.id;
          const continuedSession = p.continuedSessionId
            ? sessionById.get(p.continuedSessionId)
            : undefined;
          const startedSession = p.sessionId ? sessionById.get(p.sessionId) : undefined;
          const jumpTarget = continuedSession ?? startedSession;
          const isSideChatJump = Boolean(continuedSession);
          const subtitleSessionTitle = jumpTarget?.title ?? p.continuedSessionTitle ?? p.sessionTitle;
          const logsText = isTemp
            ? activeTemp.logs || "(process was closed — output not available)"
            : processLogs[p.id] || "(no output yet)";
          return (
            <div
              key={p.id}
              ref={(el) => {
                if (el) rowRefs.current.set(p.id, el);
                else rowRefs.current.delete(p.id);
              }}
              data-bg-temp={isTemp ? "true" : undefined}
              className={`rounded-md border bg-[#0d1117] text-xs transition ${
                highlighted
                  ? "border-amber-400/70 ring-1 ring-amber-400/40"
                  : isTemp
                    ? "border-slate-700/80 border-dashed"
                    : "border-slate-800"
              }`}
            >
              <div className="flex items-center gap-2 px-2 py-1.5">
                <button
                  onClick={() => {
                    setOpenId(open ? null : p.id);
                    if (!open && !isTemp) void selectProcess(p.id);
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
                  <div className="flex items-center gap-1.5">
                    <code
                      title={p.commandLine}
                      className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-200"
                    >
                      {p.commandLine}
                    </code>
                    {isTemp && (
                      <span
                        title="Closed process shown temporarily for this chat"
                        className="shrink-0 rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400"
                      >
                        closed
                      </span>
                    )}
                  </div>
                  <div className="truncate text-[10px] text-slate-500">
                    {running
                      ? "running"
                      : p.status === "exited"
                        ? "finished"
                        : `${p.status} (exit ${p.exitCode ?? "?"})`}
                    {" · "}
                    {formatElapsed(p.startedAt, p.stoppedAt)}
                    {scope === "all" && subtitleSessionTitle ? ` · ${subtitleSessionTitle}` : ""}
                  </div>
                </div>
                {scope === "all" && jumpTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      if (jumpTarget.parentSessionId) {
                        useSidebarPrefsStore.getState().expandSideChats(jumpTarget.parentSessionId);
                      }
                      void selectSession(jumpTarget.id, { pin: true });
                    }}
                    title={
                      isSideChatJump
                        ? `Jump to side chat: ${jumpTarget.title}`
                        : `Jump to chat: ${jumpTarget.title}`
                    }
                    aria-label={isSideChatJump ? "Jump to side chat" : "Jump to chat"}
                    className={
                      isSideChatJump
                        ? "rounded p-1 text-violet-400 hover:bg-violet-500/15 hover:text-violet-300"
                        : "rounded p-1 text-cyan-400 hover:bg-cyan-500/15 hover:text-cyan-300"
                    }
                  >
                    {isSideChatJump ? (
                      <GitBranch className="h-3.5 w-3.5" />
                    ) : (
                      <MessageSquare className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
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
                      if (isTemp) dismissTemporaryProcess(p.id);
                      else void removeProcesses([p.id]);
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
                  {logsText}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
