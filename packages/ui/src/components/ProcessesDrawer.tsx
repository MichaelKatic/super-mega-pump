import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FlaskConical,
  Hammer,
  Loader2,
  Play,
  Plus,
  RotateCw,
  Search,
  Server,
  Square,
  Star,
  Terminal as TerminalIcon,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  CommandShortcut,
  ManagedProcess,
  ProcessCategory,
} from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import {
  useWorkspaceSettingsStore,
  type SavedCommand,
} from "../store/useWorkspaceSettingsStore.js";
import { RunnerIcon } from "./RunnerIcon.js";

type Scope = "all" | "project";

const WIDE_LAYOUT_PX = 900;

function formatAgo(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function CategoryIcon({ category }: { category: ProcessCategory }) {
  if (category === "server") return <Play className="h-3 w-3 text-emerald-400" />;
  if (category === "test") return <FlaskConical className="h-3 w-3 text-cyan-400" />;
  if (category === "build") return <Hammer className="h-3 w-3 text-amber-400" />;
  return <TerminalIcon className="h-3 w-3 text-slate-400" />;
}

function savedToShortcut(projectId: string, c: SavedCommand): CommandShortcut {
  const parts = c.commandLine.trim().split(/\s+/);
  return {
    id: `saved:${c.commandLine}`,
    projectId,
    label: c.label,
    command: parts[0] ?? c.commandLine,
    args: parts.slice(1),
    commandLine: c.commandLine,
    runnerKind: "custom",
    category: c.category,
    source: "saved",
  };
}

interface ProjectGroup<T> {
  projectId: string;
  name: string;
  items: T[];
}

/** Items grouped by project: the active project first, then the others alphabetically. */
function groupByProject<T extends { projectId: string }>(
  items: T[],
  projects: Array<{ id: string; name: string }>,
  activeProjectId: string | null,
): Array<ProjectGroup<T>> {
  const groups = new Map<string, ProjectGroup<T>>();
  for (const item of items) {
    let g = groups.get(item.projectId);
    if (!g) {
      g = {
        projectId: item.projectId,
        name: projects.find((p) => p.id === item.projectId)?.name ?? "Unknown project",
        items: [],
      };
      groups.set(item.projectId, g);
    }
    g.items.push(item);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.projectId === activeProjectId) return -1;
    if (b.projectId === activeProjectId) return 1;
    return a.name.localeCompare(b.name);
  });
}

const ProjectHeader: React.FC<{ name: string; count: number; active: boolean; running?: number }> = ({
  name,
  count,
  active,
  running,
}) => (
  <div className="col-span-full flex items-center gap-2 pt-1 text-[11px] font-semibold text-slate-300">
    <span className={active ? "text-cyan-300" : ""}>{name}</span>
    <span className="rounded-full bg-slate-800 px-1.5 text-[10px] font-normal text-slate-400">{count}</span>
    {running ? (
      <span className="rounded-full bg-emerald-500/15 px-1.5 text-[10px] font-normal text-emerald-300">
        {running} running
      </span>
    ) : null}
    <span className="h-px flex-1 bg-slate-800" />
  </div>
);

const ScopeToggle: React.FC<{ scope: Scope; onChange: (s: Scope) => void }> = ({
  scope,
  onChange,
}) => (
  <div className="flex rounded border bg-[#090b10] p-0.5 text-[10px]">
    {(["all", "project"] as const).map((s) => (
      <button
        key={s}
        onClick={() => onChange(s)}
        className={`rounded px-2 py-0.5 ${
          scope === s ? "bg-slate-800 text-white" : "text-slate-400"
        }`}
      >
        {s === "all" ? "All Projects" : "Active Project"}
      </button>
    ))}
  </div>
);

/* -------------------------------- Commands -------------------------------- */

const CommandsTab: React.FC = () => {
  const {
    activeProjectId,
    runnersSnapshot,
    runShortcut,
    startCustomProcess,
  } = usePumpStore(
    useShallow((s) => ({
      activeProjectId: s.activeProjectId,
      runnersSnapshot: s.runnersSnapshot,
      runShortcut: s.runShortcut,
      startCustomProcess: s.startCustomProcess,
    })),
  );
  const { starredRunsByProject, toggleStarredRun, savedCommandsByProject, removeSavedCommand } =
    useWorkspaceSettingsStore(
      useShallow((s) => ({
        starredRunsByProject: s.starredRunsByProject,
        toggleStarredRun: s.toggleStarredRun,
        savedCommandsByProject: s.savedCommandsByProject,
        removeSavedCommand: s.removeSavedCommand,
      })),
    );
  const [customCmd, setCustomCmd] = useState("");

  const starredSet = new Set(
    activeProjectId ? (starredRunsByProject[activeProjectId] ?? []) : [],
  );
  const saved = activeProjectId ? (savedCommandsByProject[activeProjectId] ?? []) : [];
  const detected =
    runnersSnapshot && runnersSnapshot.projectId === activeProjectId
      ? runnersSnapshot.shortcuts
      : [];
  const commands: CommandShortcut[] = activeProjectId
    ? [
        ...detected,
        ...saved
          .filter((c) => !detected.some((d) => d.commandLine === c.commandLine))
          .map((c) => savedToShortcut(activeProjectId, c)),
      ]
    : [];
  const ordered = [...commands].sort((a, b) => {
    const aStar = starredSet.has(a.id) ? 1 : 0;
    const bStar = starredSet.has(b.id) ? 1 : 0;
    if (aStar !== bStar) return bStar - aStar;
    const rank = (c: string) => (c === "server" ? 0 : c === "test" ? 1 : c === "build" ? 2 : 3);
    return rank(a.category) - rank(b.category);
  });

  if (!activeProjectId) {
    return (
      <div className="p-6 text-center text-xs text-slate-500">
        Open a project to see its runnable commands.
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {ordered.length === 0 && (
          <span className="text-xs text-slate-500">
            No runnable commands detected for this project. Run a custom command below and it
            can be saved from the Servers tab.
          </span>
        )}
        {ordered.map((s) => {
          const isStarred = starredSet.has(s.id);
          const isSaved = s.source === "saved";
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
                    ? "Unstar command"
                    : "Star command (pins to front and shows on Project Dashboard)"
                }
                className={`rounded-l-md px-1.5 py-1 transition ${
                  isStarred
                    ? "text-amber-400 hover:text-amber-300"
                    : "text-slate-500 hover:text-amber-300"
                }`}
              >
                <Star className={`h-3 w-3 ${isStarred ? "fill-amber-400" : ""}`} />
              </button>
              <button
                type="button"
                onClick={() => void runShortcut(s)}
                title={`Run: ${s.commandLine}`}
                className={`inline-flex items-center gap-1.5 py-1 pl-0.5 ${
                  isSaved ? "pr-1" : "rounded-r-md pr-2"
                }`}
              >
                <RunnerIcon kind={s.runnerKind} />
                <CategoryIcon category={s.category} />
                <span>{s.label}</span>
              </button>
              {isSaved && (
                <button
                  type="button"
                  onClick={() => removeSavedCommand(activeProjectId, s.commandLine)}
                  title="Remove saved command"
                  className="rounded-r-md px-1.5 py-1 text-slate-500 hover:text-rose-300"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          const cmd = customCmd.trim();
          if (!cmd) return;
          setCustomCmd("");
          void startCustomProcess(cmd, "server");
        }}
        className="mt-3 flex max-w-xl items-center gap-1.5"
      >
        <input
          type="text"
          value={customCmd}
          onChange={(e) => setCustomCmd(e.target.value)}
          placeholder="Run a custom command..."
          className="min-w-0 flex-1 rounded border bg-[#090b10] px-2.5 py-1 font-mono text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          className="rounded bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
        >
          Run
        </button>
      </form>
    </div>
  );
};

/* --------------------------------- Servers -------------------------------- */

const ServerCard: React.FC<{
  proc: ManagedProcess;
  projectName?: string;
  inCommands: boolean;
  logs: string;
  onToggleLogs: () => void;
  logsOpen: boolean;
  onAddToCommands: () => void;
}> = ({ proc, projectName, inCommands, logs, onToggleLogs, logsOpen, onAddToCommands }) => {
  const stopProcess = usePumpStore((s) => s.stopProcess);
  const restartProcess = usePumpStore((s) => s.restartProcess);
  const running = proc.status === "running";
  const starting = running && !proc.ready;

  return (
    <div
      className={`flex flex-col gap-2 rounded-lg border p-3 text-xs transition ${
        running
          ? "border-slate-700 bg-[#0d1117]"
          : "border-slate-800 bg-[#0b0e14] opacity-55 grayscale"
      }`}
    >
      <div className="flex items-start gap-2">
        <span
          className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center"
          title={starting ? "Starting up..." : running ? "Ready" : proc.status}
        >
          {starting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
          ) : running ? (
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" />
          ) : (
            <span className="h-2.5 w-2.5 rounded-full bg-slate-600" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <RunnerIcon kind={proc.runnerKind} />
            <span className="truncate font-semibold text-slate-100">{proc.label}</span>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400">
            <span>
              {starting ? "Starting..." : running ? "Ready" : proc.status}
              {!running && proc.exitCode != null ? ` (exit ${proc.exitCode})` : ""}
            </span>
            {projectName && <span>{projectName}</span>}
            {proc.origin === "chat_agent" && (
              <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/15 px-1 text-violet-300">
                <Bot className="h-2.5 w-2.5" />
                {proc.sessionTitle ?? "AI"}
              </span>
            )}
            {proc.pid && <span>pid {proc.pid}</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {running ? (
            <button
              onClick={() => void stopProcess(proc.id)}
              title="Stop"
              className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
            >
              <Square className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <button
            onClick={() => void restartProcess(proc.id)}
            title={running ? "Restart" : "Start again"}
            className={`rounded p-1 hover:bg-emerald-500/15 ${
              running ? "text-sky-400" : "text-emerald-400"
            }`}
          >
            {running ? <RotateCw className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        <code
          title={proc.commandLine}
          className="min-w-0 flex-1 truncate rounded bg-[#06080c] px-2 py-1 font-mono text-[10px] text-slate-300"
        >
          $ {proc.commandLine}
        </code>
        {inCommands ? (
          <span
            title="Already in Commands"
            className="inline-flex shrink-0 items-center gap-0.5 text-[10px] text-slate-500"
          >
            <Check className="h-3 w-3" />
            In commands
          </span>
        ) : (
          <button
            onClick={onAddToCommands}
            title="Add to Commands"
            className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
          >
            <Plus className="h-3 w-3" />
            Add to commands
          </button>
        )}
      </div>

      {proc.urls.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]">
          {proc.urls.map((u) => (
            <a
              key={u}
              href={u}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-0.5 text-cyan-400 hover:underline"
            >
              {u}
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          ))}
        </div>
      )}

      <button
        onClick={onToggleLogs}
        className="inline-flex items-center gap-0.5 self-start text-[10px] text-slate-500 hover:text-slate-300"
      >
        {logsOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        Output
      </button>
      {logsOpen && (
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-[#06080c] p-2 font-mono text-[10px] leading-relaxed text-slate-300">
          {logs || "(no output yet)"}
        </pre>
      )}
    </div>
  );
};

const ServersTab: React.FC<{ scope: Scope }> = ({ scope }) => {
  const { activeProjectId, projects, processes, processLogs, runnersSnapshot, selectProcess } =
    usePumpStore(
      useShallow((s) => ({
        activeProjectId: s.activeProjectId,
        projects: s.projects,
        processes: s.processes,
        processLogs: s.processLogs,
        runnersSnapshot: s.runnersSnapshot,
        selectProcess: s.selectProcess,
      })),
    );
  const { savedCommandsByProject, addSavedCommand } = useWorkspaceSettingsStore(
    useShallow((s) => ({
      savedCommandsByProject: s.savedCommandsByProject,
      addSavedCommand: s.addSavedCommand,
    })),
  );
  const [logsOpenId, setLogsOpenId] = useState<string | null>(null);

  const servers = processes.filter(
    (p) =>
      (p.origin === "shortcut" || p.category === "server") &&
      (scope === "project" && activeProjectId ? p.projectId === activeProjectId : true),
  );

  const known = (projectId: string): Set<string> => {
    const set = new Set<string>();
    if (projectId === activeProjectId) {
      if (runnersSnapshot?.projectId === activeProjectId) {
        for (const s of runnersSnapshot.shortcuts) set.add(s.commandLine);
      }
    }
    for (const c of savedCommandsByProject[projectId] ?? []) set.add(c.commandLine);
    return set;
  };

  if (servers.length === 0) {
    return (
      <div className="mt-8 px-6 text-center text-xs text-slate-500">
        Nothing running. Click a command in the Commands tab, or ask an AI chat to start a server.
      </div>
    );
  }

  const serverGroups = groupByProject(servers, projects, activeProjectId);
  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      {serverGroups.map((group) => (
        <section
          key={group.projectId}
          className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] content-start gap-2.5"
        >
          <ProjectHeader
            name={group.name}
            count={group.items.length}
            active={group.projectId === activeProjectId}
            running={group.items.filter((p) => p.status === "running").length}
          />
          {group.items.map((proc) => (
        <ServerCard
          key={proc.id}
          proc={proc}
          projectName={projects.find((p) => p.id === proc.projectId)?.name}
          inCommands={known(proc.projectId).has(proc.commandLine)}
          logs={processLogs[proc.id] ?? ""}
          logsOpen={logsOpenId === proc.id}
          onToggleLogs={() => {
            if (logsOpenId === proc.id) {
              setLogsOpenId(null);
            } else {
              setLogsOpenId(proc.id);
              void selectProcess(proc.id);
            }
          }}
          onAddToCommands={() =>
            addSavedCommand(proc.projectId, {
              commandLine: proc.commandLine,
              label: proc.label.length > 40 ? `${proc.label.slice(0, 40)}...` : proc.label,
              category: proc.category,
            })
          }
        />
          ))}
        </section>
      ))}
    </div>
  );
};

/* -------------------------------- AI Terminal ------------------------------ */

const TYPE_FILTERS: Array<{ id: "all" | ProcessCategory; label: string }> = [
  { id: "all", label: "All" },
  { id: "server", label: "Servers" },
  { id: "test", label: "Tests" },
  { id: "build", label: "Builds" },
  { id: "other", label: "Other" },
];

const AiTerminalTab: React.FC<{ scope: Scope }> = ({ scope }) => {
  const { activeProjectId, projects, processes, processLogs, selectProcess } = usePumpStore(
    useShallow((s) => ({
      activeProjectId: s.activeProjectId,
      projects: s.projects,
      processes: s.processes,
      processLogs: s.processLogs,
      selectProcess: s.selectProcess,
    })),
  );
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | ProcessCategory>("all");
  const [activeOnly, setActiveOnly] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [wide, setWide] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setWide(w >= WIDE_LAYOUT_PX);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const q = query.trim().toLowerCase();
  const commands = useMemo(
    () =>
      processes
        .filter((p) => p.origin === "chat_agent")
        .filter((p) => (scope === "project" && activeProjectId ? p.projectId === activeProjectId : true))
        .filter((p) => (typeFilter === "all" ? true : p.category === typeFilter))
        .filter((p) => (activeOnly ? p.status === "running" : true))
        .filter((p) => {
          if (!q) return true;
          return (
            p.commandLine.toLowerCase().includes(q) ||
            (p.sessionTitle ?? "").toLowerCase().includes(q) ||
            (processLogs[p.id] ?? "").toLowerCase().includes(q)
          );
        })
        .sort((a, b) => b.startedAt - a.startedAt),
    [processes, scope, activeProjectId, typeFilter, activeOnly, q, processLogs],
  );

  const expanded = commands.find((p) => p.id === expandedId) ?? null;
  const commandGroups = useMemo(
    () => groupByProject(commands, projects, activeProjectId),
    [commands, projects, activeProjectId],
  );
  /** Rows under a header per project, so commands from different projects don't mix. */
  const renderGrouped = (renderItem: (proc: ManagedProcess) => React.ReactNode) =>
    commandGroups.map((group) => (
      <div key={group.projectId} className="space-y-1">
        <ProjectHeader
          name={group.name}
          count={group.items.length}
          active={group.projectId === activeProjectId}
          running={group.items.filter((p) => p.status === "running").length}
        />
        {group.items.map(renderItem)}
      </div>
    ));

  const toggle = (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(id);
    void selectProcess(id);
  };

  const renderOutput = (proc: ManagedProcess) => (
    <div className="flex min-h-0 flex-1 flex-col bg-[#06080c]">
      <div className="flex items-start gap-2 border-b px-2.5 py-1.5">
        <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[10px] text-slate-400">
          $ {proc.commandLine}
        </code>
        <button
          onClick={() => setExpandedId(null)}
          title="Close"
          className="shrink-0 rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap p-2.5 font-mono text-[11px] leading-relaxed text-slate-300">
        {processLogs[proc.id] || (proc.status === "running" ? "(running, no output yet...)" : "(no output)")}
      </pre>
    </div>
  );

  const row = (proc: ManagedProcess) => {
    const selected = expandedId === proc.id;
    return (
      <button
        key={proc.id}
        onClick={() => toggle(proc.id)}
        className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition ${
          selected
            ? "border-cyan-500/40 bg-cyan-500/10"
            : "border-transparent bg-[#0d1117] hover:border-slate-700"
        }`}
      >
        <span className="shrink-0">
          {proc.status === "running" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
          ) : proc.status === "failed" ? (
            <XCircle className="h-3.5 w-3.5 text-rose-400" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500/80" />
          )}
        </span>
        <CategoryIcon category={proc.category} />
        <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-200">
          {proc.commandLine}
        </code>
        {proc.sessionTitle && (
          <span className="hidden max-w-[160px] shrink-0 items-center gap-0.5 truncate rounded bg-violet-500/15 px-1 text-[10px] text-violet-300 sm:inline-flex">
            <Bot className="h-2.5 w-2.5 shrink-0" />
            <span className="truncate">{proc.sessionTitle}</span>
          </span>
        )}
        <span className="shrink-0 text-[10px] text-slate-500">{formatAgo(proc.startedAt)}</span>
      </button>
    );
  };

  return (
    <div ref={rootRef} className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b bg-[#0b0e14] px-3 py-1.5">
        <div className="relative min-w-[160px] max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-2 top-1.5 h-3 w-3 text-slate-500" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search commands, chats, output..."
            className="w-full rounded border bg-[#090b10] py-1 pl-6 pr-2 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          />
        </div>
        <div className="flex rounded border bg-[#090b10] p-0.5 text-[10px]">
          {TYPE_FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setTypeFilter(f.id)}
              className={`rounded px-2 py-0.5 ${
                typeFilter === f.id ? "bg-slate-800 text-white" : "text-slate-400"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <button
          onClick={() => setActiveOnly((v) => !v)}
          className={`rounded border px-2 py-0.5 text-[10px] ${
            activeOnly
              ? "border-amber-500/50 bg-amber-500/15 text-amber-200"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Running only
        </button>
        <span className="ml-auto text-[10px] text-slate-500">{commands.length} commands</span>
      </div>

      {commands.length === 0 ? (
        <div className="mt-8 px-6 text-center text-xs text-slate-500">
          No AI commands match. Commands the AI runs in chats show up here with their output.
        </div>
      ) : wide && expanded ? (
        <div className="flex min-h-0 flex-1">
          <div className="w-[45%] shrink-0 space-y-2 overflow-y-auto border-r p-2">
            {renderGrouped(row)}
          </div>
          {renderOutput(expanded)}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
          {renderGrouped((proc) => (
            <React.Fragment key={proc.id}>
              {row(proc)}
              {!wide && expanded?.id === proc.id && (
                <div className="ml-4 flex max-h-72 min-h-[120px] overflow-hidden rounded-md border">
                  {renderOutput(proc)}
                </div>
              )}
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
};

/* ---------------------------------- Shell ---------------------------------- */

export const ProcessesDrawer: React.FC = memo(() => {
  const { activeProjectId, processes, runTab, setRunTab, clearExitedProcesses } = usePumpStore(
    useShallow((s) => ({
      activeProjectId: s.activeProjectId,
      processes: s.processes,
      runTab: s.runTab,
      setRunTab: s.setRunTab,
      clearExitedProcesses: s.clearExitedProcesses,
    })),
  );
  const [scope, setScope] = useState<Scope>("all");
  const refreshRunnersAndProcesses = usePumpStore((s) => s.refreshRunnersAndProcesses);

  // The detected commands belong to one project: reload them whenever the active project changes.
  useEffect(() => {
    void refreshRunnersAndProcesses();
  }, [activeProjectId, refreshRunnersAndProcesses]);

  const inScope = (p: ManagedProcess) =>
    scope === "project" && activeProjectId ? p.projectId === activeProjectId : true;
  const serverProcs = processes.filter(
    (p) => (p.origin === "shortcut" || p.category === "server") && inScope(p),
  );
  const startingCount = serverProcs.filter((p) => p.status === "running" && !p.ready).length;
  const runningCount = serverProcs.filter((p) => p.status === "running").length;
  const aiRunning = processes.filter(
    (p) => p.origin === "chat_agent" && p.status === "running" && inScope(p),
  ).length;

  const tabs: Array<{ id: "commands" | "servers" | "ai"; label: string; icon: React.ReactNode; badge?: React.ReactNode }> = [
    { id: "commands", label: "Commands", icon: <Play className="h-3.5 w-3.5" /> },
    {
      id: "servers",
      label: "Servers",
      icon: <Server className="h-3.5 w-3.5" />,
      badge:
        startingCount > 0 ? (
          <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
        ) : runningCount > 0 ? (
          <span className="rounded-full bg-emerald-500/20 px-1.5 text-[9px] font-semibold text-emerald-300">
            {runningCount}
          </span>
        ) : undefined,
    },
    {
      id: "ai",
      label: "AI Terminal",
      icon: <Bot className="h-3.5 w-3.5" />,
      badge:
        aiRunning > 0 ? (
          <span className="rounded-full bg-amber-500/20 px-1.5 text-[9px] font-semibold text-amber-300">
            {aiRunning}
          </span>
        ) : undefined,
    },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-[#0d1117] px-2 py-1 text-xs">
        <div className="flex items-center gap-0.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setRunTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium transition ${
                runTab === t.id
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:bg-slate-800/50 hover:text-slate-200"
              }`}
            >
              {t.icon}
              {t.label}
              {t.badge}
            </button>
          ))}
        </div>
        {runTab !== "commands" && (
          <div className="flex items-center gap-2">
            <ScopeToggle scope={scope} onChange={setScope} />
            {runTab === "servers" && (
              <button
                onClick={() => void clearExitedProcesses()}
                title="Clear stopped servers"
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {runTab === "commands" && <CommandsTab />}
      {runTab === "servers" && <ServersTab scope={scope} />}
      {runTab === "ai" && <AiTerminalTab scope={scope} />}
    </div>
  );
});
