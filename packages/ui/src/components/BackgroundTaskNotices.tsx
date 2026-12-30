import React, { memo, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { CheckCircle2, GitBranch, MessageSquare, X, XCircle } from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";

type PermissionMode = "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions";

/**
 * Finished background commands for one chat. Shown above the composer (next to the queued
 * follow-ups) so a result is never lost when the turn that started it has already ended.
 */
export const BackgroundTaskNotices: React.FC<{
  sessionId: string;
  permissionMode?: PermissionMode;
}> = memo(({ sessionId, permissionMode }) => {
  const { processes, respond, dismiss } = usePumpStore(
    useShallow((s) => ({
      processes: s.processes,
      respond: s.respondToBackgroundTask,
      dismiss: s.dismissBackgroundNotice,
    })),
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const notices = useMemo(
    () =>
      processes.filter(
        (p) =>
          p.background &&
          p.notifyPending &&
          p.status !== "running" &&
          p.sessionId === sessionId,
      ),
    [processes, sessionId],
  );
  if (notices.length === 0) return null;

  const run = async (id: string, mode: "here" | "side") => {
    setBusyId(id);
    try {
      await respond(id, mode, permissionMode);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mb-2 space-y-1.5">
      <div className="px-1 text-[10px] font-medium uppercase tracking-wider text-slate-400">
        Background tasks finished ({notices.length})
      </div>
      {notices.map((p) => {
        const ok = p.status === "exited";
        const busy = busyId === p.id;
        return (
          <div
            key={p.id}
            className={`flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
              ok ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/30 bg-rose-500/5"
            }`}
          >
            {ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            ) : (
              <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
            )}
            <code
              title={p.commandLine}
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-200"
            >
              {p.commandLine}
            </code>
            <span className="shrink-0 text-[10px] text-slate-400">
              {ok ? "finished" : `failed (exit ${p.exitCode ?? "?"})`}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(p.id, "here")}
              title="Send the result to the AI in this chat"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
            >
              <MessageSquare className="h-3 w-3" />
              Respond here
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(p.id, "side")}
              title="Send the result to the AI in a new side chat"
              className="inline-flex shrink-0 items-center gap-1 rounded border border-violet-500/40 bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-medium text-violet-200 hover:bg-violet-500/20 disabled:opacity-50"
            >
              <GitBranch className="h-3 w-3" />
              Side chat
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void dismiss(p.id)}
              title="Dismiss"
              className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
});
