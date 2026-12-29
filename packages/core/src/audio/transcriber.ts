import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { AudioTranscriptionResult } from "@pump/shared";
import { findExecutable } from "../providers/claudeAdapter.js";
import {
  canAutoInstallRuntime,
  DEFAULT_WHISPER_MODEL,
  ensureWhisperInstalled,
  managedBinaryPath,
  modelFilePath,
  runWhisperCli,
} from "./whisperRuntime.js";

const execFileAsync = promisify(execFile);

function extFromMime(mimeType: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes("wav")) return "wav";
  if (m.includes("mp3") || m.includes("mpeg")) return "mp3";
  if (m.includes("mp4") || m.includes("m4a")) return "m4a";
  if (m.includes("ogg")) return "ogg";
  return "webm";
}

export async function transcribeAudioBuffer(options: {
  audioBase64: string;
  mimeType: string;
  tmpDir: string;
  /** Pump home dir; managed Whisper engine + models live under it. */
  homeDir?: string;
  openAiApiKey?: string | null;
  whisperModel?: string;
  /** Vocabulary hint that biases Whisper toward project terms. */
  prompt?: string;
  /** Live preview: use the fast decoding settings. */
  fast?: boolean;
  /** Don't start model downloads (used for live previews). */
  noAutoInstall?: boolean;
}): Promise<AudioTranscriptionResult> {
  fs.mkdirSync(options.tmpDir, { recursive: true });
  const id = crypto.randomUUID().slice(0, 8);
  const ext = extFromMime(options.mimeType);
  const audioFile = path.join(options.tmpDir, `audio-${id}.${ext}`);
  const outDir = path.join(options.tmpDir, `out-${id}`);

  try {
    const buf = Buffer.from(options.audioBase64, "base64");
    if (buf.length < 256) {
      return {
        text: "",
        engine: "none",
        warning: "No audio recorded (recording was empty or too short).",
      };
    }
    fs.writeFileSync(audioFile, buf);

    // 0. Managed whisper.cpp (auto-downloaded, free, offline). Expects 16 kHz WAV.
    if (options.homeDir) {
      const modelId = options.whisperModel ?? DEFAULT_WHISPER_MODEL;
      const binary = managedBinaryPath(options.homeDir);
      const modelPath = modelFilePath(options.homeDir, modelId);
      if (binary && fs.existsSync(modelPath)) {
        if (ext !== "wav") {
          return {
            text: "",
            engine: "local_whisper",
            warning: "Local Whisper needs WAV audio; the recording was not converted.",
          };
        }
        try {
          const text = await runWhisperCli({
            binary,
            model: modelPath,
            wavFile: audioFile,
            prompt: options.prompt,
            english: modelId.endsWith(".en"),
            // The shortcut decoding settings make small and larger models loop and add words
            // (57% WER measured on small.en), so they are only used with tiny/base.
            fast: options.fast && /^(tiny|base)/.test(modelId),
          });
          return { text, engine: "local_whisper", model: modelId };
        } catch (err: unknown) {
          return {
            text: "",
            engine: "local_whisper",
            warning:
              err instanceof Error
                ? `Whisper failed: ${err.message.slice(0, 160)}`
                : "Whisper failed.",
          };
        }
      }
      if (!options.noAutoInstall && canAutoInstallRuntime() && !(await findExecutable("whisper-cli"))) {
        void ensureWhisperInstalled(options.homeDir, modelId).catch(() => {});
        const apiKey = options.openAiApiKey ?? process.env.OPENAI_API_KEY;
        if (!apiKey) {
          return {
            text: "",
            engine: "none",
            downloading: true,
            warning:
              "Downloading the free local Whisper speech model (one-time). Try again in a minute; progress is under Models → Voice dictation.",
          };
        }
      }
    }

    // 1. Offline local Whisper CLI (`whisper` or `whisper-cli`)
    const whisperExe =
      (await findExecutable("whisper")) ??
      (await findExecutable("whisper-cli"));

    if (whisperExe) {
      fs.mkdirSync(outDir, { recursive: true });
      const isWhisperCpp = whisperExe.toLowerCase().includes("whisper-cli");
      try {
        if (isWhisperCpp) {
          const { stdout } = await execFileAsync(
            whisperExe,
            ["-f", audioFile, "-nt"],
            { timeout: 60_000, windowsHide: true },
          );
          return {
            text: stdout.trim(),
            engine: "local_whisper",
          };
        }

        await execFileAsync(
          whisperExe,
          [
            audioFile,
            "--model",
            "base",
            "--output_format",
            "txt",
            "--output_dir",
            outDir,
          ],
          { timeout: 90_000, windowsHide: true },
        );
        const txtFile = path.join(outDir, `audio-${id}.txt`);
        const text = fs.existsSync(txtFile)
          ? fs.readFileSync(txtFile, "utf8").trim()
          : "";
        return { text, engine: "local_whisper" };
      } catch (err: unknown) {
        return {
          text: "",
          engine: "local_whisper",
          warning:
            err instanceof Error
              ? `Local Whisper could not decode audio: ${err.message.slice(0, 160)}`
              : "Local Whisper could not decode audio.",
        };
      }
    }

    // 2. OpenAI Audio Transcription API (if API key configured)
    const apiKey = options.openAiApiKey ?? process.env.OPENAI_API_KEY;
    if (apiKey) {
      const form = new FormData();
      const blob = new Blob([buf], { type: options.mimeType || "audio/webm" });
      form.append("file", blob, `audio.${ext}`);
      form.append("model", "gpt-4o-mini-transcribe");

      const resp = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(25_000),
      });
      if (!resp.ok) {
        const errText = await resp.text();
        return {
          text: "",
          engine: "openai_api",
          warning: `Transcription API error (${resp.status}): ${errText.slice(0, 200)}`,
        };
      }
      const data = (await resp.json()) as { text?: string };
      return {
        text: (data.text ?? "").trim(),
        engine: "openai_api",
      };
    }

    return {
      text: "",
      engine: "none",
      warning:
        "No local Whisper CLI (`whisper` / `whisper-cli`) or `OPENAI_API_KEY` detected. Install Whisper locally for 100% offline transcription, or use live browser speech dictation.",
    };
  } finally {
    fs.rmSync(audioFile, { force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
