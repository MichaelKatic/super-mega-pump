import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveSpawnTarget } from "../providers/claudeAdapter.js";
import { parseAspect, parseSize, sniffImage, type ImageInfo } from "./imageFile.js";
import { MAX_PROMPT_CHARS, sanitizeName, type ImageJob } from "./promptFile.js";

export type { ImageJob } from "./promptFile.js";

export interface AgyRunRequest {
  exe: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AgyRunResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

/** Spawns agy. Injectable so tests never touch the real CLI. */
export type AgyRunner = (req: AgyRunRequest) => Promise<AgyRunResult>;

export interface GenerateImageOptions {
  /** Directory the finished image is written to (created if missing). */
  outDir: string;
  /** agy executable, defaults to "agy" on PATH. */
  agyPath?: string;
  /** Optional agy --model override. */
  model?: string;
  /** Style direction prepended to the prompt unless the job has its own. */
  style?: string;
  /** Retries after the first attempt (default 2). */
  retries?: number;
  /** Per-attempt time limit (default 5 minutes). */
  timeoutMs?: number;
  /** Replace an existing output file instead of skipping (default false). */
  overwrite?: boolean;
  signal?: AbortSignal;
  runner?: AgyRunner;
  /** Delay before retry n (1-based). Overridable so tests don't sleep. */
  backoffMs?: (attempt: number) => number;
}

export type ImageStatus = "ok" | "exists" | "failed" | "not_run";

export interface ImageResult {
  name: string;
  status: ImageStatus;
  /** Absolute path of the final image (ok/exists). */
  file?: string;
  width?: number;
  height?: number;
  format?: ImageInfo["format"];
  bytes?: number;
  /** True when a requested size was given and the result differs from it. */
  sizeMismatch?: boolean;
  attempts: number;
  durationMs: number;
  error?: string;
  /** agy reported its quota/rate limit is exhausted; further jobs will fail too. */
  quotaExhausted?: boolean;
  conversationId?: string;
}

const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif"] as const;
const QUOTA_RE = /\b(quota|rate[- ]?limit|exhausted|resource_exhausted|429|usage limit)\b/i;

/** Finds an already-generated output for `name`, if any. */
export function findExistingImage(outDir: string, name: string): string | null {
  for (const ext of IMAGE_EXTS) {
    const candidate = path.join(outDir, `${name}.${ext}`);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // not present
    }
  }
  return null;
}

/**
 * Returns an "exists" result when `<name>.<ext>` is already in `outDir` and is a real
 * image. A zero-byte or corrupt leftover from an earlier crash does not count, so it is
 * regenerated instead of being trusted.
 */
export function existingImageResult(name: string, outDir: string): ImageResult | null {
  const file = findExistingImage(path.resolve(outDir), name);
  if (!file) return null;
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  const info = sniffImage(buf);
  if (!info) return null;
  return {
    name,
    status: "exists",
    attempts: 0,
    durationMs: 0,
    file,
    bytes: buf.length,
    width: info.width,
    height: info.height,
    format: info.format,
  };
}

/** The instruction handed to agy. Exported for tests and for previewing with --dry-run. */
export function buildImagePrompt(job: ImageJob, style?: string): string {
  const ext = job.format ?? "png";
  const lines: string[] = [
    "Generate exactly one image using your built-in image generation tool.",
    "",
  ];
  const styleText = (job.style ?? style)?.trim();
  if (styleText) lines.push(`Art direction (apply to the whole image): ${styleText}`);
  lines.push(`Subject: ${job.prompt.trim()}`);

  const aspect = job.aspect ? parseAspect(job.aspect) : null;
  if (aspect) lines.push(`Aspect ratio: ${aspect.w}:${aspect.h}.`);
  const size = job.size ? parseSize(job.size) : null;
  if (size) {
    lines.push(
      `Final size: exactly ${size.width}x${size.height} pixels. If the generated image has a different size, resize or crop it to exactly this.`,
    );
  }
  if (job.references?.length) {
    lines.push(
      "Use these existing images as references for style and subject consistency:",
      ...job.references.map((r) => `- ${r}`),
    );
  }
  lines.push(
    "",
    `Save the final image as "${sanitizeName(job.name)}.${ext}" in the current working directory.`,
    "Do not create any other files and do not save anywhere else.",
    "When done, reply with one short line giving the file name and its pixel dimensions.",
  );
  return lines.join("\n");
}

/** Default runner: spawns the real CLI without a shell and enforces a hard timeout. */
export const spawnAgy: AgyRunner = (req) =>
  new Promise<AgyRunResult>((resolve) => {
    const target = resolveSpawnTarget(req.exe);
    const child = spawn(target.command, [...target.prefixArgs, ...req.args], {
      cwd: req.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const cap = (s: string, chunk: Buffer) => (s.length > 1_000_000 ? s : s + chunk.toString("utf8"));
    child.stdout.on("data", (c: Buffer) => (stdout = cap(stdout, c)));
    child.stderr.on("data", (c: Buffer) => (stderr = cap(stderr, c)));

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, exitCode, timedOut });
    };
    const kill = () => {
      try {
        child.kill();
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, req.timeoutMs);
    const onAbort = () => kill();
    req.signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (err) => {
      stderr += `\n${err.message}`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });

interface AgyJson {
  status?: string;
  response?: string;
  conversation_id?: string;
}

function parseAgyJson(stdout: string): AgyJson | null {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith("{"));
  if (!line) return null;
  try {
    return JSON.parse(line) as AgyJson;
  } catch {
    return null;
  }
}

/** Picks the generated image out of the scratch dir: exact name match first, else the largest valid image. */
function pickOutput(
  workDir: string,
  name: string,
): { file: string; info: ImageInfo; bytes: number } | null {
  let best: { file: string; info: ImageInfo; bytes: number; named: boolean } | null = null;
  for (const entry of fs.readdirSync(workDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(workDir, entry.name);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(file);
    } catch {
      continue;
    }
    const info = sniffImage(buf);
    if (!info) continue;
    const named = path.parse(entry.name).name === name;
    if (!best || (named && !best.named) || (named === best.named && buf.length > best.bytes)) {
      best = { file, info, bytes: buf.length, named };
    }
  }
  return best ? { file: best.file, info: best.info, bytes: best.bytes } : null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Generates one image with Nano Banana through the Antigravity CLI (`agy --print`),
 * using the user's existing Antigravity login. The agent writes into a throwaway scratch
 * dir; only a file that really is an image is moved into `outDir`, so a refusal or a
 * half-finished run can never leave junk behind.
 */
export async function generateImage(
  rawJob: ImageJob,
  opts: GenerateImageOptions,
): Promise<ImageResult> {
  const started = Date.now();
  const job: ImageJob = { ...rawJob, name: sanitizeName(rawJob.name) };
  const done = (r: Omit<ImageResult, "name" | "durationMs">): ImageResult => ({
    name: job.name,
    durationMs: Date.now() - started,
    ...r,
  });

  if (!job.prompt?.trim()) return done({ status: "failed", attempts: 0, error: "Empty prompt." });
  if (job.prompt.length > MAX_PROMPT_CHARS) {
    return done({
      status: "failed",
      attempts: 0,
      error: `Prompt exceeds ${MAX_PROMPT_CHARS} characters.`,
    });
  }
  if (job.size && !parseSize(job.size)) {
    return done({ status: "failed", attempts: 0, error: `Invalid size "${job.size}" (use WIDTHxHEIGHT).` });
  }
  if (job.aspect && !parseAspect(job.aspect)) {
    return done({ status: "failed", attempts: 0, error: `Invalid aspect "${job.aspect}" (use W:H).` });
  }
  for (const ref of job.references ?? []) {
    if (!fs.existsSync(ref)) {
      return done({ status: "failed", attempts: 0, error: `Reference image not found: ${ref}` });
    }
  }

  const outDir = path.resolve(opts.outDir);
  if (!opts.overwrite) {
    const existing = existingImageResult(job.name, outDir);
    if (existing) return { ...existing, durationMs: Date.now() - started };
  }

  const runner = opts.runner ?? spawnAgy;
  const maxAttempts = Math.max(1, (opts.retries ?? 2) + 1);
  const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
  const backoff = opts.backoffMs ?? ((n: number) => 3000 * n);
  const prompt = buildImagePrompt(job, opts.style);
  const refDirs = [...new Set((job.references ?? []).map((r) => path.dirname(path.resolve(r))))];

  let lastError = "agy produced no image.";
  let attempts = 0;
  let conversationId: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (opts.signal?.aborted) {
      return done({ status: "not_run", attempts, error: "Cancelled." });
    }
    attempts = attempt;
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "smp-imagegen-"));
    try {
      const args = [
        "--print",
        prompt,
        "--dangerously-skip-permissions",
        "--output-format",
        "json",
        "--print-timeout",
        `${Math.ceil(timeoutMs / 1000)}s`,
        ...(opts.model ? ["--model", opts.model] : []),
        ...refDirs.flatMap((d) => ["--add-dir", d]),
      ];
      const run = await runner({
        exe: opts.agyPath ?? "agy",
        args,
        cwd: workDir,
        // agy enforces --print-timeout itself; ours is the backstop for a hung process.
        timeoutMs: timeoutMs + 30_000,
        signal: opts.signal,
      });
      const parsed = parseAgyJson(run.stdout);
      conversationId = parsed?.conversation_id || conversationId;

      const picked = pickOutput(workDir, job.name);
      if (picked) {
        fs.mkdirSync(outDir, { recursive: true });
        const finalPath = path.join(outDir, `${job.name}.${picked.info.ext}`);
        // Overwrite may have to replace a file with a different extension.
        if (opts.overwrite) {
          for (const ext of IMAGE_EXTS) {
            const stale = path.join(outDir, `${job.name}.${ext}`);
            if (stale !== finalPath) fs.rmSync(stale, { force: true });
          }
        }
        // copy + delete, not rename: the scratch dir may be on another drive.
        fs.copyFileSync(picked.file, finalPath);
        const want = job.size ? parseSize(job.size) : null;
        return done({
          status: "ok",
          attempts,
          file: finalPath,
          width: picked.info.width,
          height: picked.info.height,
          format: picked.info.format,
          bytes: picked.bytes,
          ...(want && (want.width !== picked.info.width || want.height !== picked.info.height)
            ? { sizeMismatch: true }
            : {}),
          ...(conversationId ? { conversationId } : {}),
        });
      }

      const text = `${parsed?.response ?? ""}\n${run.stderr}`.trim();
      if (QUOTA_RE.test(text)) {
        return done({
          status: "failed",
          attempts,
          quotaExhausted: true,
          error: `Antigravity quota/rate limit reached: ${text.slice(0, 300)}`,
          ...(conversationId ? { conversationId } : {}),
        });
      }
      lastError = run.timedOut
        ? `agy timed out after ${Math.round(timeoutMs / 1000)}s.`
        : text
          ? `agy returned no image: ${text.slice(0, 300)}`
          : `agy returned no image (exit ${run.exitCode ?? "none"}).`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }

    if (attempt < maxAttempts) await sleep(backoff(attempt), opts.signal);
  }

  return done({
    status: "failed",
    attempts,
    error: lastError,
    ...(conversationId ? { conversationId } : {}),
  });
}
