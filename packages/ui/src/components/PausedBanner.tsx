import React from "react";
import { PauseCircle, Play, RefreshCw } from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";

export const PausedBanner: React.FC = () => {
  const {
    daemonStatus,
    gracefulDrain,
    resumeAllPaused,
    setAutoResume,
  } = usePumpStore();

  if (!daemonStatus) return null;

  const hasActive = daemonStatus.activeSessions > 0;
  const hasPaused = daemonStatus.pausedSessions > 0;

  if (!hasPaused && !hasActive && !daemonStatus.draining) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-[#101722] px-4 py-2 text-xs">
      <div className="flex items-center gap-2">
        <PauseCircle className="h-4 w-4 text-sky-400" />
        {hasPaused ? (
          <span className="text-slate-200">
            <strong>{daemonStatus.pausedSessions}</strong> session
            {daemonStatus.pausedSessions === 1 ? "" : "s"} paused for update and ready to resume.
          </span>
        ) : (
          <span className="text-slate-300">
            <strong>{daemonStatus.activeSessions}</strong> active background session
            {daemonStatus.activeSessions === 1 ? "" : "s"} running on detached daemon.
          </span>
        )}
      </div>

      <div className="flex items-center gap-2">
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-400">
          <input
            type="checkbox"
            checked={daemonStatus.autoResumeOnBoot}
            onChange={(e) => void setAutoResume(e.target.checked)}
            className="rounded border-slate-600 bg-slate-900 text-cyan-500"
          />
          Auto-resume after restart
        </label>

        {hasActive && (
          <button
            onClick={() => void gracefulDrain()}
            className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
          >
            <RefreshCw className="h-3 w-3" />
            Pause All for Update
          </button>
        )}

        {hasPaused && (
          <button
            onClick={() => void resumeAllPaused()}
            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
          >
            <Play className="h-3 w-3" />
            Resume All Paused
          </button>
        )}
      </div>
    </div>
  );
};
