#!/usr/bin/env python
"""
Transcription benchmark harness (phase 1: measurement only).

Usage (from repo root, using the fixtures venv):
  .transcription-fixtures/venv/Scripts/python.exe scripts/transcription-bench/bench.py all
  ... bench.py gen | degrade | run [--engines sapi,fw:base-prod,fw:small-tuned] | report

Everything heavy lives in <repo>/.transcription-fixtures (gitignored). See README.md.
"""
import argparse, json, math, os, re, subprocess, sys, time, wave, glob, shutil
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
FIX = ROOT / ".transcription-fixtures"
RAW = FIX / "raw"            # synthesized 22.05k wavs
VAR = FIX / "variants"       # degraded variants
RES = FIX / "results"
PHRASES = json.loads((HERE / "phrases.json").read_text(encoding="utf-8"))
PBY = {p["id"]: p for p in PHRASES}
SEED = 1234

# ---------------------------------------------------------------- audio utils
def read_wav(path):
    with wave.open(str(path), "rb") as w:
        sr, n, ch, sw = w.getframerate(), w.getnframes(), w.getnchannels(), w.getsampwidth()
        raw = w.readframes(n)
    assert sw == 2, "expect 16-bit"
    a = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if ch > 1: a = a.reshape(-1, ch).mean(axis=1)
    return a, sr

def write_wav(path, a, sr):
    a = np.clip(a, -1, 1)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes((a * 32767).astype("<i2").tobytes())

def resample(a, sr_in, sr_out):
    if sr_in == sr_out: return a
    from scipy.signal import resample_poly
    g = math.gcd(sr_in, sr_out)
    return resample_poly(a, sr_out // g, sr_in // g).astype(np.float32)

def rms(a): return float(np.sqrt(np.mean(a * a) + 1e-12))

def mic_sim(a48, rng):
    """Quiet laptop-mic style capture: -14 dB level, 20 dB SNR broadband noise + hum, 0.7s/1.0s padding."""
    target = 0.05  # ~ -26 dBFS rms (typical unamplified laptop mic speech)
    a = a48 * (target / rms(a48))
    noise = rng.normal(0, 1, len(a) + 48000 * 2).astype(np.float32)
    # slightly pinkish: low-pass blend
    noise = 0.6 * noise + 0.4 * np.convolve(noise, np.ones(8) / 8, mode="same").astype(np.float32)
    noise *= (rms(a) / 10 ** (20 / 20)) / rms(noise)   # SNR 20 dB
    t = np.arange(len(noise)) / 48000
    hum = 0.15 * rms(noise) * np.sin(2 * math.pi * 50 * t).astype(np.float32)
    bed = noise + hum
    lead, trail = int(0.7 * 48000), int(1.0 * 48000)
    out = bed[: lead + len(a) + trail].copy()
    out[lead : lead + len(a)] += a
    return out

def encode_webm_opus(a48, path, kbps=32):
    import av
    out = av.open(str(path), "w", format="webm")
    st = out.add_stream("libopus", rate=48000)
    st.bit_rate = kbps * 1000
    st.layout = "mono"
    pcm = (np.clip(a48, -1, 1) * 32767).astype("<i2").reshape(1, -1)
    frame = av.AudioFrame.from_ndarray(pcm, format="s16", layout="mono")
    frame.sample_rate = 48000
    for p in st.encode(frame): out.mux(p)
    for p in st.encode(None): out.mux(p)
    out.close()

# ---------------------------------------------------------------- stages
def stage_gen(args):
    RAW.mkdir(parents=True, exist_ok=True)
    print("[gen] SAPI voices")
    subprocess.run(["powershell", "-NoProfile", "-File", str(HERE / "sapi_synth.ps1"),
                    "-PhrasesJson", str(HERE / "phrases.json"), "-OutDir", str(RAW)], check=True)
    print("[gen] Piper voices")
    from piper import PiperVoice
    for onnx in sorted((FIX / "voices").glob("*.onnx")):
        name = onnx.stem.replace("-medium", "").replace("_dioco", "").replace("en_US-", "piper-us-").replace("en_GB-", "piper-gb-")
        voice = PiperVoice.load(str(onnx))
        for p in PHRASES:
            f = RAW / f"{name}--{p['id']}.wav"
            if f.exists(): continue
            with wave.open(str(f), "wb") as w:
                voice.synthesize_wav(p["text"], w)
    print("[gen] clips:", len(list(RAW.glob("*.wav"))))

def stage_degrade(args):
    rng = np.random.default_rng(SEED)
    for d in ("clean16k", "mic16k", "mic_opus"):
        (VAR / d).mkdir(parents=True, exist_ok=True)
    files = sorted(RAW.glob("*.wav"))
    for i, f in enumerate(files):
        a, sr = read_wav(f)
        a16 = resample(a, sr, 16000)
        if not (VAR / "clean16k" / f.name).exists():
            write_wav(VAR / "clean16k" / f.name, a16 * (0.7 / max(1e-6, np.abs(a16).max())), 16000)
        a48 = resample(a, sr, 48000)
        m48 = mic_sim(a48, rng)
        if not (VAR / "mic16k" / f.name).exists():
            write_wav(VAR / "mic16k" / f.name, resample(m48, 48000, 16000), 16000)
        o = VAR / "mic_opus" / (f.stem + ".webm")
        if not o.exists(): encode_webm_opus(m48, o)
    print("[degrade] done:", len(files), "clips x 3 variants")

# ---------------------------------------------------------------- normalize / score
ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()
ORD = {"one":"first","two":"second","three":"third","five":"fifth","eight":"eighth","nine":"ninth","twelve":"twelfth"}

def n2w(n):
    if n < 20: return ONES[n]
    if n < 100: return TENS[n // 10] + ("" if n % 10 == 0 else " " + ONES[n % 10])
    if n < 1000: return ONES[n // 100] + " hundred" + ("" if n % 100 == 0 else " " + n2w(n % 100))
    if n < 1_000_000: return n2w(n // 1000) + " thousand" + ("" if n % 1000 == 0 else " " + n2w(n % 1000))
    return str(n)

def ordinal_words(n):
    w = n2w(n).split(); last = w[-1]
    w[-1] = ORD.get(last, last + "th" if not last.endswith("y") else last[:-1] + "ieth")
    return " ".join(w)

def normalize(t):
    t = t.lower().replace("’", "'")
    t = re.sub(r"\$\s?([\d,]+)", lambda m: m.group(1) + " dollars", t)
    t = re.sub(r"(\d)\s?%", r"\1 percent", t)
    t = re.sub(r"(\d{1,2}):(\d{2})", lambda m: f"{n2w(int(m.group(1)))} {n2w(int(m.group(2)))}", t)
    t = re.sub(r"\b(\d+)(?:st|nd|rd|th)\b", lambda m: ordinal_words(int(m.group(1))), t)
    t = re.sub(r"(?<=\d),(?=\d{3})", "", t)
    t = re.sub(r"\d+", lambda m: n2w(int(m.group())), t)
    t = t.replace("-", " ")
    t = re.sub(r"[^a-z' ]", " ", t)
    words = [w for w in t.split() if w != "and"]
    # compare "dev server" / "devserver", "pull request" etc. at the word level only
    return words

def wer(ref, hyp):
    r, h = ref, hyp
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = d[j]
            d[j] = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev = cur
    return d[len(h)] / max(1, len(r))

def key_recall(keys, hyp_words):
    flat = "".join(hyp_words)
    return sum(1 for k in keys if k in flat) / len(keys)

# ---------------------------------------------------------------- engines
def clip_list(variant, ext="wav"):
    return sorted((VAR / variant).glob(f"*.{ext}"))

def run_sapi(variant):
    files = clip_list(variant)
    lst = RES / f"_sapi_{variant}.txt"; out = RES / f"_sapi_{variant}.jsonl"
    lst.write_text("\n".join(str(f) for f in files), encoding="utf-8")
    t0 = time.time()
    subprocess.run(["powershell", "-NoProfile", "-File", str(HERE / "sapi_recognize.ps1"),
                    "-ListFile", str(lst), "-OutFile", str(out)], check=True)
    dt = (time.time() - t0) / max(1, len(files))
    rows = [json.loads(l) for l in out.read_text(encoding="utf-8-sig").splitlines() if l.strip()]
    return {Path(r["file"]).stem: (r["text"], dt) for r in rows}

FW_CACHE = {}
def fw_model(name):
    if name not in FW_CACHE:
        from faster_whisper import WhisperModel
        FW_CACHE[name] = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=8)
    return FW_CACHE[name]

VOCAB_PROMPT = ("Software development dictation. Terms: TypeScript, GitHub, React, useState, useEffect, API, "
                "Docker, Kubernetes, nginx, PostgreSQL, pnpm, Vite, JSON, Electron, Claude, Opus, Gemini, Ollama, "
                "Antigravity, Super Mega Pump, pull request, merge conflict, rebase, refactor.")

def run_fw(spec, variant):
    # spec: "<model>-prod" (mimics `whisper --model <m>` defaults) or "<model>-tuned"
    model_name, mode = spec.rsplit("-", 1)
    ext = "webm" if variant == "mic_opus" else "wav"
    m = fw_model(model_name)
    res = {}
    for f in clip_list(variant, ext):
        t0 = time.time()
        if mode == "prod":
            segs, _ = m.transcribe(str(f), beam_size=1, language=None, temperature=[0, .2, .4, .6, .8, 1.0],
                                   condition_on_previous_text=True, vad_filter=False)
        else:
            segs, _ = m.transcribe(str(f), beam_size=5, language="en", condition_on_previous_text=False,
                                   vad_filter=True, vad_parameters=dict(min_silence_duration_ms=500),
                                   initial_prompt=VOCAB_PROMPT)
        text = " ".join(s.text.strip() for s in segs)
        res[f.stem] = (text, time.time() - t0)
    return res

def stage_run(args):
    RES.mkdir(parents=True, exist_ok=True)
    engines = args.engines.split(",")
    variants = args.variants.split(",")
    for eng in engines:
        for var in variants:
            if eng == "sapi" and var == "mic_opus": continue   # SAPI reads the mic directly in-app
            out = RES / f"{eng.replace(':','_')}__{var}.json"
            if out.exists() and not args.force: print("[run] cached", out.name); continue
            print(f"[run] {eng} on {var} ...", flush=True)
            if eng == "sapi": r = run_sapi(var)
            elif eng.startswith("fw:"): r = run_fw(eng[3:], var)
            elif eng == "prod":
                print("[run] prod transcriber needs `whisper`/`whisper-cli` on PATH or OPENAI_API_KEY; neither present -> SKIP"); continue
            else: raise SystemExit("unknown engine " + eng)
            out.write_text(json.dumps(r), encoding="utf-8")

def stage_report(args):
    rows = []
    for f in sorted(RES.glob("*__*.json")):
        eng, var = f.stem.split("__")
        data = json.loads(f.read_text(encoding="utf-8"))
        per = {}
        for clip, (text, lat) in data.items():
            voice, pid = clip.split("--")
            p = PBY[pid]; ref = normalize(p["text"]); hyp = normalize(text)
            per[clip] = dict(cat=p["cat"], voice=voice, wer=wer(ref, hyp), key=key_recall(p["keys"], hyp),
                             exact=ref == hyp, empty=not hyp, lat=lat, text=text, ref=p["text"])
        rows.append((eng, var, per))
    def agg(per, sel=lambda c: True):
        v = [x for x in per.values() if sel(x)]
        if not v: return None
        return dict(n=len(v), wer=100 * np.mean([x["wer"] for x in v]), key=100 * np.mean([x["key"] for x in v]),
                    exact=100 * np.mean([x["exact"] for x in v]), empty=100 * np.mean([x["empty"] for x in v]),
                    lat=np.mean([x["lat"] for x in v]))
    lines = ["| engine | variant | clips | WER % | key-term recall % | exact % | empty % | s/clip |", "|---|---|---|---|---|---|---|---|"]
    for eng, var, per in rows:
        a = agg(per)
        lines.append(f"| {eng} | {var} | {a['n']} | {a['wer']:.1f} | {a['key']:.1f} | {a['exact']:.1f} | {a['empty']:.1f} | {a['lat']:.2f} |")
    cats = ["short", "sentence", "technical", "numbers", "names"]
    lines += ["", "WER % by category", "", "| engine | variant | " + " | ".join(cats) + " |", "|---|---|" + "---|" * len(cats)]
    for eng, var, per in rows:
        lines.append(f"| {eng} | {var} | " + " | ".join(f"{agg(per, lambda x, c=c: x['cat'] == c)['wer']:.1f}" for c in cats) + " |")
    voices = sorted({x["voice"] for _, _, per in rows for x in per.values()})
    lines += ["", "WER % by voice", "", "| engine | variant | " + " | ".join(voices) + " |", "|---|---|" + "---|" * len(voices)]
    for eng, var, per in rows:
        lines.append(f"| {eng} | {var} | " + " | ".join(f"{agg(per, lambda x, v=v: x['voice'] == v)['wer']:.1f}" for v in voices) + " |")
    md = "\n".join(lines)
    print(md)
    (RES / "report.md").write_text(md, encoding="utf-8")
    # worst examples per engine on the realistic variant
    ex = ["", "Sample failures (mic16k / mic_opus, first 3 worst per engine)"]
    for eng, var, per in rows:
        if var == "clean16k": continue
        worst = sorted(per.items(), key=lambda kv: -kv[1]["wer"])[:3]
        for clip, x in worst:
            ex.append(f"- [{eng}/{var}] {clip}: WER {x['wer']:.2f}\n    ref: {x['ref']}\n    hyp: {x['text']!r}")
    print("\n".join(ex))
    (RES / "failures.txt").write_text("\n".join(ex), encoding="utf-8")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("stage", choices=["gen", "degrade", "run", "report", "all"])
    ap.add_argument("--engines", default="sapi,fw:base-prod")
    ap.add_argument("--variants", default="clean16k,mic16k,mic_opus")
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    if a.stage in ("gen", "all"): stage_gen(a)
    if a.stage in ("degrade", "all"): stage_degrade(a)
    if a.stage in ("run", "all"): stage_run(a)
    if a.stage in ("report", "all"): stage_report(a)

if __name__ == "__main__":
    main()
