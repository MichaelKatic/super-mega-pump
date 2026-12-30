import React, { memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  BookOpen,
  Calendar,
  ExternalLink,
  Eye,
  FileCode2,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Loader2,
  MessageSquare,
  PenLine,
  Play,
  RefreshCw,
  Sparkles,
  Square,
  Star,
  Users,
} from "lucide-react";
import type {
  ExternalServer,
  GitHubAccount,
  GitHubIssueItem,
  ProjectFileActivityStat,
  ProjectRunnersSnapshot,
} from "@pump/shared";
import { useDockLayoutStore } from "../layout/useDockLayoutStore.js";
import { openLinkWithMode } from "../store/useLinkPrefsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { useThemeStore } from "../store/useThemeStore.js";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { ProjectGitSections } from "./ProjectGitSections.js";
import { ProjectMediaSections } from "./ProjectMediaSections.js";
import { RunnerIcon } from "./RunnerIcon.js";
import { SmpBrandText } from "./SettingsModal.js";

function formatDate(ts: number | null): string {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  } catch {
    return "—";
  }
}

function formatDateTime(ts: number | null): string {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return "—";
  }
}

function originLabel(origin: string): string {
  if (origin === "claude_code") return "Claude Code";
  if (origin === "antigravity") return "Antigravity";
  if (origin === "codex") return "Codex";
  if (origin === "pump") return "Super Mega Pump";
  return origin;
}

export const ProjectOverviewTabView: React.FC<{ projectId: string }> = memo(
  ({ projectId }) => {
    const {
      transport,
      projects,
      overview,
      loading,
      connected,
      processes,
      runShortcut,
      stopProcess,
      refreshProjectOverview,
      openFileTab,
    } = usePumpStore(
      useShallow((s) => ({
        transport: s.transport,
        projects: s.projects,
        overview: s.projectOverviewByProjectId[projectId] ?? null,
        loading: Boolean(s.projectOverviewLoadingById[projectId]),
        connected: s.connected,
        processes: s.processes,
        runShortcut: s.runShortcut,
        stopProcess: s.stopProcess,
        refreshProjectOverview: s.refreshProjectOverview,
        openFileTab: s.openFileTab,
      })),
    );

    const openIssueModal = useThemeStore((s) => s.openIssueModal);
    const starredRunsByProject = useWorkspaceSettingsStore(
      (s) => s.starredRunsByProject,
    );

    const project = projects.find((p) => p.id === projectId) ?? null;
    const [projectRunners, setProjectRunners] =
      useState<ProjectRunnersSnapshot | null>(null);
    const [smpIssues, setSmpIssues] = useState<GitHubIssueItem[]>([]);
    const [loadingSmpIssues, setLoadingSmpIssues] = useState(false);

    useEffect(() => {
      if (!connected || overview || loading) return;
      void refreshProjectOverview(projectId);
    }, [connected, overview, loading, projectId, refreshProjectOverview]);

    useEffect(() => {
      if (!transport || !connected) return;
      let cancelled = false;
      void transport
        .call("processes.shortcuts", { projectId })
        .then((snap) => {
          if (!cancelled) setProjectRunners(snap);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [transport, connected, projectId]);

    // Servers for this project that SMP did not start (a terminal, an earlier
    // session...). The daemon finds them from the OS port/process tables and
    // checks the URL answers; polled while the dashboard is open.
    const [externalServers, setExternalServers] = useState<ExternalServer[]>([]);
    const [externalTick, setExternalTick] = useState(0);
    const runningCount = processes.filter((p) => p.status === "running").length;
    useEffect(() => {
      if (!transport || !connected) return;
      let cancelled = false;
      const load = () => {
        if (document.hidden) return;
        void transport
          .call("processes.external", { projectId })
          .then((list) => {
            if (!cancelled) setExternalServers(list);
          })
          .catch(() => {});
      };
      load();
      const timer = window.setInterval(load, 10_000);
      return () => {
        cancelled = true;
        window.clearInterval(timer);
      };
    }, [transport, connected, projectId, runningCount, externalTick]);

    const stopExternal = async (stopPid: number) => {
      if (!transport) return;
      setExternalServers((list) => list.filter((e) => e.stopPid !== stopPid));
      await transport.call("processes.stopExternal", { stopPid }).catch(() => {});
      setExternalTick((n) => n + 1);
    };

    const [ghAccounts, setGhAccounts] = useState<GitHubAccount[]>([]);
    const [switchingGh, setSwitchingGh] = useState(false);
    const [ghError, setGhError] = useState<string | null>(null);

    useEffect(() => {
      if (!transport || !connected) return;
      let cancelled = false;
      void transport
        .call("github.listAccounts", {})
        .then((list) => {
          if (!cancelled) setGhAccounts(list);
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }, [transport, connected]);

    const switchGhAccount = async (value: string) => {
      if (!transport) return;
      const [host, login] = value.split("|");
      if (!host || !login) return;
      setSwitchingGh(true);
      setGhError(null);
      try {
        setGhAccounts(await transport.call("github.switchAccount", { host, login }));
        await refreshProjectOverview(projectId, true);
      } catch (e) {
        setGhError(e instanceof Error ? e.message : String(e));
      } finally {
        setSwitchingGh(false);
      }
    };

    useEffect(() => {
      if (!transport || !connected || !project?.isSelfRepo) return;
      let cancelled = false;
      setLoadingSmpIssues(true);
      void transport
        .call("issues.list", { state: "all" })
        .then((res) => {
          if (!cancelled) setSmpIssues(res.issues);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingSmpIssues(false);
        });
      return () => {
        cancelled = true;
      };
    }, [transport, connected, project?.isSelfRepo]);

    const starredRunIds = new Set(starredRunsByProject[projectId] ?? []);
    const projectProcesses = processes.filter((p) => p.projectId === projectId);
    const starredShortcuts = (projectRunners?.shortcuts ?? []).filter((s) =>
      starredRunIds.has(s.id),
    );
    const activeProjectProcesses = projectProcesses.filter(
      (p) => p.status === "running",
    );

    const renderFileList = (
      title: string,
      icon: React.ReactNode,
      items: ProjectFileActivityStat[],
      countKey: "userOpenCount" | "userEditCount" | "aiEditCount",
      emptyLabel: string,
    ) => (
      <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-200">
          {icon}
          <span>{title}</span>
        </div>
        {items.length === 0 ? (
          <p className="text-[11px] text-slate-500">{emptyLabel}</p>
        ) : (
          <div className="space-y-1.5">
            {items.map((f) => {
              const count = f[countKey];
              const maxCount = Math.max(1, items[0]![countKey]);
              const pct = Math.max(8, Math.round((count / maxCount) * 100));
              const filename = f.relativePath.split("/").pop() || f.relativePath;
              return (
                <button
                  key={f.relativePath}
                  type="button"
                  onClick={() =>
                    void openFileTab(projectId, f.relativePath, { pin: false })
                  }
                  title={f.relativePath}
                  className="group block w-full rounded-md px-2 py-1.5 text-left transition hover:bg-slate-800/60"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="flex min-w-0 items-center gap-1.5 text-slate-200 group-hover:text-cyan-200">
                      <FileTypeIcon filename={filename} />
                      <span className="truncate font-mono">{f.relativePath}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">
                      {count}×
                    </span>
                  </div>
                  <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-violet-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );

    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-800/80 bg-[#0d1117]/80 px-5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <FolderGit2 className="h-4 w-4 shrink-0 text-cyan-400" />
              <h1 className="truncate text-sm font-semibold text-white">
                {project?.isSelfRepo ? (
                  <SmpBrandText />
                ) : (
                  (overview?.projectName ?? project?.name ?? "Project Overview").replace(
                    /\s*\(Self\)\s*$/i,
                    "",
                  )
                )}
              </h1>
              {overview?.defaultBranch && (
                <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  <GitBranch className="h-2.5 w-2.5 text-cyan-400" />
                  {overview.defaultBranch}
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
              {overview?.rootPath ?? project?.rootPath ?? ""}
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void refreshProjectOverview(projectId, true)}
            title="Refresh project stats"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-700/80 bg-[#090b10] px-2.5 py-1 text-xs text-slate-300 transition hover:border-cyan-500/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin text-cyan-400" : ""}`} />
            <span>{loading ? "Refreshing…" : "Refresh"}</span>
          </button>
        </header>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {!overview && loading ? (
            <div className="flex h-64 flex-col items-center justify-center gap-2.5 text-xs text-slate-400">
              <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
              <span>Loading project overview & GitHub stats…</span>
            </div>
          ) : !overview ? (
            <div className="flex h-64 items-center justify-center text-xs text-slate-500">
              Project overview unavailable.
            </div>
          ) : (
            <div className="mx-auto max-w-6xl space-y-5">
              {/* Top KPI Cards */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Conversations</span>
                    <MessageSquare className="h-3.5 w-3.5 text-cyan-400" />
                  </div>
                  <div className="mt-2 text-2xl font-bold text-white">
                    {overview.conversations.total}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {overview.conversations.totalMessages.toLocaleString()} messages
                    {overview.conversations.sideChats > 0
                      ? ` · ${overview.conversations.sideChats} side chats`
                      : ""}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Commits & PRs</span>
                    <GitCommitHorizontal className="h-3.5 w-3.5 text-violet-400" />
                  </div>
                  <div className="mt-2 text-2xl font-bold text-white">
                    {overview.github.isGitRepo
                      ? overview.github.totalCommits.toLocaleString()
                      : "—"}
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <GitPullRequest className="h-3 w-3 text-emerald-400" />
                    <span>
                      {overview.github.totalPrs !== null
                        ? `${overview.github.totalPrs} PRs${
                            overview.github.prSource === "git_log_heuristic"
                              ? " (git log)"
                              : overview.github.openPrs !== null
                                ? ` (${overview.github.openPrs} open)`
                                : ""
                          }`
                        : "Not a Git repo"}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Run Commands</span>
                    <Play className="h-3.5 w-3.5 text-emerald-400" />
                  </div>
                  <div className="mt-2 text-2xl font-bold text-white">
                    {overview.runs.totalCommands}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {overview.runs.currentlyRunning > 0
                      ? `${overview.runs.currentlyRunning} running now`
                      : "0 active processes"}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Originally Created</span>
                    <Calendar className="h-3.5 w-3.5 text-amber-400" />
                  </div>
                  <div className="mt-2 text-lg font-bold text-white">
                    {formatDate(overview.dates.originallyCreatedAt)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    {overview.dates.originallyCreatedSource === "git_first_commit"
                      ? "First git commit"
                      : overview.dates.originallyCreatedSource === "filesystem"
                        ? "Folder created"
                        : "Added to SMP"}
                  </div>
                </div>
              </div>

              <ProjectGitSections projectId={projectId} />

              {/* Project Dates + Conversations Breakdown + AI Notes */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {/* Dates & Timeline */}
                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <Calendar className="h-3.5 w-3.5 text-amber-400" />
                    <span>Project Timeline</span>
                  </div>
                  <dl className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-400">Originally Created</dt>
                      <dd className="font-mono text-slate-200">
                        {formatDate(overview.dates.originallyCreatedAt)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-400">Added to SMP</dt>
                      <dd className="font-mono text-slate-200">
                        {formatDate(overview.dates.addedToSmpAt)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-400">Last Activity</dt>
                      <dd className="font-mono text-slate-200">
                        {formatDateTime(overview.dates.lastActivityAt)}
                      </dd>
                    </div>
                    {overview.github.isGitRepo && (
                      <div className="flex items-center justify-between">
                        <dt className="text-slate-400">Active Span</dt>
                        <dd className="font-mono text-slate-200">
                          {overview.github.repoSpanWeeks} wks
                        </dd>
                      </div>
                    )}
                  </dl>
                </div>

                {/* Conversations by Origin */}
                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-200">
                    <MessageSquare className="h-3.5 w-3.5 text-cyan-400" />
                    <span>Conversations Breakdown</span>
                  </div>
                  <div className="space-y-2 text-xs">
                    {Object.entries(overview.conversations.byOrigin).length === 0 ? (
                      <p className="text-[11px] text-slate-500">No conversations yet.</p>
                    ) : (
                      Object.entries(overview.conversations.byOrigin)
                        .sort((a, b) => b[1] - a[1])
                        .map(([origin, count]) => (
                          <div key={origin} className="flex items-center justify-between">
                            <span className="text-slate-300">{originLabel(origin)}</span>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300">
                              {count}
                            </span>
                          </div>
                        ))
                    )}
                    <div className="mt-2 flex flex-wrap gap-2 border-t border-slate-800/80 pt-2 text-[11px] text-slate-400">
                      <span>Starred: {overview.conversations.starred}</span>
                      <span>·</span>
                      <span>Running: {overview.conversations.running}</span>
                      <span>·</span>
                      <span>Side chats: {overview.conversations.sideChats}</span>
                    </div>
                  </div>
                </div>

                {/* AI Notes Stats */}
                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                      <BookOpen className="h-3.5 w-3.5 text-violet-400" />
                      <span>AI Notes</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => useDockLayoutStore.getState().openTool("notes")}
                      className="rounded px-2 py-0.5 text-[11px] text-cyan-400 hover:bg-slate-800"
                    >
                      Open Notes
                    </button>
                  </div>
                  <dl className="space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-400">AI_TOOLING.pump.md</dt>
                      <dd
                        className={
                          overview.aiNotes.hasNotesFile
                            ? "font-medium text-emerald-400"
                            : "text-slate-500"
                        }
                      >
                        {overview.aiNotes.hasNotesFile ? "Configured" : "Not created"}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-400">Active Rules</dt>
                      <dd className="font-mono text-slate-200">
                        {overview.aiNotes.activeRules} / {overview.aiNotes.totalRules}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between">
                      <dt className="text-slate-400">Indexed References</dt>
                      <dd className="font-mono text-slate-200">
                        {overview.aiNotes.indexedReferences}
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>

              {/* File Activity (3 columns: User Opened, User Edited, AI Edited) */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {renderFileList(
                  "Most Opened by You",
                  <Eye className="h-3.5 w-3.5 text-cyan-400" />,
                  overview.files.mostOpenedByUser,
                  "userOpenCount",
                  "Open files from the Explorer to track your most viewed files.",
                )}
                {renderFileList(
                  "Most Edited by You",
                  <PenLine className="h-3.5 w-3.5 text-amber-400" />,
                  overview.files.mostEditedByUser,
                  "userEditCount",
                  "Save edits in file tabs to track your most edited files.",
                )}
                {renderFileList(
                  "Most Edited by AI",
                  <Sparkles className="h-3.5 w-3.5 text-violet-400" />,
                  overview.files.mostEditedByAi,
                  "aiEditCount",
                  "No AI-touched files recorded for this project yet.",
                )}
              </div>

              {/* GitHub & Contributors + Recent Run Commands */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4 lg:col-span-2">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                      <Users className="h-3.5 w-3.5 text-emerald-400" />
                      <span>
                        GitHub & Contributors ({overview.github.totalContributors})
                      </span>
                    </div>
                    {ghAccounts.length > 0 && (
                      <label
                        className="flex items-center gap-1.5 text-[11px] text-slate-500"
                        title="Active GitHub account (gh CLI). Switching applies to all projects on this machine."
                      >
                        <span>Account</span>
                        <select
                          value={(() => {
                            const a = ghAccounts.find((x) => x.active);
                            return a ? `${a.host}|${a.login}` : "";
                          })()}
                          disabled={switchingGh}
                          onChange={(e) => void switchGhAccount(e.target.value)}
                          className="rounded border border-slate-700 bg-[#0d1117] px-1.5 py-0.5 text-[11px] text-slate-200 outline-none focus:border-emerald-500"
                        >
                          {ghAccounts.map((a) => (
                            <option key={`${a.host}|${a.login}`} value={`${a.host}|${a.login}`}>
                              {a.login}
                              {a.host !== "github.com" ? ` (${a.host})` : ""}
                              {a.valid ? "" : " (token invalid)"}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <span className="text-[11px] text-slate-500">
                      {overview.github.totalCommits.toLocaleString()} commits
                      {overview.github.totalPrs !== null
                        ? ` · ${overview.github.totalPrs} PRs`
                        : ""}
                    </span>
                  </div>

                  {ghError && (
                    <p className="mb-2 text-[11px] text-rose-400">{ghError}</p>
                  )}
                  {!overview.github.isGitRepo ? (
                    <p className="text-xs text-slate-500">
                      This project folder is not a Git repository.
                    </p>
                  ) : overview.github.contributors.length === 0 ? (
                    <p className="text-xs text-slate-500">No commits found yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {overview.github.contributors.map((c) => (
                        <div key={`${c.name}-${c.email}`} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0 truncate">
                              <span className="font-medium text-slate-200">
                                {c.name}
                              </span>
                              {c.email && (
                                <span className="ml-1.5 text-[10px] text-slate-500">
                                  {c.email}
                                </span>
                              )}
                            </div>
                            <div className="shrink-0 font-mono text-[11px] text-slate-400">
                              <span className="text-slate-200">{c.commits}</span> commits ·{" "}
                              <span className="text-cyan-300">{c.commitsPerWeek}/wk</span> ·{" "}
                              {c.sharePct}%
                            </div>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-cyan-400"
                              style={{ width: `${Math.max(4, c.sharePct)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Runs Section: Starred & Active Runs + Recent History */}
                <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
                      <Play className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Runs ({overview.runs.totalCommands})</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => useDockLayoutStore.getState().openTool("run")}
                      className="text-[11px] text-cyan-400 hover:underline"
                    >
                      Open Run tab →
                    </button>
                  </div>

                  {/* Starred Run Operations */}
                  <div className="mb-3">
                    <div className="mb-1.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-amber-300/90">
                      <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                      <span>Starred Runs</span>
                    </div>
                    {starredShortcuts.length === 0 ? (
                      <p className="rounded-lg border border-dashed border-slate-800 px-2.5 py-2 text-[11px] text-slate-500">
                        Star run operations in the Run tab to pin them here and at the top of Run.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {starredShortcuts.map((sc) => {
                          const runningProc = activeProjectProcesses.find(
                            (p) =>
                              p.commandLine === sc.commandLine ||
                              p.label === sc.label ||
                              // chat-started runs may wrap the command, e.g. "cd app && npm run dev"
                              p.commandLine.includes(sc.commandLine),
                          );
                          // first match is the best one (expected port, then pages)
                          const ext = runningProc
                            ? undefined
                            : externalServers.find((e) => e.shortcutId === sc.id);
                          const openUrl = runningProc?.urls[0] ?? ext?.url;
                          const isRunning = Boolean(runningProc || ext);
                          const stop = () =>
                            runningProc
                              ? void stopProcess(runningProc.id)
                              : ext
                                ? void stopExternal(ext.stopPid)
                                : undefined;
                          const iconBtn =
                            "inline-flex h-6 w-6 items-center justify-center rounded";
                          return (
                            <div
                              key={sc.id}
                              className="relative flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090b10] px-2.5 py-1.5 text-xs"
                            >
                              {isRunning && (
                                <span
                                  title={
                                    ext
                                      ? `Running (started outside SMP: ${ext.rootCommandLine})`
                                      : "Running"
                                  }
                                  className="absolute -left-1 -top-1 h-2.5 w-2.5 rounded-full bg-emerald-400 ring-2 ring-[#090b10]"
                                />
                              )}
                              <div className="flex min-w-0 items-center gap-1.5">
                                <RunnerIcon kind={sc.runnerKind} />
                                <span className="truncate font-medium text-slate-200">
                                  {sc.label}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                {isRunning && openUrl && (
                                  <button
                                    type="button"
                                    onClick={() => openLinkWithMode(openUrl, "external")}
                                    title={`Open ${openUrl} in your default browser`}
                                    aria-label="Open"
                                    className={`${iconBtn} bg-cyan-600/20 text-cyan-300 hover:bg-cyan-600/30`}
                                  >
                                    <ExternalLink className="h-3 w-3" />
                                  </button>
                                )}
                                {isRunning ? (
                                  <button
                                    type="button"
                                    onClick={stop}
                                    title="Stop"
                                    aria-label="Stop"
                                    className={`${iconBtn} bg-rose-600/20 text-rose-300 hover:bg-rose-600/30`}
                                  >
                                    <Square className="h-2.5 w-2.5 fill-current" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => void runShortcut(sc)}
                                    title={`Start: ${sc.commandLine}`}
                                    aria-label="Start"
                                    className={`${iconBtn} bg-emerald-600/20 text-emerald-300 hover:bg-emerald-600/30`}
                                  >
                                    <Play className="h-3 w-3 fill-current" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Servers running outside SMP that aren't shown in a starred row */}
                  {(() => {
                    const seen = new Set<number>();
                    const others = externalServers.filter((e) => {
                      if (e.shortcutId && starredRunIds.has(e.shortcutId)) return false;
                      if (seen.has(e.stopPid)) return false; // one row per server
                      seen.add(e.stopPid);
                      return true;
                    });
                    if (others.length === 0) return null;
                    return (
                      <div className="mb-3 space-y-1">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                          Running outside SMP ({others.length})
                        </div>
                        {others.map((e) => {
                          const sc = projectRunners?.shortcuts.find((s) => s.id === e.shortcutId);
                          return (
                            <div
                              key={`${e.stopPid}-${e.port}`}
                              title={e.rootCommandLine}
                              className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1 text-[11px]"
                            >
                              <span className="truncate font-mono text-emerald-200">
                                {sc?.label ?? e.rootCommandLine}
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => openLinkWithMode(e.url, "external")}
                                  title={`Open ${e.url} in your default browser`}
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-cyan-300 hover:bg-cyan-500/20"
                                >
                                  <ExternalLink className="h-2.5 w-2.5" />
                                  Open
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void stopExternal(e.stopPid)}
                                  className="rounded px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                                >
                                  Stop
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* Active running processes */}
                  {activeProjectProcesses.length > 0 && (
                    <div className="mb-3 space-y-1">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
                        Active Processes ({activeProjectProcesses.length})
                      </div>
                      {activeProjectProcesses.map((proc) => (
                        <div
                          key={proc.id}
                          className="flex items-center justify-between gap-2 rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1 text-[11px]"
                        >
                          <span className="truncate font-mono text-emerald-200">
                            {proc.label || proc.command}
                          </span>
                          <button
                            type="button"
                            onClick={() => void stopProcess(proc.id)}
                            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20"
                          >
                            Stop
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Recent Run Commands */}
                  {overview.runs.recentCommands.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                        Recent Runs
                      </div>
                      {overview.runs.recentCommands.slice(0, 5).map((r, idx) => (
                        <div
                          key={`${r.startedAt}-${idx}`}
                          className="rounded-md border border-slate-800/70 bg-[#090b10] px-2.5 py-1.5"
                        >
                          <div className="truncate font-mono text-[11px] text-slate-200">
                            {r.label || r.command}
                          </div>
                          <div className="mt-0.5 flex items-center justify-between text-[10px] text-slate-500">
                            <span>{r.runnerKind ?? "custom"}</span>
                            <span>{formatDateTime(r.startedAt)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <ProjectMediaSections
                projectId={projectId}
                onOpenFile={(relativePath) =>
                  void openFileTab(projectId, relativePath, { pin: false })
                }
              />

              {/* SMP-Only: User-Submitted Issues Section (GitHub Issues) */}
              {project?.isSelfRepo && (
                <div className="rounded-xl border border-rose-500/25 bg-[#0d1117] p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                      <span className="smp-issue-dot inline-flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white">
                        !
                      </span>
                      <span>
                        <SmpBrandText /> — User Submitted Issues (
                        {smpIssues.filter((i) => i.state === "open").length}{" "}
                        open)
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openIssueModal({ tab: "report", highlight: null })
                        }
                        className="rounded-md bg-rose-600/20 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-600/30"
                      >
                        + Report Issue
                      </button>
                      <button
                        type="button"
                        onClick={() => openIssueModal({ tab: "list" })}
                        className="text-[11px] text-cyan-400 hover:underline"
                      >
                        View all →
                      </button>
                    </div>
                  </div>
                  {loadingSmpIssues && smpIssues.length === 0 ? (
                    <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                      Loading GitHub issues…
                    </div>
                  ) : smpIssues.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No issues submitted yet. Highlight any text or click the
                      red ! button in the header to submit one.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      {smpIssues.slice(0, 8).map((iss) => (
                        <button
                          key={iss.number}
                          type="button"
                          onClick={() => openLinkWithMode(iss.url, "external")}
                          className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#090b10] p-2.5 text-left transition hover:border-cyan-500/50"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                                  iss.state === "open"
                                    ? "bg-rose-500/15 text-rose-300"
                                    : "bg-emerald-500/15 text-emerald-300"
                                }`}
                              >
                                {iss.state === "open" ? "Open" : "Closed"}
                              </span>
                              <span className="font-mono text-[10px] text-slate-500">
                                #{iss.number}
                              </span>
                              {iss.component && (
                                <span className="rounded bg-cyan-500/10 px-1 py-0.5 font-mono text-[9px] text-cyan-300">
                                  {iss.component}
                                </span>
                              )}
                            </div>
                            <ExternalLink className="h-3 w-3 shrink-0 text-slate-500" />
                          </div>
                          <div className="mt-1 line-clamp-1 text-xs font-medium text-slate-100">
                            {iss.title}
                          </div>
                          <div className="mt-1 text-[10px] text-slate-500">
                            by {iss.author}
                            {iss.version ? ` · v${iss.version}` : ""}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  },
);
