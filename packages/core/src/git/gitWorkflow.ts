import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  GitBranchDetail,
  GitOpenPr,
  GitPublishMode,
  GitPublishResult,
  GitUnmergedBranch,
  GitWorkflowSnapshot,
} from "@pump/shared";

import { SMP_UPSTREAM, isMaintainer, isSmpUpstream, parseGithubSlug } from "./smpPolicy.js";

const execFileAsync = promisify(execFile);

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function run(
  cmd: string,
  cwd: string,
  args: string[],
  timeout = 30_000,
): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd,
      timeout,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr || e.message || "",
      exitCode: typeof e.code === "number" ? e.code : 1,
    };
  }
}

const git = (cwd: string, args: string[], timeout?: number) =>
  run("git", cwd, args, timeout);
const gh = (cwd: string, args: string[], timeout?: number) =>
  run("gh", cwd, args, timeout ?? 30_000);

async function gitOrThrow(cwd: string, args: string[], timeout = 60_000): Promise<string> {
  const r = await git(cwd, args, timeout);
  if (r.exitCode !== 0) {
    throw new Error(
      `git ${args[0]} failed: ${(r.stderr || r.stdout).trim() || "unknown error"}`,
    );
  }
  return r.stdout;
}

/** Reject anything that could be parsed as an option or escape ref syntax. */
function assertSafeBranch(name: string): string {
  const n = name.trim();
  if (
    !n ||
    n.startsWith("-") ||
    /[\s~^:?*[\\]/.test(n) ||
    n.includes("..") ||
    n.endsWith("/") ||
    n.endsWith(".lock")
  ) {
    throw new Error(`Invalid branch name: ${name}`);
  }
  return n;
}

async function currentBranch(cwd: string): Promise<string> {
  const r = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return r.exitCode === 0 ? r.stdout.trim() : "";
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  const r = await git(cwd, ["rev-parse", "--verify", "--quiet", ref]);
  return r.exitCode === 0;
}

export async function detectDefaultBranch(cwd: string): Promise<string> {
  const sym = await git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (sym.exitCode === 0) {
    const m = sym.stdout.trim().match(/refs\/remotes\/origin\/(.+)$/);
    if (m?.[1]) return m[1];
  }
  for (const candidate of ["main", "master"]) {
    if (
      (await refExists(cwd, `refs/heads/${candidate}`)) ||
      (await refExists(cwd, `refs/remotes/origin/${candidate}`))
    ) {
      return candidate;
    }
  }
  return (await currentBranch(cwd)) || "main";
}

/** Prefer the remote-tracking default so "unmerged" reflects what's actually on GitHub. */
async function baseRef(cwd: string, defaultBranch: string): Promise<string> {
  if (await refExists(cwd, `refs/remotes/origin/${defaultBranch}`)) {
    return `origin/${defaultBranch}`;
  }
  return defaultBranch;
}

function summarizeChecks(rollup: unknown): string | null {
  if (!Array.isArray(rollup) || rollup.length === 0) return null;
  let pending = false;
  for (const raw of rollup) {
    const c = raw as { conclusion?: string; status?: string; state?: string };
    const concl = (c.conclusion || c.state || "").toUpperCase();
    if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(concl)) {
      return "FAILURE";
    }
    const status = (c.status || "").toUpperCase();
    if ((status && status !== "COMPLETED") || concl === "PENDING" || concl === "") {
      pending = true;
    }
  }
  return pending ? "PENDING" : "SUCCESS";
}

interface GhPrJson {
  number: number;
  title: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  headRefOid?: string;
  author?: { login?: string };
  isDraft?: boolean;
  updatedAt?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  mergeable?: string;
  reviewDecision?: string | null;
  statusCheckRollup?: unknown;
}

function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "changes";
}

export async function getGitWorkflow(
  projectId: string,
  rootPath: string,
): Promise<GitWorkflowSnapshot> {
  const empty: GitWorkflowSnapshot = {
    projectId,
    isGitRepo: false,
    currentBranch: "",
    defaultBranch: "",
    isOnDefaultBranch: false,
    hasRemote: false,
    ghAvailable: false,
    ghError: null,
    changedFiles: 0,
    additions: 0,
    deletions: 0,
    ahead: 0,
    behind: 0,
    openPrs: [],
    unmergedBranches: [],
  };
  const inside = await git(rootPath, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.exitCode !== 0) return empty;

  const [branch, defaultBranch, remote, status, unstaged, staged, upstream] =
    await Promise.all([
      currentBranch(rootPath),
      detectDefaultBranch(rootPath),
      git(rootPath, ["remote", "get-url", "origin"]),
      git(rootPath, ["status", "--porcelain=v1"]),
      git(rootPath, ["diff", "--numstat"]),
      git(rootPath, ["diff", "--cached", "--numstat"]),
      git(rootPath, ["rev-list", "--left-right", "--count", "@{u}...HEAD"]),
    ]);

  const files = status.stdout.split(/\r?\n/).filter((l) => l.length >= 4);
  let additions = 0;
  let deletions = 0;
  for (const out of [unstaged.stdout, staged.stdout]) {
    for (const line of out.split(/\r?\n/)) {
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      additions += Number.parseInt(parts[0] ?? "0", 10) || 0;
      deletions += Number.parseInt(parts[1] ?? "0", 10) || 0;
    }
  }

  let ahead = 0;
  let behind = 0;
  if (upstream.exitCode === 0) {
    const p = upstream.stdout.trim().split(/\s+/);
    behind = Number.parseInt(p[0] ?? "0", 10) || 0;
    ahead = Number.parseInt(p[1] ?? "0", 10) || 0;
  }

  const hasRemote = remote.exitCode === 0 && remote.stdout.trim().length > 0;

  // gh data (best effort)
  let ghAvailable = false;
  let ghError: string | null = null;
  let openPrs: GitOpenPr[] = [];
  let mergedHeads = new Map<string, string>();
  if (hasRemote) {
    const fields =
      "number,title,url,headRefName,baseRefName,author,isDraft,updatedAt,additions,deletions,changedFiles,mergeable,reviewDecision,statusCheckRollup";
    const [openRes, mergedRes] = await Promise.all([
      gh(rootPath, ["pr", "list", "--state", "open", "--limit", "30", "--json", fields], 40_000),
      gh(
        rootPath,
        ["pr", "list", "--state", "merged", "--limit", "60", "--json", "headRefName,headRefOid"],
        40_000,
      ),
    ]);
    if (openRes.exitCode === 0) {
      ghAvailable = true;
      try {
        const parsed = JSON.parse(openRes.stdout || "[]") as GhPrJson[];
        openPrs = parsed.map((p) => ({
          number: p.number,
          title: p.title,
          url: p.url,
          headBranch: p.headRefName,
          baseBranch: p.baseRefName,
          author: p.author?.login ?? "unknown",
          isDraft: Boolean(p.isDraft),
          updatedAt: p.updatedAt ?? "",
          additions: p.additions ?? 0,
          deletions: p.deletions ?? 0,
          changedFiles: p.changedFiles ?? 0,
          mergeable: p.mergeable ?? "UNKNOWN",
          reviewDecision: p.reviewDecision || null,
          checks: summarizeChecks(p.statusCheckRollup),
        }));
      } catch {
        ghError = "Could not parse gh output";
      }
    } else {
      ghError =
        openRes.stderr.trim().split(/\r?\n/)[0] ||
        "GitHub CLI (gh) is unavailable or not authenticated";
    }
    if (mergedRes.exitCode === 0) {
      try {
        for (const m of JSON.parse(mergedRes.stdout || "[]") as GhPrJson[]) {
          if (m.headRefName && m.headRefOid) mergedHeads.set(m.headRefName, m.headRefOid);
        }
      } catch {
        mergedHeads = new Map();
      }
    }
  }

  // Unmerged local branches
  const base = await baseRef(rootPath, defaultBranch);
  const refsRes = await git(rootPath, [
    "for-each-ref",
    "refs/heads",
    "--format=%(refname:short)%1f%(objectname)%1f%(committerdate:unix)%1f%(authorname)%1f%(subject)",
  ]);
  const remoteRefs = await git(rootPath, [
    "for-each-ref",
    "refs/remotes/origin",
    "--format=%(refname:short)",
  ]);
  const remoteSet = new Set(
    remoteRefs.stdout
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^origin\//, ""))
      .filter(Boolean),
  );
  const prByBranch = new Map(openPrs.map((p) => [p.headBranch, p.number]));

  const candidates = refsRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => l.split("\x1f"))
    .filter((f) => f[0] && f[0] !== defaultBranch);

  const unmergedBranches: GitUnmergedBranch[] = [];
  await Promise.all(
    candidates.map(async (f) => {
      const [name, sha, ts, author, subject] = f as [string, string, string, string, string];
      if (mergedHeads.get(name) === sha) return; // squash/rebase-merged PR with identical tip
      const counts = await git(rootPath, [
        "rev-list",
        "--left-right",
        "--count",
        `${base}...refs/heads/${name}`,
      ]);
      if (counts.exitCode !== 0) return;
      const p = counts.stdout.trim().split(/\s+/);
      const b = Number.parseInt(p[0] ?? "0", 10) || 0;
      const a = Number.parseInt(p[1] ?? "0", 10) || 0;
      if (a === 0) return;
      unmergedBranches.push({
        name,
        ahead: a,
        behind: b,
        lastCommitSubject: subject ?? "",
        lastCommitAt: (Number.parseInt(ts ?? "0", 10) || 0) * 1000,
        lastCommitAuthor: author ?? "",
        isCurrent: name === branch,
        prNumber: prByBranch.get(name) ?? null,
        pushed: remoteSet.has(name),
      });
    }),
  );
  unmergedBranches.sort((x, y) => y.lastCommitAt - x.lastCommitAt);

  return {
    projectId,
    isGitRepo: true,
    currentBranch: branch,
    defaultBranch,
    isOnDefaultBranch: branch === defaultBranch,
    hasRemote,
    ghAvailable,
    ghError,
    changedFiles: files.length,
    additions,
    deletions,
    ahead,
    behind,
    openPrs,
    unmergedBranches,
  };
}

export async function getBranchDetail(
  rootPath: string,
  branchName: string,
): Promise<GitBranchDetail> {
  const branch = assertSafeBranch(branchName);
  const defaultBranch = await detectDefaultBranch(rootPath);
  const base = await baseRef(rootPath, defaultBranch);
  const ref = `refs/heads/${branch}`;

  const [log, numstat, nameStatus] = await Promise.all([
    git(rootPath, [
      "log",
      `${base}..${ref}`,
      "-n",
      "50",
      "--format=%H%x1f%s%x1f%an%x1f%ct",
    ]),
    git(rootPath, ["diff", "--numstat", `${base}...${ref}`]),
    git(rootPath, ["diff", "--name-status", `${base}...${ref}`]),
  ]);

  const commits = log.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((l) => {
      const [sha, subject, author, ct] = l.split("\x1f");
      return {
        sha: (sha ?? "").slice(0, 8),
        subject: subject ?? "",
        author: author ?? "",
        at: (Number.parseInt(ct ?? "0", 10) || 0) * 1000,
      };
    });

  const statusByPath = new Map<string, string>();
  for (const line of nameStatus.stdout.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    statusByPath.set(parts[parts.length - 1]!, (parts[0] ?? "M").slice(0, 1));
  }

  let additions = 0;
  let deletions = 0;
  const files: GitBranchDetail["files"] = [];
  for (const line of numstat.stdout.split(/\r?\n/)) {
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const add = parts[0] === "-" ? 0 : Number.parseInt(parts[0] ?? "0", 10) || 0;
    const del = parts[1] === "-" ? 0 : Number.parseInt(parts[1] ?? "0", 10) || 0;
    const filePath = parts[parts.length - 1]!;
    additions += add;
    deletions += del;
    files.push({
      path: filePath,
      status: statusByPath.get(filePath) ?? "M",
      additions: add,
      deletions: del,
    });
  }

  return { branch, defaultBranch, commits, files, additions, deletions };
}

interface SmpPolicy {
  /** True when this checkout is the SMP repo and the user is not a maintainer. */
  restricted: boolean;
  login: string | null;
}

let cachedLogin: { value: string | null; at: number } | null = null;

async function ghLogin(cwd: string): Promise<string | null> {
  if (cachedLogin && Date.now() - cachedLogin.at < 5 * 60_000) return cachedLogin.value;
  const r = await gh(cwd, ["api", "user", "--jq", ".login"], 15_000);
  const value = r.exitCode === 0 ? r.stdout.trim() || null : null;
  cachedLogin = { value, at: Date.now() };
  return value;
}

async function remoteSlugs(cwd: string): Promise<Map<string, string>> {
  const r = await git(cwd, ["remote", "-v"]);
  const out = new Map<string, string>();
  for (const line of r.stdout.split(/\r?\n/)) {
    const [name, url] = line.split(/\s+/);
    const slug = url ? parseGithubSlug(url) : null;
    if (name && slug) out.set(name, slug);
  }
  return out;
}

async function getSmpPolicy(cwd: string): Promise<SmpPolicy> {
  const slugs = await remoteSlugs(cwd);
  if (![...slugs.values()].some((s) => isSmpUpstream(s))) {
    return { restricted: false, login: null };
  }
  const login = await ghLogin(cwd);
  return { restricted: !isMaintainer(login), login };
}

/** Remote name to push to for a restricted user: their own fork of SMP (created on demand). */
async function ensureForkRemote(cwd: string, login: string | null): Promise<string> {
  if (!login) {
    throw new Error(
      "Contributing to Super Mega Pump requires GitHub sign-in. Run `gh auth login`, then try again.",
    );
  }
  const slugs = await remoteSlugs(cwd);
  for (const [name, slug] of slugs) {
    if (slug.toLowerCase().startsWith(`${login.toLowerCase()}/`)) return name;
  }
  const fork = await gh(cwd, ["repo", "fork", SMP_UPSTREAM, "--clone=false", "--remote=false"], 90_000);
  if (fork.exitCode !== 0) {
    throw new Error(`Could not fork ${SMP_UPSTREAM}: ${fork.stderr.trim() || "unknown error"}`);
  }
  const repoName = SMP_UPSTREAM.split("/")[1]!;
  await gitOrThrow(cwd, ["remote", "add", "fork", `https://github.com/${login}/${repoName}.git`]);
  return "fork";
}

interface PrTarget {
  /** Upstream repo to open the PR against (forks only). */
  repo?: string;
  /** "login:branch" head ref when pushing from a fork. */
  head?: string;
}

async function existingPrUrl(cwd: string, branch: string, target: PrTarget = {}): Promise<string | null> {
  const r = await gh(cwd, [
    "pr",
    "view",
    target.head ?? branch,
    ...(target.repo ? ["--repo", target.repo] : []),
    "--json",
    "url,state",
  ]);
  if (r.exitCode !== 0) return null;
  try {
    const parsed = JSON.parse(r.stdout) as { url?: string; state?: string };
    return parsed.state === "OPEN" && parsed.url ? parsed.url : null;
  } catch {
    return null;
  }
}

async function createPr(
  cwd: string,
  branch: string,
  base: string,
  title: string,
  body: string,
  target: PrTarget = {},
): Promise<{ url: string; output: string }> {
  const existing = await existingPrUrl(cwd, branch, target);
  if (existing) return { url: existing, output: `PR already open: ${existing}` };
  const r = await gh(
    cwd,
    [
      "pr",
      "create",
      ...(target.repo ? ["--repo", target.repo] : []),
      "--head",
      target.head ?? branch,
      "--base",
      base,
      "--title",
      title,
      "--body",
      body,
    ],
    60_000,
  );
  const combined = `${r.stdout}\n${r.stderr}`.trim();
  if (r.exitCode !== 0) {
    throw new Error(`gh pr create failed: ${r.stderr.trim() || combined || "unknown error"}`);
  }
  return { url: combined.match(/https:\/\/\S+/)?.[0] ?? "", output: combined };
}

async function hasUpstream(cwd: string): Promise<boolean> {
  const r = await git(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  return r.exitCode === 0;
}

export async function publishChanges(
  rootPath: string,
  requestedMode: GitPublishMode,
  messageRaw: string,
  branchName?: string,
): Promise<GitPublishResult> {
  const message = messageRaw.trim();
  if (!message) throw new Error("A commit message is required.");

  // Non-maintainers can only contribute to the SMP repo via pull requests.
  const policy = await getSmpPolicy(rootPath);
  const mode: GitPublishMode = policy.restricted ? "pr" : requestedMode;

  const [startBranch, defaultBranch, statusRes] = await Promise.all([
    currentBranch(rootPath),
    detectDefaultBranch(rootPath),
    git(rootPath, ["status", "--porcelain=v1"]),
  ]);
  if (!startBranch || startBranch === "HEAD") {
    throw new Error("Detached HEAD — check out a branch before publishing.");
  }
  const dirty = statusRes.stdout.trim().length > 0;
  const log: string[] = [];

  let branch = startBranch;
  if (mode === "pr" && startBranch === defaultBranch) {
    const wanted = branchName?.trim()
      ? assertSafeBranch(branchName)
      : `smp/${slugify(message)}-${Date.now().toString(36).slice(-4)}`;
    await gitOrThrow(rootPath, ["switch", "-c", wanted]);
    branch = wanted;
    log.push(`Created branch ${wanted}`);
  }

  let committed = false;
  if (dirty) {
    await gitOrThrow(rootPath, ["add", "-A"]);
    await gitOrThrow(rootPath, ["commit", "-m", message]);
    committed = true;
    log.push("Committed changes");
  }

  if (!committed && mode === "push") {
    const up = await git(rootPath, ["rev-list", "--count", "@{u}..HEAD"]);
    const unpushed = up.exitCode === 0 ? Number.parseInt(up.stdout.trim(), 10) || 0 : 1;
    if (unpushed === 0) throw new Error("Nothing to push — working tree is clean and up to date.");
  }

  let target: PrTarget = {};
  let pushArgs: string[];
  if (policy.restricted) {
    if (branch === defaultBranch) {
      throw new Error("Direct pushes to the Super Mega Pump default branch are not allowed. Open a PR instead.");
    }
    const remote = await ensureForkRemote(rootPath, policy.login);
    pushArgs = ["push", "-u", remote, branch];
    target = { repo: SMP_UPSTREAM, head: `${policy.login}:${branch}` };
    log.push(`Pushing to your fork (${remote}); the PR will target ${SMP_UPSTREAM}`);
  } else {
    pushArgs = (await hasUpstream(rootPath)) ? ["push"] : ["push", "-u", "origin", branch];
  }
  const pushRes = await git(rootPath, pushArgs, 120_000);
  if (pushRes.exitCode !== 0) {
    throw new Error(
      `git push failed: ${pushRes.stderr.trim() || pushRes.stdout.trim() || "unknown error"}`,
    );
  }
  log.push(`Pushed ${branch}`);

  let prUrl: string | null = null;
  if (mode === "pr") {
    if (branch === defaultBranch) {
      throw new Error("Cannot open a PR from the default branch.");
    }
    const [title, ...rest] = message.split(/\r?\n/);
    const pr = await createPr(
      rootPath,
      branch,
      defaultBranch,
      title!.trim(),
      rest.join("\n").trim(),
      target,
    );
    prUrl = pr.url || null;
    log.push(pr.output);
  }

  return { branch, committed, pushed: true, prUrl, output: log.join("\n") };
}

export async function createBranchPr(
  rootPath: string,
  branchName: string,
  title?: string,
  body?: string,
): Promise<{ url: string; output: string }> {
  const branch = assertSafeBranch(branchName);
  const defaultBranch = await detectDefaultBranch(rootPath);

  const policy = await getSmpPolicy(rootPath);
  let pushRemote = "origin";
  let target: PrTarget = {};
  if (policy.restricted) {
    if (branch === defaultBranch) {
      throw new Error("Cannot open a PR from the default branch.");
    }
    pushRemote = await ensureForkRemote(rootPath, policy.login);
    target = { repo: SMP_UPSTREAM, head: `${policy.login}:${branch}` };
  }

  const remoteRefs = await git(rootPath, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/${pushRemote}/${branch}`,
  ]);
  const push = await git(rootPath, ["push", "-u", pushRemote, branch], 120_000);
  if (push.exitCode !== 0 && remoteRefs.exitCode !== 0) {
    throw new Error(`git push failed: ${push.stderr.trim() || "unknown error"}`);
  }

  let prTitle = title?.trim();
  if (!prTitle) {
    const subj = await git(rootPath, ["log", "-1", "--format=%s", `refs/heads/${branch}`]);
    prTitle = subj.stdout.trim() || branch.replace(/[-_/]+/g, " ");
  }
  return createPr(rootPath, branch, defaultBranch, prTitle, body?.trim() ?? "", target);
}

export async function mergePr(
  rootPath: string,
  prNumber: number,
  method: "merge" | "squash" | "rebase" = "merge",
): Promise<{ output: string }> {
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error("Invalid PR number");
  }
  if ((await getSmpPolicy(rootPath)).restricted) {
    throw new Error("Only Super Mega Pump maintainers can merge PRs into the SMP repo.");
  }
  const flag = method === "squash" ? "--squash" : method === "rebase" ? "--rebase" : "--merge";
  const r = await gh(rootPath, ["pr", "merge", String(prNumber), flag], 90_000);
  if (r.exitCode !== 0) {
    throw new Error(`gh pr merge failed: ${r.stderr.trim() || r.stdout.trim() || "unknown error"}`);
  }
  return { output: `${r.stdout}\n${r.stderr}`.trim() };
}
