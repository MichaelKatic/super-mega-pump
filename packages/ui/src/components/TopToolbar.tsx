import React, { memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ExternalLink,
  Pause,
  Play,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
} from "lucide-react";
import { SMP_VERSION, type OriginTool } from "@pump/shared";
import { ChangelogModal } from "./ChangelogModal.js";
import smpLogo from "../assets/logo-smp.png";
import { usePumpStore } from "../store/usePumpStore.js";

const ORIGIN_LABELS: Record<OriginTool, string> = {
  claude_code: "Claude",
  antigravity: "Antigravity",
  codex: "Codex",
  gemini_cli: "Gemini",
  pump: "Pump",
};

export const TopToolbar: React.FC = memo(() => {
  const {
    daemonStatus,
    projects,
    sessions,
    activeProjectId,
    activeSessionId,
    pauseSession,
    resumeSession,
    abortSession,
    openInOriginTool,
    openModelsModal,
    openToolsModal,
    setAccountsModalOpen,
    sessionToolPolicy,
    globalToolPolicy,
  } = usePumpStore(
    useShallow((s) => ({
      daemonStatus: s.daemonStatus,
      projects: s.projects,
      sessions: s.sessions,
      activeProjectId: s.activeProjectId,
      activeSessionId: s.activeSessionId,
      pauseSession: s.pauseSession,
      resumeSession: s.resumeSession,
      abortSession: s.abortSession,
      openInOriginTool: s.openInOriginTool,
      openModelsModal: s.openModelsModal,
      openToolsModal: s.openToolsModal,
      setAccountsModalOpen: s.setAccountsModalOpen,
      sessionToolPolicy: s.sessionToolPolicy,
      globalToolPolicy: s.globalToolPolicy,
    })),
  );

  const [changelogOpen, setChangelogOpen] = useState(false);
  const [originToast, setOriginToast] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [relaunchStatus, setRelaunchStatus] = useState<{
    needed: boolean;
    reason: string | null;
  }>({ needed: false, reason: null });
  const [relaunching, setRelaunching] = useState(false);

  useEffect(() => {
    const desktop = (
      window as unknown as {
        pumpDesktop?: {
          getRelaunchStatus?: () => Promise<{
            needed: boolean;
            reason: string | null;
          }>;
          onRelaunchStatus?: (
            cb: (status: { needed: boolean; reason: string | null }) => void,
          ) => () => void;
          relaunchApp?: () => Promise<{ ok: boolean }>;
        };
      }
    ).pumpDesktop;
    if (!desktop) return;
    // If running inside an older Electron shell launched before preload added getRelaunchStatus,
    // immediately flag that a manual close & reopen is needed to load the updated main/preload process.
    if (!desktop.getRelaunchStatus) {
      setRelaunchStatus({
        needed: true,
        reason: "Desktop shell updated — close and reopen Super Mega Pump once",
      });
      return;
    }
    let cancelled = false;
    void desktop
      .getRelaunchStatus()
      .then((status) => {
        if (!cancelled) setRelaunchStatus(status);
      })
      .catch(() => {
        if (!cancelled) {
          setRelaunchStatus({
            needed: true,
            reason: "Desktop main process updated — relaunch required",
          });
        }
      });
    const unsub = desktop.onRelaunchStatus?.((status) => {
      if (!cancelled) setRelaunchStatus(status);
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  const handleRelaunch = async () => {
    const desktop = (
      window as unknown as {
        pumpDesktop?: { relaunchApp?: () => Promise<{ ok: boolean }> };
      }
    ).pumpDesktop;
    if (relaunching) return;
    if (!desktop?.relaunchApp) {
      setOriginToast({
        ok: false,
        text: "Close & reopen Super Mega Pump once to load the updated desktop shell",
      });
      setTimeout(() => setOriginToast(null), 6000);
      return;
    }
    setRelaunching(true);
    try {
      await desktop.relaunchApp();
    } catch {
      setRelaunching(false);
    }
  };

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const activePolicy = activeSession ? sessionToolPolicy : globalToolPolicy;
  const enabledToolsCount = (activePolicy?.tools ?? []).filter((t) => t.enabled).length;
  const sessionOverrideCount = (activePolicy?.tools ?? []).filter((t) => t.overridden).length;

  const btnBase =
    "app-no-drag inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 text-[11px] font-medium transition";
  const btnGhost = `${btnBase} text-slate-300 hover:bg-slate-800/80 hover:text-white`;

  return (
    <div className="app-drag flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-slate-800/90 bg-[#0b0f17] pl-3 pr-[140px] text-xs">
      {/* Left: Integrated App Brand + Offline Status */}
      <div className="flex shrink-0 items-center gap-2">
        <img
          src={smpLogo}
          alt="SMP"
          draggable={false}
          className="h-[19px] w-auto select-none object-contain drop-shadow-[0_0_6px_rgba(168,85,247,0.35)]"
        />
        {daemonStatus && (
          <span
            title={`Local daemon PID ${daemonStatus.pid} on port ${daemonStatus.port}`}
            className="hidden items-center gap-1 rounded-full border border-emerald-500/20 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300 sm:inline-flex"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            Offline Ready
          </span>
        )}
        <button
          type="button"
          onClick={() => setChangelogOpen(true)}
          title="View changelog"
          className="app-no-drag inline-flex shrink-0 items-center rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-violet-300 transition hover:bg-violet-500/20"
        >
          v{SMP_VERSION}
        </button>
        {changelogOpen && <ChangelogModal onClose={() => setChangelogOpen(false)} />}
        {relaunchStatus.needed && (
          <button
            type="button"
            disabled={relaunching}
            onClick={() => void handleRelaunch()}
            title={
              relaunchStatus.reason
                ? `SMP files changed (${relaunchStatus.reason}) — click to relaunch`
                : "SMP files changed — click to relaunch"
            }
            className="app-no-drag inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 text-[10px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <RotateCw
              className={`h-3 w-3 shrink-0 text-amber-300 ${relaunching ? "animate-spin" : ""}`}
            />
            <span>{relaunching ? "Relaunching…" : "Relaunch"}</span>
          </button>
        )}
      </div>

      {/* Right: Uniform Single-Line Toolbar */}
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {originToast && (
          <span
            className={`app-no-drag mr-1 max-w-[260px] truncate rounded px-2 py-0.5 text-[10px] font-medium ${
              originToast.ok
                ? "bg-emerald-500/15 text-emerald-300"
                : "bg-rose-500/15 text-rose-300"
            }`}
            title={originToast.text}
          >
            {originToast.text}
          </span>
        )}

        {activeSession && activeSession.originTool !== "pump" && (
          <>
            <button
              type="button"
              onClick={async () => {
                const res = await openInOriginTool(activeSession.id);
                setOriginToast({
                  ok: res.ok,
                  text: res.message ?? res.launched,
                });
                setTimeout(() => setOriginToast(null), 5000);
              }}
              title="Open this conversation in its original desktop/CLI tool"
              className={`${btnBase} border border-cyan-500/30 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20`}
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0" />
              <span>Open in {ORIGIN_LABELS[activeSession.originTool]}</span>
            </button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" />
          </>
        )}

        {activeSession?.status === "running" && (
          <>
            <button
              type="button"
              onClick={() => void pauseSession(activeSession.id)}
              className={`${btnBase} bg-sky-500/15 text-sky-300 hover:bg-sky-500/25`}
            >
              <Pause className="h-3.5 w-3.5 shrink-0" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              onClick={() => void abortSession(activeSession.id)}
              className={`${btnBase} bg-rose-500/15 text-rose-300 hover:bg-rose-500/25`}
            >
              <Square className="h-3 w-3 shrink-0" />
              <span>Stop</span>
            </button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" />
          </>
        )}

        {activeSession?.status === "paused_for_update" && (
          <>
            <button
              type="button"
              onClick={() => void resumeSession(activeSession.id)}
              className={`${btnBase} bg-emerald-600 text-white hover:bg-emerald-500`}
            >
              <Play className="h-3.5 w-3.5 shrink-0" />
              <span>Resume</span>
            </button>
            <span className="mx-0.5 h-4 w-px shrink-0 bg-slate-800" />
          </>
        )}

        <button
          type="button"
          onClick={openModelsModal}
          title="Model Routing & Plan Cost Estimator"
          className={btnGhost}
        >
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
          <span>Models</span>
        </button>

        <button
          type="button"
          onClick={() => openToolsModal(activeSession ? "session" : "global")}
          title="Fine-tune Native, CLI, and MCP tools for this chat"
          className={
            sessionOverrideCount > 0
              ? `${btnBase} bg-violet-500/15 text-violet-200 hover:bg-violet-500/25`
              : btnGhost
          }
        >
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
          <span>
            Tools ({enabledToolsCount})
            {sessionOverrideCount > 0 ? ` · ${sessionOverrideCount}` : ""}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setAccountsModalOpen(true)}
          title="Manage AI accounts & isolated profiles"
          className={btnGhost}
        >
          <Users className="h-3.5 w-3.5 shrink-0" />
          <span>Accounts</span>
        </button>
      </div>
    </div>
  );
});
