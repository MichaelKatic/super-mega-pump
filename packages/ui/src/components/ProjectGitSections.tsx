import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Ban,
  Check,
  ExternalLink,
  Eye,
  FileDiff,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Loader2,
  RefreshCw,
  Settings,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import type {
  GitBranchDetail,
  GitOpenPr,
  GitUnmergedBranch,
  GitWorkflowSnapshot,
} from "@pump/shared";
import { openLinkWithMode } from "../store/useLinkPrefsStore.js";
import {
  resolvePublishMode,
  useGitPrefsStore,
  type PublishModePref,
} from "../store/useGitPrefsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";

const CARD = "rounded-xl border border-slate-800/90 bg-[#0d1117] p-4";
const BTN =
  "inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50";

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function relTime(ts: number | string): string {
  const t = typeof ts === "string" ? Date.parse(ts) : ts;
  if (!t || Number.isNaN(t)) return "";
  const mins = Math.round((Date.now() - t) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 48) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

function useGitWorkflow(projectId: string) {
  const { transport, connected } = usePumpStore(
    useShallow((s) => ({ transport: s.transport, connected: s.connected })),
  );
  const [snap, setSnap] = useState<GitWorkflowSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async () => {
    if (!transport || !connected) return;
    const mine = ++seq.current;
    setLoading(true);
    try {
      const res = await transport.call("git.workflow", { projectId });
      if (mine === seq.current) {
        setSnap(res);
        setError(null);
      }
    } catch (err) {
      if (mine === seq.current) setError(errMsg(err));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [transport, connected, projectId]);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 90_000);
    return () => window.clearInterval(id);
  }, [refresh]);

  return { snap, loading, error, refresh };
}

function SectionHeader(props: {
  icon: React.ReactNode;
  title: string;
  right?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
        {props.icon}
        <span>{props.title}</span>
      </div>
      <div className="flex items-center gap-1.5">{props.right}</div>
    </div>
  );
}

const IconBtn: React.FC<{
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}> = ({ title, onClick, children }) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    onClick={onClick}
    className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300"
  >
    {children}
  </button>
);

// ───────────────────────── Current changes ─────────────────────────

const MODE_OPTIONS: Array<{ id: PublishModePref; label: string; hint: string }> = [
  { id: "auto", label: "Auto-detect", hint: "Push on the default branch, open a PR on any other branch" },
  { id: "push", label: "Always push", hint: "Commit and push to the current branch" },
  { id: "pr", label: "Always open a PR", hint: "Commit, push, and open a pull request (creates a branch if on default)" },
];

function CurrentChangesCard(props: {
  projectId: string;
  snap: GitWorkflowSnapshot;
  onChanged: () => void;
}) {
  const { projectId, snap, onChanged } = props;
  const transport = usePumpStore((s) => s.transport);
  const pref = useGitPrefsStore((s) => s.publishModeByProject[projectId] ?? "auto");
  const setPublishMode = useGitPrefsStore((s) => s.setPublishMode);
  const mode = resolvePublishMode(pref, snap.isOnDefaultBranch);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [composing, setComposing] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; url: string | null } | null>(null);

  const nothingToPublish = snap.changedFiles === 0 && snap.ahead === 0 && mode === "push";
  const canPublish = snap.hasRemote && !nothingToPublish;

  const startCompose = () => {
    setResult(null);
    setError(null);
    setMessage(
      snap.changedFiles > 0
        ? `Update ${snap.changedFiles} file${snap.changedFiles === 1 ? "" : "s"}`
        : `Update ${snap.currentBranch}`,
    );
    setComposing(true);
  };

  const submit = async () => {
    if (!transport || !message.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await transport.call("git.publish", { projectId, mode, message });
      setResult({
        text:
          mode === "pr"
            ? `Pushed ${res.branch} and opened a PR`
            : `Pushed ${res.branch}`,
        url: res.prUrl,
      });
      setComposing(false);
      onChanged();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={CARD}>
      <SectionHeader
        icon={<FileDiff className="h-3.5 w-3.5 text-amber-400" />}
        title="Current changes"
        right={
          <>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              <GitBranch className="mr-1 inline h-2.5 w-2.5 text-cyan-400" />
              {snap.currentBranch}
            </span>
            <div className="relative">
              <IconBtn title="Push / PR settings" onClick={() => setSettingsOpen((v) => !v)}>
                <Settings className="h-3.5 w-3.5" />
              </IconBtn>
              {settingsOpen && (
                <div className="absolute right-0 z-20 mt-1 w-72 rounded-lg border border-slate-700 bg-[#0d1117] p-2 shadow-xl">
                  <div className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    When publishing changes
                  </div>
                  {MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setPublishMode(projectId, opt.id);
                        setSettingsOpen(false);
                      }}
                      className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-slate-800 ${
                        pref === opt.id ? "bg-slate-800/70" : ""
                      }`}
                    >
                      <span className="mt-0.5 w-3 shrink-0">
                        {pref === opt.id && <Check className="h-3 w-3 text-cyan-400" />}
                      </span>
                      <span>
                        <span className="block text-xs text-slate-100">{opt.label}</span>
                        <span className="block text-[10px] text-slate-500">{opt.hint}</span>
                      </span>
                    </button>
                  ))}
                  <div className="mt-1 border-t border-slate-800 px-2 pt-1.5 text-[10px] text-slate-500">
                    Currently resolves to <b className="text-slate-300">{mode === "pr" ? "open a PR" : "push"}</b>
                    {pref === "auto" && ` (on ${snap.isOnDefaultBranch ? "default" : "a feature"} branch)`}.
                  </div>
                </div>
              )}
            </div>
          </>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-slate-300">
          {snap.changedFiles === 0 ? (
            <span className="text-slate-500">Working tree clean</span>
          ) : (
            <>
              <span className="font-semibold text-white">{snap.changedFiles}</span> file
              {snap.changedFiles === 1 ? "" : "s"} changed{" "}
              <span className="font-mono text-emerald-400">+{snap.additions}</span>{" "}
              <span className="font-mono text-rose-400">-{snap.deletions}</span>
            </>
          )}
          {snap.ahead > 0 && (
            <span className="ml-2 text-[11px] text-slate-400">
              · {snap.ahead} unpushed commit{snap.ahead === 1 ? "" : "s"}
            </span>
          )}
          {snap.behind > 0 && (
            <span className="ml-2 text-[11px] text-amber-400">· {snap.behind} behind remote</span>
          )}
        </div>
        <button
          type="button"
          disabled={!canPublish || busy || composing}
          onClick={startCompose}
          title={
            !snap.hasRemote
              ? "No git remote configured"
              : nothingToPublish
                ? "Nothing to publish"
                : undefined
          }
          className={`${BTN} bg-cyan-600/20 text-cyan-200 hover:bg-cyan-600/30`}
        >
          {mode === "pr" ? <GitPullRequest className="h-3 w-3" /> : <Upload className="h-3 w-3" />}
          {mode === "pr" ? "Open PR" : "Push"}
        </button>
      </div>

      {mode === "pr" && snap.isOnDefaultBranch && snap.changedFiles + snap.ahead > 0 && (
        <p className="mt-2 text-[10px] text-slate-500">
          You're on <span className="font-mono">{snap.defaultBranch}</span> — a new branch will be created for the PR.
        </p>
      )}
      {mode === "pr" && !snap.ghAvailable && snap.hasRemote && (
        <p className="mt-2 text-[10px] text-amber-400">
          GitHub CLI unavailable ({snap.ghError ?? "not signed in"}) — the PR step will fail after pushing.
        </p>
      )}

      {composing && (
        <div className="mt-3 space-y-2 rounded-lg border border-slate-800 bg-[#090b10] p-3">
          <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            {mode === "pr" ? "Commit message / PR title" : "Commit message"}
          </label>
          <textarea
            autoFocus
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submit();
            }}
            rows={2}
            className="w-full resize-none rounded border border-slate-700 bg-[#0d1117] px-2 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500/60"
          />
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => setComposing(false)}
              className={`${BTN} text-slate-400 hover:bg-slate-800`}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !message.trim()}
              onClick={() => void submit()}
              className={`${BTN} bg-emerald-600/25 text-emerald-200 hover:bg-emerald-600/35`}
            >
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
              {mode === "pr" ? "Commit, push & open PR" : "Commit & push"}
            </button>
          </div>
        </div>
      )}

      {error && <p className="mt-2 whitespace-pre-wrap break-words text-[11px] text-rose-400">{error}</p>}
      {result && (
        <p className="mt-2 text-[11px] text-emerald-400">
          {result.text}
          {result.url && (
            <button
              type="button"
              onClick={() => openLinkWithMode(result.url!, "external")}
              className="ml-2 text-cyan-400 hover:underline"
            >
              View PR →
            </button>
          )}
        </p>
      )}
    </div>
  );
}

// ───────────────────────── Open PRs ─────────────────────────

function Badge(props: { tone: "ok" | "bad" | "warn" | "muted"; children: React.ReactNode }) {
  const tones = {
    ok: "bg-emerald-500/15 text-emerald-300",
    bad: "bg-rose-500/15 text-rose-300",
    warn: "bg-amber-500/15 text-amber-300",
    muted: "bg-slate-800 text-slate-400",
  } as const;
  return (
    <span className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ${tones[props.tone]}`}>
      {props.children}
    </span>
  );
}

function reviewPrompt(pr: GitOpenPr): string {
  return [
    `Do a thorough code review of pull request #${pr.number} ("${pr.title}") in this repository (branch \`${pr.headBranch}\` → \`${pr.baseBranch}\`).`,
    "",
    `1. Run \`gh pr view ${pr.number}\` and \`gh pr diff ${pr.number}\` to read the change.`,
    "2. Open the surrounding code where the diff alone is not enough to judge correctness.",
    "3. Look for correctness bugs, edge cases, security issues, missing tests, and needless complexity.",
    "",
    "Report findings grouped by severity (blocker / should-fix / nit) with `file:line` references, then end with a clear verdict: approve, approve with nits, or request changes.",
    "This is a read-only review — do not modify any files and do not merge or comment on the PR.",
  ].join("\n");
}

function OpenPrsCard(props: {
  projectId: string;
  snap: GitWorkflowSnapshot;
  onChanged: () => void;
}) {
  const { projectId, snap, onChanged } = props;
  const { transport, sessions, startReviewSession, selectSession } = usePumpStore(
    useShallow((s) => ({
      transport: s.transport,
      sessions: s.sessions,
      startReviewSession: s.startReviewSession,
      selectSession: s.selectSession,
    })),
  );
  const reviews = useGitPrefsStore((s) => s.prReviewByProject[projectId]);
  const setPrReview = useGitPrefsStore((s) => s.setPrReview);

  const [mergeFor, setMergeFor] = useState<number | null>(null);
  const [method, setMethod] = useState<"merge" | "squash" | "rebase">("squash");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reviewSessionFor = (n: number): string | null => {
    const id = reviews?.[n];
    return id && sessions.some((s) => s.id === id) ? id : null;
  };

  const startReview = async (pr: GitOpenPr) => {
    setBusyKey(`review-${pr.number}`);
    setError(null);
    try {
      const id = await startReviewSession(
        projectId,
        `Review PR #${pr.number}: ${pr.title}`.slice(0, 80),
        reviewPrompt(pr),
      );
      if (id) setPrReview(projectId, pr.number, id);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusyKey(null);
    }
  };

  const doMerge = async (pr: GitOpenPr) => {
    if (!transport) return;
    setBusyKey(`merge-${pr.number}`);
    setError(null);
    try {
      await transport.call("git.mergePr", { projectId, number: pr.number, method });
      setMergeFor(null);
      onChanged();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className={CARD}>
      <SectionHeader
        icon={<GitPullRequest className="h-3.5 w-3.5 text-emerald-400" />}
        title={`Open pull requests (${snap.openPrs.length})`}
      />
      {!snap.hasRemote ? (
        <p className="text-xs text-slate-500">No git remote configured.</p>
      ) : !snap.ghAvailable ? (
        <p className="text-xs text-amber-400">
          Can't list PRs: {snap.ghError ?? "GitHub CLI (gh) unavailable"}. Install and run{" "}
          <span className="font-mono">gh auth login</span>.
        </p>
      ) : snap.openPrs.length === 0 ? (
        <p className="text-xs text-slate-500">No open pull requests.</p>
      ) : (
        <div className="space-y-2">
          {snap.openPrs.map((pr) => {
            const reviewId = reviewSessionFor(pr.number);
            return (
              <div
                key={pr.number}
                className="rounded-lg border border-slate-800 bg-[#090b10] p-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-slate-500">#{pr.number}</span>
                      <span className="truncate text-xs font-medium text-slate-100">{pr.title}</span>
                      {pr.isDraft && <Badge tone="muted">Draft</Badge>}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                      <span className="font-mono">{pr.headBranch}</span>
                      <span>·</span>
                      <span>{pr.author}</span>
                      <span>·</span>
                      <span className="font-mono text-emerald-400">+{pr.additions}</span>
                      <span className="font-mono text-rose-400">-{pr.deletions}</span>
                      <span>· {pr.changedFiles} files</span>
                      <span>· {relTime(pr.updatedAt)}</span>
                      {pr.checks === "SUCCESS" && <Badge tone="ok">checks pass</Badge>}
                      {pr.checks === "FAILURE" && <Badge tone="bad">checks fail</Badge>}
                      {pr.checks === "PENDING" && <Badge tone="warn">checks running</Badge>}
                      {pr.mergeable === "CONFLICTING" && <Badge tone="bad">conflicts</Badge>}
                      {pr.reviewDecision === "APPROVED" && <Badge tone="ok">approved</Badge>}
                      {pr.reviewDecision === "CHANGES_REQUESTED" && (
                        <Badge tone="bad">changes requested</Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <IconBtn title="Open on GitHub" onClick={() => openLinkWithMode(pr.url, "external")}>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </IconBtn>
                    {reviewId ? (
                      <button
                        type="button"
                        onClick={() => void selectSession(reviewId, { pin: true })}
                        className={`${BTN} bg-violet-600/20 text-violet-200 hover:bg-violet-600/30`}
                      >
                        <Eye className="h-3 w-3" />
                        Go to review
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void startReview(pr)}
                        className={`${BTN} bg-violet-600/20 text-violet-200 hover:bg-violet-600/30`}
                      >
                        {busyKey === `review-${pr.number}` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Eye className="h-3 w-3" />
                        )}
                        Code review
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyKey !== null || pr.isDraft || pr.mergeable === "CONFLICTING"}
                      onClick={() => setMergeFor(mergeFor === pr.number ? null : pr.number)}
                      title={
                        pr.isDraft
                          ? "Draft PRs can't be merged"
                          : pr.mergeable === "CONFLICTING"
                            ? "Resolve conflicts first"
                            : undefined
                      }
                      className={`${BTN} bg-emerald-600/20 text-emerald-200 hover:bg-emerald-600/30`}
                    >
                      <GitMerge className="h-3 w-3" />
                      Merge
                    </button>
                  </div>
                </div>
                {mergeFor === pr.number && (
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-slate-800 pt-2 text-[11px] text-slate-300">
                    <span>Merge #{pr.number} into {pr.baseBranch} via</span>
                    <select
                      value={method}
                      onChange={(e) => setMethod(e.target.value as typeof method)}
                      className="rounded border border-slate-700 bg-[#0d1117] px-1.5 py-1 text-[11px] text-slate-100"
                    >
                      <option value="squash">Squash</option>
                      <option value="merge">Merge commit</option>
                      <option value="rebase">Rebase</option>
                    </select>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void doMerge(pr)}
                      className={`${BTN} bg-emerald-600/30 text-emerald-100 hover:bg-emerald-600/40`}
                    >
                      {busyKey === `merge-${pr.number}` ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Check className="h-3 w-3" />
                      )}
                      Confirm merge
                    </button>
                    <button
                      type="button"
                      onClick={() => setMergeFor(null)}
                      className={`${BTN} text-slate-400 hover:bg-slate-800`}
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="mt-2 whitespace-pre-wrap break-words text-[11px] text-rose-400">{error}</p>}
    </div>
  );
}

// ───────────────────────── Unmerged branches ─────────────────────────

function BranchRow(props: {
  b: GitUnmergedBranch;
  ignored: boolean;
  busy: boolean;
  onOpenPr: () => void;
  onViewPr: () => void;
  onToggleNoMerge: () => void;
}) {
  const { b, ignored, busy, onOpenPr, onViewPr, onToggleNoMerge } = props;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#090b10] px-2.5 py-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <GitBranch className="h-3 w-3 shrink-0 text-cyan-400" />
          <span className="truncate font-mono text-xs text-slate-100">{b.name}</span>
          {b.isCurrent && <Badge tone="muted">current</Badge>}
          {!b.pushed && <Badge tone="warn">local only</Badge>}
          {b.prNumber !== null && <Badge tone="ok">PR #{b.prNumber}</Badge>}
        </div>
        <div className="mt-0.5 truncate text-[10px] text-slate-500">
          <span className="text-emerald-400">{b.ahead} ahead</span>
          {b.behind > 0 && <span className="text-amber-400"> · {b.behind} behind</span>}
          {" · "}
          {b.lastCommitSubject} · {b.lastCommitAuthor} · {relTime(b.lastCommitAt)}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {b.prNumber !== null ? (
          <button type="button" onClick={onViewPr} className={`${BTN} text-cyan-300 hover:bg-slate-800`}>
            <ExternalLink className="h-3 w-3" />
            View PR
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={onOpenPr}
            className={`${BTN} bg-cyan-600/20 text-cyan-200 hover:bg-cyan-600/30`}
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitPullRequest className="h-3 w-3" />}
            Open PR
          </button>
        )}
        <button
          type="button"
          onClick={onToggleNoMerge}
          title={ignored ? "Include in the unmerged list again" : "Mark as intentionally not merging"}
          className={`${BTN} text-slate-400 hover:bg-slate-800 hover:text-slate-200`}
        >
          {ignored ? <Undo2 className="h-3 w-3" /> : <Ban className="h-3 w-3" />}
          {ignored ? "Restore" : "No merge"}
        </button>
      </div>
    </div>
  );
}

function branchReviewPrompt(branch: string, base: string): string {
  return [
    `Review the unmerged branch \`${branch}\` against \`${base}\` in this repository and tell me whether it is worth merging.`,
    "",
    `1. Run \`git log ${base}..${branch} --stat\` and \`git diff ${base}...${branch}\`.`,
    "2. Summarise what the branch does, whether it looks finished, and anything stale or conflicting with the current default branch.",
    "3. List correctness, security and test-coverage concerns with `file:line` references.",
    "End with a recommendation: open a PR, finish first (say what is missing), or discard.",
    "This is read-only — do not modify files or switch branches.",
  ].join("\n");
}

function BranchReviewModal(props: {
  projectId: string;
  snap: GitWorkflowSnapshot;
  ignoredNames: string[];
  onClose: () => void;
  onOpenPr: (branch: string) => Promise<void>;
  onToggleNoMerge: (branch: string) => void;
}) {
  const { projectId, snap, ignoredNames, onClose, onOpenPr, onToggleNoMerge } = props;
  const { transport, sessions, startReviewSession, selectSession } = usePumpStore(
    useShallow((s) => ({
      transport: s.transport,
      sessions: s.sessions,
      startReviewSession: s.startReviewSession,
      selectSession: s.selectSession,
    })),
  );
  const reviews = useGitPrefsStore((s) => s.branchReviewByProject[projectId]);
  const setBranchReview = useGitPrefsStore((s) => s.setBranchReview);

  const [selected, setSelected] = useState<string | null>(
    snap.unmergedBranches[0]?.name ?? null,
  );
  const [detail, setDetail] = useState<GitBranchDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!selected || !transport) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    setError(null);
    void transport
      .call("git.branchDetail", { projectId, branch: selected })
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((err) => {
        if (!cancelled) {
          setDetail(null);
          setError(errMsg(err));
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [transport, projectId, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const sel = snap.unmergedBranches.find((b) => b.name === selected) ?? null;
  const reviewId = selected && reviews?.[selected] && sessions.some((s) => s.id === reviews[selected])
    ? reviews[selected]!
    : null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[80vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#0d1117] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <GitBranch className="h-4 w-4 text-cyan-400" />
            Review unmerged branches
            <span className="text-[11px] font-normal text-slate-500">
              vs <span className="font-mono">{snap.defaultBranch}</span>
            </span>
          </div>
          <IconBtn title="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconBtn>
        </div>

        <div className="flex min-h-0 flex-1">
          <div className="w-72 shrink-0 space-y-1 overflow-y-auto border-r border-slate-800 p-2">
            {snap.unmergedBranches.length === 0 && (
              <p className="p-2 text-xs text-slate-500">No unmerged branches.</p>
            )}
            {snap.unmergedBranches.map((b) => {
              const ignored = ignoredNames.includes(b.name);
              return (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => setSelected(b.name)}
                  className={`block w-full rounded-md px-2 py-1.5 text-left transition hover:bg-slate-800/70 ${
                    selected === b.name ? "bg-slate-800" : ""
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <span className={`truncate font-mono text-xs ${ignored ? "text-slate-500 line-through" : "text-slate-100"}`}>
                      {b.name}
                    </span>
                    {ignored && <Badge tone="muted">no merge</Badge>}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {b.ahead} ahead · {relTime(b.lastCommitAt)}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 flex-1 overflow-y-auto p-4">
            {!sel ? (
              <p className="text-xs text-slate-500">Select a branch to review.</p>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-sm text-white">{sel.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {sel.ahead} commit{sel.ahead === 1 ? "" : "s"} ahead
                      {sel.behind > 0 ? `, ${sel.behind} behind` : ""}
                      {detail && (
                        <>
                          {" · "}
                          <span className="font-mono text-emerald-400">+{detail.additions}</span>{" "}
                          <span className="font-mono text-rose-400">-{detail.deletions}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {reviewId ? (
                      <button
                        type="button"
                        onClick={() => {
                          void selectSession(reviewId, { pin: true });
                          onClose();
                        }}
                        className={`${BTN} bg-violet-600/20 text-violet-200 hover:bg-violet-600/30`}
                      >
                        <Eye className="h-3 w-3" />
                        Go to review
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const id = await startReviewSession(
                              projectId,
                              `Review branch ${sel.name}`.slice(0, 80),
                              branchReviewPrompt(sel.name, snap.defaultBranch),
                            );
                            if (id) {
                              setBranchReview(projectId, sel.name, id);
                              onClose();
                            }
                          })
                        }
                        className={`${BTN} bg-violet-600/20 text-violet-200 hover:bg-violet-600/30`}
                      >
                        <Eye className="h-3 w-3" />
                        AI review
                      </button>
                    )}
                    {sel.prNumber === null && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void run(() => onOpenPr(sel.name))}
                        className={`${BTN} bg-cyan-600/20 text-cyan-200 hover:bg-cyan-600/30`}
                      >
                        <GitPullRequest className="h-3 w-3" />
                        Open PR
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onToggleNoMerge(sel.name)}
                      className={`${BTN} text-slate-400 hover:bg-slate-800`}
                    >
                      {ignoredNames.includes(sel.name) ? (
                        <Undo2 className="h-3 w-3" />
                      ) : (
                        <Ban className="h-3 w-3" />
                      )}
                      {ignoredNames.includes(sel.name) ? "Restore" : "No merge"}
                    </button>
                  </div>
                </div>

                {error && <p className="whitespace-pre-wrap break-words text-[11px] text-rose-400">{error}</p>}

                {detailLoading ? (
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                    Loading branch details…
                  </div>
                ) : (
                  detail && (
                    <>
                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Commits ({detail.commits.length})
                        </div>
                        <div className="space-y-1">
                          {detail.commits.map((c) => (
                            <div key={c.sha} className="flex items-baseline gap-2 text-xs">
                              <span className="font-mono text-[10px] text-slate-500">{c.sha}</span>
                              <span className="min-w-0 flex-1 truncate text-slate-200">{c.subject}</span>
                              <span className="shrink-0 text-[10px] text-slate-500">
                                {c.author} · {relTime(c.at)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                          Files changed ({detail.files.length})
                        </div>
                        <div className="space-y-0.5">
                          {detail.files.map((f) => (
                            <div key={f.path} className="flex items-center gap-2 font-mono text-[11px]">
                              <span className="w-3 text-center text-slate-500">{f.status}</span>
                              <span className="min-w-0 flex-1 truncate text-slate-300">{f.path}</span>
                              <span className="text-emerald-400">+{f.additions}</span>
                              <span className="text-rose-400">-{f.deletions}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </>
                  )
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function UnmergedBranchesCard(props: {
  projectId: string;
  snap: GitWorkflowSnapshot;
  onChanged: () => void;
}) {
  const { projectId, snap, onChanged } = props;
  const transport = usePumpStore((s) => s.transport);
  const ignoredNames = useGitPrefsStore((s) => s.noMergeByProject[projectId]);
  const toggleNoMerge = useGitPrefsStore((s) => s.toggleNoMerge);
  const ignored = useMemo(() => ignoredNames ?? [], [ignoredNames]);

  const [modalOpen, setModalOpen] = useState(false);
  const [busyBranch, setBusyBranch] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastPrUrl, setLastPrUrl] = useState<string | null>(null);

  const visible = snap.unmergedBranches.filter((b) => !ignored.includes(b.name));
  const hiddenCount = snap.unmergedBranches.length - visible.length;

  const openPr = async (branch: string) => {
    if (!transport) return;
    const res = await transport.call("git.createBranchPr", { projectId, branch });
    setLastPrUrl(res.url || null);
    onChanged();
  };

  const openPrFromRow = async (branch: string) => {
    setBusyBranch(branch);
    setError(null);
    try {
      await openPr(branch);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusyBranch(null);
    }
  };

  const prUrlFor = (n: number | null) =>
    snap.openPrs.find((p) => p.number === n)?.url ?? null;

  return (
    <div className={CARD}>
      <SectionHeader
        icon={<GitBranch className="h-3.5 w-3.5 text-violet-400" />}
        title={`Unmerged branches (${visible.length})`}
        right={
          <>
            {hiddenCount > 0 && (
              <span className="text-[10px] text-slate-500">{hiddenCount} marked no-merge</span>
            )}
            <IconBtn title="Review branches" onClick={() => setModalOpen(true)}>
              <Settings className="h-3.5 w-3.5" />
            </IconBtn>
          </>
        }
      />
      {visible.length === 0 ? (
        <p className="text-xs text-slate-500">
          {snap.unmergedBranches.length === 0
            ? `Everything is merged into ${snap.defaultBranch}.`
            : "All unmerged branches are marked no-merge."}
        </p>
      ) : (
        <div className="space-y-1.5">
          {visible.slice(0, 8).map((b) => (
            <BranchRow
              key={b.name}
              b={b}
              ignored={false}
              busy={busyBranch === b.name}
              onOpenPr={() => void openPrFromRow(b.name)}
              onViewPr={() => {
                const url = prUrlFor(b.prNumber);
                if (url) openLinkWithMode(url, "external");
              }}
              onToggleNoMerge={() => toggleNoMerge(projectId, b.name)}
            />
          ))}
          {visible.length > 8 && (
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className="text-[11px] text-cyan-400 hover:underline"
            >
              +{visible.length - 8} more — review all →
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-2 whitespace-pre-wrap break-words text-[11px] text-rose-400">{error}</p>}
      {lastPrUrl && (
        <p className="mt-2 text-[11px] text-emerald-400">
          PR opened.
          <button
            type="button"
            onClick={() => openLinkWithMode(lastPrUrl, "external")}
            className="ml-2 text-cyan-400 hover:underline"
          >
            View PR →
          </button>
        </p>
      )}
      {modalOpen && (
        <BranchReviewModal
          projectId={projectId}
          snap={snap}
          ignoredNames={ignored}
          onClose={() => setModalOpen(false)}
          onOpenPr={openPr}
          onToggleNoMerge={(branch) => toggleNoMerge(projectId, branch)}
        />
      )}
    </div>
  );
}

// ───────────────────────── Entry ─────────────────────────

export const ProjectGitSections: React.FC<{ projectId: string }> = ({ projectId }) => {
  const { snap, loading, error, refresh } = useGitWorkflow(projectId);

  if (!snap) {
    return error ? (
      <div className={`${CARD} text-xs text-rose-400`}>Git status unavailable: {error}</div>
    ) : null;
  }
  if (!snap.isGitRepo) return null;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          Git workflow
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void refresh()}
          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-cyan-300 disabled:opacity-60"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin text-cyan-400" : ""}`} />
          Refresh
        </button>
      </div>
      <CurrentChangesCard projectId={projectId} snap={snap} onChanged={() => void refresh()} />
      <OpenPrsCard projectId={projectId} snap={snap} onChanged={() => void refresh()} />
      <UnmergedBranchesCard projectId={projectId} snap={snap} onChanged={() => void refresh()} />
    </div>
  );
};
