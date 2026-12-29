import type {
  AudioTranscriptionResult,
  DictationCleanupMode,
  DictationSettings,
  DictationStatus,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import type { ModelRoutingManager } from "../models/modelRouter.js";
import { transcribeAudioBuffer } from "./transcriber.js";
import { applySpokenPunctuation } from "./spokenPunctuation.js";
import {
  cleanupTranscript,
  extractVocabulary,
  parseCustomWords,
} from "./transcriptCleanup.js";
import {
  DEFAULT_WHISPER_MODEL,
  ensureWhisperInstalled,
  getWhisperStatus,
  isKnownWhisperModel,
  WHISPER_MODELS,
} from "./whisperRuntime.js";

const KEY_MODEL = "dictation.whisperModel";
const KEY_CLEANUP = "dictation.cleanup";
const KEY_WORDS = "dictation.customWords";

const CLEANUP_MODES: DictationCleanupMode[] = ["off", "smart", "ai"];

export function getDictationSettings(store: PumpStore): DictationSettings {
  const model = store.getSetting(KEY_MODEL);
  const cleanup = store.getSetting(KEY_CLEANUP);
  return {
    whisperModel: model && isKnownWhisperModel(model) ? model : DEFAULT_WHISPER_MODEL,
    cleanup: CLEANUP_MODES.includes(cleanup as DictationCleanupMode)
      ? (cleanup as DictationCleanupMode)
      : "smart",
    customWords: store.getSetting(KEY_WORDS) ?? "",
  };
}

export function setDictationSettings(
  store: PumpStore,
  patch: Partial<DictationSettings>,
): DictationSettings {
  if (patch.whisperModel && isKnownWhisperModel(patch.whisperModel)) {
    store.setSetting(KEY_MODEL, patch.whisperModel);
  }
  if (patch.cleanup && CLEANUP_MODES.includes(patch.cleanup)) {
    store.setSetting(KEY_CLEANUP, patch.cleanup);
  }
  if (typeof patch.customWords === "string") {
    store.setSetting(KEY_WORDS, patch.customWords.slice(0, 4000));
  }
  return getDictationSettings(store);
}

export function getDictationStatus(
  store: PumpStore,
  homeDir: string,
  router: ModelRoutingManager,
): DictationStatus {
  const ws = getWhisperStatus(homeDir);
  return {
    settings: getDictationSettings(store),
    models: WHISPER_MODELS.map((m) => ({ ...m, installed: ws.installedModels.includes(m.id) })),
    runtimeInstalled: ws.runtimeInstalled,
    canAutoInstall: ws.canAutoInstall,
    download: ws.download,
    cleanupModelName: router.getModelForTask("task:audio_cleanup")?.displayName,
  };
}

export function installDictationModel(
  store: PumpStore,
  homeDir: string,
  model?: string,
): void {
  const id = model && isKnownWhisperModel(model) ? model : getDictationSettings(store).whisperModel;
  void ensureWhisperInstalled(homeDir, id).catch(() => {});
}

/** Fastest installed model for live previews, falling back to the configured one. */
export function pickInterimModel(homeDir: string, configured: string): string {
  const installed = getWhisperStatus(homeDir).installedModels;
  // base.en is ~9% WER at ~0.7 s; tiny.en is ~27% WER, so it is only a stopgap.
  for (const id of ["base.en", "tiny.en"]) if (installed.includes(id)) return id;
  requestFastInterimModel(homeDir);
  return configured;
}

let lastFastModelRequest = 0;

/**
 * Live previews on the full-size model take several seconds per update. Fetch the 148 MB base
 * model once, in the background, so previews take well under a second at near-small accuracy;
 * until it lands the best installed model is used. Retried at most once a minute.
 */
function requestFastInterimModel(homeDir: string): void {
  const status = getWhisperStatus(homeDir);
  if (!status.runtimeInstalled || status.download.state === "downloading") return;
  if (Date.now() - lastFastModelRequest < 60_000) return;
  lastFastModelRequest = Date.now();
  void ensureWhisperInstalled(homeDir, "base.en").catch(() => {});
}

export async function transcribeAndClean(options: {
  store: PumpStore;
  router: ModelRoutingManager;
  homeDir: string;
  tmpDir: string;
  audioBase64: string;
  mimeType: string;
  context?: string;
  interim?: boolean;
}): Promise<AudioTranscriptionResult> {
  const settings = getDictationSettings(options.store);
  const vocabulary = [
    ...parseCustomWords(settings.customWords),
    ...extractVocabulary(options.context),
  ];
  // Whisper's prompt biases spelling toward these terms
  const prompt = vocabulary.length ? `Terms: ${vocabulary.slice(0, 40).join(", ")}.` : undefined;

  let res = await transcribeAudioBuffer({
    audioBase64: options.audioBase64,
    mimeType: options.mimeType,
    tmpDir: options.tmpDir,
    homeDir: options.homeDir,
    openAiApiKey: options.store.getSetting("openai_api_key"),
    whisperModel: options.interim
      ? pickInterimModel(options.homeDir, settings.whisperModel)
      : settings.whisperModel,
    prompt,
    fast: options.interim,
    noAutoInstall: options.interim,
  });
  if (res.text) res = { ...res, text: applySpokenPunctuation(res.text) };
  // Live previews are raw and fast; the final pass does the cleanup
  if (!res.text || options.interim) return res;

  const cleaned = await cleanupTranscript({
    text: res.text,
    mode: settings.cleanup,
    vocabulary,
    context: options.context,
    model: options.router.getModelForTask("task:audio_cleanup"),
  });
  return {
    ...res,
    text: cleaned.text,
    rawText: cleaned.text !== res.text ? res.text : undefined,
    aiCleaned: cleaned.usedAi || undefined,
    cleanupNote: cleaned.note,
  };
}
