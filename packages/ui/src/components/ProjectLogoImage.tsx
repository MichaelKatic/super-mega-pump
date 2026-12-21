import React, { memo, useEffect, useState } from "react";

const maskCache = new Map<string, string>();

/**
 * Converts a logo into an alpha mask where only the icon "shape" remains.
 * Normal: white/near-white becomes transparent, everything else becomes solid.
 * Inverted: dark/near-black becomes transparent, everything else becomes solid.
 */
function buildMask(
  src: string,
  invert: boolean,
): Promise<string | null> {
  const key = `${invert ? "i" : "n"}:${src}`;
  const cached = maskCache.get(key);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const max = 128;
        const scale = Math.min(1, max / Math.max(img.width, img.height, 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h);
        const px = data.data;
        for (let i = 0; i < px.length; i += 4) {
          const lum =
            (0.299 * px[i]! + 0.587 * px[i + 1]! + 0.114 * px[i + 2]!) / 255;
          const raw = invert ? (lum - 0.1) / 0.15 : (0.9 - lum) / 0.15;
          const strength = Math.min(1, Math.max(0, raw));
          px[i] = 0;
          px[i + 1] = 0;
          px[i + 2] = 0;
          px[i + 3] = Math.round(px[i + 3]! * strength);
        }
        ctx.putImageData(data, 0, 0);
        const url = canvas.toDataURL("image/png");
        maskCache.set(key, url);
        resolve(url);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export const ProjectLogoImage: React.FC<{
  src: string;
  mono: boolean;
  invert: boolean;
  className?: string;
  alt?: string;
}> = memo(({ src, mono, invert, className = "", alt = "" }) => {
  const [mask, setMask] = useState<string | null>(null);

  useEffect(() => {
    if (!mono) return;
    let cancelled = false;
    void buildMask(src, invert).then((m) => {
      if (!cancelled) setMask(m);
    });
    return () => {
      cancelled = true;
    };
  }, [src, mono, invert]);

  if (!mono || !mask) {
    // While the mask is computing (or if it failed) show nothing flashy:
    // hide the original in mono mode to avoid a color flash.
    return (
      <img
        src={src}
        alt={alt}
        className={className}
        style={mono ? { visibility: "hidden" } : undefined}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={alt}
      className={`inline-block bg-current ${className}`}
      style={{
        WebkitMaskImage: `url(${mask})`,
        maskImage: `url(${mask})`,
        WebkitMaskRepeat: "no-repeat",
        maskRepeat: "no-repeat",
        WebkitMaskPosition: "center",
        maskPosition: "center",
        WebkitMaskSize: "contain",
        maskSize: "contain",
      }}
    />
  );
});
