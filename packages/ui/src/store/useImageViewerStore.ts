import { create } from "zustand";
import type { ImageRef } from "../lib/imageSource.js";

export interface ViewerImage extends ImageRef {
  id: string;
  name: string;
  /** Small label shown under the image, e.g. "You" / "AI" and the chat title */
  caption?: string;
}

interface ImageViewerState {
  items: ViewerImage[];
  index: number | null;
  /** Every image in the active chat, in order (used when opening from a message) */
  chatImages: ViewerImage[];
  open: (items: ViewerImage[], index: number) => void;
  openChat: (id: string) => void;
  setChatImages: (items: ViewerImage[]) => void;
  close: () => void;
  step: (delta: 1 | -1) => void;
}

export const useImageViewerStore = create<ImageViewerState>((set, get) => ({
  items: [],
  index: null,
  chatImages: [],
  open(items, index) {
    if (items.length === 0) return;
    set({ items, index: Math.min(Math.max(index, 0), items.length - 1) });
  },
  openChat(id) {
    const { chatImages } = get();
    const idx = chatImages.findIndex((i) => i.id === id);
    if (idx >= 0) set({ items: chatImages, index: idx });
  },
  setChatImages(items) {
    set({ chatImages: items });
  },
  close() {
    set({ index: null });
  },
  step(delta) {
    const { items, index } = get();
    if (index === null || items.length === 0) return;
    set({ index: (index + delta + items.length) % items.length });
  },
}));
