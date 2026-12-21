import React, { memo, useEffect, useMemo, useState } from "react";
import { FileText, Images, Loader2 } from "lucide-react";
import type { ProjectFileActivityStat, ProjectMediaImage } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import { useImageViewerStore } from "../store/useImageViewerStore.js";
import { resolveImageSrc } from "../lib/imageSource.js";
import { FileTypeIcon } from "./FileTypeIcon.js";

type SourceFilter = "all" | "ai" | "you";

const FilterChips: React.FC<{
  value: SourceFilter;
  onChange: (v: SourceFilter) => void;
  counts: Record<SourceFilter, number>;
  aiLabel: string;
  youLabel: string;
}> = ({ value, onChange, counts, aiLabel, youLabel }) => (
  <div className="flex items-center gap-1">
    {(
      [
        ["all", "All"],
        ["ai", aiLabel],
        ["you", youLabel],
      ] as Array<[SourceFilter, string]>
    ).map(([id, label]) => (
      <button
        key={id}
        type="button"
        onClick={() => onChange(id)}
        className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition ${
          value === id
            ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
            : "border-slate-800 text-slate-400 hover:border-slate-600 hover:text-slate-200"
        }`}
      >
        {label} <span className="font-mono opacity-70">{counts[id]}</span>
      </button>
    ))}
  </div>
);

const GalleryThumb: React.FC<{
  image: ProjectMediaImage;
  onOpen: () => void;
}> = memo(({ image, onOpen }) => {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void resolveImageSrc(image).then((s) => {
      if (!cancelled) setSrc(s);
    });
    return () => {
      cancelled = true;
    };
  }, [image]);
  return (
    <button
      type="button"
      onClick={onOpen}
      title={`${image.name} — ${image.source === "ai" ? "AI" : "You"} · ${image.sessionTitle}`}
      className="group relative aspect-square overflow-hidden rounded-lg border border-slate-800 bg-[#090b10] transition hover:border-cyan-500/60"
    >
      {src ? (
        <img src={src} alt={image.name} className="h-full w-full object-cover" />
      ) : (
        <span className="flex h-full w-full items-center justify-center p-1 text-center font-mono text-[9px] text-slate-500">
          {image.name}
        </span>
      )}
      <span
        className={`absolute left-1 top-1 rounded px-1 text-[9px] font-semibold ${
          image.source === "ai"
            ? "bg-violet-600/80 text-white"
            : "bg-cyan-600/80 text-white"
        }`}
      >
        {image.source === "ai" ? "AI" : "You"}
      </span>
    </button>
  );
});

const PAGE = 24;

export const ProjectMediaSections: React.FC<{
  projectId: string;
  onOpenFile: (relativePath: string) => void;
}> = memo(({ projectId, onOpenFile }) => {
  const transport = usePumpStore((s) => s.transport);
  const connected = usePumpStore((s) => s.connected);
  const [images, setImages] = useState<ProjectMediaImage[] | null>(null);
  const [files, setFiles] = useState<ProjectFileActivityStat[] | null>(null);
  const [imageFilter, setImageFilter] = useState<SourceFilter>("all");
  const [fileFilter, setFileFilter] = useState<SourceFilter>("all");
  const [imageLimit, setImageLimit] = useState(PAGE);
  const [fileLimit, setFileLimit] = useState(PAGE);

  useEffect(() => {
    if (!transport || !connected) return;
    let cancelled = false;
    void transport
      .call("projects.getMedia", { projectId })
      .then((r) => !cancelled && setImages(r.images))
      .catch(() => !cancelled && setImages([]));
    void transport
      .call("projects.listFileActivity", { projectId })
      .then((r) => !cancelled && setFiles(r))
      .catch(() => !cancelled && setFiles([]));
    return () => {
      cancelled = true;
    };
  }, [transport, connected, projectId]);

  const imageCounts = useMemo(() => {
    const list = images ?? [];
    return {
      all: list.length,
      ai: list.filter((i) => i.source === "ai").length,
      you: list.filter((i) => i.source === "user").length,
    };
  }, [images]);
  const shownImages = useMemo(
    () =>
      (images ?? []).filter(
        (i) =>
          imageFilter === "all" ||
          (imageFilter === "ai" ? i.source === "ai" : i.source === "user"),
      ),
    [images, imageFilter],
  );

  const isYou = (f: ProjectFileActivityStat) => f.userOpenCount > 0 || f.userEditCount > 0;
  const fileCounts = useMemo(() => {
    const list = files ?? [];
    return {
      all: list.length,
      ai: list.filter((f) => f.aiEditCount > 0).length,
      you: list.filter(isYou).length,
    };
  }, [files]);
  const shownFiles = useMemo(
    () =>
      (files ?? []).filter(
        (f) =>
          fileFilter === "all" ||
          (fileFilter === "ai" ? f.aiEditCount > 0 : isYou(f)),
      ),
    [files, fileFilter],
  );

  const openViewer = (index: number) => {
    useImageViewerStore.getState().open(
      shownImages.map((i) => ({
        id: i.id,
        name: i.name,
        dataUrl: i.dataUrl,
        path: i.path,
        url: i.url,
        caption: `${i.source === "ai" ? "AI" : "You"} · ${i.sessionTitle}`,
      })),
      index,
    );
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <Images className="h-4 w-4 text-violet-400" />
            <span>Image Gallery</span>
          </div>
          <FilterChips
            value={imageFilter}
            onChange={(v) => {
              setImageFilter(v);
              setImageLimit(PAGE);
            }}
            counts={imageCounts}
            aiLabel="AI generated"
            youLabel="You attached"
          />
        </div>
        {images === null ? (
          <div className="flex items-center gap-2 py-4 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Scanning chats…
          </div>
        ) : shownImages.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            No images yet. Images you attach to chats and images the AI creates
            will show up here.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
              {shownImages.slice(0, imageLimit).map((img, idx) => (
                <GalleryThumb
                  key={img.id}
                  image={img}
                  onOpen={() => openViewer(idx)}
                />
              ))}
            </div>
            {shownImages.length > imageLimit && (
              <button
                type="button"
                onClick={() => setImageLimit((n) => n + PAGE)}
                className="mt-2 text-[11px] text-cyan-300 hover:text-cyan-200"
              >
                Show more ({shownImages.length - imageLimit} left)
              </button>
            )}
          </>
        )}
      </div>

      <div className="rounded-xl border border-slate-800/90 bg-[#0d1117] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <FileText className="h-4 w-4 text-cyan-400" />
            <span>Files</span>
          </div>
          <FilterChips
            value={fileFilter}
            onChange={(v) => {
              setFileFilter(v);
              setFileLimit(PAGE);
            }}
            counts={fileCounts}
            aiLabel="AI touched"
            youLabel="You opened/edited"
          />
        </div>
        {files === null ? (
          <div className="flex items-center gap-2 py-4 text-[11px] text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading files…
          </div>
        ) : shownFiles.length === 0 ? (
          <p className="text-[11px] text-slate-500">
            No files match this filter yet.
          </p>
        ) : (
          <>
            <div className="max-h-72 space-y-0.5 overflow-y-auto pr-1">
              {shownFiles.slice(0, fileLimit).map((f) => {
                const filename = f.relativePath.split("/").pop() || f.relativePath;
                return (
                  <button
                    key={f.relativePath}
                    type="button"
                    onClick={() => onOpenFile(f.relativePath)}
                    title={f.relativePath}
                    className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-[11px] transition hover:bg-slate-800/60"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 text-slate-200">
                      <FileTypeIcon filename={filename} />
                      <span className="truncate font-mono">{f.relativePath}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      {f.aiEditCount > 0 && (
                        <span className="rounded bg-violet-600/25 px-1 text-[9px] font-semibold text-violet-300">
                          AI {f.aiEditCount}
                        </span>
                      )}
                      {isYou(f) && (
                        <span className="rounded bg-cyan-600/25 px-1 text-[9px] font-semibold text-cyan-300">
                          You {f.userEditCount + f.userOpenCount}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            {shownFiles.length > fileLimit && (
              <button
                type="button"
                onClick={() => setFileLimit((n) => n + PAGE)}
                className="mt-2 text-[11px] text-cyan-300 hover:text-cyan-200"
              >
                Show more ({shownFiles.length - fileLimit} left)
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
});
