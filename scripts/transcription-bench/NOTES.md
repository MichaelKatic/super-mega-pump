# Transcription bench - progress notes (Task D, phase 1: measure only)

Harness lives in `scripts/transcription-bench/` (not `scripts/transcription/`). Heavy stuff (venv, voices, audio, results) in gitignored `.transcription-fixtures/`.
Run: `.transcription-fixtures/venv/Scripts/python.exe scripts/transcription-bench/bench.py all`

## Step log
- [done] Read code. KEY FACT: in the desktop app the *primary* dictation path is native Windows SAPI
  (`System.Speech` + `DictationGrammar`, apps/desktop/src/main.ts:81-96). `transcriber.ts` (whisper CLI / OpenAI API)
  only runs for the "transcribe audio file" button and the MediaRecorder fallback.
- [done] This machine: no `whisper`/`whisper-cli`, no ffmpeg, no OPENAI_API_KEY -> `transcribeAudioBuffer` returns a "No local Whisper..." warning (engine "none"). So the production Whisper path cannot be exercised here; `fw:base-prod` (faster-whisper base, greedy, auto language, no prompt) is used as a stand-in for `whisper --model base`.
- [done] Fixtures: 31 phrases x 8 voices (2 SAPI: David/Zira; 6 Piper: lessac, ryan, amy, hfc_male US; alan, jenny GB) = 248 clips.
  Variants: clean16k; mic16k (-26 dBFS, 20 dB SNR noise + 50 Hz hum, 0.7s/1.0s padding, via 48k); mic_opus (same, webm/opus 32 kbps 48k = MediaRecorder-like).
- [done] SAPI baseline run on clean16k + mic16k (cached in results/).
- [todo] faster-whisper runs; blocked on av version (faster-whisper 1.2.1 needs av 14-16; installed av 16.1.0 - retry).
- [done] av pinned to 16.1.0 (19.x broke faster-whisper). Whisper run started in background.
- [done] SAPI baseline (DictationGrammar, same as app), 248 clips each:
  | variant | WER % | key-term recall % | exact % |
  | clean16k | 41.6 | 64.3 | 19.0 |
  | mic16k (quiet+noise+padding) | 68.1 | 56.7 | 0.0 |
  Categories (mic16k WER): short 109, sentence 33, technical 68, numbers 42, names 72. Typical failure: padded silence/noise makes SAPI hallucinate a leading word ("If ...") and short commands collapse ("stop recording" -> "If the fifth corps in").
# Transcription bench notes (Task D, phase 1 — production transcriber untouched)

## Step log
1. Environment: no `whisper`/`whisper-cli`/ffmpeg on PATH, no OPENAI_API_KEY -> `transcriber.ts` can only return its "No local Whisper..." warning on this machine. In the desktop app the primary dictation path is native System.Speech (DictationGrammar, apps/desktop/src/main.ts:81-96), so that is the "real" baseline. Whisper CLI `base` is emulated with faster-whisper (same model family) as proxy.
2. Harness built: scripts/transcription-bench/{bench.py,phrases.json,sapi_*.ps1}; fixtures in gitignored .transcription-fixtures/ (venv, 6 Piper voices, 248 synth clips, 3 variants).
3. SAPI baseline (248 clips = 8 voices x 31 phrases; WER normalised, numbers->words):
   - clean 16k: WER 41.6%, key-term recall 64.3%, exact-match 19.0%
   - mic sim (quiet, 20dB SNR noise+hum, 0.7s lead/1.0s trail): WER 68.1%, key recall 56.7%, exact 0%
   - short commands on mic sim: WER 109% ("stop recording" -> "If the fifth corps in"): engine invents words from lead-in noise.
   - Categories (mic): sentence 33, numbers 42, technical 68, names 72, short 109.
4. Whisper candidates running (base/small, prod-default vs tuned) -> see results below once finished.
5. Whisper run launched (old bg job kept; duplicate killed). Models cached in ~/.cache/huggingface.
6. fw base-prod (greedy, auto-language, no VAD, = whisper CLI --model base defaults) clean16k: WER 9.3%, key recall 91.5%, exact 56.5% (vs SAPI 41.6%). Names 18.8, technical 13.4 worst. mic16k/mic_opus pending.
7. Code review findings (no changes made):
   - Real in-app dictation = System.Speech DictationGrammar via PowerShell (main.ts:86-96): legacy Win7-era engine (recognizer MS-1033-80-DESK), no vocabulary biasing, no punctuation, hallucinates words from lead-in noise.
   - Fallback path (SessionCanvas MediaRecorder -> audio.transcribe -> transcriber.ts) only works if user installed whisper CLI or has OPENAI_API_KEY; neither exists here.
   - transcriber.ts: `whisper-cli` (whisper.cpp) branch passes no `-m <model>` (will fail without ./models/ggml-base.en.bin in cwd) and no `-l`; python `whisper --model base` branch: multilingual auto-detect, no `--language en`, no `--initial_prompt`, model load per call (cold start several s, first run downloads ~140MB inside a 90s timeout); UI aborts at 30s while server allows 90s.
   - Recorder uses MediaRecorder default mime (webm/opus) with `getUserMedia({audio:true})`; fine for whisper if ffmpeg is installed — but the whisper CLI REQUIRES ffmpeg on PATH to decode webm, and ffmpeg is absent here (so decode fails -> "could not decode audio").
