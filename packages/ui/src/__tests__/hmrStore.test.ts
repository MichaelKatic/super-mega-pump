import { afterEach, describe, expect, it } from "vitest";
import { createHmrStore } from "../store/hmrStore.js";

describe("createHmrStore", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("preserves the single store instance and live state while hot-swapping actions during HMR", () => {
    (globalThis as unknown as { window?: Record<string, unknown> }).window = {};

    interface DemoState {
      count: number;
      transport: string | null;
      addedLater?: string;
      bump: () => void;
    }

    const storeA = createHmrStore<DemoState>(
      "demo-hmr",
      (set) => ({
        count: 0,
        transport: null,
        bump: () => set((s) => ({ count: s.count + 1 })),
      }),
      true,
    );

    storeA.setState({ count: 5, transport: "live-bridge" });

    // Simulate Vite HMR re-evaluating the module with an updated action and a new state field
    const storeB = createHmrStore<DemoState>(
      "demo-hmr",
      (set) => ({
        count: 0,
        transport: null,
        addedLater: "default",
        bump: () => set((s) => ({ count: s.count + 10 })),
      }),
      true,
    );

    expect(storeB).toBe(storeA);
    expect(storeB.getState().count).toBe(5);
    expect(storeB.getState().transport).toBe("live-bridge");
    expect(storeB.getState().addedLater).toBe("default");

    // Both old and new subscribers observe the updated action on the shared store
    storeA.getState().bump();
    expect(storeB.getState().count).toBe(15);
  });

  it("creates independent stores when isHot is false", () => {
    (globalThis as unknown as { window?: Record<string, unknown> }).window = {};

    const s1 = createHmrStore("isolated", () => ({ value: 1 }), false);
    const s2 = createHmrStore("isolated", () => ({ value: 2 }), false);

    expect(s1).not.toBe(s2);
    expect(s1.getState().value).toBe(1);
    expect(s2.getState().value).toBe(2);
  });
});
