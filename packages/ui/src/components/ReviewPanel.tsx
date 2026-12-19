import React, { Suspense, lazy, memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  BookOpen,
  CheckSquare,
  Copy,
  FileDiff,
  GitBranch,
  GitPullRequest,
  RefreshCw,
  Rocket,
  Square,
} from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";
import { AiNotesPanel } from "./AiNotesPanel.js";

const DiffViewer = lazy(() =>
  import("./DiffViewer.js").then((m) => ({ default: m.DiffViewer })),
);

export const ReviewPanel: React.FC = memo(() => {
  const {
    reviewOpen,
    reviewTab,
    setReviewTab,
    activeProjectId,
    changesSnapshot,
    selectedDiff,
    selectedDiffFile,
    reviewResult,
    projectAiNotes,
    refreshChanges,
    selectDiffFile,
    toggleStageFile,
    runQuickReview,
    createPr,
  } = usePumpStore(
    useShallow((s) => ({
      reviewOpen: s.reviewOpen,
      reviewTab: s.reviewTab,
      setReviewTab: s.setReviewTab,
      activeProjectId: s.activeProjectId,
      changesSnapshot: s.changesSnapshot,
      selectedDiff: s.selectedDiff,
      selectedDiffFile: s.selectedDiffFile,
      reviewResult: s.reviewResult,
      projectAiNotes: s.projectAiNotes,
      refreshChanges: s.refreshChanges,
      selectDiffFile: s.selectDiffFile,
      toggleStageFile: s.toggleStageFile,
      runQuickReview: s.runQuickReview,
      createPr: s.createPr,
    })),
  );

  const [scope, setScope] = useState<"all" | "session">("all");
  const [verifyCmd, setVerifyCmd] = useState("pnpm typecheck");
  const [prTitle, setPrTitle] = useState("");
  const [prBody, setPrBody] = useState("");
  const [prDraft, setPrDraft] = useState(false);
  const [prStatus, setPrStatus] = useState<string | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);

  useEffect(() => {
    if (reviewResult) {
      setPrTitle(reviewResult.prTitleDraft);
      setPrBody(reviewResult.summaryDraft);
    }
  }, [reviewResult]);

  if (!activeProjectId) {
    return (
      <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-slate-500">
        Select a project to inspect git changes and pull requests.
      </div>
    );
  }

  const files = (changesSnapshot?.files ?? []).filter((f) =>
    scope === "session" ? f.touchedInSession : true,
  );

  const handleQuickReview = async () => {
    setReviewLoading(true);
    setPrStatus(null);
    try {
      await runQuickReview(verifyCmd);
    } finally {
      setReviewLoading(false);
    }
  };

  const handleCreatePr = async () => {
    setPrStatus(null);
    try {
      const res = await createPr(prTitle, prBody, prDraft);
      setPrStatus(res.url ? `PR created: ${res.url}` : res.output);
    } catch (err: unknown) {
      setPrStatus(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0d1117]">
      {/* Header */}
      <div className="flex items-center justify-between border-b px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <GitBranch className="h-3.5 w-3.5 text-violet-400" />
          <span className="font-semibold text-slate-100">
            {changesSnapshot?.isGitRepo
              ? changesSnapshot.branch || "HEAD"
              : "Not a git repo"}
          </span>
          {changesSnapshot?.isGitRepo && (
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
              {changesSnapshot.files.length} changed
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => void refreshChanges()}
            title="Refresh git status"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Mode Tabs: Diffs vs Quick PR Review vs AI Notes */}
      <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs">
        <div className="flex gap-1">
          <button
            onClick={() => setReviewTab("diffs")}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${
              reviewTab === "diffs"
                ? "bg-slate-800 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileDiff className="h-3.5 w-3.5" />
            Diffs
          </button>
          <button
            onClick={() => setReviewTab("pr")}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${
              reviewTab === "pr"
                ? "bg-violet-500/20 text-violet-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Rocket className="h-3.5 w-3.5" />
            PR Review
          </button>
          <button
            onClick={() => setReviewTab("notes")}
            className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${
              reviewTab === "notes"
                ? "bg-cyan-500/20 text-cyan-200"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            AI Notes
            {projectAiNotes?.needsRegeneration && (
              <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            )}
          </button>
        </div>

        {reviewTab === "diffs" && (
          <div className="flex rounded border bg-[#090b10] p-0.5 text-[10px]">
            <button
              onClick={() => setScope("all")}
              className={`rounded px-2 py-0.5 ${
                scope === "all" ? "bg-slate-800 text-white" : "text-slate-400"
              }`}
            >
              All Changes
            </button>
            <button
              onClick={() => setScope("session")}
              className={`rounded px-2 py-0.5 ${
                scope === "session"
                  ? "bg-cyan-500/20 text-cyan-300"
                  : "text-slate-400"
              }`}
            >
              This Session
            </button>
          </div>
        )}
      </div>

      {reviewTab === "notes" ? (
        <AiNotesPanel />
      ) : reviewTab === "diffs" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* Changed files list */}
          <div className="max-h-52 space-y-0.5 overflow-y-auto border-b p-2">
            {files.length === 0 && (
              <p className="p-3 text-center text-xs text-slate-500">
                {scope === "session"
                  ? "No files edited by this session yet."
                  : "Working tree is clean."}
              </p>
            )}
            {files.map((f) => {
              const selected = selectedDiffFile === f.path;
              return (
                <div
                  key={f.path}
                  className={`flex items-center justify-between rounded px-2 py-1 text-xs ${
                    selected
                      ? "bg-violet-500/15 text-white"
                      : "text-slate-300 hover:bg-slate-800/50"
                  }`}
                >
                  <button
                    onClick={() => void selectDiffFile(f.path, f.staged)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    <span
                      className={`w-4 shrink-0 font-mono text-[10px] font-bold ${
                        f.status === "A" || f.status === "??"
                          ? "text-emerald-400"
                          : f.status === "D"
                            ? "text-rose-400"
                            : "text-amber-300"
                      }`}
                    >
                      {f.status}
                    </span>
                    <span className="truncate font-mono text-[11px]">
                      {f.path}
                    </span>
                    {f.touchedInSession && (
                      <span
                        title="Edited in current session"
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-400"
                      />
                    )}
                  </button>
                  <div className="ml-2 flex shrink-0 items-center gap-2 text-[10px]">
                    <span className="text-emerald-400">+{f.additions}</span>
                    <span className="text-rose-400">-{f.deletions}</span>
                    <button
                      onClick={() => void toggleStageFile(f.path, f.staged)}
                      title={f.staged ? "Unstage file" : "Stage file"}
                      className="text-slate-400 hover:text-white"
                    >
                      {f.staged ? (
                        <CheckSquare className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Square className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* CodeMirror 6 Merge Diff View */}
          <div className="min-h-0 flex-1 p-2">
            {selectedDiff ? (
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">
                    Loading diff viewer...
                  </div>
                }
              >
                <DiffViewer
                  oldContent={selectedDiff.oldContent}
                  newContent={selectedDiff.newContent}
                />
              </Suspense>
            ) : (
              <div className="flex h-full items-center justify-center rounded-md border border-dashed text-xs text-slate-500">
                Select a changed file above to inspect its diff.
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Quick PR / Deploy Review Mode */
        <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
          <div className="rounded-lg border bg-[#090b10] p-3">
            <label className="block text-[11px] font-medium text-slate-300">
              Pre-deploy verify command (optional)
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                type="text"
                value={verifyCmd}
                onChange={(e) => setVerifyCmd(e.target.value)}
                placeholder="pnpm test"
                className="flex-1 rounded border bg-[#0d1117] px-2.5 py-1.5 font-mono text-[11px] text-slate-200 focus:border-violet-500 focus:outline-none"
              />
              <button
                onClick={() => void handleQuickReview()}
                disabled={reviewLoading}
                className="inline-flex items-center gap-1 rounded bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50"
              >
                <Rocket className="h-3.5 w-3.5" />
                {reviewLoading ? "Scanning..." : "Run Review"}
              </button>
            </div>
          </div>

          {reviewResult && (
            <>
              <div className="rounded-lg border bg-[#090b10] p-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-200">
                    Checklist ({reviewResult.filesCount} files, +{reviewResult.totalAdditions}/-{reviewResult.totalDeletions})
                  </span>
                </div>
                {reviewResult.warnings.length === 0 ? (
                  <p className="mt-2 text-emerald-400">
                    No pre-deploy warnings found.
                  </p>
                ) : (
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-amber-300">
                    {reviewResult.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
                {reviewResult.verifyCommandOutput && (
                  <div className="mt-3">
                    <div
                      className={`text-[11px] font-medium ${
                        reviewResult.verifyCommandOutput.exitCode === 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    >
                      `{reviewResult.verifyCommandOutput.command}` exited with{" "}
                      {reviewResult.verifyCommandOutput.exitCode}
                    </div>
                    <pre className="mt-1 max-h-32 overflow-auto rounded border bg-[#0d1117] p-2 font-mono text-[10px] text-slate-300">
                      {reviewResult.verifyCommandOutput.output || "(no output)"}
                    </pre>
                  </div>
                )}
              </div>

              <div className="space-y-2 rounded-lg border bg-[#090b10] p-3">
                <div className="font-semibold text-slate-200">
                  PR Draft & Deploy Shortcut
                </div>
                <input
                  type="text"
                  value={prTitle}
                  onChange={(e) => setPrTitle(e.target.value)}
                  className="w-full rounded border bg-[#0d1117] px-2.5 py-1.5 text-xs text-slate-100 focus:border-violet-500 focus:outline-none"
                />
                <textarea
                  rows={6}
                  value={prBody}
                  onChange={(e) => setPrBody(e.target.value)}
                  className="w-full rounded border bg-[#0d1117] p-2 font-mono text-[11px] text-slate-200 focus:border-violet-500 focus:outline-none"
                />
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
                    <input
                      type="checkbox"
                      checked={prDraft}
                      onChange={(e) => setPrDraft(e.target.checked)}
                    />
                    Draft PR
                  </label>
                  <div className="flex gap-2">
                    <button
                      onClick={() => void navigator.clipboard.writeText(`# ${prTitle}\n\n${prBody}`)}
                      className="inline-flex items-center gap-1 rounded border bg-[#131922] px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-500"
                    >
                      <Copy className="h-3 w-3" />
                      Copy
                    </button>
                    <button
                      onClick={() => void handleCreatePr()}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                    >
                      <GitPullRequest className="h-3 w-3" />
                      Create GitHub PR
                    </button>
                  </div>
                </div>
                {prStatus && (
                  <div className="rounded border bg-[#0d1117] p-2 text-[11px] text-slate-300">
                    {prStatus}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
});
