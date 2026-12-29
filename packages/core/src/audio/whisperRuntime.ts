import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Pinned whisper.cpp release that ships Windows CPU binaries. */
export const WHISPER_CPP_TAG = "b5907";
const WHISPER_CPP_WIN_ZIP = `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_CPP_TAG}/whisper-bin-x64.zip`;
const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export interface WhisperModelInfo {
  id: string;
  label: string;
  sizeMb: number;
  description: string;
}

export const WHISPER_MODELS: WhisperModelInfo[] = [
  {
    id: "tiny.en",
    label: "Tiny (English)",
    sizeMb: 75,
    description: "Fastest, least accurate. Fine for short commands.",
  },
  {
    id: "base.en",
    label: "Base (English)",
    sizeMb: 148,
    description: "Fast and decent. ~9% word error rate in our clean-audio bench.",
  },
  {
    id: "small.en",
    label: "Small (English)",
    sizeMb: 488,
    description: "Recommended: noticeably better with technical terms and names.",
  },
  {
    id: "large-v3-turbo-q5_0",
    label: "Large v3 Turbo (quantized)",
    sizeMb: 574,
    description: "Most accurate and multilingual; slower on CPU.",
  },
];

export const DEFAULT_WHISPER_MODEL = "small.en";

export function isKnownWhisperModel(id: string): boolean {
  return WHISPER_MODELS.some((m) => m.id === id);
}

export function whisperRoot(homeDir: string): string {
  return path.join(homeDir, "whisper");
}

export function modelFilePath(homeDir: string, modelId: string): string {
  return path.join(whisperRoot(homeDir), "models", `ggml-${modelId}.bin`);
}

function binDir(homeDir: string): string {
  return path.join(whisperRoot(homeDir), "bin", WHISPER_CPP_TAG);
}

/** Path of the managed whisper-cli binary, if installed. */
export function managedBinaryPath(homeDir: string): string | null {
  const exe = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const direct = path.join(binDir(homeDir), exe);
  if (fs.existsSync(direct)) return direct;
  // Release zips nest binaries under a `Release` folder
  const nested = path.join(binDir(homeDir), "Release", exe);
  return fs.existsSync(nested) ? nested : null;
}

/** Whether this platform can auto-download a whisper.cpp binary. */
export function canAutoInstallRuntime(): boolean {
  return process.platform === "win32" && process.arch === "x64";
}

export interface WhisperDownloadState {
  state: "idle" | "downloading" | "error";
  /** What is currently being fetched. */
  item?: string;
  percent?: number;
  error?: string;
}

let download: WhisperDownloadState = { state: "idle" };
let inFlight: Promise<void> | null = null;

export function getDownloadState(): WhisperDownloadState {
  return { ...download };
}

async function fetchToFile(
  url: string,
  dest: string,
  onPercent: (pct: number) => void,
): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.part`;
  const resp = await fetch(url, { redirect: "follow" });
  if (!resp.ok || !resp.body) {
    throw new Error(`Download failed (${resp.status}) for ${url}`);
  }
  const total = Number(resp.headers.get("content-length") ?? 0);
  let received = 0;
  const source = Readable.fromWeb(resp.body as never);
  source.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (total > 0) onPercent(Math.min(99, Math.round((received / total) * 100)));
  });
  await pipeline(source, fs.createWriteStream(tmp));
  fs.renameSync(tmp, dest);
}

async function installRuntime(homeDir: string): Promise<void> {
  if (managedBinaryPath(homeDir)) return;
  if (!canAutoInstallRuntime()) {
    throw new Error(
      "Automatic Whisper install is Windows-only. Install `whisper-cli` (whisper.cpp) and put it on PATH.",
    );
  }
  const dir = binDir(homeDir);
  const zip = path.join(whisperRoot(homeDir), `whisper-${WHISPER_CPP_TAG}.zip`);
  download = { state: "downloading", item: "Whisper engine", percent: 0 };
  await fetchToFile(WHISPER_CPP_WIN_ZIP, zip, (percent) => {
    download = { state: "downloading", item: "Whisper engine", percent };
  });
  fs.mkdirSync(dir, { recursive: true });
  // Expand-Archive is always present on Windows (PATH `tar` may be GNU tar from Git Bash)
  await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Expand-Archive -LiteralPath $env:PUMP_ZIP -DestinationPath $env:PUMP_DEST -Force",
    ],
    { windowsHide: true, env: { ...process.env, PUMP_ZIP: zip, PUMP_DEST: dir } },
  );
  fs.rmSync(zip, { force: true });
  if (!managedBinaryPath(homeDir)) {
    throw new Error("Whisper engine archive did not contain whisper-cli.");
  }
}

async function installModel(homeDir: string, modelId: string): Promise<void> {
  const dest = modelFilePath(homeDir, modelId);
  if (fs.existsSync(dest)) return;
  const info = WHISPER_MODELS.find((m) => m.id === modelId);
  const item = `${info?.label ?? modelId} model (${info?.sizeMb ?? "?"} MB)`;
  download = { state: "downloading", item, percent: 0 };
  await fetchToFile(`${MODEL_BASE_URL}/ggml-${modelId}.bin`, dest, (percent) => {
    download = { state: "downloading", item, percent };
  });
}

/**
 * Starts (or joins) a background download of the engine + model. Resolves when
 * finished; failures land in `getDownloadState()` and reject.
 */
export function ensureWhisperInstalled(homeDir: string, modelId: string): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      await installRuntime(homeDir);
      await installModel(homeDir, modelId);
      download = { state: "idle" };
    } catch (err: unknown) {
      download = {
        state: "error",
        error: err instanceof Error ? err.message : String(err),
      };
      throw err;
    } finally {
      inFlight = null;
    }
  })();
  // Callers that fire-and-forget must not trigger unhandled rejections
  inFlight.catch(() => {});
  return inFlight;
}

export interface WhisperStatus {
  runtimeInstalled: boolean;
  canAutoInstall: boolean;
  installedModels: string[];
  download: WhisperDownloadState;
}

export function getWhisperStatus(homeDir: string): WhisperStatus {
  return {
    runtimeInstalled: managedBinaryPath(homeDir) !== null,
    canAutoInstall: canAutoInstallRuntime(),
    installedModels: WHISPER_MODELS.filter((m) =>
      fs.existsSync(modelFilePath(homeDir, m.id)),
    ).map((m) => m.id),
    download: getDownloadState(),
  };
}

/** Removes `[BLANK_AUDIO]`-style markers and tidies whitespace in whisper-cli output. */
export function cleanWhisperOutput(stdout: string): string {
  return stdout
    // Sound/silence annotations in any case: [no speech detected], [ Pause ], [MUSIC] ...
    .replace(/\[[^\]\n]{0,60}\]/g, " ")
    // (water rushing), (laughs), (silence) ...
    .replace(/\((?:[^()\n\d]{0,40})\)/g, " ")
    // *music*, ♪ lyrics ♪
    .replace(/\*[^*\n]{0,40}\*/g, " ")
    .replace(/[♪♫]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function runWhisperCli(options: {
  binary: string;
  model: string;
  wavFile: string;
  prompt?: string;
  english: boolean;
  /**
   * Live-preview mode: greedy decoding and an audio context sized to the clip instead of the
   * default 30 s. About 3x faster at a small accuracy cost; the final pass does not use it.
   */
  fast?: boolean;
}): Promise<string> {
  const cores = process.env.NUMBER_OF_PROCESSORS ? Number(process.env.NUMBER_OF_PROCESSORS) : 4;
  const threads = Math.max(2, Math.min(8, options.fast ? cores : Math.floor(cores / 2) || 4));
  const args = ["-m", options.model, "-f", options.wavFile, "-nt", "-np", "-t", String(threads)];
  if (options.fast) {
    // 16 kHz mono 16-bit WAV: 32,000 bytes per second after the 44-byte header.
    const seconds = Math.max(1, (fs.statSync(options.wavFile).size - 44) / 32000);
    const audioCtx = Math.min(1500, Math.max(256, Math.ceil(seconds * 50) + 100));
    args.push("-bs", "1", "-bo", "1", "-ac", String(audioCtx));
  }
  if (options.english) args.push("-l", "en");
  if (options.prompt) args.push("--prompt", options.prompt);
  const { stdout } = await execFileAsync(options.binary, args, {
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return cleanWhisperOutput(stdout);
}
