import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { Settings2, X } from "lucide-react";
import {
  ANIMS,
  buildCells,
  paintCells,
  type PlaceholderAnim,
  type PlaceholderColorMode,
  type PlaceholderLook,
  type PlaceholderMotion,
} from "../lib/placeholderAnim.js";
import {
  availableAnimations,
  enabledAnimations,
  usePlaceholderPrefsStore,
} from "../store/usePlaceholderPrefsStore.js";

/* One shared animation clock so dozens of previews cost a single requestAnimationFrame loop. */
const tickers = new Set<(t: number) => void>();
let rafId: number | null = null;
function loop(now: number): void {
  for (const fn of tickers) fn(now / 1000);
  rafId = tickers.size > 0 ? requestAnimationFrame(loop) : null;
}
function subscribeTick(fn: (t: number) => void): () => void {
  tickers.add(fn);
  if (rafId === null) rafId = requestAnimationFrame(loop);
  return () => {
    tickers.delete(fn);
  };
}

/** A live animation line. Paints straight into the DOM; React never re-renders per frame. */
const AnimLine: React.FC<{
  anim: PlaceholderAnim;
  look: PlaceholderLook;
  text?: string;
  width: number;
  /** Simulate a voice driving the animation (speed and height), as the real recording does. */
  reactive: boolean;
}> = memo(({ anim, look, text = "", width, reactive }) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ anim, look, text, width, reactive });
  latest.current = { anim, look, text, width, reactive };
  const clock = useRef({ t: 0, last: 0 });
  useEffect(
    () =>
      subscribeTick((now) => {
        const host = ref.current;
        if (!host) return;
        const c = latest.current;
        const dt = clock.current.last ? Math.min(0.1, now - clock.current.last) : 0;
        clock.current.last = now;
        // A made-up "voice": talking in bursts with pauses between.
        const level = Math.max(0.05, Math.min(1, 0.5 + 0.55 * Math.sin(now * 0.9) * Math.sin(now * 2.3 + 1)));
        clock.current.t += dt * (c.reactive ? 0.25 + 2.2 * level : 1);
        paintCells(
          host,
          buildCells(c.anim, c.look, {
            t: clock.current.t,
            n: Math.max(c.width, c.text.length + 4),
            amp: c.reactive ? level : 0.85,
            text: c.text,
          }),
        );
      }),
    [],
  );
  return (
    <div
      ref={ref}
      className="whitespace-pre font-mono text-[14px] leading-5 text-slate-400"
      style={{ fontFamily: 'ui-monospace, "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace' }}
    />
  );
});

const COLOR_OPTIONS: Array<{ id: PlaceholderColorMode; label: string }> = [
  { id: "blast", label: "Color blast (default)" },
  { id: "ice", label: "Ice" },
  { id: "fire", label: "Fire" },
  { id: "rainbow", label: "Rainbow" },
  { id: "solid", label: "Single color" },
  { id: "none", label: "No color" },
];

const MOTION_OPTIONS: Array<{ id: PlaceholderMotion; label: string }> = [
  { id: "jump", label: "Logo jump (default)" },
  { id: "wave", label: "Wave" },
  { id: "bounce", label: "Bounce" },
  { id: "swell", label: "Swell" },
  { id: "wobble", label: "Wobble" },
  { id: "flip", label: "Flip" },
  { id: "snake", label: "Snake" },
  { id: "shake", label: "Shake" },
  { id: "drop", label: "Drop-in" },
  { id: "none", label: "No character motion" },
];

const SAMPLE_TEXT = "test";

const SettingsModal: React.FC = () => {
  const s = usePlaceholderPrefsStore();
  const look: PlaceholderLook = useMemo(
    () => ({ color: s.color, solid: s.solid, motion: s.motion, intensity: s.intensity, stagger: 0.05 }),
    [s.color, s.solid, s.motion, s.intensity],
  );

  // The preview rotates through whatever the user allows, like a real recording would.
  const pool = useMemo(() => enabledAnimations(), [s.enabledIds]);
  const [previewIdx, setPreviewIdx] = useState(0);
  useEffect(() => {
    setPreviewIdx(0);
    if (pool.length < 2) return;
    const id = setInterval(() => setPreviewIdx((i) => (i + 1) % pool.length), 3500);
    return () => clearInterval(id);
  }, [pool]);
  const previewAnim = pool[previewIdx % pool.length] ?? ANIMS[0]!;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") s.closeSettings();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s]);

  const available = useMemo(() => availableAnimations(), []);
  const chosenId = s.enabledIds?.[0] ?? null;
  const allOn = chosenId === null || !available.some((a) => a.id === chosenId);
  const animated = s.mode === "animated";

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/65 p-6"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) s.closeSettings();
      }}
    >
      <div className="flex max-h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-700 bg-[#0d1117] shadow-2xl">
        <div className="flex items-center justify-between border-b px-4 py-2.5">
          <div className="text-sm font-semibold text-slate-100">Dictation animation</div>
          <button onClick={s.closeSettings} className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs text-slate-300">
          {/* Preview of the current selection */}
          <section>
            <div className="mb-1.5 flex items-baseline justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Preview</span>
              <span className="text-[11px] text-slate-500">
                {!animated
                  ? "No animation: only the words appear"
                  : pool.length > 1
                    ? `Random each time · showing ${previewAnim.name}`
                    : previewAnim.name}
              </span>
            </div>
            <div className="rounded-lg border bg-[#06080c] px-4 py-3">
              {animated ? (
                <AnimLine anim={previewAnim} look={look} text={SAMPLE_TEXT} width={34} reactive={s.voiceReactive} />
              ) : (
                <div className="font-mono text-[14px] leading-5 text-slate-100">{SAMPLE_TEXT}</div>
              )}
            </div>
          </section>

          {/* Mode, color, motion */}
          <section className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="flex rounded border bg-[#090b10] p-0.5">
              {(["animated", "none"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => s.update({ mode: m })}
                  className={`rounded px-3 py-1 ${s.mode === m ? "bg-slate-800 text-white" : "text-slate-400"}`}
                >
                  {m === "animated" ? "Animated" : "No animation (just the words)"}
                </button>
              ))}
            </div>
            <label className={`flex items-center gap-2 ${animated ? "" : "opacity-40"}`}>
              Color
              <select
                disabled={!animated}
                value={s.color}
                onChange={(e) => s.update({ color: e.target.value as PlaceholderColorMode })}
                className="rounded border bg-[#090b10] px-2 py-1 text-slate-200"
              >
                {COLOR_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
              {s.color === "solid" && (
                <input
                  type="color"
                  value={s.solid}
                  onChange={(e) => s.update({ solid: e.target.value })}
                  className="h-6 w-8 cursor-pointer rounded border bg-transparent"
                />
              )}
            </label>
            <label className={`flex items-center gap-2 ${animated ? "" : "opacity-40"}`}>
              Character motion
              <select
                disabled={!animated}
                value={s.motion}
                onChange={(e) => s.update({ motion: e.target.value as PlaceholderMotion })}
                className="rounded border bg-[#090b10] px-2 py-1 text-slate-200"
              >
                {MOTION_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className={`flex items-center gap-2 ${animated ? "" : "opacity-40"}`}>
              <input
                type="checkbox"
                disabled={!animated}
                checked={s.voiceReactive}
                onChange={(e) => s.update({ voiceReactive: e.target.checked })}
                className="accent-cyan-400"
              />
              React to my voice
            </label>
            <label className={`flex items-center gap-2 ${animated && s.motion !== "none" ? "" : "opacity-40"}`}>
              Intensity
              <input
                type="range"
                min={0.2}
                max={2}
                step={0.05}
                value={s.intensity}
                disabled={!animated || s.motion === "none"}
                onChange={(e) => s.update({ intensity: parseFloat(e.target.value) })}
                className="w-28 accent-cyan-400"
              />
            </label>
          </section>

          {/* Animation choice: all (random each recording) or exactly one */}
          <section className={animated ? "" : "opacity-50"}>
            <div className="mb-2 flex flex-wrap items-center gap-3">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Animation
              </span>
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="radio"
                  name="dictation-animation"
                  checked={allOn}
                  onChange={s.useAll}
                  className="accent-cyan-400"
                />
                <span className="font-medium text-slate-100">
                  All ({available.length}), a random one each recording
                </span>
              </label>
              <span className="text-[11px] text-slate-500">or pick one below</span>
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(300px,1fr))] gap-2">
              {available.map((a) => {
                const on = !allOn && chosenId === a.id;
                return (
                  <label
                    key={a.id}
                    className={`cursor-pointer rounded-lg border p-2.5 transition ${
                      on
                        ? "border-cyan-500/60 bg-[#0b1118]"
                        : "border-slate-800 bg-[#0b0e14] hover:border-slate-600"
                    }`}
                  >
                    <div className="mb-1.5 flex items-center gap-2">
                      <input
                        type="radio"
                        name="dictation-animation"
                        checked={on}
                        onChange={() => s.useOnly(a.id)}
                        className="accent-cyan-400"
                      />
                      <span className="truncate font-medium text-slate-100">{a.name}</span>
                    </div>
                    <div className="overflow-hidden rounded bg-[#06080c] px-2.5 py-2">
                      <AnimLine anim={a} look={look} text="" width={26} reactive={s.voiceReactive} />
                    </div>
                  </label>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

/** Right-click menu on the animation / record button, plus the settings window it opens. */
export const DictationAnimationHost: React.FC = () => {
  const menu = usePlaceholderPrefsStore((s) => s.menu);
  const settingsOpen = usePlaceholderPrefsStore((s) => s.settingsOpen);
  const closeMenu = usePlaceholderPrefsStore((s) => s.closeMenu);
  const openSettings = usePlaceholderPrefsStore((s) => s.openSettings);

  useEffect(() => {
    if (!menu) return;
    const close = () => closeMenu();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, closeMenu]);

  return (
    <>
      {menu && (
        <div
          className="fixed z-[90] min-w-[230px] rounded-md border border-slate-700 bg-[#0d1117] p-1 text-xs shadow-xl"
          style={{
            left: Math.min(menu.x, window.innerWidth - 250),
            top: Math.min(menu.y, window.innerHeight - 50),
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            onClick={openSettings}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-slate-200 hover:bg-slate-800"
          >
            <Settings2 className="h-3.5 w-3.5 text-cyan-300" />
            Dictation animation settings...
          </button>
        </div>
      )}
      {settingsOpen && <SettingsModal />}
    </>
  );
};
