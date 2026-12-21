import path from "node:path";
import type {
  Project,
  ProjectMediaImage,
  ProjectMediaResult,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp)$/i;
const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "notebookedit"]);
const MARKDOWN_IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;

function resolveLocal(project: Project, raw: string): string | null {
  if (/^(https?:|data:)/i.test(raw)) return null;
  const cleaned = raw.replace(/^file:\/\/\/?/i, "");
  return path.isAbsolute(cleaned) ? cleaned : path.join(project.rootPath, cleaned);
}

/** Collects every image (yours + AI) and every touched file for a project. */
export function collectProjectMedia(
  store: PumpStore,
  project: Project,
): ProjectMediaResult {
  const images: ProjectMediaImage[] = [];
  const seenAiPaths = new Set<string>();

  for (const session of store.listSessions(project.id)) {
    for (const ev of store.getEvents(session.id)) {
      const p = (ev.payload ?? {}) as Record<string, unknown>;
      const base = {
        sessionId: session.id,
        sessionTitle: session.title ?? "Chat",
        createdAt: ev.createdAt,
      };

      if (ev.type === "user_message" && Array.isArray(p.images)) {
        (p.images as Array<Record<string, unknown>>).forEach((img, i) => {
          const savedPath = typeof img.savedPath === "string" ? img.savedPath : undefined;
          const dataUrl =
            !savedPath && typeof img.dataUrl === "string" && img.dataUrl.length < 400_000
              ? img.dataUrl
              : undefined;
          if (!savedPath && !dataUrl) return;
          images.push({
            id: `${session.id}:${ev.seq}:u${i}`,
            source: "user",
            name: String(img.name ?? "image"),
            ...(savedPath ? { path: savedPath } : {}),
            ...(dataUrl ? { dataUrl } : {}),
            ...base,
          });
        });
      } else if (ev.type === "assistant_message" && typeof p.text === "string") {
        let m: RegExpExecArray | null;
        const re = new RegExp(MARKDOWN_IMAGE.source, "g");
        let i = 0;
        while ((m = re.exec(p.text)) !== null) {
          const src = m[2]!;
          const local = resolveLocal(project, src);
          images.push({
            id: `${session.id}:${ev.seq}:a${i++}`,
            source: "ai",
            name: m[1] || path.basename(src),
            ...(local ? { path: local } : /^data:/i.test(src) ? { dataUrl: src } : { url: src }),
            ...base,
          });
        }
      } else if (ev.type === "tool_call") {
        const tool = String(p.toolName ?? "").toLowerCase();
        const input = (p.input ?? {}) as Record<string, unknown>;
        const target = input.file_path ?? input.path ?? input.notebook_path;
        if (
          WRITE_TOOLS.has(tool) &&
          typeof target === "string" &&
          IMAGE_EXT.test(target)
        ) {
          const abs = resolveLocal(project, target);
          if (abs && !seenAiPaths.has(abs)) {
            seenAiPaths.add(abs);
            images.push({
              id: `${session.id}:${ev.seq}:t`,
              source: "ai",
              name: path.basename(abs),
              path: abs,
              ...base,
            });
          }
        }
      }
    }
  }

  images.sort((a, b) => b.createdAt - a.createdAt);
  return { images };
}
