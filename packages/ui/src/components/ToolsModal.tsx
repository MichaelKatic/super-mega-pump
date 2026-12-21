import React, { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  CheckCircle2,
  Cpu,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import type { ToolCategory } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

export const ToolsModal: React.FC = () => {
  const {
    toolsModalOpen,
    toolsModalMode,
    openToolsModal,
    closeToolsModal,
    activeSessionId,
    sessions,
    globalToolPolicy,
    sessionToolPolicy,
    refreshToolPolicies,
    setGlobalTool,
    setSessionToolOverride,
    resetSessionTools,
    addCustomCli,
    removeCustomCli,
    addMcpServer,
    removeMcpServer,
  } = usePumpStore(
    useShallow((s) => ({
      toolsModalOpen: s.toolsModalOpen,
      toolsModalMode: s.toolsModalMode,
      openToolsModal: s.openToolsModal,
      closeToolsModal: s.closeToolsModal,
      activeSessionId: s.activeSessionId,
      sessions: s.sessions,
      globalToolPolicy: s.globalToolPolicy,
      sessionToolPolicy: s.sessionToolPolicy,
      refreshToolPolicies: s.refreshToolPolicies,
      setGlobalTool: s.setGlobalTool,
      setSessionToolOverride: s.setSessionToolOverride,
      resetSessionTools: s.resetSessionTools,
      addCustomCli: s.addCustomCli,
      removeCustomCli: s.removeCustomCli,
      addMcpServer: s.addMcpServer,
      removeMcpServer: s.removeMcpServer,
    })),
  );

  const [category, setCategory] = useState<"all" | "project" | ToolCategory>("all");
  const [query, setQuery] = useState("");
  const [rescanning, setRescanning] = useState(false);

  const [showAddCli, setShowAddCli] = useState(false);
  const [cliName, setCliName] = useState("");
  const [cliCmd, setCliCmd] = useState("");
  const [cliDesc, setCliDesc] = useState("");

  const [showAddMcp, setShowAddMcp] = useState(false);
  const [mcpName, setMcpName] = useState("");
  const [mcpCmd, setMcpCmd] = useState("");
  const [mcpArgs, setMcpArgs] = useState("");

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const isSessionMode = toolsModalMode === "session" && Boolean(activeSession);
  const activePolicy = isSessionMode ? sessionToolPolicy : globalToolPolicy;

  const projectRelevantCount = useMemo(() => {
    return (activePolicy?.tools ?? []).filter(
      (t) => t.usedInProject || t.detectedInProject,
    ).length;
  }, [activePolicy]);

  const filteredTools = useMemo(() => {
    const list = activePolicy?.tools ?? [];
    const q = query.trim().toLowerCase();
    return list
      .filter((t) => {
        if (category === "project") {
          if (!t.usedInProject && !t.detectedInProject) return false;
        } else if (category !== "all" && t.kind !== category) {
          return false;
        }
        if (!q) return true;
        return (
          t.name.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          (t.command ?? "").toLowerCase().includes(q) ||
          t.categoryLabel.toLowerCase().includes(q) ||
          (t.detectedReason ?? "").toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        // Emphasize actively used tools first, then detected-in-project tools
        const aUsed = a.usedInProject ? 1 : 0;
        const bUsed = b.usedInProject ? 1 : 0;
        if (aUsed !== bUsed) return bUsed - aUsed;
        if (aUsed && bUsed) {
          const countDiff = (b.projectUsageCount ?? 0) - (a.projectUsageCount ?? 0);
          if (countDiff !== 0) return countDiff;
        }
        const aDet = a.detectedInProject ? 1 : 0;
        const bDet = b.detectedInProject ? 1 : 0;
        if (aDet !== bDet) return bDet - aDet;
        return 0;
      });
  }, [activePolicy, category, query]);

  const backdrop = useModalLayer(toolsModalOpen, closeToolsModal);

  if (!toolsModalOpen) return null;

  const overrideCount = (sessionToolPolicy?.tools ?? []).filter(
    (t) => t.overridden,
  ).length;

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await refreshToolPolicies(true);
    } finally {
      setRescanning(false);
    }
  };

  const handleAddCli = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cliName.trim() || !cliCmd.trim()) return;
    await addCustomCli(cliName.trim(), cliCmd.trim(), cliDesc.trim());
    setCliName("");
    setCliCmd("");
    setCliDesc("");
    setShowAddCli(false);
  };

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim() || !mcpCmd.trim()) return;
    const args = mcpArgs
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    await addMcpServer(mcpName.trim(), mcpCmd.trim(), args);
    setMcpName("");
    setMcpCmd("");
    setMcpArgs("");
    setShowAddMcp(false);
  };

  return (
    <div
      {...backdrop}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-xl border bg-[#0d1117] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-white">
              Native, CLI & MCP Tool Access Control
            </h2>
            <p className="text-xs text-slate-400">
              Configure machine-wide defaults or fine-tune enabled tools for a single chat session.
            </p>
          </div>
          <button
            onClick={closeToolsModal}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scope Switcher + Rescan */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-[#090b10] px-5 py-2.5">
          <div className="flex items-center gap-1 rounded-lg border bg-[#0d1117] p-0.5 text-xs">
            <button
              onClick={() => openToolsModal("global")}
              className={`rounded-md px-3 py-1 font-medium transition ${
                !isSessionMode
                  ? "bg-cyan-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Global Defaults
            </button>
            <button
              disabled={!activeSession}
              onClick={() => openToolsModal("session")}
              className={`rounded-md px-3 py-1 font-medium transition disabled:opacity-40 ${
                isSessionMode
                  ? "bg-violet-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              This Chat Session
              {overrideCount > 0 ? ` (${overrideCount} custom)` : ""}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {isSessionMode && overrideCount > 0 && (
              <button
                onClick={() => void resetSessionTools()}
                className="inline-flex items-center gap-1 rounded border border-violet-500/40 bg-violet-500/10 px-2.5 py-1 text-[11px] text-violet-300 hover:bg-violet-500/20"
              >
                <RotateCcw className="h-3 w-3" />
                Reset to Global
              </button>
            )}
            <button
              onClick={() => void handleRescan()}
              disabled={rescanning}
              className="inline-flex items-center gap-1 rounded border bg-[#131922] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-500 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3 w-3 ${rescanning ? "animate-spin" : ""}`}
              />
              Rescan Machine
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2.5">
          <div className="flex items-center gap-1 text-xs">
            {(
              [
                ["all", "All"],
                ["project", `Used / Detected (${projectRelevantCount})`],
                ["native", "Native Tools"],
                ["cli", "Machine CLIs"],
                ["mcp", "MCP Servers"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setCategory(id)}
                className={`rounded px-2.5 py-1 text-[11px] font-medium transition ${
                  category === id
                    ? id === "project"
                      ? "bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-500/40"
                      : "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter git, aws, unity, mcp..."
              className="w-full rounded-md border bg-[#090b10] py-1 pl-8 pr-2.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Tool List */}
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-5 py-3">
          {filteredTools.map((tool) => {
            const Icon =
              tool.kind === "native"
                ? Shield
                : tool.kind === "cli"
                  ? Terminal
                  : Server;

            const isEmphasizedUsed = Boolean(tool.usedInProject);
            const isEmphasizedDetected = !isEmphasizedUsed && Boolean(tool.detectedInProject);

            return (
              <div
                key={tool.id}
                className={`flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-xs transition ${
                  isEmphasizedUsed
                    ? "border-cyan-500/50 bg-cyan-500/[0.08] shadow-[0_0_0_1px_rgba(34,211,238,0.12)]"
                    : isEmphasizedDetected
                      ? "border-violet-500/40 bg-violet-500/[0.06]"
                      : "bg-[#090b10]"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isEmphasizedUsed
                          ? "text-cyan-300"
                          : isEmphasizedDetected
                            ? "text-violet-300"
                            : "text-cyan-400"
                      }`}
                    />
                    <span
                      className={`font-medium ${
                        isEmphasizedUsed || isEmphasizedDetected
                          ? "text-white"
                          : "text-slate-100"
                      }`}
                    >
                      {tool.name}
                    </span>
                    {isEmphasizedUsed && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-cyan-400/40 bg-cyan-500/20 px-2 py-0.5 text-[10px] font-semibold text-cyan-200">
                        <Zap className="h-2.5 w-2.5" />
                        Used {tool.projectUsageCount}×
                      </span>
                    )}
                    {tool.detectedInProject && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-violet-400/30 bg-violet-500/15 px-2 py-0.5 text-[10px] font-medium text-violet-200">
                        <Sparkles className="h-2.5 w-2.5" />
                        In Project{tool.detectedReason ? ` · ${tool.detectedReason}` : ""}
                      </span>
                    )}
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {tool.categoryLabel}
                    </span>
                    {tool.installed ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-400">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        {tool.version || "Detected"}
                      </span>
                    ) : (
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-500">
                        Not on PATH
                      </span>
                    )}
                    {isSessionMode && tool.overridden && (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                        Session Override
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate text-[11px] text-slate-400">
                    {tool.description}
                    {tool.executablePath ? ` · ${tool.executablePath}` : ""}
                    {tool.kind === "mcp" ? ` · ${tool.sourceLabel}` : ""}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  {isSessionMode && tool.overridden && (
                    <button
                      onClick={() => void setSessionToolOverride(tool.id, null)}
                      className="text-[11px] text-slate-400 underline hover:text-white"
                    >
                      Inherit ({tool.globalEnabled ? "On" : "Off"})
                    </button>
                  )}

                  {!isSessionMode && tool.isCustom && (
                    <button
                      onClick={() =>
                        void (tool.kind === "cli"
                          ? removeCustomCli(tool.id)
                          : removeMcpServer(tool.id))
                      }
                      title="Remove custom tool"
                      className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}

                  <button
                    type="button"
                    role="switch"
                    aria-checked={tool.enabled}
                    onClick={() => {
                      const next = !tool.enabled;
                      if (isSessionMode) {
                        void setSessionToolOverride(tool.id, next);
                      } else {
                        void setGlobalTool(tool.id, next);
                      }
                    }}
                    className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition ${
                      tool.enabled ? "bg-emerald-600" : "bg-slate-700"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                        tool.enabled ? "translate-x-4.5" : "translate-x-1"
                      }`}
                    />
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer: Add Custom CLI / MCP Server */}
        <div className="space-y-2 border-t bg-[#090b10] px-5 py-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2">
              <button
                onClick={() => {
                  setShowAddCli((v) => !v);
                  setShowAddMcp(false);
                }}
                className="inline-flex items-center gap-1 rounded border bg-[#131922] px-2.5 py-1 text-[11px] text-slate-200 hover:border-cyan-500"
              >
                <Plus className="h-3 w-3" />
                Register Custom CLI
              </button>
              <button
                onClick={() => {
                  setShowAddMcp((v) => !v);
                  setShowAddCli(false);
                }}
                className="inline-flex items-center gap-1 rounded border bg-[#131922] px-2.5 py-1 text-[11px] text-slate-200 hover:border-violet-500"
              >
                <Cpu className="h-3 w-3" />
                Add MCP Server
              </button>
            </div>
            <span className="text-[11px] text-slate-500">
              Enforced via Claude `--disallowedTools` & `--strict-mcp-config`
            </span>
          </div>

          {showAddCli && (
            <form
              onSubmit={(e) => void handleAddCli(e)}
              className="flex flex-wrap gap-2 pt-1"
            >
              <input
                type="text"
                value={cliName}
                onChange={(e) => setCliName(e.target.value)}
                placeholder="Display name (e.g. Unreal BuildTool)"
                className="w-44 rounded border bg-[#0d1117] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              />
              <input
                type="text"
                value={cliCmd}
                onChange={(e) => setCliCmd(e.target.value)}
                placeholder="Binary command (e.g. UnrealBuildTool)"
                className="w-44 rounded border bg-[#0d1117] px-2.5 py-1 font-mono text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              />
              <input
                type="text"
                value={cliDesc}
                onChange={(e) => setCliDesc(e.target.value)}
                placeholder="Description (optional)"
                className="min-w-0 flex-1 rounded border bg-[#0d1117] px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded bg-cyan-600 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-500"
              >
                Save CLI
              </button>
            </form>
          )}

          {showAddMcp && (
            <form
              onSubmit={(e) => void handleAddMcp(e)}
              className="flex flex-wrap gap-2 pt-1"
            >
              <input
                type="text"
                value={mcpName}
                onChange={(e) => setMcpName(e.target.value)}
                placeholder="Server name (e.g. unity-mcp)"
                className="w-40 rounded border bg-[#0d1117] px-2.5 py-1 text-xs text-slate-200 focus:border-violet-500 focus:outline-none"
              />
              <input
                type="text"
                value={mcpCmd}
                onChange={(e) => setMcpCmd(e.target.value)}
                placeholder="Command (e.g. npx)"
                className="w-36 rounded border bg-[#0d1117] px-2.5 py-1 font-mono text-xs text-slate-200 focus:border-violet-500 focus:outline-none"
              />
              <input
                type="text"
                value={mcpArgs}
                onChange={(e) => setMcpArgs(e.target.value)}
                placeholder="Args (e.g. -y @my/mcp-server)"
                className="min-w-0 flex-1 rounded border bg-[#0d1117] px-2.5 py-1 font-mono text-xs text-slate-200 focus:border-violet-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded bg-violet-600 px-3 py-1 text-xs font-medium text-white hover:bg-violet-500"
              >
                Save MCP
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
