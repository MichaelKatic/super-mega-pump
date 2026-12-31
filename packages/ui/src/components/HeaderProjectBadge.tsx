import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderGit2, FolderOpen, LayoutDashboard, MessageSquare } from "lucide-react";
import { CHATS_PROJECT_ID, type Project } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { openProjectPathExternally } from "../store/useFilePrefsStore.js";
import { ProjectLogoImage } from "./ProjectLogoImage.js";

/**
 * The chat's project, shown small and muted in the top-right of the chat header:
 * project name, then its icon. Hover shows the folder path; click opens the project
 * overview; right-click offers overview / open folder in the OS file explorer.
 */
export const HeaderProjectBadge: React.FC<{ project: Project }> = ({ project }) => {
  const openProjectOverview = usePumpStore((s) => s.openProjectOverview);
  const showProjectLogos = useWorkspaceSettingsStore((s) => s.showProjectLogos);
  const monochromeLogos = useWorkspaceSettingsStore((s) => s.monochromeLogos);
  const logo = useWorkspaceSettingsStore(
    (s) => s.logosByProject[project.id]?.selectedLogoDataUrl ?? null,
  );
  const inverted = useWorkspaceSettingsStore(
    (s) => Boolean(s.invertedLogosByProject[project.id]),
  );
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const isChats = project.id === CHATS_PROJECT_ID;
  const name = isChats ? "Chats" : project.name.replace(/\s*\(Self\)\s*$/i, "");

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof MouseEvent && menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 3000);
    return () => clearTimeout(t);
  }, [error]);

  const openOverview = () => {
    if (!isChats) void openProjectOverview(project.id, { pin: true });
  };

  const openFolder = async () => {
    const ok = await openProjectPathExternally(project.id, "", "reveal");
    if (!ok) setError("Could not open the folder (desktop app only).");
  };

  const items: Array<{ label: string; icon: React.ReactNode; run: () => void }> = [
    ...(isChats
      ? []
      : [
          {
            label: "Open project overview",
            icon: <LayoutDashboard className="h-3.5 w-3.5" />,
            run: openOverview,
          },
        ]),
    {
      label: "Open project folder in Explorer",
      icon: <FolderOpen className="h-3.5 w-3.5" />,
      run: () => void openFolder(),
    },
  ];

  return (
    <>
      <button
        type="button"
        onClick={openOverview}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        title={project.rootPath}
        className={`flex min-w-0 max-w-[40%] shrink items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] text-slate-500 transition hover:bg-slate-800/60 hover:text-slate-300 ${
          isChats ? "cursor-default" : ""
        }`}
      >
        <span className="truncate">{error ?? name}</span>
        {isChats ? (
          <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-70" />
        ) : showProjectLogos && logo ? (
          <ProjectLogoImage
            src={logo}
            mono={monochromeLogos}
            invert={inverted}
            className="h-4 w-4 shrink-0 rounded-sm object-contain opacity-80"
          />
        ) : (
          <FolderGit2 className="h-3.5 w-3.5 shrink-0 text-cyan-400/60" />
        )}
      </button>
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              left: Math.min(menu.x, window.innerWidth - 230),
              top: Math.min(menu.y, window.innerHeight - (items.length * 28 + 16)),
            }}
            onContextMenu={(e) => e.preventDefault()}
            className="fixed z-[80] w-56 rounded-lg border border-slate-700/90 bg-[#0d1117] p-1 text-xs shadow-2xl"
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setMenu(null);
                  item.run();
                }}
                className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-slate-200 transition hover:bg-slate-800"
              >
                <span className="text-slate-400">{item.icon}</span>
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
};
