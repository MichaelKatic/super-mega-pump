export interface ImageRef {
  dataUrl?: string;
  /** Absolute file path (desktop app reads it from disk) */
  path?: string;
  url?: string;
}

const cache = new Map<string, string>();

interface DesktopImageBridge {
  readImageDataUrl?: (p: string) => Promise<string | null>;
}

/** Resolves any image reference to something usable as an <img src>. */
export async function resolveImageSrc(ref: ImageRef): Promise<string | null> {
  if (ref.dataUrl) return ref.dataUrl;
  if (ref.url) return ref.url;
  if (!ref.path) return null;
  const hit = cache.get(ref.path);
  if (hit) return hit;
  const desktop = (window as unknown as { pumpDesktop?: DesktopImageBridge })
    .pumpDesktop;
  if (!desktop?.readImageDataUrl) return null;
  const url = await desktop.readImageDataUrl(ref.path).catch(() => null);
  if (url) cache.set(ref.path, url);
  return url;
}
