import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useShallow } from "zustand/react/shallow";
import {
  ExternalLink,
  GitBranch,
  Loader2,
  MessageSquare,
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
import { getRelaunchWaitingSessions } from "../lib/relaunchSchedule.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { useSidebarPrefsStore } from "../store/useSidebarPrefsStore.js";

const SCHEDULED_POPOVER_CLOSE_DELAY_MS = 1000;
const SCHEDULED_POPOVER_WIDTH = 320;

const ORIGIN_LABELS: Record<OriginTool, string> = {
  claude_code: "Claude",
  antigravity: "Antigravity",
  codex: "Codex",
  gemini_cli: "Gemini",
  pump: "Pump",
};

export const TopToolbar: React.FC = memo(() => {
  const {
    transport,
    daemonStatus,
    projects,
    sessions,
    activeProjectId,
    activeSessionId,
    selectSession,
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
      transport: s.transport,
      daemonStatus: s.daemonStatus,
      projects: s.projects,
      sessions: s.sessions,
      activeProjectId: s.activeProjectId,
      activeSessionId: s.activeSessionId,
      selectSession: s.selectSession,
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
  const [relaunchScheduled, setRelaunchScheduled] = useState(false);
  const [daemonActiveCount, setDaemonActiveCount] = useState(0);
  const [daemonActiveIds, setDaemonActiveIds] = useState<string[] | null>(null);
  const [scheduledPopoverOpen, setScheduledPopoverOpen] = useState(false);
  const [scheduledPopoverPos, setScheduledPopoverPos] = useState<{
    left: number;
    top: number;
  } | null>(null);
  const relaunchBtnRef = useRef<HTMLButtonElement | null>(null);
  const popoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const relaunchingRef = useRef(false);

  const cancelScheduledPopoverClose = useCallback(() => {
    if (popoverCloseTimerRef.current) {
      clearTimeout(popoverCloseTimerRef.current);
      popoverCloseTimerRef.current = null;
    }
  }, []);

  const openScheduledPopover = useCallback(() => {
    cancelScheduledPopoverClose();
    const btn = relaunchBtnRef.current;
    if (btn) {
      const r = btn.getBoundingClientRect();
      const margin = 8;
      const width = Math.min(SCHEDULED_POPOVER_WIDTH, window.innerWidth - margin * 2);
      const rawLeft = r.left + r.width / 2 - width / 2;
      const left = Math.round(
        Math.max(margin, Math.min(rawLeft, window.innerWidth - width - margin)),
      );
      const top = Math.round(r.bottom + 8);
      setScheduledPopoverPos({ left, top });
    }
    setScheduledPopoverOpen(true);
  }, [cancelScheduledPopoverClose]);

  const scheduleScheduledPopoverClose = useCallback(() => {
    cancelScheduledPopoverClose();
    popoverCloseTimerRef.current = setTimeout(() => {
      popoverCloseTimerRef.current = null;
      setScheduledPopoverOpen(false);
    }, SCHEDULED_POPOVER_CLOSE_DELAY_MS);
  }, [cancelScheduledPopoverClose]);

  useEffect(() => {
    if (!relaunchScheduled) {
      cancelScheduledPopoverClose();
      setScheduledPopoverOpen(false);
    }
  }, [relaunchScheduled, cancelScheduledPopoverClose]);

  useEffect(() => () => cancelScheduledPopoverClose(), [cancelScheduledPopoverClose]);

  const waitingSessions = useMemo(
    () => getRelaunchWaitingSessions(sessions, daemonActiveIds),
    [sessions, daemonActiveIds],
  );
  const activeStatusesKey = useMemo(
    () =>
      sessions
        .filter((s) => s.status === "running" || s.status === "waiting_input")
        .map((s) => `${s.id}:${s.status}`)
        .join(","),
    [sessions],
  );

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

  const triggerRelaunchNow = useCallback(async () => {
    const desktop = (
      window as unknown as {
        pumpDesktop?: { relaunchApp?: () => Promise<{ ok: boolean }> };
      }
    ).pumpDesktop;
    if (relaunchingRef.current) return;
    if (!desktop?.relaunchApp) {
      setRelaunchScheduled(false);
      setOriginToast({
        ok: false,
        text: "Close & reopen Super Mega Pump once to load the updated desktop shell",
      });
      setTimeout(() => setOriginToast(null), 6000);
      return;
    }
    relaunchingRef.current = true;
    setRelaunching(true);
    setRelaunchScheduled(false);
    try {
      await desktop.relaunchApp();
    } catch {
      relaunchingRef.current = false;
      setRelaunching(false);
    }
  }, []);

  // While a relaunch is scheduled, watch active conversations and relaunch automatically
  // as soon as the daemon has zero active sessions (with a short settle check so queued
  // follow-up turns aren't interrupted mid-handoff).
  useEffect(() => {
    if (!relaunchScheduled || relaunching) return;
    if (!relaunchStatus.needed) {
      setRelaunchScheduled(false);
      return;
    }

    let cancelled = false;
    let checking = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;

    const clearSettle = () => {
      if (settleTimer) {
        clearTimeout(settleTimer);
        settleTimer = null;
      }
    };

    const checkReady = async () => {
      if (cancelled || checking || relaunchingRef.current) return;
      checking = true;
      try {
        let activeCount = waitingSessions.length;
        if (transport) {
          const st = await transport.call("daemon.status", {}).catch(() => null);
          if (cancelled) return;
          if (st) {
            activeCount = st.activeSessions;
            setDaemonActiveCount(st.activeSessions);
            setDaemonActiveIds(
              Array.isArray(st.activeSessionIds) ? st.activeSessionIds : null,
            );
          }
        }
        if (activeCount > 0) {
          clearSettle();
          return;
        }
        if (!settleTimer) {
          settleTimer = setTimeout(() => {
            settleTimer = null;
            if (cancelled || relaunchingRef.current) return;
            void (async () => {
              if (transport) {
                const st2 = await transport.call("daemon.status", {}).catch(() => null);
                if (cancelled) return;
                if (st2) {
                  setDaemonActiveCount(st2.activeSessions);
                  setDaemonActiveIds(
                    Array.isArray(st2.activeSessionIds) ? st2.activeSessionIds : null,
                  );
                  if (st2.activeSessions > 0) return;
                }
              }
              await triggerRelaunchNow();
            })();
          }, 600);
        }
      } finally {
        checking = false;
      }
    };

    void checkReady();
    const poll = setInterval(() => void checkReady(), 1500);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearSettle();
    };
  }, [
    relaunchScheduled,
    relaunching,
    relaunchStatus.needed,
    transport,
    waitingSessions.length,
    activeStatusesKey,
    triggerRelaunchNow,
  ]);

  const handleRelaunch = async () => {
    const desktop = (
      window as unknown as {
        pumpDesktop?: { relaunchApp?: () => Promise<{ ok: boolean }> };
      }
    ).pumpDesktop;
    if (relaunching) return;

    // While already Scheduled, clicking the pill keeps the waiting-conversations popover open
    // (individual jump buttons live inside the popover for each conversation).
    if (relaunchScheduled) {
      openScheduledPopover();
      return;
    }

    if (!desktop?.relaunchApp) {
      setOriginToast({
        ok: false,
        text: "Close & reopen Super Mega Pump once to load the updated desktop shell",
      });
      setTimeout(() => setOriginToast(null), 6000);
      return;
    }

    // Check if any chat is currently active on the daemon; if so, schedule the relaunch
    // instead of restarting Electron against the still-busy old daemon.
    let activeCount = waitingSessions.length;
    if (transport) {
      const st = await transport.call("daemon.status", {}).catch(() => null);
      if (st) {
        activeCount = st.activeSessions;
        setDaemonActiveCount(st.activeSessions);
        setDaemonActiveIds(
          Array.isArray(st.activeSessionIds) ? st.activeSessionIds : null,
        );
      }
    }

    if (activeCount > 0) {
      setRelaunchScheduled(true);
      openScheduledPopover();
      return;
    }

    await triggerRelaunchNow();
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
            ref={relaunchBtnRef}
            type="button"
            disabled={relaunching}
            onClick={() => void handleRelaunch()}
            onMouseEnter={() => {
              if (relaunchScheduled) openScheduledPopover();
            }}
            onMouseLeave={() => {
              if (relaunchScheduled) scheduleScheduledPopoverClose();
            }}
            title={
              relaunchScheduled
                ? undefined
                : relaunchStatus.reason
                  ? `SMP files changed (${relaunchStatus.reason}) — click to relaunch`
                  : "SMP files changed — click to relaunch"
            }
            className="app-no-drag inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 text-[10px] font-semibold text-amber-200 transition hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-70"
          >
            <RotateCw
              className={`h-3 w-3 shrink-0 text-amber-300 ${relaunching || relaunchScheduled ? "animate-spin" : ""}`}
            />
            <span>
              {relaunching ? "Relaunching…" : relaunchScheduled ? "Scheduled" : "Relaunch"}
            </span>
          </button>
        )}
        {relaunchStatus.needed &&
          relaunchScheduled &&
          scheduledPopoverOpen &&
          scheduledPopoverPos &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              role="dialog"
              aria-label="Scheduled relaunch waiting conversations"
              onMouseEnter={cancelScheduledPopoverClose}
              onMouseLeave={scheduleScheduledPopoverClose}
              style={{
                left: scheduledPopoverPos.left,
                top: scheduledPopoverPos.top,
                width: SCHEDULED_POPOVER_WIDTH,
                maxWidth: "calc(100vw - 16px)",
              }}
              className="fixed z-[2147483000] rounded-lg border border-slate-700/90 bg-[#131922] p-2.5 text-[11px] text-slate-200 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
            >
              <div className="mb-2 font-semibold text-slate-100">
                {(() => {
                  const count =
                    waitingSessions.length > 0
                      ? waitingSessions.length
                      : Math.max(1, daemonActiveCount);
                  return `Relaunch scheduled — waiting for ${count} conversation${count === 1 ? "" : "s"}:`;
                })()}
              </div>
              {waitingSessions.length > 0 ? (
                <div className="max-h-56 space-y-1.5 overflow-y-auto">
                  {waitingSessions.map((s) => {
                    const isSideChat = Boolean(s.parentSessionId);
                    return (
                      <div
                        key={s.id}
                        className="flex items-center gap-2 rounded-md border border-slate-800 bg-[#0d1117] px-2 py-1.5"
                      >
                        {s.status === "running" ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-400" />
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-cyan-400" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-slate-200" title={s.title}>
                            {s.title}
                          </div>
                          {s.status === "waiting_input" && (
                            <div className="text-[10px] text-cyan-300/90">
                              Waiting for your input
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (s.parentSessionId) {
                              useSidebarPrefsStore
                                .getState()
                                .expandSideChats(s.parentSessionId);
                            }
                            void selectSession(s.id, { pin: true });
                            cancelScheduledPopoverClose();
                            setScheduledPopoverOpen(false);
                          }}
                          title={
                            isSideChat
                              ? `Jump to side chat: ${s.title}`
                              : `Jump to chat: ${s.title}`
                          }
                          aria-label={
                            isSideChat
                              ? `Jump to side chat ${s.title}`
                              : `Jump to chat ${s.title}`
                          }
                          className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[10px] font-medium transition ${
                            isSideChat
                              ? "border border-violet-500/35 bg-violet-500/10 text-violet-200 hover:bg-violet-500/20"
                              : "border border-cyan-500/35 bg-cyan-500/10 text-cyan-200 hover:bg-cyan-500/20"
                          }`}
                        >
                          {isSideChat ? (
                            <GitBranch className="h-3 w-3" />
                          ) : (
                            <MessageSquare className="h-3 w-3" />
                          )}
                          <span>Open</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-slate-400">
                  Waiting for active chat{daemonActiveCount === 1 ? "" : "s"} to finish…
                </div>
              )}
            </div>,
            document.body,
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
