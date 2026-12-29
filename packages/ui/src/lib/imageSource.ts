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

/** Formats the desktop bridge can read back as an <img> source (keep in sync with pump:readImageDataUrl). */
const PREVIEW_IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);

/** True when a file path is an image the app can display in a file tab. */
export function isPreviewableImage(filePath: string): boolean {
  const name = filePath.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return false;
  return PREVIEW_IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/**
 * Resolves any image reference to something usable as an <img src>.
 * Local paths are cached by path; pass `fresh` to re-read from disk (the file may have
 * been regenerated or overwritten since it was cached).
 */
export async function resolveImageSrc(
  ref: ImageRef,
  opts?: { fresh?: boolean },
): Promise<string | null> {
  if (ref.dataUrl) return ref.dataUrl;
  if (ref.url) return ref.url;
  if (!ref.path) return null;
  const hit = opts?.fresh ? undefined : cache.get(ref.path);
  if (hit) return hit;
  const desktop = (window as unknown as { pumpDesktop?: DesktopImageBridge })
    .pumpDesktop;
  if (!desktop?.readImageDataUrl) return null;
  const url = await desktop.readImageDataUrl(ref.path).catch(() => null);
  if (url) cache.set(ref.path, url);
  else if (opts?.fresh) cache.delete(ref.path); // file is gone or unreadable now
  return url;
}
