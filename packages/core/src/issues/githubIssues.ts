import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import {
  SMP_COMPONENTS,
  SMP_GITHUB_REPO,
  SMP_ISSUE_CATEGORIES,
  SMP_VERSION,
  type GitHubIssueItem,
  type IssueCategoryId,
  type IssueHighlight,
} from "@pump/shared";

const execFileAsync = promisify(execFile);

const KNOWN_COMPONENT_IDS = new Set(SMP_COMPONENTS.map((c) => c.id));
const CATEGORY_BY_LABEL = new Map<string, IssueCategoryId>(
  SMP_ISSUE_CATEGORIES.map((c) => [c.githubLabel.toLowerCase(), c.id]),
);

function parseMetadataFromLabelsAndBody(
  labels: string[],
  body: string,
): {
  component: string | null;
  version: string | null;
  fixedInVersion: string | null;
  category: IssueCategoryId | null;
} {
  let component: string | null = null;
  let version: string | null = null;
  let fixedInVersion: string | null = null;
  let category: IssueCategoryId | null = null;

  for (const raw of labels) {
    const lower = raw.toLowerCase();
    if (lower.startsWith("component:")) {
      component = raw.slice("component:".length).trim();
    } else if (lower.startsWith("fixed-in:")) {
      fixedInVersion = raw.slice("fixed-in:".length).replace(/^v/i, "").trim();
    } else if (/^v\d+\.\d+/.test(lower)) {
      version = raw.slice(1).trim();
    } else if (!category && CATEGORY_BY_LABEL.has(lower)) {
      category = CATEGORY_BY_LABEL.get(lower) ?? null;
    }
  }

  if (!component) {
    const m = body.match(/\*\*Component:\*\*\s*`?([a-z0-9-]+)`?/i);
    if (m?.[1]) component = m[1].trim();
  }
  if (!version) {
    const m = body.match(/\*\*Version:\*\*\s*`?v?(\d+\.\d+(?:\.\d+)?)`?/i);
    if (m?.[1]) version = m[1].trim();
  }
  if (!fixedInVersion) {
    const m = body.match(/Fixed in\s+v?(\d+\.\d+(?:\.\d+)?)/i);
    if (m?.[1]) fixedInVersion = m[1].trim();
  }

  return { component, version, fixedInVersion, category };
}

interface GhIssueJson {
  number: number;
  title: string;
  body?: string;
  state: string;
  url?: string;
  html_url?: string;
  author?: { login?: string };
  user?: { login?: string };
  labels?: Array<{ name?: string } | string>;
  createdAt?: string;
  created_at?: string;
  updatedAt?: string;
  updated_at?: string;
  closedAt?: string | null;
  closed_at?: string | null;
  pull_request?: unknown;
}

function normalizeGhIssue(raw: GhIssueJson): GitHubIssueItem {
  const labels = (raw.labels ?? [])
    .map((l) => (typeof l === "string" ? l : (l.name ?? "")))
    .filter(Boolean);
  const body = raw.body ?? "";
  const meta = parseMetadataFromLabelsAndBody(labels, body);
  const stateLower = String(raw.state ?? "open").toLowerCase();
  return {
    number: raw.number,
    title: raw.title ?? "(untitled)",
    body,
    state: stateLower === "closed" ? "closed" : "open",
    url: raw.url ?? raw.html_url ?? `https://github.com/${SMP_GITHUB_REPO}/issues/${raw.number}`,
    author: raw.author?.login ?? raw.user?.login ?? "unknown",
    labels,
    createdAt: raw.createdAt ?? raw.created_at ?? new Date().toISOString(),
    updatedAt: raw.updatedAt ?? raw.updated_at ?? new Date().toISOString(),
    closedAt: raw.closedAt ?? raw.closed_at ?? null,
    component: meta.component,
    version: meta.version,
    fixedInVersion: meta.fixedInVersion,
    category: meta.category,
  };
}

let cachedList: { at: number; issues: GitHubIssueItem[]; authenticated: boolean } | null =
  null;

export async function listGitHubIssues(options?: {
  state?: "open" | "closed" | "all";
  forceRefresh?: boolean;
}): Promise<{
  issues: GitHubIssueItem[];
  repo: string;
  authenticated: boolean;
  error?: string;
}> {
  const stateFilter = options?.state ?? "all";
  if (!options?.forceRefresh && cachedList && Date.now() - cachedList.at < 20_000) {
    const filtered =
      stateFilter === "all"
        ? cachedList.issues
        : cachedList.issues.filter((i) => i.state === stateFilter);
    return {
      issues: filtered,
      repo: SMP_GITHUB_REPO,
      authenticated: cachedList.authenticated,
    };
  }

  // 1. Try gh CLI first (works for both private and public repos using user's gh login)
  try {
    const { stdout } = await execFileAsync(
      "gh",
      [
        "issue",
        "list",
        "--repo",
        SMP_GITHUB_REPO,
        "--state",
        "all",
        "--limit",
        "100",
        "--json",
        "number,title,body,state,url,author,labels,createdAt,updatedAt,closedAt",
      ],
      { timeout: 15_000, windowsHide: true },
    );
    const parsed = JSON.parse(stdout || "[]") as GhIssueJson[];
    const issues = parsed
      .map(normalizeGhIssue)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    cachedList = { at: Date.now(), issues, authenticated: true };
    const filtered =
      stateFilter === "all"
        ? issues
        : issues.filter((i) => i.state === stateFilter);
    return { issues: filtered, repo: SMP_GITHUB_REPO, authenticated: true };
  } catch {
    // Fall back to public GitHub REST API so all users can read issues even without gh auth
  }

  try {
    const resp = await fetch(
      `https://api.github.com/repos/${SMP_GITHUB_REPO}/issues?state=all&per_page=100`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": `super-mega-pump/${SMP_VERSION}`,
        },
      },
    );
    if (!resp.ok) {
      throw new Error(`GitHub API returned ${resp.status}`);
    }
    const raw = (await resp.json()) as GhIssueJson[];
    // REST /issues endpoint includes PRs; filter them out
    const issues = raw
      .filter((item) => !item.pull_request)
      .map(normalizeGhIssue)
      .sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    cachedList = { at: Date.now(), issues, authenticated: false };
    const filtered =
      stateFilter === "all"
        ? issues
        : issues.filter((i) => i.state === stateFilter);
    return { issues: filtered, repo: SMP_GITHUB_REPO, authenticated: false };
  } catch (err: unknown) {
    return {
      issues: cachedList?.issues ?? [],
      repo: SMP_GITHUB_REPO,
      authenticated: false,
      error:
        err instanceof Error
          ? err.message
          : "Could not load GitHub issues (check gh auth or network)",
    };
  }
}

export interface CreateIssueInput {
  category: IssueCategoryId | null;
  component: string | null;
  note: string;
  highlights: IssueHighlight[];
  appVersion?: string;
  viewContext?: string;
  viewport?: { w: number; h: number };
}

async function summarizeIssueWithLocalModel(
  input: CreateIssueInput,
): Promise<{
  title: string;
  summary: string;
  component: string;
  aiSummarized: boolean;
}> {
  const version = input.appVersion || SMP_VERSION;
  const fallbackComponent =
    input.component && KNOWN_COMPONENT_IDS.has(input.component)
      ? input.component
      : "chat";
  const rawBasis =
    input.note.trim() || input.highlights[0]?.text.trim() || "UI issue report";
  const fallbackTitle = rawBasis
    .replace(/\s+/g, " ")
    .slice(0, 72)
    .trim();

  const componentListText = SMP_COMPONENTS.map(
    (c) => `- ${c.id}: ${c.label} (${c.description})`,
  ).join("\n");

  const highlightContext =
    input.highlights.length > 0
      ? input.highlights
          .map(
            (h, idx) =>
              `Highlight #${idx + 1} (${h.where || "UI"}):\n  Before: ${h.before}\n  Selected: "${h.text}"\n  After: ${h.after}`,
          )
          .join("\n")
      : "None";

  const prompt = [
    "You are summarizing a user bug/feedback report for Super Mega Pump (a desktop AI coding workspace) into a crisp, well-defined GitHub issue.",
    "Keep it concise and scannable — NOT wordy. Return ONLY valid JSON with keys: title, summary, component.",
    `- title: <= 68 characters, clear and actionable.`,
    `- summary: 2-4 short markdown lines (Problem + Expected/Context if relevant). Do NOT repeat raw metadata headers or fluff.`,
    `- component: pick the single best id from:\n${componentListText}`,
    "",
    `User category: ${input.category ?? "unspecified"}`,
    `User selected component: ${input.component ?? "auto"}`,
    `User note: ${input.note || "(none)"}`,
    `UI context: ${input.viewContext ?? "Super Mega Pump"}`,
    `App version: v${version}`,
    `Highlights:\n${highlightContext}`,
  ].join("\n");

  try {
    const { stdout } = await execFileAsync(
      "claude",
      ["--print", "--output-format", "text", "--model", "haiku", "--no-session-persistence", prompt],
      { timeout: 18_000, windowsHide: true, maxBuffer: 512 * 1024 },
    );
    const trimmed = (stdout ?? "").trim();
    const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as {
        title?: string;
        summary?: string;
        component?: string;
      };
      const title =
        typeof parsed.title === "string" && parsed.title.trim().length >= 4
          ? parsed.title.trim().slice(0, 80)
          : fallbackTitle;
      const summary =
        typeof parsed.summary === "string" && parsed.summary.trim().length > 0
          ? parsed.summary.trim()
          : input.note.trim() || rawBasis;
      const pickedComponent =
        input.component && KNOWN_COMPONENT_IDS.has(input.component)
          ? input.component
          : typeof parsed.component === "string" &&
              KNOWN_COMPONENT_IDS.has(parsed.component)
            ? parsed.component
            : fallbackComponent;
      return {
        title,
        summary,
        component: pickedComponent,
        aiSummarized: true,
      };
    }
  } catch {
    // Fall back gracefully if claude CLI is unavailable or times out
  }

  return {
    title: fallbackTitle,
    summary: input.note.trim() || `Reported issue regarding: "${rawBasis.slice(0, 300)}"`,
    component: fallbackComponent,
    aiSummarized: false,
  };
}

async function ensureGitHubLabel(name: string, color: string): Promise<void> {
  try {
    await execFileAsync(
      "gh",
      ["label", "create", name, "--repo", SMP_GITHUB_REPO, "--color", color, "--force"],
      { timeout: 8_000, windowsHide: true },
    );
  } catch {
    // Non-fatal if label creation fails
  }
}

export async function createGitHubIssue(
  input: CreateIssueInput,
): Promise<{ issue: GitHubIssueItem; aiSummarized: boolean }> {
  const trimmedNote = (input.note ?? "").trim();
  const highlights = (input.highlights ?? []).filter(
    (h) => typeof h.text === "string" && h.text.trim().length > 0,
  );
  if (!trimmedNote && highlights.length === 0) {
    throw new Error("Add a note or highlight some text before submitting.");
  }

  const version = input.appVersion || SMP_VERSION;
  const summarized = await summarizeIssueWithLocalModel({
    ...input,
    note: trimmedNote,
    highlights,
    appVersion: version,
  });

  const categoryDef = SMP_ISSUE_CATEGORIES.find((c) => c.id === input.category);
  const compDef = SMP_COMPONENTS.find((c) => c.id === summarized.component);

  const bodyLines: string[] = [summarized.summary, ""];
  if (highlights.length > 0) {
    bodyLines.push("### Highlighted Text");
    for (const h of highlights) {
      if (h.where) bodyLines.push(`> _${h.where}_`);
      const snippet = [
        h.before ? `…${h.before}` : "",
        `**${h.text}**`,
        h.after ? `${h.after}…` : "",
      ]
        .filter(Boolean)
        .join(" ");
      bodyLines.push(`> ${snippet}`);
    }
    bodyLines.push("");
  }

  if (trimmedNote && summarized.aiSummarized) {
    bodyLines.push("<details><summary>Original note</summary>", "", trimmedNote, "", "</details>", "");
  }

  bodyLines.push(
    "---",
    `**Component:** \`${summarized.component}\`${compDef ? ` (${compDef.label})` : ""} · **Version:** \`v${version}\`${categoryDef ? ` · **Category:** ${categoryDef.label}` : ""} · **OS:** ${os.platform()} ${os.release()}${input.viewport ? ` · **Viewport:** ${input.viewport.w}×${input.viewport.h}` : ""}`,
  );
  const body = bodyLines.join("\n");

  const labels: string[] = [`component:${summarized.component}`, `v${version}`];
  if (categoryDef) labels.push(categoryDef.githubLabel);

  // Best-effort ensure component & version labels exist so gh issue create attaches them cleanly
  await Promise.all([
    ensureGitHubLabel(`component:${summarized.component}`, "1d76db"),
    ensureGitHubLabel(`v${version}`, "0e8a16"),
    ...(categoryDef ? [ensureGitHubLabel(categoryDef.githubLabel, "d93f0b")] : []),
  ]);

  let createdUrl = "";
  try {
    const args = [
      "issue",
      "create",
      "--repo",
      SMP_GITHUB_REPO,
      "--title",
      summarized.title,
      "--body",
      body,
    ];
    for (const l of labels) {
      args.push("--label", l);
    }
    const { stdout } = await execFileAsync("gh", args, {
      timeout: 20_000,
      windowsHide: true,
    });
    createdUrl = stdout.trim().split(/\s+/).pop() ?? "";
  } catch (err: unknown) {
    // Retry once without custom labels in case user lacks label-write permissions on public repo
    const { stdout } = await execFileAsync(
      "gh",
      [
        "issue",
        "create",
        "--repo",
        SMP_GITHUB_REPO,
        "--title",
        summarized.title,
        "--body",
        body,
      ],
      { timeout: 20_000, windowsHide: true },
    ).catch(() => {
      throw err;
    });
    createdUrl = stdout.trim().split(/\s+/).pop() ?? "";
  }

  const numMatch = createdUrl.match(/\/issues\/(\d+)/);
  const issueNumber = numMatch ? Number.parseInt(numMatch[1]!, 10) : 0;

  // Invalidate cache so next list reflects the new issue immediately
  cachedList = null;

  const issue: GitHubIssueItem = {
    number: issueNumber,
    title: summarized.title,
    body,
    state: "open",
    url: createdUrl || `https://github.com/${SMP_GITHUB_REPO}/issues/${issueNumber}`,
    author: "you",
    labels,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    closedAt: null,
    component: summarized.component,
    version,
    fixedInVersion: null,
    category: input.category,
  };

  return { issue, aiSummarized: summarized.aiSummarized };
}

export async function updateGitHubIssueState(params: {
  issueNumber: number;
  state: "open" | "closed";
  resolutionComment?: string;
  fixedInVersion?: string;
}): Promise<{ issue: GitHubIssueItem }> {
  const { issueNumber, state, resolutionComment, fixedInVersion } = params;
  if (state === "closed") {
    const comment =
      resolutionComment?.trim() ||
      (fixedInVersion ? `Fixed in v${fixedInVersion}` : undefined);
    const args = [
      "issue",
      "close",
      String(issueNumber),
      "--repo",
      SMP_GITHUB_REPO,
    ];
    if (comment) {
      args.push("--comment", comment);
    }
    await execFileAsync("gh", args, { timeout: 15_000, windowsHide: true });
    if (fixedInVersion) {
      const lbl = `fixed-in:v${fixedInVersion}`;
      await ensureGitHubLabel(lbl, "5319e7");
      await execFileAsync(
        "gh",
        ["issue", "edit", String(issueNumber), "--repo", SMP_GITHUB_REPO, "--add-label", lbl],
        { timeout: 10_000, windowsHide: true },
      ).catch(() => {});
    }
  } else {
    await execFileAsync(
      "gh",
      ["issue", "reopen", String(issueNumber), "--repo", SMP_GITHUB_REPO],
      { timeout: 15_000, windowsHide: true },
    );
  }

  cachedList = null;
  const { stdout } = await execFileAsync(
    "gh",
    [
      "issue",
      "view",
      String(issueNumber),
      "--repo",
      SMP_GITHUB_REPO,
      "--json",
      "number,title,body,state,url,author,labels,createdAt,updatedAt,closedAt",
    ],
    { timeout: 15_000, windowsHide: true },
  );
  const parsed = JSON.parse(stdout) as GhIssueJson;
  return { issue: normalizeGhIssue(parsed) };
}
