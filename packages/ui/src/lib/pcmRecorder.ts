import { WHISPER_SAMPLE_RATE } from "./wav.js";

export interface PcmRecorder {
  /** Everything captured so far as 16 kHz mono floats. */
  snapshot(): Float32Array;
  /** Samples captured so far. */
  sampleCount(): number;
  /** Samples in [from, to) (to defaults to now). Cost scales with the slice, not the recording. */
  slice(from: number, to?: number): Float32Array;
  /** Frees audio before `sample`; later slices must start at or after it. */
  release(sample: number): void;
  /** Stop capturing, release the mic, and return everything still held (from the last release). */
  stop(): Float32Array;
  /** Latest captured chunk RMS level in [0, 1]. */
  level(): number;
}

export interface PcmRecorderOptions {
  /** Called on each captured audio chunk with its RMS level. */
  onLevel?: (rms: number) => void;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}

export function concatChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/**
 * Captures the microphone as raw 16 kHz mono PCM so partial audio can be
 * transcribed while recording continues (MediaRecorder output can't be decoded
 * reliably mid-stream).
 */
export async function startPcmRecorder(
  options?: PcmRecorderOptions,
): Promise<PcmRecorder> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const ctx = new AudioContext({ sampleRate: WHISPER_SAMPLE_RATE });
  const source = ctx.createMediaStreamSource(stream);
  // 1024 samples @ 16 kHz = 64 ms per chunk for responsive speech-level metering.
  const processor = ctx.createScriptProcessor(1024, 1, 1);
  const chunks: Float32Array[] = [];
  /** Sample index where each chunk starts. */
  const starts: number[] = [];
  let total = 0;
  let released = 0;
  let latestLevel = 0;
  processor.onaudioprocess = (ev) => {
    const chunk = new Float32Array(ev.inputBuffer.getChannelData(0));
    starts.push(total);
    chunks.push(chunk);
    total += chunk.length;
    latestLevel = computeRms(chunk);
    options?.onLevel?.(latestLevel);
  };
  // A ScriptProcessor only runs when connected onward; mute it so the mic isn't echoed.
  const mute = ctx.createGain();
  mute.gain.value = 0;
  source.connect(processor);
  processor.connect(mute);
  mute.connect(ctx.destination);

  const slice = (from: number, to: number = total): Float32Array => {
    const a = Math.max(from, released);
    const b = Math.min(to, total);
    if (b <= a) return new Float32Array(0);
    // Binary search for the chunk containing sample `a`.
    let lo = 0;
    let hi = chunks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= a) lo = mid;
      else hi = mid - 1;
    }
    const out = new Float32Array(b - a);
    let written = 0;
    for (let i = lo; i < chunks.length && starts[i]! < b; i++) {
      const c = chunks[i]!;
      const from0 = Math.max(0, a - starts[i]!);
      const to0 = Math.min(c.length, b - starts[i]!);
      if (to0 > from0) {
        out.set(c.subarray(from0, to0), written);
        written += to0 - from0;
      }
    }
    return out;
  };

  let stopped = false;
  return {
    snapshot: () => slice(released),
    sampleCount: () => total,
    slice,
    release: (sample) => {
      released = Math.max(released, Math.min(sample, total));
      for (let i = 0; i < chunks.length && starts[i]! + chunks[i]!.length <= released; i++) {
        if (chunks[i]!.length > 0) chunks[i] = new Float32Array(0);
      }
    },
    level: () => latestLevel,
    stop: () => {
      if (!stopped) {
        stopped = true;
        latestLevel = 0;
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
        mute.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close();
      }
      return slice(released);
    },
  };
}
