import React, { memo, useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import {
  SMP_COMPONENTS,
  SMP_GITHUB_URL,
  SMP_ISSUE_CATEGORIES,
  SMP_VERSION,
  type GitHubIssueItem,
  type IssueCategoryId,
  type IssueHighlight,
} from "@pump/shared";
import { openLinkWithMode } from "../store/useLinkPrefsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";
import { useThemeStore } from "../store/useThemeStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

function collapseWs(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function isIgnoredElement(node: Node | null): boolean {
  const el =
    node instanceof Element ? node : node?.parentElement ?? null;
  if (!el) return true;
  return Boolean(
    el.closest(
      "input, textarea, select, [contenteditable], [data-report-ignore]",
    ),
  );
}

function buildShortSelector(el: Element): string {
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.body && parts.length < 6) {
    if (cur.id) {
      parts.unshift(`#${cur.id}`);
      break;
    }
    const tag = cur.tagName.toLowerCase();
    const cls = Array.from(cur.classList)
      .filter((c) => /^[a-zA-Z0-9_-]+$/.test(c))
      .slice(0, 2)
      .map((c) => `.${c}`)
      .join("");
    parts.unshift(`${tag}${cls}`);
    cur = cur.parentElement;
  }
  return parts.join(" > ").slice(0, 500);
}

function captureHighlightFromRange(range: Range): IssueHighlight | null {
  const text = collapseWs(range.toString()).slice(0, 2000);
  if (text.length < 2) return null;

  const common =
    range.commonAncestorContainer instanceof Element
      ? range.commonAncestorContainer
      : range.commonAncestorContainer.parentElement;
  if (!common) return null;

  // Climb to a reasonable block scope
  let scope: Element = common;
  const explicitScope = common.closest("[data-report-scope]");
  if (explicitScope) {
    scope = explicitScope;
  } else {
    let cur: Element | null = common;
    for (let depth = 0; depth < 8 && cur; depth++) {
      const tag = cur.tagName.toLowerCase();
      if (["body", "main", "nav", "header", "footer"].includes(tag)) break;
      if ((cur.textContent ?? "").trim().length >= 80) {
        scope = cur;
        break;
      }
      cur = cur.parentElement;
    }
  }

  let before = "";
  let after = "";
  try {
    const beforeRange = document.createRange();
    beforeRange.selectNodeContents(scope);
    beforeRange.setEnd(range.startContainer, range.startOffset);
    before = collapseWs(beforeRange.toString()).slice(-200);

    const afterRange = document.createRange();
    afterRange.selectNodeContents(scope);
    afterRange.setStart(range.endContainer, range.endOffset);
    after = collapseWs(afterRange.toString()).slice(0, 200);
  } catch {
    // non-fatal
  }

  const heading =
    scope.closest("section, article, aside, main, div")?.querySelector("h1, h2, h3")
      ?.textContent ?? "";
  const where = [
    "Super Mega Pump",
    heading ? collapseWs(heading).slice(0, 80) : "",
  ]
    .filter(Boolean)
    .join(" › ")
    .slice(0, 200);

  return {
    text,
    before,
    after,
    where,
    selector: buildShortSelector(scope),
  };
}

const FLAG_SIZE = 26;

/**
 * Where the `!` flag should sit for `range`, in viewport coordinates, or `null` when the
 * selected text is not currently visible (scrolled out of its container or the window).
 */
function computeFlagPos(range: Range): { left: number; top: number } | null {
  const rects = Array.from(range.getClientRects()).filter(
    (r) => r.width > 0 || r.height > 0,
  );
  const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;

  // Visible area = viewport intersected with every clipping (scrolling) ancestor.
  let clipTop = 0;
  let clipBottom = window.innerHeight;
  let clipLeft = 0;
  let clipRight = window.innerWidth;
  const start =
    range.endContainer instanceof Element
      ? range.endContainer
      : range.endContainer.parentElement;
  for (let el = start; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const box = el.getBoundingClientRect();
    clipTop = Math.max(clipTop, box.top);
    clipBottom = Math.min(clipBottom, box.bottom);
    clipLeft = Math.max(clipLeft, box.left);
    clipRight = Math.min(clipRight, box.right);
  }
  const midY = rect.top + rect.height / 2;
  if (midY < clipTop || midY > clipBottom) return null;
  if (rect.right < clipLeft || rect.left > clipRight) return null;

  let left = rect.right + 6;
  if (left + FLAG_SIZE > window.innerWidth - 4) left = rect.left - 32;
  left = Math.max(4, Math.min(window.innerWidth - FLAG_SIZE - 4, left));
  const top = midY - FLAG_SIZE / 2;
  return { left, top };
}

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff) || diff < 60_000) return "just now";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

/**
 * Floating red `!` selection flag + Report an Issue / GitHub Issues modal.
 * Modelled closely on cypress-automations (`issue-reporter.js`), backed by GitHub Issues.
 */
export const IssueReporter: React.FC = memo(() => {
  const transport = usePumpStore((s) => s.transport);
  const {
    open,
    tab,
    highlightDraft,
    showSelectionReporter,
    openIssueModal,
    closeIssueModal,
    setTab,
    setHighlightDraft,
    setOpenIssueCount,
  } = useThemeStore(
    useShallow((s) => ({
      open: s.issueModalOpen,
      tab: s.issueModalTab,
      highlightDraft: s.issueHighlightDraft,
      showSelectionReporter: s.showSelectionReporter,
      openIssueModal: s.openIssueModal,
      closeIssueModal: s.closeIssueModal,
      setTab: s.setIssueModalTab,
      setHighlightDraft: s.setIssueHighlightDraft,
      setOpenIssueCount: s.setOpenIssueCount,
    })),
  );

  const backdrop = useModalLayer(open, closeIssueModal);

  // Floating selection flag state
  const [flagPos, setFlagPos] = useState<{ left: number; top: number } | null>(
    null,
  );
  const capturedDraftRef = useRef<IssueHighlight | null>(null);
  /** The selection the flag is attached to, so it can follow the text on scroll. */
  const rangeRef = useRef<Range | null>(null);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Report form draft (preserved across accidental close)
  const [category, setCategory] = useState<IssueCategoryId | null>(null);
  const [component, setComponent] = useState<string>("auto");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitStatus, setSubmitStatus] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  // Issues list state
  const [issues, setIssues] = useState<GitHubIssueItem[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [componentFilter, setComponentFilter] = useState<string>("all");
  const [updatingIssueNum, setUpdatingIssueNum] = useState<number | null>(null);
  const [flashIssueNum, setFlashIssueNum] = useState<number | null>(null);

  const hideFlag = useCallback(() => {
    setFlagPos(null);
    capturedDraftRef.current = null;
    rangeRef.current = null;
    if (graceTimerRef.current) {
      clearTimeout(graceTimerRef.current);
      graceTimerRef.current = null;
    }
  }, []);

  // Global text-selection watcher for the floating red `!` button
  useEffect(() => {
    if (!showSelectionReporter || open) {
      hideFlag();
      return;
    }
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const refresh = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        // Grace rule: keep captured draft alive briefly if selection vanished from a background re-render
        if (capturedDraftRef.current && !graceTimerRef.current) {
          graceTimerRef.current = setTimeout(() => {
            hideFlag();
          }, 5000);
        }
        return;
      }

      const range = sel.getRangeAt(0);
      if (
        isIgnoredElement(range.startContainer) ||
        isIgnoredElement(range.endContainer) ||
        isIgnoredElement(range.commonAncestorContainer)
      ) {
        hideFlag();
        return;
      }

      const highlight = captureHighlightFromRange(range);
      if (!highlight) {
        hideFlag();
        return;
      }

      const pos = computeFlagPos(range);
      if (!pos) {
        hideFlag();
        return;
      }

      if (graceTimerRef.current) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
      capturedDraftRef.current = highlight;
      rangeRef.current = range.cloneRange();
      setFlagPos(pos);
    };

    // Keep the flag pinned to the selected text while anything scrolls or resizes.
    let rafId: number | null = null;
    const reposition = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const range = rangeRef.current;
        if (!range || !capturedDraftRef.current) return;
        const pos = computeFlagPos(range);
        setFlagPos((prev) =>
          pos && prev && prev.left === pos.left && prev.top === pos.top
            ? prev
            : pos,
        );
      });
    };

    const scheduleRefresh = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(refresh, 150);
    };

    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (target?.closest(".smp-issue-flag")) return;
      hideFlag();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") hideFlag();
    };

    document.addEventListener("selectionchange", scheduleRefresh);
    document.addEventListener("pointerup", scheduleRefresh);
    document.addEventListener("keyup", scheduleRefresh);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    // Capture phase: scroll events don't bubble, so this catches every scroll container.
    document.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (rafId !== null) cancelAnimationFrame(rafId);
      document.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
      document.removeEventListener("selectionchange", scheduleRefresh);
      document.removeEventListener("pointerup", scheduleRefresh);
      document.removeEventListener("keyup", scheduleRefresh);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [showSelectionReporter, open, hideFlag]);

  const fetchIssues = useCallback(
    async (forceRefresh = false) => {
      if (!transport) return;
      setLoadingList(true);
      setListError(null);
      try {
        const res = await transport.call("issues.list", {
          state: "all",
          forceRefresh,
        });
        setIssues(res.issues);
        const openCount = res.issues.filter((i) => i.state === "open").length;
        setOpenIssueCount(openCount);
        if (res.error) setListError(res.error);
      } catch (err: unknown) {
        setListError(
          err instanceof Error ? err.message : "Failed to load GitHub issues",
        );
      } finally {
        setLoadingList(false);
      }
    },
    [transport, setOpenIssueCount],
  );

  // Refresh open count once on connect, and whenever the modal opens
  useEffect(() => {
    if (!transport) return;
    void fetchIssues(false);
  }, [transport, fetchIssues]);

  useEffect(() => {
    if (open && tab === "list") {
      void fetchIssues(false);
    }
  }, [open, tab, fetchIssues]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transport || submitting) return;
    if (!note.trim() && !highlightDraft) return;
    setSubmitting(true);
    setSubmitStatus(null);
    try {
      const res = await transport.call("issues.create", {
        category,
        component: component === "auto" ? null : component,
        note: note.trim(),
        highlights: highlightDraft ? [highlightDraft] : [],
        appVersion: SMP_VERSION,
        viewContext: highlightDraft?.where || document.title || "Super Mega Pump",
        viewport: { w: window.innerWidth, h: window.innerHeight },
      });
      setNote("");
      setCategory(null);
      setComponent("auto");
      setHighlightDraft(null);
      setIssues((prev) => [res.issue, ...prev.filter((i) => i.number !== res.issue.number)]);
      setOpenIssueCount(
        issues.filter((i) => i.state === "open").length + 1,
      );
      setFlashIssueNum(res.issue.number);
      setTimeout(() => setFlashIssueNum(null), 2500);
      setSubmitStatus({
        kind: "ok",
        text: res.aiSummarized
          ? `Reported #${res.issue.number} (AI-summarized)`
          : `Reported #${res.issue.number}`,
      });
      setTab("list");
    } catch (err: unknown) {
      setSubmitStatus({
        kind: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to create GitHub issue (check gh CLI authentication)",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleState = async (issue: GitHubIssueItem) => {
    if (!transport || updatingIssueNum !== null) return;
    const nextState: "open" | "closed" =
      issue.state === "open" ? "closed" : "open";
    setUpdatingIssueNum(issue.number);
    setListError(null);
    try {
      const res = await transport.call("issues.updateState", {
        issueNumber: issue.number,
        state: nextState,
        fixedInVersion: nextState === "closed" ? SMP_VERSION : undefined,
      });
      setIssues((prev) => {
        const next = prev.map((i) =>
          i.number === issue.number ? res.issue : i,
        );
        setOpenIssueCount(next.filter((i) => i.state === "open").length);
        return next;
      });
    } catch (err: unknown) {
      setListError(
        err instanceof Error ? err.message : "Failed to update GitHub issue",
      );
    } finally {
      setUpdatingIssueNum(null);
    }
  };

  const openIssues = issues.filter((i) => i.state === "open");
  const closedIssues = issues.filter((i) => i.state === "closed");
  const visibleIssues = (showResolved ? [...openIssues, ...closedIssues] : openIssues).filter(
    (i) =>
      componentFilter === "all" ||
      (i.component ?? "").toLowerCase() === componentFilter.toLowerCase(),
  );

  return (
    <>
      {/* Floating red `!` flag next to highlighted text */}
      {flagPos && !open && (
        <button
          type="button"
          data-report-ignore=""
          className="smp-issue-flag"
          style={{ left: flagPos.left, top: flagPos.top }}
          title="Report an issue with this text"
          aria-label="Report an issue with the selected text"
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const draft = capturedDraftRef.current;
            window.getSelection()?.removeAllRanges();
            hideFlag();
            openIssueModal({ tab: "report", highlight: draft });
          }}
        >
          !
        </button>
      )}

      {/* Report an Issue / Reported Issues Modal */}
      {open && (
        <div
          data-report-ignore=""
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          {...backdrop}
        >
          <div
            className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border bg-[#0d1117] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="smp-issue-dot inline-flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-xs font-bold text-white">
                  !
                </span>
                <h2 className="text-sm font-semibold text-white">
                  Report an issue
                </h2>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  v{SMP_VERSION}
                </span>
              </div>
              <button
                type="button"
                onClick={closeIssueModal}
                title="Close"
                className="rounded-md p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex items-center gap-1 border-b bg-[#090b10] px-5 pt-2">
              <button
                type="button"
                onClick={() => setTab("report")}
                className={`border-b-2 px-3 py-2 text-xs font-medium transition ${
                  tab === "report"
                    ? "border-rose-500 text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                Report an issue
              </button>
              <button
                type="button"
                onClick={() => setTab("list")}
                className={`flex items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-medium transition ${
                  tab === "list"
                    ? "border-rose-500 text-white"
                    : "border-transparent text-slate-400 hover:text-slate-200"
                }`}
              >
                <span>Reported issues</span>
                <span className="rounded-full bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                  {openIssues.length}
                </span>
              </button>
            </div>

            {/* Body */}
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {tab === "report" ? (
                <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
                  {/* Highlighted text box */}
                  {highlightDraft ? (
                    <div className="relative rounded-xl border border-slate-800 bg-[#090b10] p-3 text-xs">
                      <button
                        type="button"
                        onClick={() => setHighlightDraft(null)}
                        title="Remove highlight"
                        className="absolute right-2 top-2 rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      {highlightDraft.where && (
                        <div className="mb-1.5 pr-6 text-[11px] text-slate-400">
                          {highlightDraft.where}
                        </div>
                      )}
                      <div className="max-h-36 overflow-y-auto leading-relaxed text-slate-300">
                        {highlightDraft.before && (
                          <span className="text-slate-500">
                            …{highlightDraft.before}{" "}
                          </span>
                        )}
                        <mark className="smp-issue-mark">
                          {highlightDraft.text}
                        </mark>
                        {highlightDraft.after && (
                          <span className="text-slate-500">
                            {" "}
                            {highlightDraft.after}…
                          </span>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl border border-dashed border-slate-700/80 bg-[#090b10]/60 px-3.5 py-2.5 text-[11px] text-slate-400">
                      Tip: highlight any text in Super Mega Pump and click the
                      red <strong className="text-rose-400">!</strong> next to
                      it to attach context here.
                    </div>
                  )}

                  {/* Category chips */}
                  <div>
                    <div className="mb-1.5 text-xs font-medium text-slate-300">
                      What kind of issue?{" "}
                      <span className="text-slate-500">(optional)</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {SMP_ISSUE_CATEGORIES.map((cat) => {
                        const selected = category === cat.id;
                        return (
                          <button
                            key={cat.id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() =>
                              setCategory(selected ? null : cat.id)
                            }
                            className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                              selected
                                ? "border-rose-500 bg-rose-500/15 text-rose-200"
                                : "border-slate-800 bg-[#090b10] text-slate-300 hover:border-slate-700"
                            }`}
                          >
                            {cat.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Component selector */}
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      SMP Component
                    </label>
                    <select
                      value={component}
                      onChange={(e) => setComponent(e.target.value)}
                      className="w-full rounded-lg border border-slate-800 bg-[#090b10] px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
                    >
                      <option value="auto">
                        Auto-detect with local AI model
                      </option>
                      {SMP_COMPONENTS.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} ({c.id})
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Note */}
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-slate-300">
                      {highlightDraft
                        ? "Note (optional)"
                        : "Note (required without highlighted text)"}
                    </label>
                    <textarea
                      rows={4}
                      maxLength={2000}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="What's wrong? What did you expect instead?"
                      className="w-full resize-y rounded-lg border border-slate-800 bg-[#090b10] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                    />
                  </div>

                  <div className="flex items-start gap-2 rounded-lg border border-cyan-500/20 bg-cyan-500/5 px-3 py-2 text-[11px] text-slate-400">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
                    <span>
                      Your local AI model will summarize this into a concise
                      GitHub issue on{" "}
                      <strong className="text-slate-200">
                        MichaelKatic/super-mega-pump
                      </strong>{" "}
                      tagged with <span className="font-mono">v{SMP_VERSION}</span>.
                      All users can view reported issues.
                    </span>
                  </div>

                  {submitStatus && (
                    <div
                      role="alert"
                      className={`rounded-lg px-3 py-2 text-xs ${
                        submitStatus.kind === "error"
                          ? "bg-rose-500/15 text-rose-300"
                          : "bg-emerald-500/15 text-emerald-300"
                      }`}
                    >
                      {submitStatus.text}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    {(note || category || highlightDraft) && (
                      <button
                        type="button"
                        onClick={() => {
                          setNote("");
                          setCategory(null);
                          setComponent("auto");
                          setHighlightDraft(null);
                          setSubmitStatus(null);
                        }}
                        className="mr-auto text-xs text-slate-400 hover:text-slate-200"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={closeIssueModal}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submitting || (!note.trim() && !highlightDraft)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
                    >
                      {submitting && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      )}
                      {submitting ? "Summarizing & submitting…" : "Submit report"}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="space-y-3">
                  {/* Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-300">
                        <input
                          type="checkbox"
                          checked={showResolved}
                          onChange={(e) => setShowResolved(e.target.checked)}
                          className="accent-cyan-500"
                        />
                        <span>Show resolved ({closedIssues.length})</span>
                      </label>
                      <select
                        value={componentFilter}
                        onChange={(e) => setComponentFilter(e.target.value)}
                        className="rounded border border-slate-800 bg-[#090b10] px-2 py-1 text-[11px] text-slate-300"
                      >
                        <option value="all">All components</option>
                        {SMP_COMPONENTS.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void fetchIssues(true)}
                        disabled={loadingList}
                        className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#090b10] px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`h-3 w-3 ${loadingList ? "animate-spin" : ""}`}
                        />
                        Refresh
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openLinkWithMode(`${SMP_GITHUB_URL}/issues`, "external")
                        }
                        className="inline-flex items-center gap-1 rounded border border-slate-800 bg-[#090b10] px-2.5 py-1 text-[11px] text-cyan-300 hover:bg-slate-800"
                      >
                        <ExternalLink className="h-3 w-3" />
                        GitHub
                      </button>
                    </div>
                  </div>

                  {submitStatus?.kind === "ok" && (
                    <div className="rounded-lg bg-emerald-500/15 px-3 py-1.5 text-xs text-emerald-300">
                      ✓ {submitStatus.text}
                    </div>
                  )}

                  {listError && (
                    <div className="rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-300">
                      {listError}
                    </div>
                  )}

                  {loadingList && issues.length === 0 ? (
                    <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
                      <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                      Loading GitHub issues…
                    </div>
                  ) : visibleIssues.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-500">
                      {openIssues.length === 0 && closedIssues.length > 0
                        ? `No open issues. Tick "Show resolved" to see ${closedIssues.length} completed.`
                        : "No issues reported yet."}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {visibleIssues.map((issue) => {
                        const isBusy = updatingIssueNum === issue.number;
                        const isFlashed = flashIssueNum === issue.number;
                        return (
                          <div
                            key={issue.number}
                            className={`rounded-xl border bg-[#090b10] p-3 text-xs transition ${
                              isFlashed
                                ? "border-emerald-400 ring-1 ring-emerald-400/50"
                                : "border-slate-800/90"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                                    issue.state === "open"
                                      ? "bg-rose-500/15 text-rose-300"
                                      : "bg-emerald-500/15 text-emerald-300"
                                  }`}
                                >
                                  {issue.state === "open" ? "Open" : "Completed"}
                                </span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  #{issue.number}
                                </span>
                                {issue.component && (
                                  <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                                    {issue.component}
                                  </span>
                                )}
                                {issue.version && (
                                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                                    v{issue.version}
                                  </span>
                                )}
                                {issue.fixedInVersion && (
                                  <span className="rounded bg-violet-500/15 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
                                    Fixed in v{issue.fixedInVersion}
                                  </span>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleToggleState(issue)}
                                  className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 transition hover:bg-slate-800 hover:text-white disabled:opacity-40"
                                >
                                  {issue.state === "open" ? (
                                    <>
                                      <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                                      Mark completed
                                    </>
                                  ) : (
                                    <>
                                      <RotateCcw className="h-3 w-3 text-amber-400" />
                                      Reopen
                                    </>
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    openLinkWithMode(issue.url, "external")
                                  }
                                  title="Open on GitHub"
                                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
                                >
                                  <ExternalLink className="h-3 w-3" />
                                </button>
                              </div>
                            </div>

                            <div className="mt-1.5 font-semibold text-slate-100">
                              {issue.title}
                            </div>
                            {issue.body && (
                              <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-[11px] leading-relaxed text-slate-400">
                                {issue.body}
                              </p>
                            )}
                            <div className="mt-2 text-[10px] text-slate-500">
                              Reported by{" "}
                              <strong className="text-slate-400">
                                {issue.author}
                              </strong>{" "}
                              ·{" "}
                              <span title={issue.createdAt}>
                                {formatRelativeTime(issue.createdAt)}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
});
