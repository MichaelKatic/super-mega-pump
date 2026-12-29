import { create } from "zustand";
import type { GitPublishMode } from "@pump/shared";

const KEY = "smp:git-prefs:v1";

/** "auto" = push when on the default branch, PR otherwise. */
export type PublishModePref = "auto" | GitPublishMode;

interface Persisted {
  publishModeByProject: Record<string, PublishModePref>;
  noMergeByProject: Record<string, string[]>;
  /** projectId -> prNumber -> sessionId of the code-review chat */
  prReviewByProject: Record<string, Record<number, string>>;
  /** projectId -> branch -> sessionId of the branch review chat */
  branchReviewByProject: Record<string, Record<string, string>>;
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Persisted>;
      return {
        publishModeByProject: p.publishModeByProject ?? {},
        noMergeByProject: p.noMergeByProject ?? {},
        prReviewByProject: p.prReviewByProject ?? {},
        branchReviewByProject: p.branchReviewByProject ?? {},
      };
    }
  } catch {
    // ignore
  }
  return {
    publishModeByProject: {},
    noMergeByProject: {},
    prReviewByProject: {},
    branchReviewByProject: {},
  };
}

function save(s: Persisted): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        publishModeByProject: s.publishModeByProject,
        noMergeByProject: s.noMergeByProject,
        prReviewByProject: s.prReviewByProject,
        branchReviewByProject: s.branchReviewByProject,
      } satisfies Persisted),
    );
  } catch {
    // ignore
  }
}

interface GitPrefsStore extends Persisted {
  setPublishMode: (projectId: string, mode: PublishModePref) => void;
  toggleNoMerge: (projectId: string, branch: string) => void;
  setPrReview: (projectId: string, prNumber: number, sessionId: string) => void;
  setBranchReview: (projectId: string, branch: string, sessionId: string) => void;
}

/** Resolve the pref against the repo state: auto => push on default branch, else PR. */
export function resolvePublishMode(
  pref: PublishModePref | undefined,
  isOnDefaultBranch: boolean,
): GitPublishMode {
  if (pref === "push" || pref === "pr") return pref;
  return isOnDefaultBranch ? "push" : "pr";
}

export const useGitPrefsStore = create<GitPrefsStore>((set, get) => ({
  ...load(),

  setPublishMode(projectId, mode) {
    set((s) => ({
      publishModeByProject: { ...s.publishModeByProject, [projectId]: mode },
    }));
    save(get());
  },

  toggleNoMerge(projectId, branch) {
    set((s) => {
      const cur = s.noMergeByProject[projectId] ?? [];
      const next = cur.includes(branch)
        ? cur.filter((b) => b !== branch)
        : [...cur, branch];
      return { noMergeByProject: { ...s.noMergeByProject, [projectId]: next } };
    });
    save(get());
  },

  setPrReview(projectId, prNumber, sessionId) {
    set((s) => ({
      prReviewByProject: {
        ...s.prReviewByProject,
        [projectId]: { ...(s.prReviewByProject[projectId] ?? {}), [prNumber]: sessionId },
      },
    }));
    save(get());
  },

  setBranchReview(projectId, branch, sessionId) {
    set((s) => ({
      branchReviewByProject: {
        ...s.branchReviewByProject,
        [projectId]: {
          ...(s.branchReviewByProject[projectId] ?? {}),
          [branch]: sessionId,
        },
      },
    }));
    save(get());
  },
}));
