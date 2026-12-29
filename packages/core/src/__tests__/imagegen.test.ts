import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runImageBatch } from "../imagegen/batch.js";
import {
  buildImagePrompt,
  generateImage,
  type AgyRunner,
  type AgyRunRequest,
} from "../imagegen/imageGen.js";
import { parseAspect, parseSize, sniffImage } from "../imagegen/imageFile.js";
import { parsePromptFile, sanitizeName } from "../imagegen/promptFile.js";

function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

function jpeg(width: number, height: number): Buffer {
  const b = Buffer.alloc(40);
  Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]).copy(b, 0);
  b.writeUInt16BE(height, 7);
  b.writeUInt16BE(width, 9);
  return b;
}

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smp-imagegen-test-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A fake agy that "generates" an image into the scratch cwd it is given. */
function fakeAgy(
  write: (req: AgyRunRequest) => void,
  stdout = '{"status":"SUCCESS","conversation_id":"c1","response":"done"}',
): { runner: AgyRunner; calls: AgyRunRequest[] } {
  const calls: AgyRunRequest[] = [];
  const runner: AgyRunner = async (req) => {
    calls.push(req);
    write(req);
    return { stdout, stderr: "", exitCode: 0, timedOut: false };
  };
  return { runner, calls };
}

const NO_WAIT = () => 0;

describe("sniffImage", () => {
  it("reads PNG and JPEG dimensions", () => {
    expect(sniffImage(png(1344, 756))).toMatchObject({ format: "png", width: 1344, height: 756, ext: "png" });
    expect(sniffImage(jpeg(640, 480))).toMatchObject({ format: "jpeg", width: 640, height: 480, ext: "jpg" });
  });

  it("reads GIF and WebP (VP8X) dimensions", () => {
    const gif = Buffer.alloc(16);
    gif.write("GIF89a", 0, "ascii");
    gif.writeUInt16LE(32, 6);
    gif.writeUInt16LE(16, 8);
    expect(sniffImage(gif)).toMatchObject({ format: "gif", width: 32, height: 16 });

    const webp = Buffer.alloc(40);
    webp.write("RIFF", 0, "ascii");
    webp.write("WEBP", 8, "ascii");
    webp.write("VP8X", 12, "ascii");
    webp.writeUIntLE(99, 24, 3);
    webp.writeUIntLE(49, 27, 3);
    expect(sniffImage(webp)).toMatchObject({ format: "webp", width: 100, height: 50 });
  });

  it("rejects text, truncated and zero-size data", () => {
    expect(sniffImage(Buffer.from("I cannot generate that image."))).toBeNull();
    expect(sniffImage(png(10, 10).subarray(0, 12))).toBeNull();
    expect(sniffImage(png(0, 0))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });

  it("parses size and aspect strings", () => {
    expect(parseSize("512x512")).toEqual({ width: 512, height: 512 });
    expect(parseSize("1920×1080")).toEqual({ width: 1920, height: 1080 });
    expect(parseSize("big")).toBeNull();
    expect(parseAspect("16:9")).toEqual({ w: 16, h: 9 });
    expect(parseAspect("wide")).toBeNull();
  });
});

describe("sanitizeName", () => {
  it("cannot escape the output directory", () => {
    for (const evil of ["../../etc/passwd", "..\\..\\win.ini", "/abs/path", "a/b", "...", ""]) {
      const safe = sanitizeName(evil);
      expect(safe).not.toMatch(/[\\/]/);
      expect(safe.startsWith(".")).toBe(false);
      expect(safe.length).toBeGreaterThan(0);
    }
  });
});

describe("parsePromptFile", () => {
  it("parses a JSON array of strings and objects", () => {
    const { jobs } = parsePromptFile(
      JSON.stringify(["a red sword", { name: "potion", prompt: "blue potion", size: "512x512" }]),
      "p.json",
    );
    expect(jobs.map((j) => j.name)).toEqual(["a-red-sword", "potion"]);
    expect(jobs[1]).toMatchObject({ size: "512x512" });
  });

  it("applies style and defaults from the object form", () => {
    const parsed = parsePromptFile(
      JSON.stringify({ style: "pixel art", defaults: { aspect: "1:1" }, jobs: [{ prompt: "tree" }] }),
      "p.json",
    );
    expect(parsed.style).toBe("pixel art");
    expect(parsed.jobs[0]).toMatchObject({ aspect: "1:1" });
  });

  it("parses text files with names, comments and a style line", () => {
    const parsed = parsePromptFile(
      ["# weapons", "style: flat vector", "sword | a steel sword", "a wooden shield", "", "sword | another sword"].join("\n"),
      "p.txt",
    );
    expect(parsed.style).toBe("flat vector");
    expect(parsed.jobs.map((j) => j.name)).toEqual(["sword", "a-wooden-shield", "sword-2"]);
  });

  it("parses JSONL and resolves relative references", () => {
    const { jobs } = parsePromptFile(
      '{"prompt":"x","references":["ref.png"]}\n{"prompt":"y"}',
      "p.jsonl",
      tmp,
    );
    expect(jobs[0]!.references).toEqual([path.resolve(tmp, "ref.png")]);
    expect(jobs).toHaveLength(2);
  });

  it("reports entries with no prompt", () => {
    expect(() => parsePromptFile('[{"name":"x"}]', "p.json")).toThrow(/prompt/);
    expect(() => parsePromptFile("{}", "p.json")).toThrow(/array/);
  });
});

describe("buildImagePrompt", () => {
  it("states subject, size, aspect, references and the exact output filename", () => {
    const text = buildImagePrompt(
      { name: "sword", prompt: "a steel sword", size: "512x512", aspect: "1:1", references: ["C:\\r\\a.png"], format: "jpg" },
      "painterly",
    );
    expect(text).toContain("Subject: a steel sword");
    expect(text).toContain("painterly");
    expect(text).toContain("exactly 512x512");
    expect(text).toContain("1:1");
    expect(text).toContain("C:\\r\\a.png");
    expect(text).toContain('"sword.jpg"');
  });

  it("lets a job's own style override the batch style", () => {
    const text = buildImagePrompt({ name: "a", prompt: "p", style: "own" }, "batch");
    expect(text).toContain("own");
    expect(text).not.toContain("batch");
  });
});

describe("generateImage", () => {
  it("moves a valid image from the scratch dir into outDir and cleans up", async () => {
    const out = path.join(tmp, "out");
    const fake = fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "sword.png"), png(1344, 756)));
    const res = await generateImage({ name: "sword", prompt: "a sword", size: "1344x756" }, { outDir: out, runner: fake.runner });
    expect(res).toMatchObject({ status: "ok", width: 1344, height: 756, attempts: 1, conversationId: "c1" });
    expect(res.sizeMismatch).toBeUndefined();
    expect(fs.existsSync(path.join(out, "sword.png"))).toBe(true);
    expect(fs.existsSync(fake.calls[0]!.cwd)).toBe(false);
    expect(fake.calls[0]!.args).toContain("--dangerously-skip-permissions");
  });

  it("flags a size mismatch but still keeps the image", async () => {
    const fake = fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "x.png"), png(1024, 1024)));
    const res = await generateImage({ name: "x", prompt: "p", size: "512x512" }, { outDir: tmp, runner: fake.runner });
    expect(res).toMatchObject({ status: "ok", sizeMismatch: true });
  });

  it("picks the image up even if the agent chose a different filename, and uses the real extension", async () => {
    const fake = fakeAgy((r) => {
      fs.writeFileSync(path.join(r.cwd, "banana_sunglasses.jpg"), jpeg(640, 480));
      fs.writeFileSync(path.join(r.cwd, "notes.txt"), "not an image");
    });
    const res = await generateImage({ name: "banana", prompt: "p" }, { outDir: tmp, runner: fake.runner });
    expect(res.status).toBe("ok");
    expect(path.basename(res.file!)).toBe("banana.jpg");
  });

  it("never accepts a non-image file as the result and retries", async () => {
    const fake = fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "a.png"), "I'm sorry, I can't do that"));
    const res = await generateImage({ name: "a", prompt: "p" }, { outDir: tmp, runner: fake.runner, retries: 2, backoffMs: NO_WAIT });
    expect(res.status).toBe("failed");
    expect(res.attempts).toBe(3);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it("succeeds on a later attempt", async () => {
    let n = 0;
    const fake = fakeAgy((r) => {
      if (++n === 2) fs.writeFileSync(path.join(r.cwd, "a.png"), png(8, 8));
    });
    const res = await generateImage({ name: "a", prompt: "p" }, { outDir: tmp, runner: fake.runner, backoffMs: NO_WAIT });
    expect(res).toMatchObject({ status: "ok", attempts: 2 });
  });

  it("stops immediately and flags quota exhaustion", async () => {
    const fake = fakeAgy(() => {}, '{"status":"ERROR","response":"RESOURCE_EXHAUSTED: quota exceeded"}');
    const res = await generateImage({ name: "a", prompt: "p" }, { outDir: tmp, runner: fake.runner, backoffMs: NO_WAIT });
    expect(res).toMatchObject({ status: "failed", quotaExhausted: true, attempts: 1 });
    expect(fake.calls).toHaveLength(1);
  });

  it("skips jobs whose output already exists, without calling agy", async () => {
    fs.writeFileSync(path.join(tmp, "a.png"), png(4, 4));
    const fake = fakeAgy(() => {});
    const res = await generateImage({ name: "a", prompt: "p" }, { outDir: tmp, runner: fake.runner });
    expect(res).toMatchObject({ status: "exists", width: 4 });
    expect(fake.calls).toHaveLength(0);
  });

  it("regenerates when the existing file is corrupt, and replaces a different extension on overwrite", async () => {
    fs.writeFileSync(path.join(tmp, "a.png"), "");
    let fake = fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "a.png"), png(4, 4)));
    expect((await generateImage({ name: "a", prompt: "p" }, { outDir: tmp, runner: fake.runner })).status).toBe("ok");

    fs.writeFileSync(path.join(tmp, "b.png"), png(2, 2));
    fake = fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "b.jpg"), jpeg(9, 9)));
    const res = await generateImage({ name: "b", prompt: "p" }, { outDir: tmp, runner: fake.runner, overwrite: true });
    expect(path.basename(res.file!)).toBe("b.jpg");
    expect(fs.existsSync(path.join(tmp, "b.png"))).toBe(false);
  });

  it("rejects bad input before spending any quota", async () => {
    const fake = fakeAgy(() => {});
    const o = { outDir: tmp, runner: fake.runner };
    expect((await generateImage({ name: "a", prompt: "  " }, o)).error).toMatch(/Empty/);
    expect((await generateImage({ name: "a", prompt: "p", size: "huge" }, o)).error).toMatch(/size/);
    expect((await generateImage({ name: "a", prompt: "p", aspect: "wide" }, o)).error).toMatch(/aspect/);
    expect((await generateImage({ name: "a", prompt: "p", references: [path.join(tmp, "nope.png")] }, o)).error).toMatch(/not found/);
    expect(fake.calls).toHaveLength(0);
  });

  it("sanitises the output name so it cannot escape outDir", async () => {
    const out = path.join(tmp, "out");
    const fake = fakeAgy((r) => {
      fs.writeFileSync(path.join(r.cwd, "etc-passwd.png"), png(4, 4));
    });
    const res = await generateImage({ name: "../../etc/passwd", prompt: "p" }, { outDir: out, runner: fake.runner });
    expect(res.status).toBe("ok");
    expect(path.dirname(res.file!)).toBe(path.resolve(out));
  });

  it("passes model and reference directories through to agy", async () => {
    const ref = path.join(tmp, "refs", "style.png");
    fs.mkdirSync(path.dirname(ref));
    fs.writeFileSync(ref, png(4, 4));
    const fake = fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "a.png"), png(4, 4)));
    await generateImage(
      { name: "a", prompt: "p", references: [ref] },
      { outDir: path.join(tmp, "o"), runner: fake.runner, model: "gemini-4-neon-high" },
    );
    const args = fake.calls[0]!.args;
    expect(args[args.indexOf("--model") + 1]).toBe("gemini-4-neon-high");
    expect(args[args.indexOf("--add-dir") + 1]).toBe(path.dirname(ref));
  });
});

describe("runImageBatch", () => {
  const jobs = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `img${i}`, prompt: `p${i}` }));
  const writer = (r: AgyRunRequest) => {
    const m = /"(img\d+)\.png"/.exec(r.args[1] ?? "");
    fs.writeFileSync(path.join(r.cwd, `${m![1]}.png`), png(8, 8));
  };

  it("generates everything and writes a manifest", async () => {
    const fake = fakeAgy(writer);
    const summary = await runImageBatch(jobs(3), { outDir: tmp, runner: fake.runner, getQuota: async () => null });
    expect(summary).toMatchObject({ total: 3, ok: 3, failed: 0, notRun: 0 });
    const manifest = JSON.parse(fs.readFileSync(path.join(tmp, "manifest.json"), "utf8"));
    expect(manifest.images).toHaveLength(3);
    expect(manifest.images[0].prompt).toBe("p0");
  });

  it("never exceeds the concurrency limit", async () => {
    let inFlight = 0;
    let peak = 0;
    const runner: AgyRunner = async (req) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      writer(req);
      inFlight--;
      return { stdout: "", stderr: "", exitCode: 0, timedOut: false };
    };
    await runImageBatch(jobs(8), { outDir: tmp, runner, concurrency: 3, getQuota: async () => null });
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
    // Asking for more than the hard cap is clamped.
    peak = 0;
    await runImageBatch(jobs(10).map((j) => ({ ...j, name: `z${j.name}` })), {
      outDir: path.join(tmp, "b"),
      runner: async (req) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 10));
        fs.writeFileSync(path.join(req.cwd, `${/"(zimg\d+)\.png"/.exec(req.args[1]!)![1]}.png`), png(8, 8));
        inFlight--;
        return { stdout: "", stderr: "", exitCode: 0, timedOut: false };
      },
      concurrency: 99,
      getQuota: async () => null,
    });
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("resumes: a second run only generates what is missing", async () => {
    let fake = fakeAgy(writer);
    await runImageBatch(jobs(2), { outDir: tmp, runner: fake.runner, getQuota: async () => null });
    fake = fakeAgy(writer);
    const summary = await runImageBatch(jobs(4), { outDir: tmp, runner: fake.runner, getQuota: async () => null });
    expect(summary).toMatchObject({ ok: 2, exists: 2 });
    expect(fake.calls).toHaveLength(2);
  });

  it("halts without spending quota when remaining quota is below the floor", async () => {
    const fake = fakeAgy(writer);
    const halts: string[] = [];
    const summary = await runImageBatch(jobs(4), {
      outDir: tmp,
      runner: fake.runner,
      minQuotaPct: 10,
      getQuota: async () => ({ remainingPct: 4, limit: "Gemini Models (5-hour)" }),
      onHalt: (r) => halts.push(r),
    });
    expect(fake.calls).toHaveLength(0);
    expect(summary.notRun).toBe(4);
    expect(summary.halted).toMatch(/4%.*Gemini Models \(5-hour\)/);
    expect(halts.length).toBeGreaterThan(0);
  });

  it("still reports already-finished images when quota is low", async () => {
    fs.writeFileSync(path.join(tmp, "img0.png"), png(8, 8));
    const fake = fakeAgy(writer);
    const summary = await runImageBatch(jobs(2), {
      outDir: tmp,
      runner: fake.runner,
      getQuota: async () => ({ remainingPct: 0, limit: "x" }),
    });
    expect(summary).toMatchObject({ exists: 1, notRun: 1 });
  });

  it("a disabled floor (0) ignores quota, and unknown quota proceeds", async () => {
    const fake = fakeAgy(writer);
    const s1 = await runImageBatch(jobs(1), { outDir: tmp, runner: fake.runner, minQuotaPct: 0, getQuota: async () => ({ remainingPct: 0, limit: "x" }) });
    expect(s1.ok).toBe(1);
    const s2 = await runImageBatch(jobs(1).map((j) => ({ ...j, name: "other" })), {
      outDir: tmp,
      runner: fakeAgy((r) => fs.writeFileSync(path.join(r.cwd, "other.png"), png(8, 8))).runner,
      getQuota: async () => null,
    });
    expect(s2.ok).toBe(1);
  });

  it("stops dispatching after agy reports quota exhaustion", async () => {
    const fake = fakeAgy(() => {}, '{"status":"ERROR","response":"quota exceeded"}');
    const summary = await runImageBatch(jobs(5), {
      outDir: tmp,
      runner: fake.runner,
      concurrency: 1,
      getQuota: async () => null,
      backoffMs: NO_WAIT,
    });
    expect(summary.failed).toBe(1);
    expect(summary.notRun).toBe(4);
    expect(summary.halted).toMatch(/quota/i);
    expect(fake.calls).toHaveLength(1);
  });

  it("keeps going past an ordinary failure", async () => {
    const fake = fakeAgy((r) => {
      if (!/"img1\.png"/.test(r.args[1]!)) writer(r);
    });
    const summary = await runImageBatch(jobs(3), {
      outDir: tmp,
      runner: fake.runner,
      retries: 0,
      getQuota: async () => null,
    });
    expect(summary).toMatchObject({ ok: 2, failed: 1, notRun: 0 });
  });

  it("stops cleanly when cancelled", async () => {
    const ac = new AbortController();
    const fake = fakeAgy((r) => {
      writer(r);
      ac.abort();
    });
    const summary = await runImageBatch(jobs(5), {
      outDir: tmp,
      runner: fake.runner,
      concurrency: 1,
      signal: ac.signal,
      getQuota: async () => null,
    });
    expect(summary.ok).toBe(1);
    expect(summary.notRun).toBe(4);
    expect(summary.halted).toBe("Cancelled.");
  });
});
