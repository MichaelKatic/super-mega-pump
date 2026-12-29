import fs from "node:fs";
import path from "node:path";
import type { ProviderId } from "@pump/shared";
import { runAdapterTurn } from "../providers/headless.js";
import {
  existingImageResult,
  generateImage,
  type GenerateImageOptions,
  type ImageResult,
} from "./imageGen.js";
import { parseAspect, parseSize, sniffImage } from "./imageFile.js";
import { MAX_PROMPT_CHARS, sanitizeName, type ImageJob } from "./promptFile.js";

/** Which engine turns a prompt into an image. */
export type ImageTool = "nano_banana" | "chatgpt" | "code";

export const IMAGE_TOOLS: Array<{ id: ImageTool; label: string; description: string }> = [
  {
    id: "nano_banana",
    label: "Nano Banana (Gemini)",
    description: "Google's image model through your Antigravity login. No API key; uses Antigravity quota.",
  },
  {
    id: "chatgpt",
    label: "ChatGPT image generation (Codex CLI)",
    description: "ChatGPT's image generation through the Codex CLI and your ChatGPT sign-in. No API key; uses your ChatGPT plan.",
  },
  {
    id: "code",
    label: "Code-drawn image",
    description: "A coding model writes and runs a script that draws the image. No image model; best for diagrams, maps and stylised art.",
  },
];

export function isImageTool(value: unknown): value is ImageTool {
  return value === "nano_banana" || value === "chatgpt" || value === "code";
}

export interface ImageToolOptions extends GenerateImageOptions {
  tool: ImageTool;
  /** The model that writes the drawing script for `code`. */
  codeModel?: { provider: ProviderId; model?: string | null };
}

function failed(job: ImageJob, started: number, error: string): ImageResult {
  return { name: job.name, status: "failed", attempts: 1, durationMs: Date.now() - started, error };
}

function validate(job: ImageJob): string | null {
  if (!job.prompt?.trim()) return "Empty prompt.";
  if (job.prompt.length > MAX_PROMPT_CHARS) return `Prompt exceeds ${MAX_PROMPT_CHARS} characters.`;
  if (job.size && !parseSize(job.size)) return `Invalid size "${job.size}" (use WIDTHxHEIGHT).`;
  if (job.aspect && !parseAspect(job.aspect)) return `Invalid aspect "${job.aspect}" (use W:H).`;
  return null;
}

/** The instruction for the Codex CLI. Exported for tests. */
export function buildCodexImagePrompt(job: ImageJob, file: string, style?: string): string {
  const size = job.size ? parseSize(job.size) : null;
  const aspect = job.aspect ? parseAspect(job.aspect) : null;
  const lines = [
    "Generate one image with your built-in image generation tool (do not draw it with code).",
    `Save the final image to exactly this path: ${file}`,
  ];
  const styleText = (job.style ?? style)?.trim();
  if (styleText) lines.push(`Art direction: ${styleText}`);
  lines.push(`Subject: ${job.prompt.trim()}`);
  if (size) lines.push(`Size: ${size.width}x${size.height} pixels (closest the tool supports).`);
  else if (aspect) lines.push(`Aspect ratio ${aspect.w}:${aspect.h}.`);
  lines.push("When the file exists, reply with just its path.");
  return lines.join("\n");
}

/** ChatGPT image generation through the Codex CLI's ChatGPT sign-in (no API key). */
export async function generateCodexImage(
  rawJob: ImageJob,
  opts: ImageToolOptions,
): Promise<ImageResult> {
  const started = Date.now();
  const job: ImageJob = { ...rawJob, name: sanitizeName(rawJob.name) };
  const bad = validate(job);
  if (bad) return failed(job, started, bad);
  const outDir = path.resolve(opts.outDir);
  if (!opts.overwrite) {
    const existing = existingImageResult(job.name, outDir);
    if (existing) return { ...existing, durationMs: Date.now() - started };
  }
  fs.mkdirSync(outDir, { recursive: true });
  const ext = job.format === "jpg" ? "jpg" : "png";
  const file = path.join(outDir, `${job.name}.${ext}`);
  try {
    const turn = await runAdapterTurn({
      prompt: buildCodexImagePrompt(job, file, opts.style),
      provider: "codex",
      cwd: outDir,
      permissionMode: "bypassPermissions",
    });
    let buf: Buffer | null = null;
    try {
      buf = fs.readFileSync(file);
    } catch {
      buf = null;
    }
    const info = buf ? sniffImage(buf) : null;
    if (!buf || !info) {
      const detail = turn.errors[0] ?? "";
      return {
        ...failed(
          job,
          started,
          detail
            ? `Codex did not produce an image: ${detail}`
            : "Codex finished without saving an image. Check that it is installed and signed in (codex login).",
        ),
        ...(/usage limit|rate limit|quota/i.test(detail) ? { quotaExhausted: true } : {}),
      };
    }
    const wanted = job.size ? parseSize(job.size) : null;
    return {
      name: job.name,
      status: "ok",
      file,
      attempts: 1,
      durationMs: Date.now() - started,
      bytes: buf.length,
      width: info.width,
      height: info.height,
      format: info.format,
      ...(wanted && (wanted.width !== info.width || wanted.height !== info.height)
        ? { sizeMismatch: true }
        : {}),
    };
  } catch (err: unknown) {
    return failed(job, started, err instanceof Error ? err.message : String(err));
  }
}

/** The instruction for the coding model. Exported for tests. */
export function buildCodeImagePrompt(job: ImageJob, file: string, style?: string): string {
  const size = job.size ? parseSize(job.size) : null;
  const aspect = job.aspect ? parseAspect(job.aspect) : null;
  const lines = [
    "Create one image by writing and running a script. Do NOT use any AI image-generation tool or download images.",
    `Use Python with Pillow (pip install pillow if it is missing), or Node with a canvas library, and draw the image procedurally: shapes, gradients, noise, textures, hand-made-looking strokes.`,
    `Save the final image to exactly this path: ${file}`,
  ];
  const styleText = (job.style ?? style)?.trim();
  if (styleText) lines.push(`Art direction: ${styleText}`);
  lines.push(`Subject: ${job.prompt.trim()}`);
  if (size) lines.push(`Size: exactly ${size.width}x${size.height} pixels.`);
  else if (aspect) lines.push(`Aspect ratio ${aspect.w}:${aspect.h}, roughly 1024 px on the long side.`);
  else lines.push("Size: about 1024x1024 pixels.");
  lines.push("When the file exists, reply with just its path. Look at the result critically and fix obvious problems before finishing.");
  return lines.join("\n");
}

export async function generateCodeImage(
  rawJob: ImageJob,
  opts: ImageToolOptions,
): Promise<ImageResult> {
  const started = Date.now();
  const job: ImageJob = { ...rawJob, name: sanitizeName(rawJob.name) };
  const bad = validate(job);
  if (bad) return failed(job, started, bad);
  const outDir = path.resolve(opts.outDir);
  if (!opts.overwrite) {
    const existing = existingImageResult(job.name, outDir);
    if (existing) return { ...existing, durationMs: Date.now() - started };
  }
  fs.mkdirSync(outDir, { recursive: true });
  const ext = job.format === "jpg" ? "jpg" : "png";
  const file = path.join(outDir, `${job.name}.${ext}`);
  const provider = opts.codeModel?.provider ?? "claude";
  try {
    const turn = await runAdapterTurn({
      prompt: buildCodeImagePrompt(job, file, opts.style),
      provider,
      model: opts.codeModel?.model ?? undefined,
      cwd: outDir,
      permissionMode: "bypassPermissions",
    });
    let buf: Buffer | null = null;
    try {
      buf = fs.readFileSync(file);
    } catch {
      buf = null;
    }
    const info = buf ? sniffImage(buf) : null;
    if (!buf || !info) {
      return failed(
        job,
        started,
        turn.errors.length > 0
          ? `The code model did not produce an image: ${turn.errors[0]}`
          : "The code model finished without saving an image.",
      );
    }
    const wanted = job.size ? parseSize(job.size) : null;
    return {
      name: job.name,
      status: "ok",
      file,
      attempts: 1,
      durationMs: Date.now() - started,
      bytes: buf.length,
      width: info.width,
      height: info.height,
      format: info.format,
      ...(wanted && (wanted.width !== info.width || wanted.height !== info.height)
        ? { sizeMismatch: true }
        : {}),
    };
  } catch (err: unknown) {
    return failed(job, started, err instanceof Error ? err.message : String(err));
  }
}

/** Generates one image with whichever engine the user chose in Models → Image generation. */
export function generateImageWithTool(job: ImageJob, opts: ImageToolOptions): Promise<ImageResult> {
  switch (opts.tool) {
    case "chatgpt":
      return generateCodexImage(job, opts);
    case "code":
      return generateCodeImage(job, opts);
    default:
      return generateImage(job, opts);
  }
}
