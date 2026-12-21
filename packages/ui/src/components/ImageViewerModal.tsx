import React, { memo, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useImageViewerStore } from "../store/useImageViewerStore.js";
import { resolveImageSrc } from "../lib/imageSource.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

export const ImageViewerModal: React.FC = memo(() => {
  const items = useImageViewerStore((s) => s.items);
  const index = useImageViewerStore((s) => s.index);
  const close = useImageViewerStore((s) => s.close);
  const step = useImageViewerStore((s) => s.step);
  const open = index !== null;
  const backdrop = useModalLayer(open, close);
  const current = index !== null ? items[index] : undefined;
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setSrc(null);
    setFailed(false);
    if (!current) return;
    let cancelled = false;
    void resolveImageSrc(current).then((s) => {
      if (cancelled) return;
      if (s) setSrc(s);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [current]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") step(1);
      else if (e.key === "ArrowLeft") step(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, step]);

  if (!open || !current) return null;
  const multiple = items.length > 1;

  const arrow =
    "absolute top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/60 p-2 text-white transition hover:bg-black/80";

  return (
    <div
      data-report-ignore=""
      {...backdrop}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
    >
      <button
        type="button"
        onClick={close}
        title="Close"
        className="absolute right-4 top-4 z-10 rounded-full bg-black/60 p-2 text-white hover:bg-black/80"
      >
        <X className="h-5 w-5" />
      </button>
      {multiple && (
        <>
          <button
            type="button"
            onClick={() => step(-1)}
            title="Previous image"
            className={`${arrow} left-4`}
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button
            type="button"
            onClick={() => step(1)}
            title="Next image"
            className={`${arrow} right-4`}
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        </>
      )}
      <div className="flex max-h-full max-w-full flex-col items-center gap-3">
        {src ? (
          <img
            src={src}
            alt={current.name}
            className="max-h-[80vh] max-w-[90vw] rounded-lg object-contain shadow-2xl"
          />
        ) : (
          <div className="flex h-48 w-72 items-center justify-center rounded-lg border border-slate-700 bg-[#0d1117] text-xs text-slate-400">
            {failed ? "Image preview isn't available" : "Loading…"}
          </div>
        )}
        <div className="text-center text-xs text-slate-200">
          <div className="font-medium">{current.name}</div>
          <div className="text-slate-400">
            {current.caption ? `${current.caption} · ` : ""}
            {multiple ? `${(index ?? 0) + 1} / ${items.length}` : ""}
          </div>
        </div>
      </div>
    </div>
  );
});
