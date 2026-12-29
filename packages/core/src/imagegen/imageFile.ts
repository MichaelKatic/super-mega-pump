export type ImageFormat = "png" | "jpeg" | "webp" | "gif";

export interface ImageInfo {
  format: ImageFormat;
  width: number;
  height: number;
  /** File extension to use for this format (no dot). */
  ext: "png" | "jpg" | "webp" | "gif";
}

const EXT: Record<ImageFormat, ImageInfo["ext"]> = {
  png: "png",
  jpeg: "jpg",
  webp: "webp",
  gif: "gif",
};

function info(format: ImageFormat, width: number, height: number): ImageInfo | null {
  if (!(width > 0) || !(height > 0)) return null;
  return { format, width, height, ext: EXT[format] };
}

function sniffPng(b: Buffer): ImageInfo | null {
  if (b.length < 24) return null;
  if (b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  return info("png", b.readUInt32BE(16), b.readUInt32BE(20));
}

function sniffJpeg(b: Buffer): ImageInfo | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Standalone markers carry no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = b.readUInt16BE(i + 2);
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return info("jpeg", b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

function sniffWebp(b: Buffer): ImageInfo | null {
  if (b.length < 30) return null;
  if (b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") return null;
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    return info("webp", b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
  }
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21);
    return info("webp", (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
  }
  if (chunk === "VP8X") {
    return info("webp", b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
  }
  return null;
}

function sniffGif(b: Buffer): ImageInfo | null {
  if (b.length < 10) return null;
  const sig = b.toString("ascii", 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return null;
  return info("gif", b.readUInt16LE(6), b.readUInt16LE(8));
}

/**
 * Identifies an image by its magic bytes and reads its pixel dimensions without any
 * image library. Returns null for anything that is not a complete-looking PNG, JPEG,
 * WebP or GIF header, so a stray text file or truncated download is never mistaken for
 * a generated image.
 */
export function sniffImage(bytes: Buffer | Uint8Array): ImageInfo | null {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try {
    return sniffPng(b) ?? sniffJpeg(b) ?? sniffWebp(b) ?? sniffGif(b);
  } catch {
    return null;
  }
}

/** Parses "1024x768" / "1024×768" into a size, or null. */
export function parseSize(value: string): { width: number; height: number } | null {
  const m = /^\s*(\d{2,5})\s*[x×]\s*(\d{2,5})\s*$/i.exec(value);
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Parses "16:9" into a ratio pair, or null. */
export function parseAspect(value: string): { w: number; h: number } | null {
  const m = /^\s*(\d{1,3})\s*:\s*(\d{1,3})\s*$/.exec(value);
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  return w > 0 && h > 0 ? { w, h } : null;
}
