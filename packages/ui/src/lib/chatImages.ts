import type { ViewerImage } from "../store/useImageViewerStore.js";

export const MARKDOWN_IMAGE_RE = /!\[([^\]\n]*)\]\(([^)\s]+)\)/g;

/** Turns a markdown image src into a viewer reference (URL, data URL or local path). */
export function imageRefFromSrc(src: string): {
  dataUrl?: string;
  url?: string;
  path?: string;
} {
  if (/^data:/i.test(src)) return { dataUrl: src };
  if (/^https?:/i.test(src)) return { url: src };
  const cleaned = src.replace(/^file:\/\/\/?/i, "");
  if (/^([a-zA-Z]:[\/]|\/)/.test(cleaned)) return { path: cleaned };
  return {};
}

export function markdownImageId(prefix: string, src: string): string {
  return `${prefix}:a:${src}`;
}

interface MsgLike {
  kind: string;
  key?: string;
  text?: string;
  images?: Array<{ name: string; dataUrl?: string; savedPath?: string }>;
}

/** All images in a chat, in order: attachments on your messages + markdown images from the AI. */
export function collectChatImages(items: MsgLike[]): ViewerImage[] {
  const out: ViewerImage[] = [];
  for (const item of items) {
    if (!item.key) continue;
    if (item.kind === "user" && item.images) {
      item.images.forEach((img, idx) => {
        out.push({
          id: `${item.key}:u${idx}`,
          name: img.name,
          dataUrl: img.dataUrl,
          path: img.savedPath,
          caption: "You",
        });
      });
    } else if (item.kind === "assistant" && item.text) {
      const re = new RegExp(MARKDOWN_IMAGE_RE.source, "g");
      let m: RegExpExecArray | null;
      while ((m = re.exec(item.text)) !== null) {
        const ref = imageRefFromSrc(m[2]!);
        if (!ref.dataUrl && !ref.url && !ref.path) continue;
        out.push({
          id: markdownImageId(item.key, m[2]!),
          name: m[1] || m[2]!.split(/[\/]/).pop() || "image",
          ...ref,
          caption: "AI",
        });
      }
    }
  }
  return out;
}
