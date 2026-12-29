import React, { memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  Loader2,
  RefreshCw,
  Settings,
} from "lucide-react";
import type { FsDirEntry } from "@pump/shared";
import { fileTabKey, usePumpStore } from "../store/usePumpStore.js";
import {
  openProjectPathExternally,
  useFilePrefsStore,
} from "../store/useFilePrefsStore.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { FileSettingsModal } from "./FileSettingsModal.js";

interface ExplorerMenu {
  kind: "file" | "directory";
  relativePath: string;
  x: number;
  y: number;
}

const MENU_ITEM =
  "flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-slate-800 hover:text-white";

const INITIAL_DIR_RENDER_LIMIT = 150;
const PREFETCH_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "target",
  "bin",
  "obj",
  ".venv",
  "__pycache__",
  ".cache",
  ".turbo",
]);

export const ExplorerPanel: React.FC = memo(() => {
  const {
    connected,
    projects,
    activeProjectId,
    openTabs,
    activeTabId,
    fsEntriesByKey,
    fsLoadingByKey,
    loadDirectory,
    openFileTab,
    explorerReveal,
  } = usePumpStore(
    useShallow((s) => ({
      connected: s.connected,
      projects: s.projects,
      activeProjectId: s.activeProjectId,
      openTabs: s.openTabs,
      activeTabId: s.activeTabId,
      fsEntriesByKey: s.fsEntriesByKey,
      fsLoadingByKey: s.fsLoadingByKey,
      loadDirectory: s.loadDirectory,
      openFileTab: s.openFileTab,
      explorerReveal: s.explorerReveal,
    })),
  );
  const [focusedPath, setFocusedPath] = useState<string | null>(null);

  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [dirRenderLimits, setDirRenderLimits] = useState<Record<string, number>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dirErrors, setDirErrors] = useState<Record<string, string>>({});
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

  const defaultFileAction = useFilePrefsStore((s) => s.defaultFileAction);
  const defaultFolderAction = useFilePrefsStore((s) => s.defaultFolderAction);
  const fileSettingsOpen = useFilePrefsStore((s) => s.fileSettingsOpen);
  const setFileSettingsOpen = useFilePrefsStore((s) => s.setFileSettingsOpen);
  const [menu, setMenu] = useState<ExplorerMenu | null>(null);

  // A file reference was clicked in a chat: expand down to it, highlight it and scroll to it.
  useEffect(() => {
    if (!explorerReveal || !activeProjectId || explorerReveal.projectId !== activeProjectId) return;
    let cancelled = false;
    const parts = explorerReveal.relativePath.split("/").filter(Boolean);
    const dirs = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
    void (async () => {
      try {
        await loadDirectory(activeProjectId, "");
        for (const dir of dirs) {
          if (cancelled) return;
          setExpandedDirs((prev) => ({ ...prev, [dir]: true }));
          await loadDirectory(activeProjectId, dir);
        }
      } catch {
        // Missing path: nothing to highlight.
      }
      if (cancelled) return;
      setFocusedPath(explorerReveal.relativePath);
      setTimeout(() => {
        document
          .querySelector(`[data-explorer-path="${CSS.escape(explorerReveal.relativePath)}"]`)
          ?.scrollIntoView({ block: "center" });
      }, 80);
    })();
    return () => {
      cancelled = true;
    };
  }, [explorerReveal, activeProjectId, loadDirectory]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const showMenu = (
    e: React.MouseEvent,
    kind: ExplorerMenu["kind"],
    relativePath: string,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      kind,
      relativePath,
      x: Math.min(e.clientX, window.innerWidth - 220),
      y: Math.min(e.clientY, window.innerHeight - 250),
    });
  };

  const openFileDefault = (relPath: string, pin: boolean) => {
    if (!activeProjectId) return;
    if (defaultFileAction === "system") {
      void openProjectPathExternally(activeProjectId, relPath, "open").then((ok) => {
        // Not running in the desktop shell: fall back to an SMP tab.
        if (!ok) void openFileTab(activeProjectId, relPath, { pin });
      });
      return;
    }
    void openFileTab(activeProjectId, relPath, { pin });
  };

  const copyText = (text: string) => {
    void navigator.clipboard?.writeText(text);
  };

  const absolutePath = (relPath: string) => {
    const root = activeProject?.rootPath ?? "";
    if (!relPath) return root;
    const sep = root.includes("\\") ? "\\" : "/";
    return `${root.replace(/[\\/]+$/, "")}${sep}${relPath.replaceAll("/", sep)}`;
  };

  // Reset expanded subdirectories when switching projects so only top-level root items load initially
  useEffect(() => {
    setExpandedDirs({});
    setDirRenderLimits({});
    setDirErrors({});
    setLoadError(null);
  }, [activeProjectId]);

  // Load ONLY the top-level root directory when project or connection becomes ready,
  // then lazily warm-prefetch the first few non-ignored top-level folders in the background
  // so clicking them expands instantaneously (0ms).
  useEffect(() => {
    if (!activeProjectId || !connected) return;
    let cancelled = false;
    setLoadError(null);
    void loadDirectory(activeProjectId, "")
      .then((entries) => {
        if (cancelled) return;
        const dirsToWarm = entries
          .filter(
            (e) =>
              e.kind === "directory" &&
              !PREFETCH_SKIP_DIRS.has(e.name.toLowerCase()),
          )
          .slice(0, 8);
        if (dirsToWarm.length === 0) return;
        window.setTimeout(() => {
          if (cancelled) return;
          const cached = usePumpStore.getState().fsEntriesByKey;
          for (const dir of dirsToWarm) {
            const key = fileTabKey(activeProjectId, dir.relativePath);
            if (!cached[key]) {
              void loadDirectory(activeProjectId, dir.relativePath).catch(() => {});
            }
          }
        }, 80);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeProjectId, connected, loadDirectory]);

  const activeTab = openTabs.find((t) => t.id === activeTabId) ?? null;
  const activeFilePath =
    activeTab?.kind === "file" && activeTab.projectId === activeProjectId
      ? activeTab.relativePath
      : null;

  const prefetchDir = (relPath: string) => {
    if (!activeProjectId || !connected) return;
    const key = fileTabKey(activeProjectId, relPath);
    if (!usePumpStore.getState().fsEntriesByKey[key]) {
      void loadDirectory(activeProjectId, relPath).catch(() => {});
    }
  };

  const toggleDir = (relPath: string) => {
    if (!activeProjectId) return;
    const isExpanded = Boolean(expandedDirs[relPath]);
    setExpandedDirs((prev) => ({ ...prev, [relPath]: !isExpanded }));
    if (!isExpanded) reloadDir(relPath);
  };

  // Always re-read on expand: cached results can be stale (or empty from an
  // earlier failed read), and failures must be shown rather than as "Empty".
  const reloadDir = (relPath: string) => {
    if (!activeProjectId) return;
    setDirErrors((prev) => {
      if (!(relPath in prev)) return prev;
      const next = { ...prev };
      delete next[relPath];
      return next;
    });
    void loadDirectory(activeProjectId, relPath).catch((err: unknown) => {
      setDirErrors((prev) => ({
        ...prev,
        [relPath]: err instanceof Error ? err.message : String(err),
      }));
    });
  };

  const handleRefresh = () => {
    if (!activeProjectId) return;
    setLoadError(null);
    void loadDirectory(activeProjectId, "").catch((err: unknown) => {
      setLoadError(err instanceof Error ? err.message : String(err));
    });
    for (const [relPath, isOpen] of Object.entries(expandedDirs)) {
      if (isOpen) {
        void loadDirectory(activeProjectId, relPath).catch(() => {});
      }
    }
  };

  const renderEntries = (
    entries: FsDirEntry[],
    depth: number,
    parentRelPath: string,
  ): React.ReactNode => {
    if (!activeProjectId) return null;
    const limit = dirRenderLimits[parentRelPath] ?? INITIAL_DIR_RENDER_LIMIT;
    const visible = entries.length > limit ? entries.slice(0, limit) : entries;
    const remaining = entries.length - visible.length;

    return (
      <>
        {visible.map((entry) => {
          if (entry.kind === "directory") {
            const isExpanded = Boolean(expandedDirs[entry.relativePath]);
            const childKey = fileTabKey(activeProjectId, entry.relativePath);
            const loadedEntries = fsEntriesByKey[childKey];
            const childEntries = loadedEntries ?? [];
            const dirError = dirErrors[entry.relativePath];
            const isLoading = Boolean(fsLoadingByKey[childKey]);

            return (
              <div key={entry.relativePath}>
                <button
                  type="button"
                  onMouseEnter={() => {
                    if (!isExpanded) prefetchDir(entry.relativePath);
                  }}
                  onClick={() => {
                    if (defaultFolderAction === "system") {
                      void openProjectPathExternally(
                        activeProjectId,
                        entry.relativePath,
                        "open",
                      ).then((ok) => {
                        if (!ok) toggleDir(entry.relativePath);
                      });
                      return;
                    }
                    toggleDir(entry.relativePath);
                  }}
                  onContextMenu={(e) => showMenu(e, "directory", entry.relativePath)}
                  data-explorer-path={entry.relativePath}
                  style={{ paddingLeft: `${8 + depth * 12}px` }}
                  className={`flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs transition hover:bg-slate-800/60 hover:text-white ${
                    focusedPath === entry.relativePath
                      ? "bg-amber-400/15 text-amber-100 ring-1 ring-amber-400/50"
                      : "text-slate-300"
                  }`}
                >
                  <span
                    className="flex shrink-0 items-center"
                    onClick={(e) => {
                      // In "open in file manager" mode the arrow still expands the tree.
                      if (defaultFolderAction === "system") {
                        e.stopPropagation();
                        toggleDir(entry.relativePath);
                      }
                    }}
                  >
                    {isLoading ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-400" />
                    ) : isExpanded ? (
                      <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                    )}
                  </span>
                  {isExpanded ? (
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400/90" />
                  ) : (
                    <Folder className="h-3.5 w-3.5 shrink-0 text-amber-400/80" />
                  )}
                  <span className="truncate">{entry.name}</span>
                </button>
                {isExpanded && (
                  <div>
                    {loadedEntries === undefined && dirError ? (
                      <div
                        style={{ paddingLeft: `${26 + depth * 12}px` }}
                        className="py-0.5 text-[11px] text-rose-300"
                      >
                        Couldn't read this folder.{" "}
                        <button
                          type="button"
                          onClick={() => reloadDir(entry.relativePath)}
                          title={dirError}
                          className="underline hover:text-rose-200"
                        >
                          Retry
                        </button>
                      </div>
                    ) : loadedEntries === undefined ? (
                      <div
                        style={{ paddingLeft: `${26 + depth * 12}px` }}
                        className="py-0.5 text-[11px] italic text-slate-500"
                      >
                        Loading…
                      </div>
                    ) : childEntries.length === 0 ? (
                      <div
                        style={{ paddingLeft: `${26 + depth * 12}px` }}
                        className="py-0.5 text-[11px] italic text-slate-600"
                      >
                        Empty folder
                      </div>
                    ) : (
                      renderEntries(childEntries, depth + 1, entry.relativePath)
                    )}
                  </div>
                )}
              </div>
            );
          }

          const isActive = activeFilePath === entry.relativePath;
          return (
            <button
              key={entry.relativePath}
              type="button"
              onClick={() => openFileDefault(entry.relativePath, false)}
              onDoubleClick={() => {
                if (defaultFileAction === "tab") {
                  void openFileTab(activeProjectId, entry.relativePath, { pin: true });
                }
              }}
              onContextMenu={(e) => showMenu(e, "file", entry.relativePath)}
              title={entry.relativePath}
              data-explorer-path={entry.relativePath}
              style={{ paddingLeft: `${22 + depth * 12}px` }}
              className={`flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs transition ${
                focusedPath === entry.relativePath
                  ? "bg-amber-400/15 font-medium text-amber-100 ring-1 ring-amber-400/50"
                  : isActive
                  ? "bg-cyan-500/15 font-medium text-cyan-100"
                  : "text-slate-300 hover:bg-slate-800/60 hover:text-white"
              }`}
            >
              <FileTypeIcon filename={entry.name} />
              <span className="truncate">{entry.name}</span>
            </button>
          );
        })}
        {remaining > 0 && (
          <button
            type="button"
            onClick={() =>
              setDirRenderLimits((prev) => ({
                ...prev,
                [parentRelPath]: limit + INITIAL_DIR_RENDER_LIMIT,
              }))
            }
            style={{ paddingLeft: `${22 + depth * 12}px` }}
            className="w-full rounded py-1 pr-2 text-left text-[11px] text-cyan-400 hover:bg-slate-800/60"
          >
            Show {Math.min(remaining, INITIAL_DIR_RENDER_LIMIT)} more ({remaining} remaining)…
          </button>
        )}
      </>
    );
  };

  const rootKey = activeProjectId ? fileTabKey(activeProjectId, "") : "";
  const rootEntries = rootKey ? fsEntriesByKey[rootKey] ?? [] : [];
  const rootLoading = rootKey ? Boolean(fsLoadingByKey[rootKey]) : false;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0b0f17]">
      {!activeProject ? (
        <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-slate-500">
          Select a project to browse its files.
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/60 bg-[#090b10]/60 px-2.5 py-1 text-[11px] font-medium text-slate-400">
            <span className="truncate">{activeProject.name}</span>
            <span className="flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                onClick={() => setFileSettingsOpen(true)}
                title="Explorer settings (default click behavior)"
                className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
              >
                <Settings className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={handleRefresh}
                title="Refresh files"
                className="rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            </span>
          </div>
          <div className="flex-1 overflow-y-auto px-1.5 py-1.5">
            {loadError ? (
              <div className="space-y-2 p-3 text-center text-xs text-rose-300">
                <p>{loadError}</p>
                <button
                  type="button"
                  onClick={handleRefresh}
                  className="rounded bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                >
                  Retry
                </button>
              </div>
            ) : rootLoading && rootEntries.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                <span>Loading files…</span>
              </div>
            ) : rootEntries.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                Folder is empty.
              </div>
            ) : (
              renderEntries(rootEntries, 0, "")
            )}
          </div>
        </>
      )}
      {fileSettingsOpen && <FileSettingsModal />}
      {menu && activeProjectId && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-[100] w-56 rounded-lg border border-slate-700/90 bg-[#0d1117] py-1 text-xs text-slate-200 shadow-2xl"
        >
          {menu.kind === "file" ? (
            <>
              <button
                type="button"
                className={MENU_ITEM}
                onClick={() => {
                  const rel = menu.relativePath;
                  setMenu(null);
                  void openFileTab(activeProjectId, rel, { pin: true });
                }}
              >
                <FileText className="h-3.5 w-3.5 text-cyan-400" />
                <span>Open in SMP Tab</span>
              </button>
              <button
                type="button"
                className={MENU_ITEM}
                onClick={() => {
                  const rel = menu.relativePath;
                  setMenu(null);
                  void openProjectPathExternally(activeProjectId, rel, "open");
                }}
              >
                <ExternalLink className="h-3.5 w-3.5 text-emerald-400" />
                <span>Open with Default Program</span>
              </button>
              <button
                type="button"
                className={MENU_ITEM}
                onClick={() => {
                  const rel = menu.relativePath;
                  setMenu(null);
                  void openProjectPathExternally(activeProjectId, rel, "openWith");
                }}
              >
                <ExternalLink className="h-3.5 w-3.5 text-violet-400" />
                <span>Open With…</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              className={MENU_ITEM}
              onClick={() => {
                const rel = menu.relativePath;
                setMenu(null);
                toggleDir(rel);
              }}
            >
              <ChevronRight className="h-3.5 w-3.5 text-cyan-400" />
              <span>{expandedDirs[menu.relativePath] ? "Collapse" : "Expand"}</span>
            </button>
          )}
          <button
            type="button"
            className={MENU_ITEM}
            onClick={() => {
              const rel = menu.relativePath;
              const isDir = menu.kind === "directory";
              setMenu(null);
              void openProjectPathExternally(
                activeProjectId,
                rel,
                isDir ? "open" : "reveal",
              );
            }}
          >
            <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
            <span>{menu.kind === "directory" ? "Open in File Manager" : "Show in File Manager"}</span>
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            className={MENU_ITEM}
            onClick={() => {
              const rel = menu.relativePath;
              setMenu(null);
              copyText(absolutePath(rel));
            }}
          >
            <Copy className="h-3.5 w-3.5 text-slate-400" />
            <span>Copy Path</span>
          </button>
          <button
            type="button"
            className={MENU_ITEM}
            onClick={() => {
              const rel = menu.relativePath;
              setMenu(null);
              copyText(rel);
            }}
          >
            <Copy className="h-3.5 w-3.5 text-slate-400" />
            <span>Copy Relative Path</span>
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            className={MENU_ITEM}
            onClick={() => {
              setMenu(null);
              setFileSettingsOpen(true);
            }}
          >
            <Settings className="h-3.5 w-3.5 text-slate-400" />
            <span>Explorer Settings…</span>
          </button>
        </div>
      )}
    </div>
  );
});
