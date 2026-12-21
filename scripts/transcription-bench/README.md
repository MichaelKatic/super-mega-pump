# Transcription benchmark (measurement only)

Generates speech with local SAPI voices (David, Zira) and Piper voices (rhasspy/piper-voices on Hugging Face:
US lessac/ryan/amy/hfc_male, GB alan/jenny), degrades it like a real mic (48 kHz, -26 dBFS, 20 dB SNR noise + 50 Hz hum,
0.7 s / 1.0 s silence padding, WebM/Opus 32 kbps like `MediaRecorder`), runs it through engines and scores
WER + key-term recall over 31 phrases (short / sentence / technical / numbers / names).

Heavy assets live in the gitignored `.transcription-fixtures/` (venv, voices, wavs, results). Not part of `pnpm test`.

    python -m venv .transcription-fixtures/venv
    .transcription-fixtures/venv/Scripts/python -m pip install faster-whisper piper-tts numpy scipy huggingface_hub
    # download Piper voices into .transcription-fixtures/voices (see bench.py gen)
    .transcription-fixtures/venv/Scripts/python scripts/transcription-bench/bench.py gen
    ... bench.py degrade
    ... bench.py run --engines sapi,fw:base-prod,fw:small-tuned
    ... bench.py report

Engines: `sapi` = the app's primary native path (System.Speech + DictationGrammar, same as apps/desktop/src/main.ts);
`fw:<model>-prod` = faster-whisper emulating the server fallback's `whisper --model base` defaults;
`fw:<model>-tuned` = candidate settings (beam 5, language=en, VAD, vocabulary prompt, no cross-segment conditioning);
`prod` = the real packages/core transcriber, skipped when no `whisper`/`whisper-cli`/`OPENAI_API_KEY` is available.
Caveat: TTS voices are cleaner than humans; absolute numbers are optimistic, relative differences are what matter.
