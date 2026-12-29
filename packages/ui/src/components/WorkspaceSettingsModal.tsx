import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  Check,
  FolderGit2,
  FolderSearch,
  Contrast,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { CHATS_PROJECT_ID, type Project } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import { useWorkspaceSettingsStore } from "../store/useWorkspaceSettingsStore.js";
import { ProjectLogoImage } from "./ProjectLogoImage.js";
import { SmpBrandText } from "./SettingsModal.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

export const WorkspaceSettingsModal: React.FC = memo(() => {
  const { transport, allProjects } = usePumpStore(
    useShallow((s) => ({
      transport: s.transport,
      allProjects: s.projects,
    })),
  );
  const projects = useMemo(
    () => allProjects.filter((p) => p.id !== CHATS_PROJECT_ID),
    [allProjects],
  );
  const {
    open,
    showProjectLogos,
    monochromeLogos,
    invertedLogosByProject,
    setMonochromeLogos,
    toggleInvertedLogo,
    logosByProject,
    scanningLogos,
    setShowProjectLogos,
    close,
    loadAllLogos,
    scanLogos,
    selectLogo,
  } = useWorkspaceSettingsStore(
    useShallow((s) => ({
      open: s.workspaceSettingsOpen,
      showProjectLogos: s.showProjectLogos,
      monochromeLogos: s.monochromeLogos,
      invertedLogosByProject: s.invertedLogosByProject,
      setMonochromeLogos: s.setMonochromeLogos,
      toggleInvertedLogo: s.toggleInvertedLogo,
      logosByProject: s.logosByProject,
      scanningLogos: s.scanningLogos,
      setShowProjectLogos: s.setShowProjectLogos,
      close: s.closeWorkspaceSettings,
      loadAllLogos: s.loadAllLogos,
      scanLogos: s.scanLogos,
      selectLogo: s.selectLogo,
    })),
  );

  const [browsingProjectId, setBrowsingProjectId] = useState<string | null>(
    null,
  );
  const [imageQuery, setImageQuery] = useState("");
  const [projectImages, setProjectImages] = useState<
    Array<{ relativePath: string; name: string; size: number; dataUrl: string }>
  >([]);
  const [loadingImages, setLoadingImages] = useState(false);
  const [scanMessage, setScanMessage] = useState<string | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [naming, setNaming] = useState<{
    autoRenameImported: boolean;
    morphingNames: boolean;
  } | null>(null);
  const uploadTargetProjectRef = useRef<string | null>(null);

  useEffect(() => {
    if (open && transport) {
      void loadAllLogos(transport);
      void transport
        .call("settings.getChatNaming", {})
        .then(setNaming)
        .catch(() => setNaming(null));
    }
  }, [open, transport, loadAllLogos]);

  const updateNaming = (
    patch: Partial<{ autoRenameImported: boolean; morphingNames: boolean }>,
  ) => {
    if (!transport) return;
    setNaming((prev) => (prev ? { ...prev, ...patch } : prev));
    void transport
      .call("settings.setChatNaming", patch)
      .then(setNaming)
      .catch(() => {});
  };

  useEffect(() => {
    if (!browsingProjectId || !transport) return;
    let cancelled = false;
    setLoadingImages(true);
    const timer = setTimeout(() => {
      void transport
        .call("logos.listProjectImages", {
          projectId: browsingProjectId,
          query: imageQuery.trim() || undefined,
        })
        .then((res) => {
          if (!cancelled) setProjectImages(res.images);
        })
        .catch(() => {
          if (!cancelled) setProjectImages([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingImages(false);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [browsingProjectId, imageQuery, transport]);

  const backdrop = useModalLayer(open, close);
  const pickerBackdrop = useModalLayer(open && !!browsingProjectId, () => {
    setBrowsingProjectId(null);
    setImageQuery("");
  });

  if (!open) return null;

  const handleScanAll = async () => {
    setScanMessage(null);
    const count = await scanLogos(transport);
    setScanMessage(`Scanned ${count} local project${count === 1 ? "" : "s"} for logos.`);
  };

  const handleUploadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const pid = uploadTargetProjectRef.current;
    e.target.value = "";
    if (!file || !pid || !transport) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const comma = dataUrl.indexOf(",");
      if (comma < 0) return;
      const base64 = dataUrl.slice(comma + 1);
      void selectLogo(transport, {
        projectId: pid,
        customImage: {
          name: file.name,
          mimeType: file.type || "image/png",
          base64,
        },
      });
    };
    reader.readAsDataURL(file);
  };

  const browsingProject: Project | null = browsingProjectId
    ? projects.find((p) => p.id === browsingProjectId) ?? null
    : null;

  return (
    <div
      data-report-ignore=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      {...backdrop}
    >
      <input
        ref={uploadInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleUploadFile}
      />
      <div
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border bg-[#0d1117] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Settings className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">
              Workspace Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={close}
            title="Close"
            className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {/* Conversation naming */}
          <div className="space-y-3 rounded-xl border border-slate-800 bg-[#090b10] p-4">
            <div className="text-xs font-semibold text-slate-100">
              Conversation names
            </div>
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-slate-200">
                  Auto-rename imported AI chats
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Name chats imported from other tools from what they contain.
                  Turning this on also names your recent imported chats.
                </p>
              </div>
              <input
                type="checkbox"
                checked={naming?.autoRenameImported ?? false}
                disabled={!naming}
                onChange={(e) => updateNaming({ autoRenameImported: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-cyan-500"
              />
            </label>
            <label className="flex cursor-pointer items-start justify-between gap-3 border-t border-slate-800/80 pt-3">
              <div>
                <div className="text-xs font-medium text-slate-200">
                  Morphing names
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Keep updating each chat's name from its whole history as it
                  grows. Names you set yourself are never changed.
                </p>
              </div>
              <input
                type="checkbox"
                checked={naming?.morphingNames ?? false}
                disabled={!naming}
                onChange={(e) => updateNaming({ morphingNames: e.target.checked })}
                className="mt-0.5 h-4 w-4 accent-cyan-500"
              />
            </label>
          </div>

          {/* Toggle: Per-project logo icons */}
          <div className="rounded-xl border border-slate-800 bg-[#090b10] p-4">
            <label className="flex cursor-pointer items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-slate-100">
                  Show per-project logo icons
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Automatically scan local projects for app icons &amp; logos and
                  display them in the workspace sidebar.
                </p>
              </div>
              <input
                type="checkbox"
                checked={showProjectLogos}
                onChange={(e) => setShowProjectLogos(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-cyan-500"
              />
            </label>

            {showProjectLogos && (
              <label className="mt-3 flex cursor-pointer items-start justify-between gap-3 border-t border-slate-800/80 pt-3">
                <div>
                  <div className="text-xs font-semibold text-slate-100">
                    Maximize contrast (icon shape only)
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    Render all project icons as a single-color silhouette with
                    white areas made transparent. Use the Invert button on a
                    project to flip it.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={monochromeLogos}
                  onChange={(e) => setMonochromeLogos(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-cyan-500"
                />
              </label>
            )}

            {showProjectLogos && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
                <button
                  type="button"
                  disabled={scanningLogos}
                  onClick={() => void handleScanAll()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:opacity-50"
                >
                  {scanningLogos ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {scanningLogos
                    ? "Scanning projects for logos…"
                    : "Scan Local Projects for Logos"}
                </button>
                {scanMessage && (
                  <span className="text-[11px] text-emerald-400">
                    {scanMessage}
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Searchable project file image picker */}
          {browsingProject && (
            <div
              className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
              {...pickerBackdrop}
            >
            <div
              className="flex max-h-[80vh] w-full max-w-xl flex-col rounded-2xl border border-cyan-500/40 bg-[#090b10] p-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-cyan-200">
                  <ImageIcon className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Select logo from {browsingProject.name} files</span>
                </div>
                <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    void selectLogo(transport, {
                      projectId: browsingProject.id,
                      clear: true,
                    });
                    setBrowsingProjectId(null);
                    setImageQuery("");
                  }}
                  className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  <FolderGit2 className="h-3 w-3" />
                  <span>Use default icon</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBrowsingProjectId(null);
                    setImageQuery("");
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
                </div>
              </div>
              <div className="relative mb-3">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                <input
                  type="text"
                  value={imageQuery}
                  onChange={(e) => setImageQuery(e.target.value)}
                  placeholder="Search images in project (e.g. logo, icon, favicon)..."
                  className="w-full rounded-lg border border-slate-800 bg-[#0d1117] py-1.5 pl-8 pr-3 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>
              {loadingImages ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-slate-400">
                  <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
                  Scanning project image files…
                </div>
              ) : projectImages.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500">
                  No matching images found in this project.
                </p>
              ) : (
                <div className="grid min-h-0 flex-1 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                  {projectImages.map((img) => (
                    <button
                      key={img.relativePath}
                      type="button"
                      onClick={() => {
                        void selectLogo(transport, {
                          projectId: browsingProject.id,
                          projectRelativePath: img.relativePath,
                        });
                        setBrowsingProjectId(null);
                      }}
                      title={img.relativePath}
                      className="flex flex-col items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0d1117] p-2 text-center transition hover:border-cyan-500"
                    >
                      <img
                        src={img.dataUrl}
                        alt={img.name}
                        className="h-10 w-10 rounded object-contain"
                      />
                      <span className="w-full truncate text-[10px] text-slate-300">
                        {img.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            </div>
          )}

          {/* Per-project logos list */}
          {showProjectLogos && projects.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Project Logos ({projects.length})
              </div>
              {projects.map((proj) => {
                const logoState = logosByProject[proj.id];
                const candidates = logoState?.candidates ?? [];
                return (
                  <div
                    key={proj.id}
                    className="rounded-xl border border-slate-800 bg-[#090b10] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        {logoState?.selectedLogoDataUrl ? (
                          <ProjectLogoImage
                            src={logoState.selectedLogoDataUrl}
                            alt={proj.name}
                            mono={monochromeLogos}
                            invert={!!invertedLogosByProject[proj.id]}
                            className="h-6 w-6 shrink-0 rounded object-contain bg-slate-900/60 p-0.5"
                          />
                        ) : (
                          <FolderGit2 className="h-5 w-5 shrink-0 text-cyan-400" />
                        )}
                        <div className="min-w-0">
                          <div className="truncate text-xs font-semibold text-slate-100">
                            {proj.isSelfRepo ? <SmpBrandText /> : proj.name}
                          </div>
                          <div className="truncate text-[10px] text-slate-500">
                            {candidates.length > 0
                              ? `${candidates.length} logo candidate${candidates.length === 1 ? "" : "s"} saved`
                              : "Using default folder icon"}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void scanLogos(transport, proj.id)}
                          disabled={scanningLogos}
                          title="Rescan this project for logos"
                          className="rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                        >
                          <RefreshCw className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBrowsingProjectId(proj.id);
                            setImageQuery("");
                          }}
                          title="Search and select from project image files"
                          className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-cyan-300"
                        >
                          <FolderSearch className="h-3 w-3" />
                          <span>From files</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            uploadTargetProjectRef.current = proj.id;
                            uploadInputRef.current?.click();
                          }}
                          title="Upload custom logo image"
                          className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-emerald-300"
                        >
                          <Upload className="h-3 w-3" />
                          <span>Upload</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void selectLogo(transport, {
                              projectId: proj.id,
                              clear: true,
                            })
                          }
                          disabled={!logoState?.selectedLogoDataUrl}
                          title="Use the default folder icon"
                          className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
                        >
                          <FolderGit2 className="h-3 w-3" />
                          <span>Default</span>
                        </button>
                        {monochromeLogos && (
                          <button
                            type="button"
                            onClick={() => toggleInvertedLogo(proj.id)}
                            disabled={!logoState?.selectedLogoDataUrl}
                            title="Invert this icon (swap light and dark areas)"
                            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[10px] hover:bg-slate-800 disabled:opacity-40 ${
                              invertedLogosByProject[proj.id]
                                ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
                                : "border-slate-800 text-slate-300 hover:text-white"
                            }`}
                          >
                            <Contrast className="h-3 w-3" />
                            <span>Invert</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Multiple detected candidates selector */}
                    {candidates.length > 1 && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-2">
                        <span className="text-[10px] text-slate-500">
                          Detected logos:
                        </span>
                        {candidates.map((cand) => {
                          const isSelected =
                            cand.id === logoState?.selectedLogoId;
                          return (
                            <button
                              key={cand.id}
                              type="button"
                              onClick={() =>
                                void selectLogo(transport, {
                                  projectId: proj.id,
                                  candidateId: cand.id,
                                })
                              }
                              title={`${cand.label} (${cand.sourcePath})`}
                              className={`relative rounded-lg border p-1 transition ${
                                isSelected
                                  ? "border-cyan-400 bg-cyan-500/15 ring-1 ring-cyan-400/50"
                                  : "border-slate-800 bg-[#0d1117] hover:border-slate-600"
                              }`}
                            >
                              <img
                                src={cand.dataUrl}
                                alt={cand.label}
                                className="h-7 w-7 rounded object-contain"
                              />
                              {isSelected && (
                                <span className="absolute -right-1 -top-1 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-cyan-400 text-slate-950">
                                  <Check className="h-2.5 w-2.5" />
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
