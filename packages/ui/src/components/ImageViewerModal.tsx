import React, { memo, useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Copy, FileText, X } from "lucide-react";
import { useImageViewerStore } from "../store/useImageViewerStore.js";
import { resolveImageSrc } from "../lib/imageSource.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

const MENU_ITEM =
  "flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-slate-800 hover:text-white";

/** The clipboard only accepts PNG images, so re-encode anything else through a canvas. */
async function imageSrcToPngBlob(src: string): Promise<Blob> {
  const img = new Image();
  img.crossOrigin = "anonymous";
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Image failed to load"));
    img.src = src;
  });
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.drawImage(img, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Encode failed"))), "image/png"),
  );
}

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
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [copied, setCopied] = useState<"image" | "path" | "error" | null>(null);

  useEffect(() => {
    setSrc(null);
    setFailed(false);
    setMenu(null);
    setCopied(null);
    if (!current) return;
    let cancelled = false;
    // Chat messages carry a small thumbnail as `dataUrl`; show it straight away, then
    // swap in the original file from disk when there is one.
    const thumb = current.dataUrl ?? null;
    if (thumb) setSrc(thumb);
    if (current.path) {
      void resolveImageSrc({ path: current.path }).then((s) => {
        if (cancelled) return;
        if (s) setSrc(s);
        else if (!thumb) {
          setFailed(true);
        }
      });
    } else if (!thumb) {
      void resolveImageSrc(current).then((s) => {
        if (cancelled) return;
        if (s) setSrc(s);
        else setFailed(true);
      });
    }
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

  useEffect(() => {
    if (!menu) return;
    const dismiss = () => setMenu(null);
    window.addEventListener("mousedown", dismiss);
    window.addEventListener("blur", dismiss);
    window.addEventListener("wheel", dismiss, { passive: true });
    return () => {
      window.removeEventListener("mousedown", dismiss);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("wheel", dismiss);
    };
  }, [menu]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  if (!open || !current) return null;
  const multiple = items.length > 1;

  const copyImage = async () => {
    setMenu(null);
    if (!src) return;
    try {
      // Copy the original even if it hasn't finished replacing the thumbnail yet.
      const full = current.path
        ? ((await resolveImageSrc({ path: current.path })) ?? src)
        : src;
      const blob = await imageSrcToPngBlob(full);
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopied("image");
    } catch {
      setCopied("error");
    }
  };

  const copyPath = async () => {
    setMenu(null);
    if (!current.path) return;
    try {
      await navigator.clipboard.writeText(current.path);
      setCopied("path");
    } catch {
      setCopied("error");
    }
  };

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
            title="Right-click to copy"
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ x: e.clientX, y: e.clientY });
            }}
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
            {copied === "image"
              ? "Image copied"
              : copied === "path"
                ? "Path copied"
                : copied === "error"
                  ? "Couldn't copy"
                  : `${current.caption ? `${current.caption} · ` : ""}${
                      multiple ? `${(index ?? 0) + 1} / ${items.length}` : ""
                    }`}
          </div>
        </div>
      </div>
      {menu && (
        <div
          role="menu"
          style={{
            left: Math.min(menu.x, window.innerWidth - 200),
            top: Math.min(menu.y, window.innerHeight - 90),
          }}
          className="fixed z-[200] w-48 rounded-lg border border-slate-700/90 bg-[#0d1117] py-1 text-xs text-slate-200 shadow-2xl"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => void copyImage()}>
            {copied === "image" ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-cyan-400" />
            )}
            Copy image
          </button>
          {current.path && (
            <button type="button" role="menuitem" className={MENU_ITEM} onClick={() => void copyPath()}>
              <FileText className="h-3.5 w-3.5 text-sky-400" />
              Copy file path
            </button>
          )}
        </div>
      )}
    </div>
  );
});
