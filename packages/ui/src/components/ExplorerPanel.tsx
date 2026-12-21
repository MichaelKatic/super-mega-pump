import React, { memo, useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  RefreshCw,
} from "lucide-react";
import type { FsDirEntry } from "@pump/shared";
import { fileTabKey, usePumpStore } from "../store/usePumpStore.js";
import { FileTypeIcon } from "./FileTypeIcon.js";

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
    })),
  );

  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [dirRenderLimits, setDirRenderLimits] = useState<Record<string, number>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dirErrors, setDirErrors] = useState<Record<string, string>>({});
  const activeProject = projects.find((p) => p.id === activeProjectId) ?? null;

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
                  onClick={() => toggleDir(entry.relativePath)}
                  style={{ paddingLeft: `${8 + depth * 12}px` }}
                  className="flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs text-slate-300 transition hover:bg-slate-800/60 hover:text-white"
                >
                  {isLoading ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-cyan-400" />
                  ) : isExpanded ? (
                    <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
                  )}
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
              onClick={() =>
                void openFileTab(activeProjectId, entry.relativePath, { pin: false })
              }
              onDoubleClick={() =>
                void openFileTab(activeProjectId, entry.relativePath, { pin: true })
              }
              title={entry.relativePath}
              style={{ paddingLeft: `${22 + depth * 12}px` }}
              className={`flex w-full items-center gap-1.5 rounded py-1 pr-2 text-left text-xs transition ${
                isActive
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
            <button
              type="button"
              onClick={handleRefresh}
              title="Refresh files"
              className="shrink-0 rounded p-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            >
              <RefreshCw className="h-3 w-3" />
            </button>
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
    </div>
  );
});
