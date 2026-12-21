import React, { memo, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Bot,
  ExternalLink,
  FlaskConical,
  Hammer,
  Play,
  RotateCw,
  Server,
  Square,
  Star,
  Trash2,
} from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { RunnerIcon } from "./RunnerIcon.js";

export const ProcessesDrawer: React.FC = memo(() => {
  const {
    activeProjectId,
    projects,
    runnersSnapshot,
    processes,
    processLogs,
    activeProcessId,
    runShortcut,
    startCustomProcess,
    stopProcess,
    restartProcess,
    selectProcess,
    clearExitedProcesses,
  } = usePumpStore(
    useShallow((s) => ({
      activeProjectId: s.activeProjectId,
      projects: s.projects,
      runnersSnapshot: s.runnersSnapshot,
      processes: s.processes,
      processLogs: s.processLogs,
      activeProcessId: s.activeProcessId,
      runShortcut: s.runShortcut,
      startCustomProcess: s.startCustomProcess,
      stopProcess: s.stopProcess,
      restartProcess: s.restartProcess,
      selectProcess: s.selectProcess,
      clearExitedProcesses: s.clearExitedProcesses,
    })),
  );

  const [scope, setScope] = useState<"all" | "project">("all");
  const [customCmd, setCustomCmd] = useState("");
  const logEndRef = useRef<HTMLDivElement | null>(null);
  const { starredRunsByProject, toggleStarredRun } = useWorkspaceSettingsStore(
    useShallow((s) => ({
      starredRunsByProject: s.starredRunsByProject,
      toggleStarredRun: s.toggleStarredRun,
    })),
  );
  const starredSet = new Set(
    activeProjectId ? (starredRunsByProject[activeProjectId] ?? []) : [],
  );

  const selectedProc =
    processes.find((p) => p.id === activeProcessId) ?? processes[0] ?? null;
  const activeLogs = selectedProc ? (processLogs[selectedProc.id] ?? "") : "";

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "auto" });
  }, [activeLogs]);

  const visibleProcesses = processes.filter((p) =>
    scope === "project" && activeProjectId
      ? p.projectId === activeProjectId
      : true,
  );

  const shortcuts = runnersSnapshot?.shortcuts ?? [];
  const orderedShortcuts = [...shortcuts].sort((a, b) => {
    const aStar = starredSet.has(a.id) ? 1 : 0;
    const bStar = starredSet.has(b.id) ? 1 : 0;
    if (aStar !== bStar) return bStar - aStar;
    const catRank = (c: string) =>
      c === "server" ? 0 : c === "test" ? 1 : 2;
    return catRank(a.category) - catRank(b.category);
  });

  const handleRunCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customCmd.trim()) return;
    const cmd = customCmd.trim();
    setCustomCmd("");
    await startCustomProcess(cmd, "server");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      {/* Header + Detected Runners */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-[#0d1117] px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="flex items-center gap-1.5 font-semibold text-slate-100">
            <Play className="h-3.5 w-3.5 text-emerald-400" />
            Run
          </span>
          {runnersSnapshot && runnersSnapshot.availableRunners.length > 0 && (
            <div className="flex items-center gap-1.5 border-l pl-2.5">
              <span className="text-[10px] text-slate-500">Detected:</span>
              {runnersSnapshot.availableRunners.map((rk) => (
                <span
                  key={rk}
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                    rk === runnersSnapshot.primaryRunner
                      ? "bg-slate-800 ring-1 ring-cyan-500/40"
                      : "bg-slate-900"
                  }`}
                >
                  <RunnerIcon kind={rk} showLabel />
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded border bg-[#090b10] p-0.5 text-[10px]">
            <button
              onClick={() => setScope("all")}
              className={`rounded px-2 py-0.5 ${
                scope === "all" ? "bg-slate-800 text-white" : "text-slate-400"
              }`}
            >
              All Chats & Projects
            </button>
            <button
              onClick={() => setScope("project")}
              className={`rounded px-2 py-0.5 ${
                scope === "project" ? "bg-slate-800 text-white" : "text-slate-400"
              }`}
            >
              Active Project
            </button>
          </div>
          <button
            onClick={() => void clearExitedProcesses()}
            title="Clear exited processes"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Auto-detected Shortcut Buttons + Custom Command (Starred first) */}
      {activeProjectId && (
        <div className="flex flex-wrap items-center gap-1.5 border-b bg-[#0b0e14] px-3.5 py-2">
          {orderedShortcuts.map((s) => {
            const isStarred = starredSet.has(s.id);
            const pillStyle =
              s.category === "server"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20"
                : s.category === "test"
                  ? "border-cyan-500/30 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
                  : "border-slate-700/80 bg-[#131922] text-slate-200 hover:border-slate-500";
            return (
              <div
                key={s.id}
                className={`inline-flex items-center rounded-md border text-[11px] font-medium transition ${pillStyle} ${
                  isStarred ? "ring-1 ring-amber-400/40" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleStarredRun(activeProjectId, s.id)}
                  title={
                    isStarred
                      ? "Unstar run operation"
                      : "Star run operation (pins to front and shows on Project Dashboard)"
                  }
                  className={`rounded-l-md px-1.5 py-1 transition ${
                    isStarred
                      ? "text-amber-400 hover:text-amber-300"
                      : "text-slate-500 hover:text-amber-300"
                  }`}
                >
                  <Star
                    className={`h-3 w-3 ${isStarred ? "fill-amber-400" : ""}`}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => void runShortcut(s)}
                  title={s.commandLine}
                  className="inline-flex items-center gap-1.5 rounded-r-md py-1 pl-0.5 pr-2"
                >
                  <RunnerIcon kind={s.runnerKind} />
                  {s.category === "server" ? (
                    <Play className="h-3 w-3 text-emerald-400" />
                  ) : s.category === "test" ? (
                    <FlaskConical className="h-3 w-3 text-cyan-400" />
                  ) : (
                    <Hammer className="h-3 w-3 text-slate-400" />
                  )}
                  <span>{s.label}</span>
                </button>
              </div>
            );
          })}

          <form
            onSubmit={(e) => void handleRunCustom(e)}
            className="ml-auto flex items-center gap-1.5"
          >
            <input
              type="text"
              value={customCmd}
              onChange={(e) => setCustomCmd(e.target.value)}
              placeholder="Run custom server/test command..."
              className="w-56 rounded border bg-[#090b10] px-2.5 py-1 font-mono text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
            >
              Run
            </button>
          </form>
        </div>
      )}

      {/* Running / Chat Processes List + Live Logs */}
      <div className="flex min-h-0 flex-1">
        <div className="w-[48%] space-y-1 overflow-y-auto border-r p-2">
          {visibleProcesses.length === 0 && (
            <div className="mt-6 text-center text-xs text-slate-500">
              No active servers or test runs yet. Click a shortcut above or start a server from any chat.
            </div>
          )}

          {visibleProcesses.map((proc) => {
            const selected = selectedProc?.id === proc.id;
            const proj = projects.find((p) => p.id === proc.projectId);
            return (
              <div
                key={proc.id}
                onClick={() => void selectProcess(proc.id)}
                className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs transition ${
                  selected
                    ? "border-cyan-500/40 bg-cyan-500/10"
                    : "border-transparent bg-[#0d1117] hover:border-slate-700"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <RunnerIcon kind={proc.runnerKind} />
                    <span className="truncate font-medium text-slate-100">
                      {proc.label}
                    </span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[9px] font-medium ${
                        proc.status === "running"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : proc.status === "failed"
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {proc.status}
                    </span>
                  </div>

                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                    {proj && <span>{proj.name}</span>}
                    {proc.origin === "chat_agent" && proc.sessionTitle && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/15 px-1 text-violet-300">
                        <Bot className="h-2.5 w-2.5" />
                        {proc.sessionTitle}
                      </span>
                    )}
                    {proc.pid && <span>pid {proc.pid}</span>}
                    {proc.urls.map((u) => (
                      <a
                        key={u}
                        href={u}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-0.5 text-cyan-400 hover:underline"
                      >
                        {u}
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    ))}
                  </div>
                </div>

                <div
                  className="flex shrink-0 items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  {proc.status === "running" ? (
                    <button
                      onClick={() => void stopProcess(proc.id)}
                      title="Stop process"
                      className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                    >
                      <Square className="h-3.5 w-3.5" />
                    </button>
                  ) : (
                    <button
                      onClick={() => void restartProcess(proc.id)}
                      title="Start again"
                      className="rounded p-1 text-emerald-400 hover:bg-emerald-500/15"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {proc.origin === "shortcut" && (
                    <button
                      onClick={() => void restartProcess(proc.id)}
                      title="Restart process"
                      className="rounded p-1 text-sky-400 hover:bg-sky-500/15"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Live Logs */}
        <div className="min-w-0 flex-1 overflow-auto bg-[#06080c] p-2.5 font-mono text-[11px] leading-relaxed text-slate-300">
          {selectedProc ? (
            <>
              <div className="mb-1.5 border-b pb-1 text-[10px] text-slate-500">
                $ {selectedProc.commandLine}
              </div>
              <pre className="whitespace-pre-wrap">
                {activeLogs || "(waiting for output...)"}
              </pre>
              <div ref={logEndRef} />
            </>
          ) : (
            <div className="flex h-full items-center justify-center text-xs text-slate-600">
              Select a process to view live stdout/stderr logs.
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
