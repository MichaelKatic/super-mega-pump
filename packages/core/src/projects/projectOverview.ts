import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  CHATS_PROJECT_ID,
  type Project,
  type ProjectContributorStat,
  type ProjectFileActivityStat,
  type ProjectOverviewStats,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import type { ProcessManager } from "../processes/processManager.js";

const execFileAsync = promisify(execFile);
const overviewMemCache = new Map<string, ProjectOverviewStats>();
const overviewInFlight = new Map<string, Promise<ProjectOverviewStats>>();
const OVERVIEW_STALE_MS = 60_000;

async function runCmd(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 4500,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(bin, args, {
      cwd,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

export async function collectProjectOverview(
  store: PumpStore,
  processManager: ProcessManager,
  project: Project,
): Promise<ProjectOverviewStats> {
  const sessions = store.listSessions(project.id);
  const byOrigin: Record<string, number> = {};
  let running = 0;
  let waitingInput = 0;
  let starred = 0;
  let sideChats = 0;
  let latestSessionAt = 0;

  const fileMap = new Map<string, ProjectFileActivityStat>();
  for (const row of store.getProjectFileStats(project.id)) {
    fileMap.set(row.relativePath, { ...row });
  }

  for (const s of sessions) {
    byOrigin[s.originTool] = (byOrigin[s.originTool] ?? 0) + 1;
    if (s.status === "running") running++;
    if (s.status === "waiting_input") waitingInput++;
    if (s.starred) starred++;
    if (s.parentSessionId) sideChats++;
    if (s.updatedAt > latestSessionAt) latestSessionAt = s.updatedAt;

    // Incorporate historical AI-touched files from sessions
    for (const rawFile of s.touchedFiles) {
      const normalized = rawFile.replaceAll("\\", "/").replace(/^\/+/, "");
      if (!normalized) continue;
      const existing = fileMap.get(normalized);
      if (existing) {
        existing.aiEditCount = Math.max(existing.aiEditCount, 0) + 1;
        existing.lastTouchedAt = Math.max(existing.lastTouchedAt, s.updatedAt);
      } else {
        fileMap.set(normalized, {
          relativePath: normalized,
          userOpenCount: 0,
          userEditCount: 0,
          aiEditCount: 1,
          lastTouchedAt: s.updatedAt,
        });
      }
    }
  }

  const allFiles = Array.from(fileMap.values());
  const mostOpenedByUser = allFiles
    .filter((f) => f.userOpenCount > 0)
    .sort((a, b) => b.userOpenCount - a.userOpenCount || b.lastTouchedAt - a.lastTouchedAt)
    .slice(0, 10);
  const mostEditedByUser = allFiles
    .filter((f) => f.userEditCount > 0)
    .sort((a, b) => b.userEditCount - a.userEditCount || b.lastTouchedAt - a.lastTouchedAt)
    .slice(0, 10);
  const mostEditedByAi = allFiles
    .filter((f) => f.aiEditCount > 0)
    .sort((a, b) => b.aiEditCount - a.aiEditCount || b.lastTouchedAt - a.lastTouchedAt)
    .slice(0, 10);

  // AI Notes stats
  const notesPath = path.join(project.rootPath, "AI_TOOLING.pump.md");
  const hasNotesFile = fs.existsSync(notesPath);
  const rules = store.listAiNoteRules(project.id);
  const refs = store.listAiNoteReferences(project.id);
  const activeRules = rules.filter((r) => r.active).length;

  // Run commands stats
  const runStats = store.getProjectRunStats(project.id);
  const liveProcesses = processManager.list(project.id);
  const currentlyRunning = liveProcesses.filter((p) => p.status === "running").length;

  // Messages count
  const totalMessages = store.countProjectMessages(project.id);

  // Git & GitHub stats (parallel, strictly bounded by timeout)
  const [gitTopOut, commitCountOut, gitLogOut, ghPrOut, dirStat] =
    await Promise.all([
      runCmd("git", ["rev-parse", "--is-inside-work-tree"], project.rootPath, 2000),
      runCmd("git", ["rev-list", "--count", "HEAD"], project.rootPath, 3000),
      runCmd(
        "git",
        ["log", "--max-count=5000", "--format=%an%x09%ae%x09%at%x09%s"],
        project.rootPath,
        4000,
      ),
      project.gitRemote
        ? runCmd(
            "gh",
            ["pr", "list", "--state", "all", "--limit", "500", "--json", "number,state"],
            project.rootPath,
            4500,
          )
        : Promise.resolve(null),
      fs.promises.stat(project.rootPath).catch(() => null),
    ]);

  const isGitRepo = gitTopOut?.trim() === "true";
  const parsedTotalCommits = commitCountOut ? Number.parseInt(commitCountOut.trim(), 10) : 0;
  let totalCommits = Number.isFinite(parsedTotalCommits) ? parsedTotalCommits : 0;

  let firstCommitAt: number | null = null;
  let lastCommitAt: number | null = null;
  let prHeuristicCount = 0;

  const contribMap = new Map<
    string,
    { name: string; email: string; commits: number; lastCommitAt: number | null }
  >();

  if (isGitRepo && gitLogOut) {
    const lines = gitLogOut.split(/\r?\n/).filter(Boolean);
    if (totalCommits === 0) totalCommits = lines.length;
    for (const line of lines) {
      const [name = "Unknown", email = "", tsStr = "", subject = ""] = line.split("\t");
      const tsSec = Number.parseInt(tsStr, 10);
      const tsMs = Number.isFinite(tsSec) && tsSec > 0 ? tsSec * 1000 : null;
      if (tsMs !== null) {
        if (firstCommitAt === null || tsMs < firstCommitAt) firstCommitAt = tsMs;
        if (lastCommitAt === null || tsMs > lastCommitAt) lastCommitAt = tsMs;
      }
      if (
        /^Merge pull request #\d+/i.test(subject) ||
        /\(#\d+\)\s*$/.test(subject)
      ) {
        prHeuristicCount++;
      }
      const key = (email || name).toLowerCase();
      const prev = contribMap.get(key);
      if (prev) {
        prev.commits++;
        if (tsMs !== null && (prev.lastCommitAt === null || tsMs > prev.lastCommitAt)) {
          prev.lastCommitAt = tsMs;
        }
      } else {
        contribMap.set(key, {
          name: name.trim() || email.trim() || "Unknown",
          email: email.trim(),
          commits: 1,
          lastCommitAt: tsMs,
        });
      }
    }
  }

  const spanMs =
    firstCommitAt !== null && lastCommitAt !== null
      ? Math.max(lastCommitAt - firstCommitAt, 7 * 24 * 60 * 60 * 1000)
      : 7 * 24 * 60 * 60 * 1000;
  const repoSpanWeeks = Math.max(1, spanMs / (7 * 24 * 60 * 60 * 1000));
  const denomCommits = Math.max(1, totalCommits);

  const contributors: ProjectContributorStat[] = Array.from(contribMap.values())
    .sort((a, b) => b.commits - a.commits)
    .slice(0, 12)
    .map((c) => ({
      name: c.name,
      email: c.email,
      commits: c.commits,
      sharePct: Math.round((c.commits / denomCommits) * 1000) / 10,
      commitsPerWeek: Math.round((c.commits / repoSpanWeeks) * 10) / 10,
      lastCommitAt: c.lastCommitAt,
    }));

  // Pull requests via gh CLI or git log heuristic
  let totalPrs: number | null = null;
  let openPrs: number | null = null;
  let mergedPrs: number | null = null;
  let prSource: "gh_cli" | "git_log_heuristic" | "unavailable" = "unavailable";

  if (ghPrOut) {
    try {
      const prs = JSON.parse(ghPrOut) as Array<{ number: number; state?: string }>;
      if (Array.isArray(prs)) {
        totalPrs = prs.length;
        openPrs = prs.filter((p) => p.state?.toUpperCase() === "OPEN").length;
        mergedPrs = prs.filter((p) => p.state?.toUpperCase() === "MERGED").length;
        prSource = "gh_cli";
      }
    } catch {
      // fall through
    }
  }
  if (prSource === "unavailable" && isGitRepo) {
    totalPrs = prHeuristicCount;
    mergedPrs = prHeuristicCount;
    openPrs = null;
    prSource = "git_log_heuristic";
  }

  let originallyCreatedAt: number | null = project.createdAt;
  let originallyCreatedSource: "git_first_commit" | "filesystem" | "smp_added" =
    "smp_added";
  if (firstCommitAt !== null) {
    originallyCreatedAt = firstCommitAt;
    originallyCreatedSource = "git_first_commit";
  } else if (dirStat && dirStat.birthtimeMs > 0) {
    originallyCreatedAt = dirStat.birthtimeMs;
    originallyCreatedSource = "filesystem";
  }

  const overview: ProjectOverviewStats = {
    projectId: project.id,
    projectName: project.name,
    rootPath: project.rootPath,
    gitRemote: project.gitRemote,
    defaultBranch: project.defaultBranch,
    dates: {
      originallyCreatedAt,
      originallyCreatedSource,
      addedToSmpAt: project.createdAt,
      lastActivityAt: Math.max(project.updatedAt, latestSessionAt, lastCommitAt ?? 0),
    },
    conversations: {
      total: sessions.length,
      byOrigin,
      running,
      waitingInput,
      starred,
      sideChats,
      totalMessages,
    },
    aiNotes: {
      hasNotesFile,
      activeRules,
      totalRules: rules.length,
      indexedReferences: refs.length,
      notesFilePath: hasNotesFile ? notesPath : null,
    },
    files: {
      mostOpenedByUser,
      mostEditedByUser,
      mostEditedByAi,
      totalTrackedFiles: allFiles.length,
    },
    runs: {
      totalCommands: Math.max(runStats.totalCommands, liveProcesses.length),
      currentlyRunning,
      byRunner: runStats.byRunner,
      recentCommands: runStats.recentCommands,
    },
    github: {
      isGitRepo,
      totalCommits,
      totalPrs,
      openPrs,
      mergedPrs,
      prSource,
      contributors,
      totalContributors: contribMap.size,
      repoSpanWeeks: Math.round(repoSpanWeeks * 10) / 10,
    },
    generatedAt: Date.now(),
  };

  overviewMemCache.set(project.id, overview);
  try {
    store.saveCachedProjectOverview(
      project.id,
      JSON.stringify(overview),
      overview.generatedAt,
    );
  } catch {
    // Non-fatal
  }
  return overview;
}

function collectDeduplicated(
  store: PumpStore,
  processManager: ProcessManager,
  project: Project,
): Promise<ProjectOverviewStats> {
  const existing = overviewInFlight.get(project.id);
  if (existing) return existing;
  const p = collectProjectOverview(store, processManager, project).finally(() => {
    overviewInFlight.delete(project.id);
  });
  overviewInFlight.set(project.id, p);
  return p;
}

/**
 * Stale-while-revalidate overview loader: returns cached stats in <1ms from memory
 * or SQLite and refreshes stale entries asynchronously in the background.
 */
export async function getCachedOrCollectProjectOverview(
  store: PumpStore,
  processManager: ProcessManager,
  project: Project,
  forceRefresh = false,
): Promise<ProjectOverviewStats> {
  if (!forceRefresh) {
    let cached = overviewMemCache.get(project.id) ?? null;
    if (!cached) {
      const row = store.getCachedProjectOverview(project.id);
      if (row) {
        try {
          cached = JSON.parse(row.overviewJson) as ProjectOverviewStats;
          overviewMemCache.set(project.id, cached);
        } catch {
          cached = null;
        }
      }
    }
    if (cached) {
      if (Date.now() - cached.generatedAt > OVERVIEW_STALE_MS) {
        void collectDeduplicated(store, processManager, project).catch(() => {});
      }
      return cached;
    }
  }
  return collectDeduplicated(store, processManager, project);
}

/**
 * Background pre-processor that warms overview stats for all projects one-by-one
 * with polite event-loop yields so opening any project overview is instant.
 */
export async function prewarmAllProjectOverviews(
  store: PumpStore,
  processManager: ProcessManager,
): Promise<void> {
  const projects = store.listProjects().filter((p) => p.id !== CHATS_PROJECT_ID);
  for (const project of projects) {
    try {
      const existing = overviewMemCache.get(project.id);
      if (existing && Date.now() - existing.generatedAt < OVERVIEW_STALE_MS) {
        continue;
      }
      await collectDeduplicated(store, processManager, project);
    } catch {
      // Non-fatal
    }
    await new Promise((r) => setTimeout(r, 120));
  }
}

/** Every tracked file with its user/AI activity (the overview only keeps the top 10). */
export function collectAllFileActivity(
  store: PumpStore,
  project: Project,
): ProjectFileActivityStat[] {
  const fileMap = new Map<string, ProjectFileActivityStat>();
  for (const row of store.getProjectFileStats(project.id)) {
    fileMap.set(row.relativePath, { ...row });
  }
  for (const s of store.listSessions(project.id)) {
    for (const rawFile of s.touchedFiles) {
      const normalized = rawFile.replaceAll("\\", "/").replace(/^\/+/, "");
      if (!normalized) continue;
      const existing = fileMap.get(normalized);
      if (existing) {
        existing.aiEditCount = Math.max(existing.aiEditCount, 0) + 1;
        existing.lastTouchedAt = Math.max(existing.lastTouchedAt, s.updatedAt);
      } else {
        fileMap.set(normalized, {
          relativePath: normalized,
          userOpenCount: 0,
          userEditCount: 0,
          aiEditCount: 1,
          lastTouchedAt: s.updatedAt,
        });
      }
    }
  }
  return Array.from(fileMap.values()).sort(
    (a, b) => b.lastTouchedAt - a.lastTouchedAt,
  );
}
