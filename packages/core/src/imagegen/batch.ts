import fs from "node:fs";
import path from "node:path";
import { fetchAgyUsage } from "../models/planUsage.js";
import {
  existingImageResult,
  generateImage,
  type GenerateImageOptions,
  type ImageJob,
  type ImageResult,
} from "./imageGen.js";
import { dedupeNames } from "./promptFile.js";

export const MAX_BATCH_CONCURRENCY = 4;
export const DEFAULT_MIN_QUOTA_PCT = 5;
const QUOTA_CACHE_MS = 60_000;

export interface QuotaSnapshot {
  /** Lowest "remaining %" across the Gemini limits (5-hour and weekly). */
  remainingPct: number;
  /** Human label of the tightest limit, e.g. "Gemini Models (5-hour)". */
  limit: string;
  resetsAt?: number | null;
}

/** Reads agy's Gemini quota. Returns null when it can't be determined (the batch then proceeds). */
export async function getImageQuota(agyPath = "agy"): Promise<QuotaSnapshot | null> {
  const usage = await fetchAgyUsage(agyPath).catch(() => null);
  if (!usage || usage.status !== "live") return null;
  // Image generation is a Gemini feature; the Claude/GPT group is irrelevant to it.
  const gemini = usage.limits.filter((l) => /gemini/i.test(l.label));
  const limits = gemini.length ? gemini : usage.limits;
  if (!limits.length) return null;
  let tightest = limits[0]!;
  for (const l of limits) if (l.usedPct > tightest.usedPct) tightest = l;
  return {
    remainingPct: Math.round((100 - tightest.usedPct) * 10) / 10,
    limit: tightest.label,
    resetsAt: tightest.resetsAt ?? null,
  };
}

export interface BatchOptions extends GenerateImageOptions {
  /** Parallel agy runs (default 2, max 4). */
  concurrency?: number;
  /** Stop starting new jobs when remaining quota falls below this percent (default 5; 0 disables). */
  minQuotaPct?: number;
  /** Injectable quota source for tests. */
  getQuota?: () => Promise<QuotaSnapshot | null>;
  /** Called after each job settles (including skipped ones). */
  onResult?: (result: ImageResult, done: number, total: number) => void;
  /** Called when the batch halts early. */
  onHalt?: (reason: string) => void;
  /** Writes `<outDir>/manifest.json` after every job (default true). */
  writeManifest?: boolean;
  /**
   * Generates one image with something other than agy (OpenAI, a coding model). When set, the
   * Antigravity quota checks are skipped.
   */
  generate?: (job: ImageJob) => Promise<ImageResult>;
}

export interface BatchSummary {
  total: number;
  ok: number;
  exists: number;
  failed: number;
  notRun: number;
  /** Why the batch stopped early, if it did. */
  halted?: string;
  results: ImageResult[];
  manifestPath?: string;
  durationMs: number;
}

export function manifestPathFor(outDir: string): string {
  return path.join(path.resolve(outDir), "manifest.json");
}

function writeManifest(file: string, results: ImageResult[], jobs: ImageJob[]): void {
  const byName = new Map(jobs.map((j) => [j.name, j]));
  const body = {
    updatedAt: new Date().toISOString(),
    images: results.map((r) => ({
      ...r,
      file: r.file ? path.basename(r.file) : undefined,
      prompt: byName.get(r.name)?.prompt,
    })),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Write-then-rename so a crash mid-write can't corrupt the resume record.
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2));
  fs.renameSync(tmp, file);
}

/**
 * Runs many image jobs with bounded parallelism. Safe to re-run: finished images are
 * detected on disk and skipped, so an interrupted overnight run just picks up where it
 * stopped. Stops dispatching when Antigravity quota gets low or is exhausted, so a big
 * batch can't burn the whole weekly allowance.
 */
export async function runImageBatch(
  inputJobs: ImageJob[],
  opts: BatchOptions,
): Promise<BatchSummary> {
  const started = Date.now();
  const jobs = dedupeNames(inputJobs);
  const concurrency = Math.min(MAX_BATCH_CONCURRENCY, Math.max(1, Math.floor(opts.concurrency ?? 2)));
  const minQuota = opts.minQuotaPct ?? DEFAULT_MIN_QUOTA_PCT;
  const getQuota = opts.getQuota ?? (() => getImageQuota(opts.agyPath));
  const manifestFile = opts.writeManifest === false ? undefined : manifestPathFor(opts.outDir);

  const results: ImageResult[] = new Array<ImageResult>(jobs.length);
  let next = 0;
  let settled = 0;
  let halted: string | undefined;
  let quotaCache: { at: number; snap: QuotaSnapshot | null } | null = null;

  const record = (index: number, result: ImageResult) => {
    results[index] = result;
    settled++;
    if (manifestFile) {
      writeManifest(
        manifestFile,
        results.filter((r): r is ImageResult => Boolean(r)),
        jobs,
      );
    }
    opts.onResult?.(result, settled, jobs.length);
  };

  const quotaLow = async (): Promise<string | null> => {
    if (minQuota <= 0) return null;
    if (!quotaCache || Date.now() - quotaCache.at > QUOTA_CACHE_MS) {
      quotaCache = { at: Date.now(), snap: await getQuota().catch(() => null) };
    }
    const snap = quotaCache.snap;
    if (snap && snap.remainingPct < minQuota) {
      return `Antigravity quota low: ${snap.remainingPct}% left on ${snap.limit} (minimum ${minQuota}%).`;
    }
    return null;
  };

  const worker = async () => {
    for (;;) {
      if (halted || opts.signal?.aborted) return;
      const index = next++;
      if (index >= jobs.length) return;
      const job = jobs[index]!;

      // Existing outputs need no quota; settle them without a quota check.
      const result = await (async (): Promise<ImageResult> => {
        const existing = opts.overwrite ? null : existingImageResult(job.name, opts.outDir);
        if (existing) return existing;

        const low = opts.generate ? null : await quotaLow();
        if (low) {
          halted ??= low;
          opts.onHalt?.(low);
          return { name: job.name, status: "not_run", attempts: 0, durationMs: 0, error: low };
        }
        const res = await (opts.generate ? opts.generate(job) : generateImage(job, opts));
        if (res.quotaExhausted) {
          halted ??= res.error ?? "Antigravity quota exhausted.";
          opts.onHalt?.(halted);
        }
        // A finished image consumed quota, so re-read it next time instead of trusting the cache.
        quotaCache = null;
        return res;
      })();
      record(index, result);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length || 1) }, worker));

  // Anything never picked up (halt or abort) is reported, not silently dropped.
  const why = halted ?? (opts.signal?.aborted ? "Cancelled." : undefined);
  for (let i = 0; i < jobs.length; i++) {
    if (!results[i]) {
      results[i] = {
        name: jobs[i]!.name,
        status: "not_run",
        attempts: 0,
        durationMs: 0,
        error: why ?? "Not run.",
      };
    }
  }
  if (manifestFile) writeManifest(manifestFile, results, jobs);

  const count = (s: ImageResult["status"]) => results.filter((r) => r.status === s).length;
  return {
    total: jobs.length,
    ok: count("ok"),
    exists: count("exists"),
    failed: count("failed"),
    notRun: count("not_run"),
    ...(why ? { halted: why } : {}),
    results,
    ...(manifestFile ? { manifestPath: manifestFile } : {}),
    durationMs: Date.now() - started,
  };
}
