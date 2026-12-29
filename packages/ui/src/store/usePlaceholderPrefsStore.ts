import { create } from "zustand";
import { STARRED_ANIMATION_IDS } from "../lib/starredAnimations.js";
import {
  ANIMS,
  DEFAULT_LOOK,
  type PlaceholderAnim,
  type PlaceholderColorMode,
  type PlaceholderLook,
  type PlaceholderMotion,
} from "../lib/placeholderAnim.js";

const KEY = "smp:dictation-animation:v1";

interface Persisted {
  /** "none" = no placeholder at all, only the dictated words appear. */
  mode: "animated" | "none";
  /** A single chosen animation, or null to pick a random one each recording. */
  enabledIds: string[] | null;
  color: PlaceholderColorMode;
  solid: string;
  motion: PlaceholderMotion;
  intensity: number;
  /** Let the microphone level drive the animation (speed and height) instead of a fixed pace. */
  voiceReactive: boolean;
}

const DEFAULTS: Persisted = {
  mode: "animated",
  enabledIds: null,
  color: DEFAULT_LOOK.color,
  solid: DEFAULT_LOOK.solid,
  motion: DEFAULT_LOOK.motion,
  intensity: DEFAULT_LOOK.intensity,
  voiceReactive: true,
};

function load(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Persisted>) };
      // Older versions allowed several; only "all" or exactly one is supported now.
      if (saved.enabledIds && saved.enabledIds.length !== 1) saved.enabledIds = null;
      return saved;
    }
  } catch {
    // ignore
  }
  return { ...DEFAULTS };
}

interface PlaceholderPrefsState extends Persisted {
  settingsOpen: boolean;
  menu: { x: number; y: number } | null;
  update: (patch: Partial<Persisted>) => void;
  useOnly: (id: string) => void;
  useAll: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  openMenu: (x: number, y: number) => void;
  closeMenu: () => void;
}

function persist(s: Persisted): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        mode: s.mode,
        enabledIds: s.enabledIds,
        color: s.color,
        solid: s.solid,
        motion: s.motion,
        intensity: s.intensity,
        voiceReactive: s.voiceReactive,
      } satisfies Persisted),
    );
  } catch {
    // ignore
  }
}

export const usePlaceholderPrefsStore = create<PlaceholderPrefsState>((set, get) => ({
  ...load(),
  settingsOpen: false,
  menu: null,
  update(patch) {
    set(patch);
    persist(get());
  },
  useOnly(id) {
    get().update({ enabledIds: [id] });
  },
  useAll() {
    get().update({ enabledIds: null });
  },
  openSettings: () => set({ settingsOpen: true, menu: null }),
  closeSettings: () => set({ settingsOpen: false }),
  openMenu: (x, y) => set({ menu: { x, y } }),
  closeMenu: () => set({ menu: null }),
}));

/** Animations that can be chosen at all (the starred ones). */
export function availableAnimations(): PlaceholderAnim[] {
  const ids: readonly string[] | null = STARRED_ANIMATION_IDS;
  const starred = ids ? ANIMS.filter((a) => ids.includes(a.id)) : ANIMS;
  return starred.length > 0 ? starred : ANIMS;
}

/** The animation pool for recordings: the chosen one, or every available one. */
export function enabledAnimations(): PlaceholderAnim[] {
  const available = availableAnimations();
  const id = usePlaceholderPrefsStore.getState().enabledIds?.[0];
  const chosen = id ? available.filter((a) => a.id === id) : [];
  return chosen.length > 0 ? chosen : available;
}

/** A random allowed animation, or null when the user chose "no animation". */
export function pickAnimation(): PlaceholderAnim | null {
  if (usePlaceholderPrefsStore.getState().mode === "none") return null;
  const pool = enabledAnimations();
  return pool[Math.floor(Math.random() * pool.length)] ?? null;
}

export function currentLook(): PlaceholderLook {
  const s = usePlaceholderPrefsStore.getState();
  return { color: s.color, solid: s.solid, motion: s.motion, intensity: s.intensity, stagger: DEFAULT_LOOK.stagger };
}
