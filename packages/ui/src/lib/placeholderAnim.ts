/**
 * Dictation placeholder animations: the line shown after dictated words while speech is still
 * being transcribed. Ported from demos/ascii-animations/index.html (keep the two in sync).
 * Every animation returns exactly `n` single characters; the composer lets words replace the
 * first characters so the art never shifts.
 */

export interface AnimCtx {
  /** Seconds. */
  t: number;
  /** Width in characters. */
  n: number;
  /** Voice level 0..1. */
  amp: number;
}

export interface PlaceholderAnim {
  g: string;
  id: string;
  name: string;
  desc: string;
  mine?: boolean;
  fn: (c: AnimCtx) => Array<string | undefined>;
}

export type PlaceholderColorMode = "none" | "solid" | "blast" | "ice" | "fire" | "rainbow";
export type PlaceholderMotion =
  | "none" | "jump" | "wave" | "bounce" | "swell" | "wobble" | "flip" | "snake" | "shake" | "drop";

/* ───────────────────────────── helpers ───────────────────────────── */
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const mod = (a: number, b: number) => ((a % b) + b) % b;
const pick = (levels: string[], v: number) => levels[Math.round(clamp01(v) * (levels.length - 1))];
const hash = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const chars = (s: string) => Array.from(s);
const scroll = (pattern: string, c: AnimCtx, rate = 10) => {
  const P = chars(pattern);
  const tick = Math.floor(c.t * rate);
  return Array.from({ length: c.n }, (_: unknown, i: number) => P[mod(i - tick, P.length)]);
};
/** Voice height 0..1 for column i: a travelling wave scaled by the voice level. */
const voice = (i: number, c: AnimCtx) =>
  clamp01(c.amp * (0.5 + 0.5 * Math.sin(c.t * 4 - i * 0.55)) * (0.65 + 0.35 * Math.sin(c.t * 1.7 + i * 0.21)));
/** A smoothed random spectrum bar per column. */
const bar = (i: number, c: AnimCtx) => {
  const k = Math.floor(c.t * 9);
  const f = c.t * 9 - k;
  const a = hash(i * 17.3 + k), b = hash(i * 17.3 + k + 1);
  return clamp01((a + (b - a) * f) * c.amp);
};

/* ──────────────────────────── animations ─────────────────────────── */
// Each fn(c) returns exactly c.n characters. c = { t seconds, n width, amp 0..1 }.
const SHADES = chars(" ░▒▓█");
export const ANIMS: PlaceholderAnim[] = [
  /* — your ideas — */
  { g: "Letters", id: "alpha-wave", name: "Alphabet wave", desc: "a→z flowing across the line; capitals ripple through as a wave.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => {
      const ch = String.fromCharCode(97 + mod(i + Math.floor(c.t * 10), 26));
      return Math.sin(i * 0.55 - c.t * 5) > 0 ? ch.toUpperCase() : ch; }) },
  { g: "Letters", id: "alpha-static", name: "Alphabet, travelling capitals", desc: "The alphabet stays put; a band of capitals sweeps along it.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => {
      const ch = String.fromCharCode(97 + mod(i, 26));
      return mod(i - c.t * 14, 26) < 8 ? ch.toUpperCase() : ch; }) },
  { g: "Letters", id: "alpha-slot", name: "Alphabet slot machine", desc: "Every column ticks through the alphabet at its own offset, case in a wave.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => {
      const ch = String.fromCharCode(97 + mod(Math.floor(c.t * 14) + i * 3, 26));
      return Math.sin(i * 0.4 + c.t * 3) > 0.1 ? ch.toUpperCase() : ch; }) },
  { g: "Spinners", id: "spin-wave", name: "Spinner wave", desc: "/|\\- rotating, each neighbour one step behind.",
    fn: (c: AnimCtx) => { const S = chars("/|\\-"); const t = Math.floor(c.t * 10); return Array.from({ length: c.n }, (_: unknown, i: number) => S[mod(t - i, 4)]); } },
  { g: "Spinners", id: "spin-slow", name: "Spinner swell", desc: "Same four frames, spread over eight columns per turn for a smoother roll.",
    fn: (c: AnimCtx) => { const S = chars("/|\\-"); return Array.from({ length: c.n }, (_: unknown, i: number) => S[mod(Math.floor(c.t * 9 - i * 0.5), 4)]); } },
  { g: "Spinners", id: "spin-band", name: "Spinner pulse", desc: "Spinners only inside a moving band; the rest rests as dashes.",
    fn: (c: AnimCtx) => { const S = chars("/|\\-"); const head = mod(c.t * 14, c.n + 12) - 6;
      return Array.from({ length: c.n }, (_: unknown, i: number) => Math.abs(i - head) < 5 ? S[mod(Math.floor(c.t * 12) - i, 4)] : "-"); } },
  { g: "Shades", id: "shade-wave", name: "Shade wave", desc: "░▒▓█ density following a sine.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(SHADES, 0.5 + 0.5 * Math.sin(i * 0.35 - c.t * 4))) },
  { g: "Shades", id: "shade-plasma", name: "Shade plasma", desc: "Three overlapping sines, like an old demo-scene plasma.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(SHADES, 0.5 + 0.17 * (Math.sin(i * 0.3 + c.t * 2.1) + Math.sin(i * 0.11 - c.t * 3.3) + Math.sin((i + c.t * 9) * 0.5)))) },
  { g: "Shades", id: "shade-comet", name: "Shade comet", desc: "A bright head with a fading trail, bouncing end to end.",
    fn: (c: AnimCtx) => { const span = Math.max(1, c.n - 1); const p = mod(c.t * 12, span * 2); const head = p < span ? p : span * 2 - p; const dir = p < span ? 1 : -1;
      return Array.from({ length: c.n }, (_: unknown, i: number) => { const d = (head - i) * dir; return d < 0 ? " " : pick(SHADES, 1 - d / 7); }); } },
  { g: "Shades", id: "shade-breath", name: "Shade breathing", desc: "The whole line swells and fades with a little shimmer.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(SHADES, 0.45 + 0.4 * Math.sin(c.t * 2.2) + 0.15 * Math.sin(i * 1.7 + c.t * 8))) },
  { g: "Shades", id: "shade-static", name: "Shade static", desc: "Flickering density, strongest when the voice level is high.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(SHADES, hash(i + Math.floor(c.t * 18) * 7.13) * (0.35 + 0.65 * c.amp))) },

  /* — audio waves built from your glyph sets — */
  { g: "Audio waves", id: "dots-ribbon", name: "Dot ribbon", desc: "⋅.˳˳.⋅ॱ˙˙ॱ scrolling past, like a sine drawn in dots.",
    fn: (c: AnimCtx) => scroll("⋅.˳˳.⋅ॱ˙˙ॱ", c) },
  { g: "Audio waves", id: "dots-voice", name: "Dot voice", desc: "Dots rise and fall (˳ . ⋅ ॱ ˙) with the voice level.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("˳.⋅ॱ˙"), voice(i, c))) },
  { g: "Audio waves", id: "scan-ribbon", name: "Scan-line ribbon", desc: "-⎽__⎽-⎻⎺⎺⎻- scrolling.",
    fn: (c: AnimCtx) => scroll("-⎽__⎽-⎻⎺⎺⎻-", c) },
  { g: "Audio waves", id: "scan-voice", name: "Scan-line voice", desc: "_ ⎽ - ⎻ ⎺ heights driven by the voice.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("_⎽-⎻⎺"), voice(i, c))) },
  { g: "Audio waves", id: "cat-ribbon", name: "Cat-ear ribbon", desc: "ᐠ⸜ˎ_ˏ⸝^⸜ˎ_ˏ⸝ᐟ scrolling, curvy.",
    fn: (c: AnimCtx) => scroll("ᐠ⸜ˎ_ˏ⸝^⸜ˎ_ˏ⸝ᐟ", c, 9) },
  { g: "Audio waves", id: "blocks-voice", name: "Block bars", desc: "▁▂▃▅▇ columns following the voice.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("▁▂▃▅▇"), voice(i, c))) },
  { g: "Audio waves", id: "blocks-bump", name: "Block bump", desc: "A flat dashed line with ▁▂▃▅▇▆▅▃▂▁ bumps travelling along it.",
    fn: (c: AnimCtx) => { const B = chars("▁▂▃▅▇▆▅▃▂▁"); const gap = 22; const off = Math.floor(c.t * 12);
      return Array.from({ length: c.n }, (_: unknown, i: number) => { const k = mod(i - off, gap); return k < B.length && c.amp > 0.05 ? B[k] : "-"; }); } },
  { g: "Audio waves", id: "blocks-mirror", name: "Block mirror", desc: "▁▂▃▅▇ ▇▆▅▃▂ pairs, growing and shrinking.",
    fn: (c: AnimCtx) => { const L = chars("▁▂▃▅▇"); return Array.from({ length: c.n }, (_: unknown, i: number) => { const half = Math.max(2, Math.floor(c.n / 2)); const d = i < half ? i : c.n - 1 - i; return pick(L, voice(d * 2, c) * (0.4 + 0.6 * clamp01(d / 6))); }); } },
  { g: "Audio waves", id: "braille-curve", name: "Braille curve", desc: "⣀⡠⠤⠔⠒⠊⠉ smooth rising and falling line.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("⣀⡠⠤⠔⠒⠊⠉"), 0.5 + 0.5 * Math.sin(i * 0.5 - c.t * 5) * (0.3 + 0.7 * c.amp))) },
  { g: "Audio waves", id: "braille-ribbon", name: "Braille ribbon", desc: "⠉⠒⠤⣀ slopes scrolling, from the braille art you sent.",
    fn: (c: AnimCtx) => scroll("⠉⠒⠤⣀⣀⠤⠒⠉", c) },
  { g: "Audio waves", id: "braille-hills", name: "Braille hills", desc: "A taller, slower swell using the ⢀⠀⠉⠒⠤⣀ pieces.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("⣀⢀⠤⠒⠉"), 0.5 + 0.5 * Math.sin(i * 0.22 - c.t * 3) * Math.sin(i * 0.07 + c.t * 0.8 + 1) * (0.4 + 0.6 * c.amp))) },
  { g: "Audio waves", id: "dash-bump", name: "Dashed bump", desc: "Flat ------ with the voice bumping parts up and down.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => { const v = voice(i, c); return v < 0.18 ? "-" : v < 0.4 ? "⎼" : v < 0.65 ? "⎻" : "⎺"; }) },

  /* — new ideas — */
  { g: "More ideas", mine: true, id: "ecg", name: "Heartbeat", desc: "A flat line with an ECG spike passing through.",
    fn: (c: AnimCtx) => { const spike = chars("_/\\^v/_"); const period = 24; const off = Math.floor(c.t * 11);
      return Array.from({ length: c.n }, (_: unknown, i: number) => { const k = mod(i - off, period); return k < spike.length ? spike[k] : "_"; }); } },
  { g: "More ideas", mine: true, id: "kitt", name: "Scanner", desc: "░▒▓█▓▒░ scanner sweeping back and forth.",
    fn: (c: AnimCtx) => { const span = Math.max(1, c.n - 1); const p = mod(c.t * 16, span * 2); const head = p < span ? p : span * 2 - p;
      return Array.from({ length: c.n }, (_: unknown, i: number) => pick(SHADES, 1 - Math.abs(i - head) / 4)); } },
  { g: "More ideas", mine: true, id: "eq", name: "Spectrum", desc: "Independent random bars, smoothed over time.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("▁▂▃▄▅▆▇█"), bar(i, c))) },
  { g: "More ideas", mine: true, id: "braille-snake", name: "Braille snake", desc: "One dot per column riding a sine, like a tiny oscilloscope.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("⡀⠄⠂⠁"), 0.5 + 0.5 * Math.sin(i * 0.6 - c.t * 6) * (0.35 + 0.65 * c.amp))) },
  { g: "More ideas", mine: true, id: "braille-spin", name: "Braille spinner wave", desc: "The classic ⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏ spinner, phase-shifted per column.",
    fn: (c: AnimCtx) => { const S = chars("⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"); return Array.from({ length: c.n }, (_: unknown, i: number) => S[mod(Math.floor(c.t * 12) - i, S.length)]); } },
  { g: "More ideas", mine: true, id: "water", name: "Tide", desc: "_.~≈≋ water surface rolling in.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("_.~≈≋"), 0.5 + 0.5 * Math.sin(i * 0.4 - c.t * 3.5) * (0.4 + 0.6 * c.amp))) },
  { g: "More ideas", mine: true, id: "twinkle", name: "Twinkle", desc: "Stars blinking on at random: . · + *",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars(" .·+*"), Math.pow(0.5 + 0.5 * Math.sin(c.t * (2 + hash(i) * 4) + hash(i + 9) * 6.28), 3))) },
  { g: "More ideas", mine: true, id: "decode", name: "Decrypting", desc: "Random hex characters, the way a terminal \"decrypts\".",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => "0123456789ABCDEF"[Math.floor(hash(i * 3.1 + Math.floor(c.t * 20) * 1.7) * 16)]) },
  { g: "More ideas", mine: true, id: "bits", name: "Binary drizzle", desc: "0s and 1s with a dash when quiet.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => { const h = hash(i + Math.floor(c.t * 14) * 5.9); return h < 0.35 * (1 - c.amp) + 0.05 ? "-" : h < 0.6 ? "0" : "1"; }) },
  { g: "More ideas", mine: true, id: "pulse-dots", name: "Pulse dots", desc: "· ∙ • ● ripples rolling along.",
    fn: (c: AnimCtx) => Array.from({ length: c.n }, (_: unknown, i: number) => pick(chars("·∙•●"), 0.5 + 0.5 * Math.sin(i * 0.5 - c.t * 5))) },
  { g: "More ideas", mine: true, id: "sweep", name: "Smooth sweep", desc: "A progress bar with eighth-block precision, looping.",
    fn: (c: AnimCtx) => { const total = c.n * 8; const fill = mod(c.t * 70, total + 40); const full = Math.floor(fill / 8); const part = Math.floor(fill % 8);
      return Array.from({ length: c.n }, (_: unknown, i: number) => i < full ? "█" : i === full && fill < total ? chars(" ▏▎▍▌▋▊▉")[part] : "░"); } },
  { g: "More ideas", mine: true, id: "chevrons", name: "Chevron flow", desc: ">--->--->--- streaming to the right.",
    fn: (c: AnimCtx) => scroll(">---", c, 8) },
  { g: "More ideas", mine: true, id: "caterpillar", name: "Caterpillar", desc: "A segmented worm  o O 0 O o  inching along.",
    fn: (c: AnimCtx) => { const body = chars("oO0Oo"); const span = c.n + body.length; const p = Math.floor(mod(c.t * 10, span)) - body.length;
      return Array.from({ length: c.n }, (_: unknown, i: number) => { const k = i - p; return k >= 0 && k < body.length ? body[k] : "_"; }); } },
];


/* ───────────────────────────── color / motion ───────────────────────── */
type RGB = [number, number, number];
const BLAST: RGB[] = [[250,204,21],[251,146,60],[251,113,133],[34,211,238],[168,85,247],[244,114,182],[250,204,21]];
const ICE: RGB[] = [[34,211,238],[99,102,241],[168,85,247],[34,211,238]];
const FIRE: RGB[] = [[250,204,21],[251,146,60],[239,68,68],[251,146,60],[250,204,21]];
const RAINBOW: RGB[] = [[239,68,68],[250,204,21],[34,197,94],[34,211,238],[99,102,241],[217,70,239],[239,68,68]];
function ramp(stops: RGB[], p: number) {
  const x = mod(p, 1) * (stops.length - 1); const k = Math.floor(x); const f = x - k;
  const a = stops[k]!, b = stops[Math.min(stops.length - 1, k + 1)]!;
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * f)},${Math.round(a[1] + (b[1] - a[1]) * f)},${Math.round(a[2] + (b[2] - a[2]) * f)})`;
}
export function colorFor(mode: PlaceholderColorMode, solid: string, i: number, t: number): string {
  switch (mode) {
    case "solid": return solid;
    case "blast": return ramp(BLAST, i * 0.03 - t * 0.5);
    case "ice": return ramp(ICE, i * 0.03 - t * 0.4);
    case "fire": return ramp(FIRE, i * 0.045 - t * 0.7);
    case "rainbow": return ramp(RAINBOW, i * 0.025 - t * 0.35);
    default: return "";
  }
}
// The logo's smp-icon-jump keyframes: [percent, translateY px, scaleX, scaleY]
const JUMP: Array<[number, number, number, number]> = [[0,0,1,1],[16,0,1.1,.75],[24,0,.5,1.1],[34,-5,.92,1.05],[42,0,1.07,.92],[46,-2.4,.97,1.03],[50,0,1.04,.96],[53,-1.2,.99,1.015],[56,0,1.02,.985],[58.5,-.5,.995,1.005],[60,0,1,1],[100,0,1,1]];
function jumpAt(phase: number) {
  const pct = mod(phase, 1) * 100;
  for (let k = 1; k < JUMP.length; k++) {
    if (pct <= JUMP[k]![0]) {
      const a = JUMP[k - 1]!, b = JUMP[k]!; const f = (pct - a[0]) / Math.max(0.0001, b[0] - a[0]);
      return { ty: a[1] + (b[1] - a[1]) * f, sx: a[2] + (b[2] - a[2]) * f, sy: a[3] + (b[3] - a[3]) * f };
    }
  }
  return { ty: 0, sx: 1, sy: 1 };
}
/** Per-character motion: returns a CSS transform (or "" for none). `ph` is the wave phase for this character. */
export function motionFor(kind: PlaceholderMotion, i: number, t: number, k: number, stagger: number): string {
  const ph = t * 0.9 - i * stagger * 4; // wave phase
  switch (kind) {
    case "jump": { const j = jumpAt(t / 2 - i * stagger); return `translateY(${(j.ty * k).toFixed(2)}px) scale(${(1 + (j.sx - 1) * k).toFixed(3)},${(1 + (j.sy - 1) * k).toFixed(3)})`; }
    case "wave": return `translateY(${(Math.sin(ph * 6.28) * -4 * k).toFixed(2)}px)`;
    case "bounce": return `translateY(${(-Math.abs(Math.sin(ph * 4.7)) * 6 * k).toFixed(2)}px)`;
    case "swell": { const s = 1 + 0.45 * k * Math.max(0, Math.sin(ph * 6.28)); return `scale(${s.toFixed(3)})`; }
    case "wobble": return `rotate(${(Math.sin(ph * 6.28) * 22 * k).toFixed(1)}deg)`;
    case "flip": return `perspective(60px) rotateX(${(mod(ph, 1) < 0.35 ? mod(ph, 1) / 0.35 * 360 * Math.min(1, k) : 0).toFixed(0)}deg)`;
    case "snake": return `translate(${(Math.cos(ph * 6.28) * 2.5 * k).toFixed(2)}px,${(Math.sin(ph * 6.28) * -3.5 * k).toFixed(2)}px)`;
    case "shake": return `translate(${((hash(i + Math.floor(t * 24)) - 0.5) * 3 * k).toFixed(2)}px,${((hash(i + 40 + Math.floor(t * 24)) - 0.5) * 3 * k).toFixed(2)}px)`;
    case "drop": { const p = mod(ph, 1); return `translateY(${(p < 0.25 ? (1 - p / 0.25) * -10 * k : 0).toFixed(2)}px)`; }
    default: return "";
  }
}

/* ───────────────────────────── page ───────────────────────────── */

/* ───────────────────────── rendering helpers ───────────────────────── */

export interface PlaceholderCell {
  ch: string;
  color: string;
  transform: string;
  /** True for dictated words (as opposed to animated art). */
  text: boolean;
}

export interface PlaceholderLook {
  color: PlaceholderColorMode;
  solid: string;
  motion: PlaceholderMotion;
  intensity: number;
  stagger: number;
}

/** Defaults match the demo page (color blast + logo jump). */
export const DEFAULT_LOOK: PlaceholderLook = {
  color: "blast",
  solid: "#22d3ee",
  motion: "jump",
  intensity: 1,
  stagger: 0.05,
};

/**
 * One frame of an animation, `n` cells wide. Dictated `text` overwrites the first cells in place
 * (so the art never shifts); only cells from `from` onward are returned, for callers that render
 * the words themselves.
 */
export function buildCells(
  anim: PlaceholderAnim,
  look: PlaceholderLook,
  o: { t: number; n: number; amp: number; text?: string; from?: number; motionOnText?: boolean },
): PlaceholderCell[] {
  const text = Array.from(o.text ?? "");
  const n = Math.max(o.n, text.length);
  const art = anim.fn({ t: o.t, n, amp: o.amp });
  const cells: PlaceholderCell[] = [];
  for (let i = o.from ?? 0; i < n; i++) {
    const isText = i < text.length;
    cells.push({
      ch: isText ? text[i]! : (art[i] ?? " "),
      text: isText,
      color: isText ? "" : colorFor(look.color, look.solid, i, o.t),
      transform:
        isText && !o.motionOnText
          ? ""
          : motionFor(look.motion, i, o.t, look.intensity, look.stagger),
    });
  }
  return cells;
}

/** Fills `host` with one fixed-width span per cell (reusing spans between frames). */
export function paintCells(host: HTMLElement, cells: PlaceholderCell[]): void {
  while (host.childElementCount < cells.length) {
    const s = document.createElement("span");
    s.style.cssText = "display:inline-block;width:1ch;text-align:center;transform-origin:50% 100%";
    host.appendChild(s);
  }
  while (host.childElementCount > cells.length) host.lastElementChild?.remove();
  cells.forEach((cell, i) => {
    const s = host.children[i] as HTMLElement;
    const ch = cell.ch === " " ? " " : cell.ch;
    if (s.textContent !== ch) s.textContent = ch;
    s.style.color = cell.color || (cell.text ? "var(--smp-text, #e6edf3)" : "");
    s.style.transform = cell.transform;
  });
}
