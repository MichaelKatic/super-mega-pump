import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type {
  GitDiffDetail,
  GitFileChange,
  ProjectChangesSnapshot,
  ReviewChecklistResult,
} from "@pump/shared";

const execFileAsync = promisify(execFile);

async function runGit(
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
}

export async function inspectGitRepo(dirPath: string): Promise<{
  isGitRepo: boolean;
  rootPath: string;
  name: string;
  gitRemote: string | null;
  defaultBranch: string | null;
}> {
  const top = await runGit(dirPath, ["rev-parse", "--show-toplevel"]);
  if (top.exitCode !== 0 || !top.stdout.trim()) {
    return {
      isGitRepo: false,
      rootPath: path.resolve(dirPath),
      name: path.basename(path.resolve(dirPath)),
      gitRemote: null,
      defaultBranch: null,
    };
  }

  const rootPath = path.resolve(top.stdout.trim());
  const remoteRes = await runGit(rootPath, ["remote", "get-url", "origin"]);
  const branchRes = await runGit(rootPath, [
    "rev-parse",
    "--abbrev-ref",
    "HEAD",
  ]);

  return {
    isGitRepo: true,
    rootPath,
    name: path.basename(rootPath),
    gitRemote: remoteRes.exitCode === 0 ? remoteRes.stdout.trim() : null,
    defaultBranch: branchRes.exitCode === 0 ? branchRes.stdout.trim() : null,
  };
}

function parseNumstat(output: string): Map<string, { add: number; del: number }> {
  const map = new Map<string, { add: number; del: number }>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0] ?? "0", 10) || 0;
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1] ?? "0", 10) || 0;
    const filePath = parts.slice(2).join("\t");
    map.set(filePath, { add, del });
  }
  return map;
}

function normalizeRelPath(rootPath: string, filePath: string): string {
  const resolved = path.isAbsolute(filePath)
    ? path.relative(rootPath, filePath)
    : filePath;
  return resolved.replaceAll("\\", "/");
}

export async function getProjectChanges(
  projectId: string,
  rootPath: string,
  touchedInSession: string[] = [],
): Promise<ProjectChangesSnapshot> {
  const inside = await runGit(rootPath, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.exitCode !== 0) {
    return {
      projectId,
      isGitRepo: false,
      branch: "",
      ahead: 0,
      behind: 0,
      files: [],
    };
  }

  const [branchRes, statusRes, unstagedStat, stagedStat, aheadBehindRes] =
    await Promise.all([
      runGit(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
      runGit(rootPath, ["status", "--porcelain=v1"]),
      runGit(rootPath, ["diff", "--numstat"]),
      runGit(rootPath, ["diff", "--cached", "--numstat"]),
      runGit(rootPath, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]),
    ]);

  let ahead = 0;
  let behind = 0;
  if (aheadBehindRes.exitCode === 0) {
    const parts = aheadBehindRes.stdout.trim().split(/\s+/);
    behind = Number.parseInt(parts[0] ?? "0", 10) || 0;
    ahead = Number.parseInt(parts[1] ?? "0", 10) || 0;
  }

  const unstagedMap = parseNumstat(unstagedStat.stdout);
  const stagedMap = parseNumstat(stagedStat.stdout);
  const touchedSet = new Set(
    touchedInSession.map((p) => normalizeRelPath(rootPath, p)),
  );

  const files: GitFileChange[] = [];
  for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    const x = rawLine[0] ?? " ";
    const y = rawLine[1] ?? " ";
    let filePath = rawLine.slice(3).trim();
    if (filePath.includes(" -> ")) {
      filePath = filePath.split(" -> ").pop() ?? filePath;
    }
    filePath = filePath.replace(/^"|"$/g, "");

    const norm = normalizeRelPath(rootPath, filePath);
    const touched = touchedSet.has(norm);

    if (x === "?" && y === "?") {
      let lineCount = 0;
      try {
        const abs = path.join(rootPath, filePath);
        const stat = fs.statSync(abs);
        if (stat.isFile() && stat.size < 256 * 1024) {
          lineCount = fs.readFileSync(abs, "utf8").split(/\r?\n/).length;
        }
      } catch {
        lineCount = 0;
      }
      files.push({
        path: norm,
        status: "??",
        staged: false,
        additions: lineCount,
        deletions: 0,
        touchedInSession: touched,
      });
      continue;
    }

    const isStaged = x !== " " && x !== "?";
    const isUnstaged = y !== " ";
    const statEntry =
      (isStaged ? stagedMap.get(norm) : undefined) ??
      unstagedMap.get(norm) ??
      { add: 0, del: 0 };

    const code = (x !== " " ? x : y) as GitFileChange["status"];
    files.push({
      path: norm,
      status: ["M", "A", "D", "R"].includes(code) ? code : "M",
      staged: isStaged && !isUnstaged,
      additions: statEntry.add,
      deletions: statEntry.del,
      touchedInSession: touched,
    });
  }

  return {
    projectId,
    isGitRepo: true,
    branch: branchRes.stdout.trim() || "HEAD",
    ahead,
    behind,
    files,
  };
}

function assertPathInsideRoot(rootPath: string, filePath: string): { norm: string; abs: string } {
  const resolvedRoot = path.resolve(rootPath);
  const abs = path.resolve(resolvedRoot, filePath);
  const rel = path.relative(resolvedRoot, abs);
  if (
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    rel === ""
  ) {
    throw new Error(`Path escapes project root: ${filePath}`);
  }
  return { norm: rel.replaceAll("\\", "/"), abs };
}

export async function getFileDiff(
  rootPath: string,
  filePath: string,
  staged = false,
): Promise<GitDiffDetail> {
  const { norm, abs } = assertPathInsideRoot(rootPath, filePath);

  const [headRes, indexRes, diffRes] = await Promise.all([
    runGit(rootPath, ["show", `HEAD:${norm}`]),
    runGit(rootPath, ["show", `:${norm}`]),
    runGit(
      rootPath,
      staged ? ["diff", "--cached", "--", norm] : ["diff", "--", norm],
    ),
  ]);

  let oldContent = "";
  let newContent = "";

  if (staged) {
    oldContent = headRes.exitCode === 0 ? headRes.stdout : "";
    newContent = indexRes.exitCode === 0 ? indexRes.stdout : "";
  } else {
    oldContent =
      indexRes.exitCode === 0
        ? indexRes.stdout
        : headRes.exitCode === 0
          ? headRes.stdout
          : "";
    try {
      const stat = fs.statSync(abs);
      if (stat.isFile() && stat.size <= 512 * 1024) {
        newContent = fs.readFileSync(abs, "utf8");
      } else if (stat.isFile()) {
        newContent = "[File too large to preview inline]";
      }
    } catch {
      newContent = "";
    }
  }

  return {
    path: norm,
    oldContent,
    newContent,
    unifiedDiff: diffRes.stdout,
  };
}

export async function stageFiles(
  rootPath: string,
  paths: string[],
): Promise<void> {
  if (paths.length === 0) return;
  const safePaths = paths.map((p) => assertPathInsideRoot(rootPath, p).norm);
  await runGit(rootPath, ["add", "--", ...safePaths]);
}

export async function unstageFiles(
  rootPath: string,
  paths: string[],
): Promise<void> {
  if (paths.length === 0) return;
  const safePaths = paths.map((p) => assertPathInsideRoot(rootPath, p).norm);
  await runGit(rootPath, ["reset", "HEAD", "--", ...safePaths]);
}

export async function runQuickReview(
  projectId: string,
  rootPath: string,
  verifyCommand?: string,
): Promise<ReviewChecklistResult> {
  const snapshot = await getProjectChanges(projectId, rootPath);
  const warnings: string[] = [];

  if (snapshot.branch === "main" || snapshot.branch === "master") {
    warnings.push(
      `Working directly on "${snapshot.branch}" — consider branching before deploying or opening a PR.`,
    );
  }

  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const file of snapshot.files) {
    totalAdditions += file.additions;
    totalDeletions += file.deletions;
    if (file.path.endsWith(".env") || file.path.includes(".env.")) {
      warnings.push(`Potential secret file in working tree: ${file.path}`);
    }
  }

  const diffAll = await runGit(rootPath, ["diff"]);
  const addedLines = diffAll.stdout
    .split(/\r?\n/)
    .filter((l) => l.startsWith("+") && !l.startsWith("+++"));

  const hasDebugLog = addedLines.some((l) => /\bconsole\.(log|debug)\b/.test(l));
  if (hasDebugLog) {
    warnings.push("Found newly added console.log/console.debug statements.");
  }

  const hasTodo = addedLines.some((l) => /\b(TODO|FIXME|XXX)\b/.test(l));
  if (hasTodo) {
    warnings.push("Found newly added TODO/FIXME markers in diff.");
  }

  let verifyCommandOutput: ReviewChecklistResult["verifyCommandOutput"];
  if (verifyCommand && verifyCommand.trim().length > 0) {
    try {
      const shell = process.platform === "win32" ? "powershell.exe" : "sh";
      const shellArgs =
        process.platform === "win32"
          ? ["-NoProfile", "-Command", verifyCommand]
          : ["-c", verifyCommand];
      const { stdout, stderr } = await execFileAsync(shell, shellArgs, {
        cwd: rootPath,
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      verifyCommandOutput = {
        command: verifyCommand,
        exitCode: 0,
        output: (stdout + "\n" + stderr).trim(),
      };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; code?: number };
      verifyCommandOutput = {
        command: verifyCommand,
        exitCode: typeof e.code === "number" ? e.code : 1,
        output: ((e.stdout ?? "") + "\n" + (e.stderr ?? "")).trim(),
      };
      warnings.push(`Verification command failed (${verifyCommand}).`);
    }
  }

  const changedList = snapshot.files
    .slice(0, 15)
    .map((f) => `- \`${f.path}\` (${f.status}, +${f.additions}/-${f.deletions})`)
    .join("\n");

  const prTitleDraft =
    snapshot.branch && snapshot.branch !== "main" && snapshot.branch !== "master"
      ? snapshot.branch.replace(/[-_/]+/g, " ").replace(/^\w/, (c) => c.toUpperCase())
      : `Update ${snapshot.files[0]?.path ?? "project"}`;

  const summaryDraft = [
    `## Summary`,
    `Changes across ${snapshot.files.length} file(s) (+${totalAdditions} / -${totalDeletions}) on branch \`${snapshot.branch}\`.`,
    ``,
    `## Changed Files`,
    changedList || "_No uncommitted changes._",
    ...(warnings.length > 0
      ? ["", "## Review Notes", ...warnings.map((w) => `- ${w}`)]
      : []),
  ].join("\n");

  return {
    branch: snapshot.branch,
    filesCount: snapshot.files.length,
    totalAdditions,
    totalDeletions,
    warnings,
    prTitleDraft,
    summaryDraft,
    verifyCommandOutput,
  };
}

export async function createGitHubPr(
  rootPath: string,
  title: string,
  body: string,
  draft = false,
): Promise<{ url: string; output: string }> {
  const args = ["pr", "create", "--title", title, "--body", body];
  if (draft) args.push("--draft");
  try {
    const { stdout, stderr } = await execFileAsync("gh", args, {
      cwd: rootPath,
      timeout: 30_000,
      windowsHide: true,
    });
    const combined = (stdout + "\n" + stderr).trim();
    const urlMatch = combined.match(/https:\/\/\S+/);
    return {
      url: urlMatch?.[0] ?? "",
      output: combined,
    };
  } catch (err: unknown) {
    const e = err as { stderr?: string; message?: string };
    throw new Error(
      `gh pr create failed: ${e.stderr?.trim() || e.message || "Unknown error"}`,
    );
  }
}
