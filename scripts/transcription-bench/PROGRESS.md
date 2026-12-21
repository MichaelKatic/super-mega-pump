# Task D progress notes (transcription bench, phase 1 only)
- [x] Fixtures dir `.transcription-fixtures/` (gitignored): venv (faster-whisper, piper-tts, scipy, av), 6 Piper voices from rhasspy/piper-voices
- [x] `phrases.json` (31 phrases: short/sentence/technical/numbers/names), `sapi_synth.ps1`, `sapi_recognize.ps1`, `bench.py`
- [x] gen: 248 clips (2 SAPI + 6 Piper voices x 31); degrade: clean16k / mic16k (quiet, 20dB SNR noise+hum, 0.7s/1.0s padding) / mic_opus (webm opus 32kbps, like MediaRecorder)
- [ ] run baseline: sapi (what the desktop app actually uses), fw:base-prod (proxy for `whisper --model base`)
- [ ] run candidates: fw:base-tuned, fw:small-prod/tuned
- [ ] report + recommendations
Findings so far: this machine has NO whisper/whisper-cli/ffmpeg and no OPENAI_API_KEY, so transcriber.ts returns only a warning here; real in-app dictation goes through System.Speech DictationGrammar (apps/desktop/src/main.ts).
