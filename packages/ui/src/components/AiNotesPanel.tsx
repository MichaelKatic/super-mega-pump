import React, { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FileCode2,
  RefreshCw,
  Play,
  Trash2,
} from "lucide-react";
import type { AiNotesChangeProposal } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";

export const AiNotesPanel: React.FC = () => {
  const {
    projectAiNotes,
    refreshProjectNotes,
    regenerateProjectNotes,
    proposeNotesChange,
    applyNotesChange,
    toggleNoteRule,
    removeNoteRule,
  } = usePumpStore();

  const [changeText, setChangeText] = useState("");
  const [proposal, setProposal] = useState<AiNotesChangeProposal | null>(null);
  const [selectedRemovals, setSelectedRemovals] = useState<string[]>([]);

  if (!projectAiNotes) {
    return (
      <div className="p-4 text-center text-xs text-slate-500">
        Select a project to inspect or generate its AI tooling instructions (`AI_TOOLING.pump.md`).
      </div>
    );
  }

  const handleSubmitChange = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = changeText.trim();
    if (!text) return;

    const res = await proposeNotesChange(text);
    if (!res) return;

    if (res.requiresConfirmation && res.conflictingRules.length > 0) {
      setProposal(res);
      setSelectedRemovals(res.conflictingRules.map((r) => r.id));
    } else {
      await applyNotesChange(text);
      setChangeText("");
      setProposal(null);
    }
  };

  const handleConfirmConflict = async () => {
    if (!proposal) return;
    await applyNotesChange(proposal.pendingRequestText, selectedRemovals);
    setChangeText("");
    setProposal(null);
    setSelectedRemovals([]);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col space-y-3 overflow-y-auto p-3 text-xs">
      {/* Status Banner */}
      <div className="rounded-lg border bg-[#090b10] p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100">
              <BookOpen className="h-3.5 w-3.5 text-cyan-400" />
              <span>AI_TOOLING.pump.md</span>
              {projectAiNotes.needsRegeneration ? (
                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                  Source Changed
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-400">
                  <CheckCircle2 className="h-2.5 w-2.5" />
                  Synced
                </span>
              )}
            </div>
            <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
              {projectAiNotes.masterFilePath}
            </div>
          </div>

          <div className="flex shrink-0 gap-1.5">
            <button
              onClick={() => void refreshProjectNotes(false)}
              title="Re-check SHA-256 hashes"
              className="rounded border bg-[#131922] p-1.5 text-slate-300 hover:border-cyan-500"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => void regenerateProjectNotes()}
              className="rounded bg-cyan-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-cyan-500"
            >
              Regenerate
            </button>
          </div>
        </div>
      </div>

      {/* Quick Ask AI to Change Notes */}
      <form
        onSubmit={(e) => void handleSubmitChange(e)}
        className="space-y-2 rounded-lg border bg-[#090b10] p-3"
      >
        <label className="block text-[11px] font-semibold text-slate-200">
          Ask AI to update project instructions
        </label>
        <div className="flex gap-1.5">
          <input
            type="text"
            value={changeText}
            onChange={(e) => setChangeText(e.target.value)}
            placeholder="e.g. Always use Vitest instead of Jest, or remove rule..."
            className="min-w-0 flex-1 rounded border bg-[#0d1117] px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={!changeText.trim()}
            className="inline-flex items-center gap-1 rounded bg-violet-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
          >
            <Play className="h-3 w-3 fill-current" />
            Update
          </button>
        </div>

        {proposal && proposal.requiresConfirmation && (
          <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5">
            <div className="flex items-start gap-2 text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                <div className="font-semibold">
                  Contradiction or Removal Detected
                </div>
                <p className="mt-0.5 text-[11px] text-amber-200/90">
                  Confirm removing the matching prior rule reference(s) below and regenerating `AI_TOOLING.pump.md`:
                </p>
              </div>
            </div>

            <div className="space-y-1 pl-6">
              {proposal.conflictingRules.map((rule) => (
                <label
                  key={rule.id}
                  className="flex items-start gap-2 text-[11px] text-slate-200"
                >
                  <input
                    type="checkbox"
                    checked={selectedRemovals.includes(rule.id)}
                    onChange={(e) => {
                      setSelectedRemovals((prev) =>
                        e.target.checked
                          ? [...prev, rule.id]
                          : prev.filter((id) => id !== rule.id),
                      );
                    }}
                  />
                  <span>
                    <strong>{rule.ruleSummary}</strong>{" "}
                    <span className="text-slate-400">
                      (prior request: &quot;{rule.requestText}&quot;)
                    </span>
                  </span>
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setProposal(null)}
                className="rounded border px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmConflict()}
                className="rounded bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-amber-500"
              >
                Confirm & Regenerate
              </button>
            </div>
          </div>
        )}
      </form>

      {/* Referenced Source Files + SHA-256 Hashes */}
      <div className="rounded-lg border bg-[#090b10] p-3">
        <div className="mb-2 text-[11px] font-semibold text-slate-200">
          Referenced Instruction Files ({projectAiNotes.references.length})
        </div>
        {projectAiNotes.references.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            No `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, or `.cursorrules` detected yet.
          </p>
        ) : (
          <div className="space-y-1.5">
            {projectAiNotes.references.map((ref) => (
              <div
                key={ref.id}
                className="flex items-center justify-between rounded border bg-[#0d1117] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <FileCode2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                  <span className="truncate font-mono text-slate-200">
                    {ref.relativePath}
                  </span>
                </div>
                <div className="ml-2 flex shrink-0 items-center gap-2">
                  <span className="font-mono text-[10px] text-slate-500">
                    {(ref.currentSha256 ?? ref.sha256).slice(0, 8)}
                  </span>
                  {ref.missingOnDisk ? (
                    <span className="text-[10px] text-rose-400">Missing</span>
                  ) : ref.changedOnDisk ? (
                    <span className="text-[10px] text-amber-300">Modified</span>
                  ) : (
                    <span className="text-[10px] text-emerald-400">In Sync</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Saved Rule Requests Ledger */}
      <div className="rounded-lg border bg-[#090b10] p-3">
        <div className="mb-2 text-[11px] font-semibold text-slate-200">
          Saved User Rule Requests ({projectAiNotes.rules.length})
        </div>
        {projectAiNotes.rules.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            Rule requests sent in chat or above are saved here for regeneration.
          </p>
        ) : (
          <div className="space-y-1.5">
            {projectAiNotes.rules.map((r) => (
              <div
                key={r.id}
                className={`flex items-start justify-between gap-2 rounded border bg-[#0d1117] px-2.5 py-1.5 text-[11px] ${
                  r.active ? "text-slate-200" : "opacity-50 line-through"
                }`}
              >
                <label className="flex min-w-0 flex-1 items-start gap-2">
                  <input
                    type="checkbox"
                    checked={r.active}
                    onChange={(e) => void toggleNoteRule(r.id, e.target.checked)}
                    className="mt-0.5"
                  />
                  <div className="min-w-0">
                    <div className="font-medium">{r.ruleSummary}</div>
                    <div className="truncate text-[10px] text-slate-500">
                      Request: &quot;{r.requestText}&quot;
                    </div>
                  </div>
                </label>
                <button
                  onClick={() => void removeNoteRule(r.id)}
                  title="Delete rule permanently"
                  className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Master AI_TOOLING.pump.md Preview */}
      <div className="rounded-lg border bg-[#090b10] p-3">
        <div className="mb-1.5 text-[11px] font-semibold text-slate-200">
          Master Instructions Preview
        </div>
        <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded border bg-[#0d1117] p-2.5 font-mono text-[10px] leading-relaxed text-slate-300">
          {projectAiNotes.masterContent || "(empty)"}
        </pre>
      </div>
    </div>
  );
};
