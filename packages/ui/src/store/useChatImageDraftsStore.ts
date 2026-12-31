import { create } from "zustand";

export interface AttachedImageDraft {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  thumbnailDataUrl: string;
  base64: string;
  /** Set when editing an already-saved queued image so it isn't rewritten to disk. */
  savedPath?: string;
}

/** Stored form: dataUrl is rebuilt from base64 on load to halve the size. */
type StoredImage = Omit<AttachedImageDraft, "dataUrl">;

const DB_NAME = "smp-chat-image-drafts";
const STORE = "drafts";
export const EMPTY_IMAGES: AttachedImageDraft[] = [];

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

const dbPromise = openDb();
const dirtyKeys = new Set<string>();

async function persist(key: string, images: AttachedImageDraft[]): Promise<void> {
  const db = await dbPromise;
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readwrite");
    if (images.length === 0) {
      tx.objectStore(STORE).delete(key);
    } else {
      const stored: StoredImage[] = images.map(({ dataUrl: _d, ...rest }) => rest);
      tx.objectStore(STORE).put(stored, key);
    }
  } catch {
    // ignore storage errors
  }
}

interface ChatImageDraftsState {
  images: Record<string, AttachedImageDraft[]>;
  setImages: (
    key: string,
    value:
      | AttachedImageDraft[]
      | ((prev: AttachedImageDraft[]) => AttachedImageDraft[]),
  ) => void;
  moveImages: (fromKey: string, toKey: string) => void;
}

export const useChatImageDraftsStore = create<ChatImageDraftsState>((set, get) => ({
  images: {},

  setImages(key, value) {
    dirtyKeys.add(key);
    const prev = get().images[key] ?? EMPTY_IMAGES;
    const next = typeof value === "function" ? value(prev) : value;
    if (next === prev) return;
    set((state) => {
      const copy = { ...state.images };
      if (next.length === 0) delete copy[key];
      else copy[key] = next;
      return { images: copy };
    });
    void persist(key, next);
  },

  moveImages(fromKey, toKey) {
    const list = get().images[fromKey];
    if (!list || list.length === 0) return;
    get().setImages(toKey, (prev) => [...prev, ...list]);
    get().setImages(fromKey, []);
  },
}));

// Restore drafts saved before a reload / editor restart
void (async () => {
  const db = await dbPromise;
  if (!db) return;
  try {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const keysReq = store.getAllKeys();
    const valsReq = store.getAll();
    tx.oncomplete = () => {
      const keys = keysReq.result as string[];
      const vals = valsReq.result as StoredImage[][];
      useChatImageDraftsStore.setState((state) => {
        const merged = { ...state.images };
        keys.forEach((k, i) => {
          if (dirtyKeys.has(k) || merged[k]) return;
          const list = (vals[i] ?? []).map((img) => ({
            ...img,
            dataUrl: img.base64
              ? `data:${img.mimeType};base64,${img.base64}`
              : img.thumbnailDataUrl,
          }));
          if (list.length > 0) merged[k] = list;
        });
        return { images: merged };
      });
    };
  } catch {
    // ignore
  }
})();
