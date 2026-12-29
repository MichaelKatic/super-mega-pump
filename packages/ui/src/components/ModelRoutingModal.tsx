import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  Cpu,
  Settings2,
  DollarSign,
  Lock,
  Plus,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  summarizePlanUsage,
  type ModelCatalogEntry,
  type ProviderId,
} from "@pump/shared";
import { openLinkWithMode } from "../store/useLinkPrefsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { ProviderBrandIcon } from "./OriginIcon.js";
import { VoiceDictationSection } from "./VoiceDictationSection.js";
import { FallbackGroupsTab } from "./FallbackGroupsTab.js";
import { CodexInstallPrompt, ImageEngineDropdown } from "./ImageGenSection.js";
import { PlanUsageSection, usageColor } from "./PlanUsageSection.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

const formatUsedUsd = (usd: number): string => {
  const rounded = Math.round(usd * 100) / 100;
  return Number.isInteger(rounded) ? `$${rounded}` : `$${rounded.toFixed(2)}`;
};

/** Providers that can run a one-shot text rewrite for dictation cleanup. */
const CLEANUP_PROVIDERS: ProviderId[] = ["claude", "codex", "ollama"];

const COMMON_TASK_PRESETS = [
  { label: "Deep Architecture & Debugging", presetType: "debugging" },
  { label: "Test Generation & Fixups", presetType: "testing" },
  { label: "PR Summaries & Documentation", presetType: "docs" },
  { label: "UI & Frontend Styling", presetType: "frontend" },
  { label: "Database & Migration Design", presetType: "database" },
  { label: "Security & Dependency Audit", presetType: "security" },
];

const ModelCascadeDropdown: React.FC<{
  value: string;
  catalog: ModelCatalogEntry[];
  onChange: (modelId: string) => void;
}> = ({ value, catalog, onChange }) => {
  const [open, setOpen] = useState(false);
  const [expandedProvider, setExpandedProvider] = useState<ProviderId | null>(
    null,
  );

  const selected = catalog.find((m) => m.id === value) ?? catalog[0];

  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});

  // Position the menu with `fixed` so it escapes clipping ancestors, and flip
  // upward / cap its height when there isn't enough room below the trigger.
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const margin = 8;
      const spaceBelow = window.innerHeight - rect.bottom - margin;
      const spaceAbove = rect.top - margin;
      const openUp = spaceBelow < 260 && spaceAbove > spaceBelow;
      const maxHeight = Math.max(160, openUp ? spaceAbove : spaceBelow);
      const left = Math.max(
        margin,
        Math.min(rect.left, window.innerWidth - 256 - margin),
      );
      setMenuStyle(
        openUp
          ? { left, bottom: window.innerHeight - rect.top + 4, maxHeight }
          : { left, top: rect.bottom + 4, maxHeight },
      );
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, expandedProvider]);

  const grouped = useMemo(() => {
    const map = new Map<
      ProviderId,
      { label: string; models: ModelCatalogEntry[] }
    >();
    for (const m of catalog) {
      const existing = map.get(m.provider);
      if (existing) {
        existing.models.push(m);
      } else {
        map.set(m.provider, { label: m.providerLabel, models: [m] });
      }
    }
    return Array.from(map.entries());
  }, [catalog]);

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setExpandedProvider(selected?.provider ?? "claude");
        }}
        className="flex w-52 items-center justify-between gap-2 rounded-md border bg-[#0d1117] px-2.5 py-1.5 text-left text-xs text-slate-100 hover:border-cyan-500"
      >
        <span className="truncate font-mono text-[11px]">
          {selected
            ? `${selected.providerLabel.toLowerCase().split(" ")[0]}.${selected.modelName}`
            : value}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div
            style={menuStyle}
            className="fixed z-[61] w-64 overflow-y-auto rounded-lg border bg-[#0d1117] p-1.5 shadow-2xl"
          >
          {grouped.map(([provId, group]) => {
            const isExpanded = expandedProvider === provId;
            return (
              <div key={provId} className="mb-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedProvider(isExpanded ? null : provId)
                  }
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  <span className="flex items-center gap-1.5">
                    <ProviderBrandIcon provider={provId} size="xs" />
                    <span>{group.label}</span>
                  </span>
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>
                {isExpanded && (
                  <div className="ml-2 space-y-0.5 border-l pl-2">
                    {group.models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          onChange(m.id);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] ${
                          m.id === value
                            ? "bg-cyan-500/20 text-cyan-200"
                            : "text-slate-300 hover:bg-slate-800/70"
                        }`}
                      >
                        <span className="truncate">{m.displayName}</span>
                        <span className="ml-2 text-[10px] text-slate-500">
                          {m.relativeCostMultiplier}x
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          </div>
        </>
      )}
    </div>
  );
};

export const ModelRoutingModal: React.FC = () => {
  const {
    modelsModalOpen,
    closeModelsModal,
    modelCatalog,
    taskRules,
    installedPlans,
    costEstimate,
    updateTaskModel,
    addTaskRule,
    removeTaskRule,
    refreshPlanUsage,
    planUsageRefreshing,
    previewCostEstimate,
  } = usePumpStore();

  const [draftModels, setDraftModels] = useState<Record<string, string>>({});
  const [newTaskLabel, setNewTaskLabel] = useState("");
  const [newTaskDesc, setNewTaskDesc] = useState("");
  const [newTaskPreset, setNewTaskPreset] = useState("");
  const [newTaskModelId, setNewTaskModelId] = useState("agy:gemini-4-carbon");
  const [leftTab, setLeftTab] = useState<"tasks" | "fallbacks">("tasks");
  const [configOpen, setConfigOpen] = useState<string | null>(null);

  useEffect(() => {
    setDraftModels({});
  }, [taskRules]);

  // Pull live usage whenever the modal opens.
  useEffect(() => {
    if (modelsModalOpen) void refreshPlanUsage();
  }, [modelsModalOpen, refreshPlanUsage]);

  const backdrop = useModalLayer(modelsModalOpen, closeModelsModal);

  const planSummary = useMemo(() => {
    if (
      costEstimate &&
      typeof costEstimate.planUsedUsd === "number" &&
      typeof costEstimate.planUtilizationPct === "number"
    ) {
      return {
        totalMonthlyCostUsd: Math.round(costEstimate.totalMonthlyPlanBudgetUsd),
        usedUsd: costEstimate.planUsedUsd,
        weightedUtilizationPct: costEstimate.planUtilizationPct,
      };
    }
    return summarizePlanUsage(installedPlans);
  }, [costEstimate, installedPlans]);

  if (!modelsModalOpen) return null;

  const dirtyCount = Object.entries(draftModels).filter(([taskId, modelId]) => {
    const cur = taskRules.find((t) => t.id === taskId);
    return cur && cur.modelId !== modelId;
  }).length;

  const handleDraftChange = (taskId: string, modelId: string) => {
    const next = { ...draftModels, [taskId]: modelId };
    setDraftModels(next);
    void previewCostEstimate(next);
  };

  const handleSaveDrafts = async () => {
    for (const [taskId, modelId] of Object.entries(draftModels)) {
      const cur = taskRules.find((t) => t.id === taskId);
      if (cur && cur.modelId !== modelId) {
        await updateTaskModel(taskId, modelId);
      }
    }
    setDraftModels({});
  };

  const handleDiscardDrafts = () => {
    setDraftModels({});
    void previewCostEstimate({});
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTaskLabel.trim()) return;
    await addTaskRule({
      label: newTaskLabel.trim(),
      modelId: newTaskModelId,
      description: newTaskDesc.trim() || undefined,
      presetType: newTaskPreset || undefined,
    });
    setNewTaskLabel("");
    setNewTaskDesc("");
    setNewTaskPreset("");
  };

  return (
    <div
      {...backdrop}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[90vh] w-full max-w-6xl flex-col rounded-xl border bg-[#0d1117] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Sparkles className="h-4 w-4 text-cyan-400" />
              Task-to-Model Routing, Plans & Cost Estimator
            </h2>
            <p className="text-xs text-slate-400">
              Assign specific models to built-in and custom task types. Hover any task for details and preview plan spend impact live.
            </p>
          </div>
          <button
            onClick={closeModelsModal}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Two-column body */}
        <div className="grid min-h-0 flex-1 grid-cols-1 divide-y lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Left: Model -> Task Routing Table */}
          <div className="flex min-h-0 flex-col lg:col-span-7">
            <div className="flex items-center justify-between border-b bg-[#090b10] px-4 text-xs">
              <div className="flex gap-1 font-semibold uppercase tracking-wider">
                {(
                  [
                    ["tasks", "Model / Task Description"],
                    ["fallbacks", "Model Fallback Groups"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setLeftTab(id)}
                    className={`-mb-px border-b-2 px-3 py-2.5 transition ${
                      leftTab === id
                        ? "border-cyan-400 text-cyan-200"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {leftTab === "tasks" && dirtyCount > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleDiscardDrafts}
                    className="rounded border px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    Discard
                  </button>
                  <button
                    onClick={() => void handleSaveDrafts()}
                    className="rounded bg-cyan-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-cyan-500"
                  >
                    Apply ({dirtyCount})
                  </button>
                </div>
              )}
            </div>

            {leftTab === "fallbacks" && <FallbackGroupsTab />}
            {leftTab === "tasks" && (
              <>
            <div className="flex-1 space-y-1.5 overflow-y-auto p-4">
              {taskRules.map((rule) => {
                const effectiveModelId = draftModels[rule.id] ?? rule.modelId;
                const isModified = effectiveModelId !== rule.modelId;
                const configurable = rule.taskKey === "audio_transcription";
                const configuring = configOpen === rule.id;
                return (
                  <div key={rule.id} className="space-y-1.5">
                  <div
                    title={rule.description}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2 text-xs transition ${
                      isModified
                        ? "border-cyan-500/50 bg-cyan-500/5"
                        : "bg-[#090b10]"
                    }`}
                  >
                    {rule.taskKey === "audio_transcription" ? (
                      <span
                        title="Transcription runs locally with Whisper (no AI credits)."
                        className="w-52 shrink-0 rounded-md border bg-[#0d1117] px-2.5 py-1.5 text-[11px] text-emerald-300"
                      >
                        Local Whisper (free)
                      </span>
                    ) : rule.taskKey === "image_generation" ? (
                      <ImageEngineDropdown />
                    ) : (
                      <ModelCascadeDropdown
                        value={effectiveModelId}
                        catalog={
                          rule.taskKey === "audio_cleanup"
                            ? modelCatalog.filter((m) => CLEANUP_PROVIDERS.includes(m.provider))
                            : modelCatalog
                        }
                        onChange={(modelId) => handleDraftChange(rule.id, modelId)}
                      />
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {rule.locked && (
                          <Lock
                            className="h-3 w-3 shrink-0 text-amber-400"
                            aria-label="Required built-in task"
                          />
                        )}
                        <span className="truncate font-medium text-slate-100">
                          {rule.label}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-slate-400">
                        {rule.description}
                      </div>
                    </div>

                    {configurable && (
                      <button
                        type="button"
                        onClick={() => setConfigOpen(configuring ? null : rule.id)}
                        className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
                          configuring
                            ? "border-cyan-500/60 bg-cyan-500/10 text-cyan-200"
                            : "text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        <Settings2 className="h-3 w-3" />
                        Configure
                      </button>
                    )}

                    {!rule.locked && (
                      <button
                        onClick={() => void removeTaskRule(rule.id)}
                        title="Delete custom task"
                        className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  {configuring && rule.taskKey === "audio_transcription" && (
                    <VoiceDictationSection />
                  )}
                  {rule.taskKey === "image_generation" && <CodexInstallPrompt />}
                  </div>
                );
              })}
            </div>

            {/* Add custom task */}
            <form
              onSubmit={(e) => void handleAddTask(e)}
              className="space-y-2 border-t bg-[#090b10] p-3.5 text-xs"
            >
              <div className="text-[11px] font-semibold text-slate-300">
                Add Custom Task Rule
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <ModelCascadeDropdown
                  value={newTaskModelId}
                  catalog={modelCatalog}
                  onChange={setNewTaskModelId}
                />

                <input
                  type="text"
                  value={newTaskLabel}
                  onChange={(e) => setNewTaskLabel(e.target.value)}
                  placeholder="Task description (e.g. Refactor API routes)"
                  className="min-w-0 flex-1 rounded-md border bg-[#0d1117] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />

                <select
                  value={newTaskPreset}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewTaskPreset(val);
                    const preset = COMMON_TASK_PRESETS.find(
                      (p) => p.presetType === val,
                    );
                    if (preset && !newTaskLabel.trim()) {
                      setNewTaskLabel(preset.label);
                    }
                  }}
                  className="rounded-md border bg-[#0d1117] px-2 py-1.5 text-[11px] text-slate-300"
                >
                  <option value="">Common task presets...</option>
                  {COMMON_TASK_PRESETS.map((p) => (
                    <option key={p.presetType} value={p.presetType}>
                      {p.label}
                    </option>
                  ))}
                </select>

                <button
                  type="submit"
                  className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </div>
            </form>
              </>
            )}
          </div>

          {/* Right: Estimated Cost + Installed Tools & Plans */}
          <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4 lg:col-span-5">
            {/* Cost & Token Consumption Estimator */}
            <div className="rounded-lg border bg-[#090b10] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                  <DollarSign className="h-4 w-4 text-emerald-400" />
                  Estimated Cost & Plan Consumption
                </span>
                {costEstimate && (
                  <span className="text-[11px] text-slate-400">
                    Total Budget: ${Math.round(costEstimate.totalMonthlyPlanBudgetUsd)}/mo
                  </span>
                )}
              </div>

              {planSummary.totalMonthlyCostUsd > 0 && (
                <div
                  className="mt-2.5 rounded-md border bg-[#0d1117] px-2.5 py-2"
                  title="Cost-weighted usage across all paid plans: Σ(plan price × % used) / Σ(plan price)"
                >
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span className="font-mono text-slate-100">
                      <span className="font-semibold">
                        {planSummary.weightedUtilizationPct}%
                      </span>
                      <span className="mx-1.5 text-slate-500">—</span>
                      <span className="text-slate-200">
                        {formatUsedUsd(planSummary.usedUsd)} used of $
                        {planSummary.totalMonthlyCostUsd}
                      </span>
                    </span>
                    <span className="text-[10px] text-slate-500">
                      weighted
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full ${usageColor(planSummary.weightedUtilizationPct)}`}
                      style={{
                        width: `${planSummary.weightedUtilizationPct > 0 ? Math.max(1, planSummary.weightedUtilizationPct) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {costEstimate && (
                <div className="mt-3 space-y-3">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-md border bg-[#0d1117] p-2">
                      <div className="text-[10px] text-slate-400">Current</div>
                      <div className="mt-0.5 text-sm font-semibold text-white">
                        ${costEstimate.currentEstimatedSpendUsd.toFixed(2)}
                      </div>
                    </div>
                    <div className="rounded-md border bg-[#0d1117] p-2">
                      <div className="text-[10px] text-slate-400">Projected</div>
                      <div className="mt-0.5 text-sm font-semibold text-cyan-300">
                        ${costEstimate.projectedSpendUsd.toFixed(2)}
                      </div>
                    </div>
                    <div className="rounded-md border bg-[#0d1117] p-2">
                      <div className="text-[10px] text-slate-400">Impact</div>
                      <div
                        className={`mt-0.5 text-sm font-semibold ${
                          costEstimate.deltaUsd < 0
                            ? "text-emerald-400"
                            : costEstimate.deltaUsd > 0
                              ? "text-amber-300"
                              : "text-slate-400"
                        }`}
                      >
                        {costEstimate.deltaUsd >= 0 ? "+" : ""}$
                        {costEstimate.deltaUsd.toFixed(2)}
                        {costEstimate.deltaPct !== 0
                          ? ` (${costEstimate.deltaPct > 0 ? "+" : ""}${costEstimate.deltaPct}%)`
                          : ""}
                      </div>
                    </div>
                  </div>

                  {/* Per-task breakdown */}
                  <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1 text-[11px]">
                    {costEstimate.breakdown.map((b) => (
                      <div key={b.taskId} className="space-y-0.5">
                        <div className="flex items-center justify-between text-slate-300">
                          <span className="truncate pr-2">{b.taskLabel}</span>
                          <span className="shrink-0 font-mono text-slate-200">
                            ${b.estimatedCostUsd.toFixed(2)} ({b.sharePct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-violet-500"
                            style={{ width: `${Math.min(100, b.sharePct)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <PlanUsageSection
              plans={installedPlans}
              refreshing={planUsageRefreshing}
              onRefresh={() => void refreshPlanUsage()}
              onInstall={(provider) => {
                const t = usePumpStore.getState().transport;
                if (!t) return Promise.reject(new Error("Not connected"));
                return t.call("providers.installCli", { provider });
              }}
              onOpenUrl={(url) => void openLinkWithMode(url, "external")}
            />
          </div>
        </div>
      </div>
    </div>
  );
};
