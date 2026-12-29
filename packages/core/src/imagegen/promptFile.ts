import path from "node:path";

/** One image to generate. */
export interface ImageJob {
  /** Output file basename without extension. Sanitised to [A-Za-z0-9._-]. */
  name: string;
  prompt: string;
  /** e.g. "16:9", "1:1", "9:16". */
  aspect?: string;
  /** Exact output pixels, e.g. "512x512". The agent resizes/crops to this. */
  size?: string;
  format?: "png" | "jpg";
  /** Absolute or cwd-relative paths of reference images for style/subject consistency. */
  references?: string[];
  /** Style direction prepended to the prompt (overrides the batch-level style). */
  style?: string;
}

export const MAX_PROMPT_CHARS = 8000;

/** Makes a string safe as a single path segment (no separators, no traversal). */
export function sanitizeName(raw: string, fallback = "image"): string {
  const cleaned = raw
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[.-]+/, "")
    .replace(/-{2,}/g, "-")
    .replace(/[-.]+$/, "")
    .slice(0, 80);
  return cleaned || fallback;
}

/** "A red sword on white" -> "a-red-sword-on-white" (first few words). */
export function slugFromPrompt(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  return sanitizeName(words.join("-"), "image");
}

/** Gives every job a unique name by suffixing -2, -3, ... on collisions. */
export function dedupeNames(jobs: ImageJob[]): ImageJob[] {
  const seen = new Map<string, number>();
  return jobs.map((job) => {
    const base = sanitizeName(job.name);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { ...job, name: n === 1 ? base : `${base}-${n}` };
  });
}

function toJob(raw: unknown, defaults: Partial<ImageJob>, index: number): ImageJob {
  if (typeof raw === "string") {
    const prompt = raw.trim();
    if (!prompt) throw new Error(`Entry ${index + 1}: empty prompt`);
    return { ...defaults, name: slugFromPrompt(prompt), prompt } as ImageJob;
  }
  if (!raw || typeof raw !== "object") {
    throw new Error(`Entry ${index + 1}: expected a string or an object`);
  }
  const o = raw as Record<string, unknown>;
  const prompt = typeof o.prompt === "string" ? o.prompt.trim() : "";
  if (!prompt) throw new Error(`Entry ${index + 1}: missing "prompt"`);
  const format = o.format === "png" || o.format === "jpg" ? o.format : undefined;
  const references = Array.isArray(o.references)
    ? o.references.filter((r): r is string => typeof r === "string" && r.length > 0)
    : undefined;
  return {
    ...defaults,
    name: typeof o.name === "string" && o.name.trim() ? o.name.trim() : slugFromPrompt(prompt),
    prompt,
    ...(typeof o.aspect === "string" ? { aspect: o.aspect } : {}),
    ...(typeof o.size === "string" ? { size: o.size } : {}),
    ...(format ? { format } : {}),
    ...(references?.length ? { references } : {}),
    ...(typeof o.style === "string" ? { style: o.style } : {}),
  };
}

export interface ParsedPromptFile {
  jobs: ImageJob[];
  /** Style direction declared at the top of the file, applied to jobs without their own. */
  style?: string;
}

/**
 * Parses a batch prompt file.
 *
 *  - `.json`  : an array of prompts/objects, or `{ "style": "...", "defaults": {...}, "jobs": [...] }`
 *  - `.jsonl` : one prompt/object per line
 *  - anything else (text): one prompt per line, `name | prompt` to name it,
 *    `#` lines are comments, `style: ...` as the first directive sets the shared style.
 *
 * Relative reference paths are resolved against `baseDir`.
 */
export function parsePromptFile(text: string, filename: string, baseDir = process.cwd()): ParsedPromptFile {
  const ext = path.extname(filename).toLowerCase();
  let style: string | undefined;
  let jobs: ImageJob[];

  if (ext === ".json") {
    const data: unknown = JSON.parse(text);
    let entries: unknown[];
    let defaults: Partial<ImageJob> = {};
    if (Array.isArray(data)) {
      entries = data;
    } else if (data && typeof data === "object" && Array.isArray((data as { jobs?: unknown }).jobs)) {
      const root = data as { jobs: unknown[]; style?: unknown; defaults?: unknown };
      entries = root.jobs;
      if (typeof root.style === "string") style = root.style;
      if (root.defaults && typeof root.defaults === "object") {
        const d = root.defaults as Record<string, unknown>;
        defaults = {
          ...(typeof d.aspect === "string" ? { aspect: d.aspect } : {}),
          ...(typeof d.size === "string" ? { size: d.size } : {}),
          ...(d.format === "png" || d.format === "jpg" ? { format: d.format } : {}),
        };
      }
    } else {
      throw new Error('JSON prompt file must be an array or an object with a "jobs" array');
    }
    jobs = entries.map((e, i) => toJob(e, defaults, i));
  } else if (ext === ".jsonl") {
    jobs = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line, i) => toJob(JSON.parse(line) as unknown, {}, i));
  } else {
    jobs = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const styleMatch = /^style\s*:\s*(.+)$/i.exec(line);
      if (styleMatch && jobs.length === 0 && style === undefined) {
        style = styleMatch[1]!.trim();
        continue;
      }
      const pipe = line.indexOf("|");
      if (pipe > 0 && /^[\w .-]{1,80}$/.test(line.slice(0, pipe))) {
        const prompt = line.slice(pipe + 1).trim();
        if (!prompt) throw new Error(`Line "${line.slice(0, 40)}": empty prompt after "|"`);
        jobs.push({ name: line.slice(0, pipe).trim(), prompt });
      } else {
        jobs.push({ name: slugFromPrompt(line), prompt: line });
      }
    }
  }

  jobs = jobs.map((job) => ({
    ...job,
    ...(job.references
      ? { references: job.references.map((r) => path.resolve(baseDir, r)) }
      : {}),
  }));
  for (const job of jobs) {
    if (job.prompt.length > MAX_PROMPT_CHARS) {
      throw new Error(`Job "${job.name}": prompt exceeds ${MAX_PROMPT_CHARS} characters`);
    }
  }
  return { jobs: dedupeNames(jobs), ...(style ? { style } : {}) };
}
