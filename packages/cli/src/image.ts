import fs from "node:fs";
import path from "node:path";
import {
  buildImagePrompt,
  generateImage,
  getImageQuota,
  manifestPathFor,
  parsePromptFile,
  runImageBatch,
  sanitizeName,
  slugFromPrompt,
  type ImageJob,
  type ImageResult,
} from "@pump/core";
import type { ImageCommand, ImageFlags } from "./args.js";

export const IMAGE_HELP = `smp image — generate images with Nano Banana through your Antigravity login

Usage:
  smp image "<prompt>" [options]       Generate one image
  smp image batch <file> [options]     Generate many (resumable, quota-aware)
  smp image quota [--json]             Show remaining Antigravity Gemini quota

Options:
  --out, -o <dir>        Output directory (default ./generated-images)
  --name, -n <name>      Output file name without extension (single image)
  --aspect <W:H>         Aspect ratio, e.g. 16:9
  --size <WxH>           Exact pixel size, e.g. 512x512 (agent resizes/crops)
  --format <png|jpg>     Requested format (default png)
  --ref <image>          Reference image for style/subject (repeatable)
  --style <text>         Art direction applied to every image
  --model, -m <id>       agy model override (see \`agy models\`)
  --overwrite            Regenerate even if the output file exists
  --retries <n>          Retries per image after the first attempt (default 2)
  --timeout <seconds>    Per-attempt limit (default 300)
  --json                 Machine-readable output

Batch options:
  --concurrency, -c <n>  Parallel runs, 1-4 (default 2)
  --min-quota <pct>      Stop when remaining quota drops below this (default 5, 0 = off)
  --dry-run              Print the jobs and prompts without generating

Batch file formats:
  .json    ["prompt", {"name","prompt","aspect","size","format","references","style"}, ...]
           or {"style": "...", "defaults": {...}, "jobs": [...]}
  .jsonl   one prompt or object per line
  .txt     one prompt per line; "name | prompt" names it; "#" comments;
           "style: ..." on the first line sets a shared style

Re-running a batch skips images that already exist, so an interrupted run resumes.
Results are recorded in <out>/manifest.json.
`;

function out(text: string): void {
  process.stdout.write(text);
}
function err(text: string): void {
  process.stderr.write(text);
}

function fmtBytes(n: number | undefined): string {
  if (n === undefined) return "";
  return n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`;
}

function describeResult(r: ImageResult): string {
  const dims = r.width && r.height ? ` ${r.width}x${r.height}` : "";
  switch (r.status) {
    case "ok":
      return `ok      ${r.name}${dims} ${fmtBytes(r.bytes)}${r.sizeMismatch ? "  (size differs from request)" : ""}  ${Math.round(r.durationMs / 1000)}s`;
    case "exists":
      return `exists  ${r.name}${dims}  (skipped)`;
    case "failed":
      return `FAILED  ${r.name}  ${r.error ?? ""}`;
    default:
      return `not run ${r.name}  ${r.error ?? ""}`;
  }
}

function commonOptions(flags: ImageFlags, outDir: string) {
  return {
    outDir,
    ...(flags.model ? { model: flags.model } : {}),
    ...(flags.style ? { style: flags.style } : {}),
    ...(flags.retries !== undefined ? { retries: Math.max(0, flags.retries) } : {}),
    ...(flags.timeoutSec ? { timeoutMs: flags.timeoutSec * 1000 } : {}),
    overwrite: flags.overwrite,
  };
}

/** Runs `smp image ...` and returns the process exit code. */
export async function runImageCommand(cmd: ImageCommand): Promise<number> {
  const { flags } = cmd;
  const outDir = path.resolve(flags.outDir ?? "generated-images");

  if (cmd.action === "help") {
    out(IMAGE_HELP);
    return 0;
  }

  if (cmd.action === "quota") {
    const quota = await getImageQuota();
    if (flags.json) {
      out(JSON.stringify({ quota }, null, 2) + "\n");
    } else if (!quota) {
      out("Could not read Antigravity quota. Is `agy` installed and signed in (`agy login`)?\n");
    } else {
      const reset = quota.resetsAt ? `, resets ${new Date(quota.resetsAt).toLocaleString()}` : "";
      out(`${quota.remainingPct}% remaining on ${quota.limit}${reset}\n`);
    }
    return quota ? 0 : 1;
  }

  if (cmd.action === "generate") {
    const prompt = cmd.prompt?.trim();
    if (!prompt) {
      err('smp image: no prompt. Usage: smp image "<prompt>" [options]  (see `smp image --help`)\n');
      return 2;
    }
    const job: ImageJob = {
      name: sanitizeName(flags.name ?? slugFromPrompt(prompt)),
      prompt,
      ...(flags.aspect ? { aspect: flags.aspect } : {}),
      ...(flags.size ? { size: flags.size } : {}),
      ...(flags.format ? { format: flags.format } : {}),
      ...(flags.references.length
        ? { references: flags.references.map((r) => path.resolve(r)) }
        : {}),
    };
    if (flags.dryRun) {
      out(buildImagePrompt(job, flags.style) + "\n");
      return 0;
    }
    const result = await generateImage(job, commonOptions(flags, outDir));
    if (flags.json) out(JSON.stringify(result, null, 2) + "\n");
    else if (result.status === "failed") err(`smp image: ${result.error}\n`);
    else out(`${result.file}\n`);
    return result.status === "ok" || result.status === "exists" ? 0 : 1;
  }

  // batch
  if (!cmd.file) {
    err("smp image batch: missing prompt file. Usage: smp image batch <file> [options]\n");
    return 2;
  }
  const file = path.resolve(cmd.file);
  let parsed;
  try {
    parsed = parsePromptFile(fs.readFileSync(file, "utf8"), file, path.dirname(file));
  } catch (e) {
    err(`smp image batch: ${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  if (!parsed.jobs.length) {
    err("smp image batch: the file contains no prompts.\n");
    return 2;
  }
  // CLI flags fill in only what the file leaves unspecified.
  const style = flags.style ?? parsed.style;
  const jobs = parsed.jobs.map((j) => ({
    ...j,
    ...(!j.aspect && flags.aspect ? { aspect: flags.aspect } : {}),
    ...(!j.size && flags.size ? { size: flags.size } : {}),
    ...(!j.format && flags.format ? { format: flags.format } : {}),
  }));

  if (flags.dryRun) {
    if (flags.json) out(JSON.stringify({ outDir, style, jobs }, null, 2) + "\n");
    else {
      out(`${jobs.length} image(s) -> ${outDir}\n`);
      for (const j of jobs) out(`  ${j.name}: ${j.prompt}\n`);
    }
    return 0;
  }

  if (!flags.json) out(`Generating ${jobs.length} image(s) into ${outDir}\n`);
  const summary = await runImageBatch(jobs, {
    ...commonOptions(flags, outDir),
    ...(style ? { style } : {}),
    concurrency: flags.concurrency,
    minQuotaPct: flags.minQuotaPct,
    onResult: (r, done, total) => {
      if (!flags.json) out(`[${done}/${total}] ${describeResult(r)}\n`);
    },
  });

  if (flags.json) {
    out(JSON.stringify(summary, null, 2) + "\n");
  } else {
    out(
      `\nDone in ${Math.round(summary.durationMs / 1000)}s: ${summary.ok} generated, ${summary.exists} already existed, ${summary.failed} failed, ${summary.notRun} not run.\n`,
    );
    if (summary.halted) out(`Stopped early: ${summary.halted}\n`);
    if (summary.failed || summary.notRun) {
      out(`Re-run the same command to retry only what's missing.\n`);
    }
    out(`Manifest: ${summary.manifestPath ?? manifestPathFor(outDir)}\n`);
  }
  return summary.failed || summary.notRun ? 1 : 0;
}
