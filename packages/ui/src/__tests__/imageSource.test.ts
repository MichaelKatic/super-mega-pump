import { afterEach, describe, expect, it, vi } from "vitest";
import { isPreviewableImage, resolveImageSrc } from "../lib/imageSource.js";

describe("isPreviewableImage", () => {
  it("accepts the formats the desktop bridge can read, any case, any separator", () => {
    for (const p of [
      "assets/quakeblox/misc/roblox_banana_guy.png",
      "a.JPG",
      "dir\sub\pic.jpeg",
      "x.webp",
      "x.gif",
      "x.bmp",
    ]) {
      expect(isPreviewableImage(p), p).toBe(true);
    }
  });

  it("rejects everything else, including dotfiles and look-alikes", () => {
    for (const p of ["notes.txt", "icon.svg", "photo.png.bak", "png", ".png", "dir.png/readme", "a.pngx", ""]) {
      expect(isPreviewableImage(p), p).toBe(false);
    }
  });
});

describe("resolveImageSrc cache", () => {
  const original = (globalThis as { window?: unknown }).window;
  afterEach(() => {
    (globalThis as { window?: unknown }).window = original;
  });

  function bridge(read: (p: string) => Promise<string | null>) {
    (globalThis as { window?: unknown }).window = { pumpDesktop: { readImageDataUrl: read } };
  }

  it("serves repeat requests from cache but re-reads disk when fresh is requested", async () => {
    let version = 1;
    const read = vi.fn(async () => `data:image/png;base64,v${version}`);
    bridge(read);
    const ref = { path: "C:/proj/a.png" };

    expect(await resolveImageSrc(ref)).toBe("data:image/png;base64,v1");
    version = 2;
    expect(await resolveImageSrc(ref)).toBe("data:image/png;base64,v1"); // cached
    expect(read).toHaveBeenCalledTimes(1);

    expect(await resolveImageSrc(ref, { fresh: true })).toBe("data:image/png;base64,v2");
    expect(await resolveImageSrc(ref)).toBe("data:image/png;base64,v2"); // cache updated
  });

  it("does not keep serving a deleted image after a fresh read fails", async () => {
    let exists = true;
    bridge(async () => (exists ? "data:image/png;base64,ok" : null));
    const ref = { path: "C:/proj/gone.png" };
    expect(await resolveImageSrc(ref)).toBe("data:image/png;base64,ok");
    exists = false;
    expect(await resolveImageSrc(ref, { fresh: true })).toBeNull();
    expect(await resolveImageSrc(ref)).toBeNull();
  });

  it("returns null without a desktop bridge and passes data/url refs straight through", async () => {
    (globalThis as { window?: unknown }).window = {};
    expect(await resolveImageSrc({ path: "C:/x.png" })).toBeNull();
    expect(await resolveImageSrc({ dataUrl: "data:image/png;base64,a" })).toBe("data:image/png;base64,a");
    expect(await resolveImageSrc({ url: "https://x/y.png" })).toBe("https://x/y.png");
  });
});
