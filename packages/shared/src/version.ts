export const SMP_VERSION = "1.0.0";
export const SMP_COPYRIGHT = "© 2026 Michael Katic. All rights reserved.";
export const SMP_GITHUB_REPO = "MichaelKatic/super-mega-pump";
export const SMP_GITHUB_URL = `https://github.com/${SMP_GITHUB_REPO}`;

export interface SmpComponentDef {
  id: string;
  label: string;
  description: string;
}

export const SMP_COMPONENTS: SmpComponentDef[] = [
  {
    id: "sidebar",
    label: "Sidebar & Projects",
    description: "Project tree, groups, activity view, folders, search",
  },
  {
    id: "chat",
    label: "Chat & Composer",
    description: "Timeline, streaming, queued follow-ups, rewind, voice, images",
  },
  {
    id: "tabs",
    label: "Tabs & Split Panes",
    description: "Workspace tabs, drag-and-drop reorder, split panes, web tabs",
  },
  {
    id: "explorer",
    label: "File Explorer & Editor",
    description: "Project file tree, file preview/editor, lazy directory loading",
  },
  {
    id: "run-terminal",
    label: "Run & Terminal",
    description: "Run shortcuts, starred runs, live logs, embedded terminal",
  },
  {
    id: "changes-pr",
    label: "Changes & PR",
    description: "Git diffs, staging, quick review, PR creation",
  },
  {
    id: "dashboard",
    label: "Project Dashboard",
    description: "Project overview stats, activity, starred runs, SMP issues",
  },
  {
    id: "models-tools",
    label: "Models, Tools & Accounts",
    description: "Model routing, permission modes, CLI/MCP tools, accounts",
  },
  {
    id: "daemon",
    label: "Daemon & Sync",
    description: "Detached daemon, SQLite journal, external chat sync, relaunch",
  },
  {
    id: "themes-settings",
    label: "Themes & Settings",
    description: "Color themes, dark/light mode, settings modal, link preferences",
  },
  {
    id: "issues",
    label: "Issue Tracker",
    description: "Highlight-to-report, AI summarization, GitHub Issues sync",
  },
  {
    id: "installer",
    label: "Installer & Packaging",
    description: "Windows/Mac installers, desktop shortcuts, taskbar branding",
  },
];

export type IssueCategoryId = "bug" | "wording" | "display" | "idea" | "other";

export const SMP_ISSUE_CATEGORIES: Array<{
  id: IssueCategoryId;
  label: string;
  githubLabel: string;
}> = [
  { id: "bug", label: "Bug", githubLabel: "bug" },
  { id: "wording", label: "Wrong or confusing text", githubLabel: "wording" },
  { id: "display", label: "Looks broken", githubLabel: "display" },
  { id: "idea", label: "Idea or request", githubLabel: "enhancement" },
  { id: "other", label: "Something else", githubLabel: "other" },
];

export interface IssueHighlight {
  text: string;
  before: string;
  after: string;
  where: string;
  selector: string;
}

export interface GitHubIssueItem {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  url: string;
  author: string;
  labels: string[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  component?: string | null;
  version?: string | null;
  fixedInVersion?: string | null;
  category?: IssueCategoryId | null;
}
