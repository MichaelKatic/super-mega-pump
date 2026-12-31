import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Clock, FolderGit2, MessageSquare, Search, Settings, SortAsc, X } from "lucide-react";
import { CHATS_PROJECT_ID, type Project, type Session } from "@pump/shared";
import {
  useSidebarPrefsStore,
  type NewChatProjectSort,
} from "../store/useSidebarPrefsStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";
import { useShallow } from "zustand/react/shallow";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { ProjectLogoImage } from "./ProjectLogoImage.js";

/** Orders projects for the New chat picker: by latest chat activity, or by name. */
export function sortProjectsForNewChat(
  projects: Project[],
  sessions: Session[],
  sort: NewChatProjectSort,
): Project[] {
  if (sort === "alpha") {
    return [...projects].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
    );
  }
  const lastActivity = new Map<string, number>();
  for (const s of sessions) {
    const prev = lastActivity.get(s.projectId) ?? 0;
    if (s.updatedAt > prev) lastActivity.set(s.projectId, s.updatedAt);
  }
  const activity = (p: Project) => Math.max(lastActivity.get(p.id) ?? 0, p.updatedAt);
  return [...projects].sort((a, b) => activity(b) - activity(a));
}

const SORT_OPTIONS: {
  value: NewChatProjectSort;
  label: string;
  description: string;
  icon: React.ReactNode;
}[] = [
  {
    value: "activity",
    label: "Most recent activity",
    description: "Projects with the newest chats come first.",
    icon: <Clock className="h-4 w-4 text-cyan-300" />,
  },
  {
    value: "alpha",
    label: "Alphabetical",
    description: "Projects are listed A to Z by name.",
    icon: <SortAsc className="h-4 w-4 text-cyan-300" />,
  },
];

/** The sort-order choice, shared by the picker's settings modal and main Settings. */
export const NewChatSortSetting: React.FC = () => {
  const sort = useSidebarPrefsStore((s) => s.newChatProjectSort);
  const setSort = useSidebarPrefsStore((s) => s.setNewChatProjectSort);
  return (
    <div className="space-y-2">
      {SORT_OPTIONS.map((opt) => {
        const selected = sort === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => setSort(opt.value)}
            className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition ${
              selected
                ? "border-cyan-500/70 bg-cyan-500/10"
                : "border-slate-800 bg-[#090b10] hover:border-slate-700"
            }`}
          >
            <div className="mt-0.5 shrink-0">{opt.icon}</div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-100">{opt.label}</span>
                {selected && <Check className="h-3.5 w-3.5 text-cyan-400" />}
              </div>
              <p className="mt-0.5 text-[11px] text-slate-400">{opt.description}</p>
            </div>
          </button>
        );
      })}
    </div>
  );
};

const NewChatSettingsModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const backdrop = useModalLayer(true, onClose);
  return createPortal(
    <div
      {...backdrop}
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-sm rounded-2xl border border-slate-800 bg-[#0d1117] p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">New chat settings</h2>
          <button
            type="button"
            onClick={onClose}
            title="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Sort projects by
        </h3>
        <NewChatSortSetting />
        <p className="mt-3 text-[11px] text-slate-500">
          Also available in Settings → Chat.
        </p>
      </div>
    </div>,
    document.body,
  );
};

/**
 * A "New chat" trigger that opens a dropdown of projects to start the chat in.
 * `onPick` gets a project id, or CHATS_PROJECT_ID for a chat with no project folder.
 */
export const NewChatProjectPicker: React.FC<{
  projects: Project[];
  sessions: Session[];
  onPick: (projectId: string) => void;
  renderTrigger: (props: {
    ref: React.Ref<HTMLButtonElement>;
    onClick: () => void;
    open: boolean;
  }) => React.ReactNode;
}> = ({ projects, sessions, onPick, renderTrigger }) => {
  const sort = useSidebarPrefsStore((s) => s.newChatProjectSort);
  const { showProjectLogos, monochromeLogos, invertedLogosByProject, logosByProject } =
    useWorkspaceSettingsStore(
      useShallow((s) => ({
        showProjectLogos: s.showProjectLogos,
        monochromeLogos: s.monochromeLogos,
        invertedLogosByProject: s.invertedLogosByProject,
        logosByProject: s.logosByProject,
      })),
    );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [query, setQuery] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const open = pos !== null;

  const sorted = useMemo(
    () => (open ? sortProjectsForNewChat(projects, sessions, sort) : []),
    [open, projects, sessions, sort],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sorted;
    return sorted.filter(
      (p) => p.name.toLowerCase().includes(q) || p.rootPath.toLowerCase().includes(q),
    );
  }, [sorted, query]);

  const close = () => {
    setPos(null);
    setQuery("");
  };

  const toggle = () => {
    if (open) {
      close();
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 260;
    const left = Math.max(4, Math.min(rect.left, window.innerWidth - width - 4));
    setPos({ top: rect.bottom + 4, left });
  };

  useEffect(() => {
    if (!open || settingsOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, settingsOpen]);

  const pick = (projectId: string) => {
    close();
    onPick(projectId);
  };

  return (
    <>
      {renderTrigger({ ref: triggerRef, onClick: toggle, open })}
      {pos &&
        createPortal(
          <div
            ref={menuRef}
            style={{ top: pos.top, left: pos.left, width: 260 }}
            className="fixed z-[60] flex max-h-[60vh] flex-col overflow-hidden rounded-lg border border-slate-700 bg-[#0d1117] shadow-2xl"
          >
            <div className="flex items-center gap-1 border-b border-slate-800 px-2 py-1.5">
              <Search className="h-3 w-3 shrink-0 text-slate-500" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && filtered[0]) {
                    e.preventDefault();
                    pick(filtered[0].id);
                  }
                }}
                placeholder="Start a chat in…"
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-200 outline-none placeholder:text-slate-500"
              />
              <span className="shrink-0 text-[10px] text-slate-500">
                {sort === "alpha" ? "A–Z" : "Recent"}
              </span>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                title="Configure how projects are sorted"
                className="shrink-0 rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <Settings className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="overflow-y-auto p-1">
              {!query.trim() && (
                <button
                  type="button"
                  onClick={() => pick(CHATS_PROJECT_ID)}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span className="truncate">No project (Chats)</span>
                </button>
              )}
              {filtered.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => pick(p.id)}
                  title={p.rootPath}
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  {showProjectLogos && logosByProject[p.id]?.selectedLogoDataUrl ? (
                    <ProjectLogoImage
                      src={logosByProject[p.id]!.selectedLogoDataUrl!}
                      mono={monochromeLogos}
                      invert={!!invertedLogosByProject[p.id]}
                      className="h-4 w-4 shrink-0 rounded-sm object-contain"
                    />
                  ) : (
                    <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-cyan-400/80" />
                  )}
                  <span className="truncate">{p.name}</span>
                </button>
              ))}
              {filtered.length === 0 && query.trim() && (
                <div className="px-2 py-2 text-[11px] text-slate-500">No matching projects</div>
              )}
            </div>
          </div>,
          document.body,
        )}
      {settingsOpen && <NewChatSettingsModal onClose={() => setSettingsOpen(false)} />}
    </>
  );
};
