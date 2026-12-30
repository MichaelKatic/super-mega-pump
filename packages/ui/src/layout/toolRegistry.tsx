import type { LucideIcon } from "lucide-react";
import {
  Activity,
  BookOpen,
  FolderTree,
  GitPullRequest,
  Play,
  Terminal,
} from "lucide-react";

export type ToolWindowId =
  | "explorer"
  | "changes"
  | "notes"
  | "run"
  | "background"
  | "terminal";

export type DockPosition = "right" | "bottom";

export interface ToolWindowMeta {
  id: ToolWindowId;
  label: string;
  title: string;
  icon: LucideIcon;
  accentClass: string;
}

export const TOOL_REGISTRY: Record<ToolWindowId, ToolWindowMeta> = {
  explorer: {
    id: "explorer",
    label: "Explorer",
    title: "Project File Explorer",
    icon: FolderTree,
    accentClass: "text-cyan-400",
  },
  changes: {
    id: "changes",
    label: "Changes & PR",
    title: "Git Changes, Diffs & Pull Request",
    icon: GitPullRequest,
    accentClass: "text-violet-400",
  },
  notes: {
    id: "notes",
    label: "AI Notes",
    title: "Project Master AI Instructions (AI_TOOLING.pump.md)",
    icon: BookOpen,
    accentClass: "text-sky-400",
  },
  run: {
    id: "run",
    label: "Run",
    title: "Run Servers, Tests & Scripts",
    icon: Play,
    accentClass: "text-emerald-400",
  },
  background: {
    id: "background",
    label: "Background",
    title: "Background Processes Started by AI Chats",
    icon: Activity,
    accentClass: "text-amber-400",
  },
  terminal: {
    id: "terminal",
    label: "Terminal",
    title: "Integrated Terminal",
    icon: Terminal,
    accentClass: "text-amber-300",
  },
};
