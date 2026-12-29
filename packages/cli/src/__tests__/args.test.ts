import { describe, expect, it } from "vitest";
import { parseSmpArgs } from "../args.js";

describe("parseSmpArgs", () => {
  it("parses drop-in Claude-compatible prompt flags", () => {
    const cmd = parseSmpArgs([
      "-p",
      "Fix the bug",
      "--provider",
      "codex",
      "--model",
      "gpt-5.3-codex",
      "--output-format",
      "claude-stream-json",
      "--resume",
      "sess_1",
      "--permission-mode",
      "acceptEdits",
      "--add-dir",
      "/tmp/a",
      "--add-dir",
      "/tmp/b",
      "--tools",
      "",
      "--no-session-persistence",
    ]);

    expect(cmd).toEqual({
      kind: "run",
      prompt: "Fix the bug",
      provider: "codex",
      model: "gpt-5.3-codex",
      outputFormat: "claude-stream-json",
      resume: "sess_1",
      permissionMode: "acceptEdits",
      extraDirs: ["/tmp/a", "/tmp/b"],
      jsonSchema: undefined,
      systemPromptFile: undefined,
      disableTools: true,
      noSessionPersistence: true,
      cwd: undefined,
    });
  });

  it("parses whoami, providers, and mcp subcommands", () => {
    expect(parseSmpArgs(["auth", "status", "--provider", "claude", "--json"])).toEqual({
      kind: "whoami",
      provider: "claude",
      json: true,
    });

    expect(parseSmpArgs(["providers", "--json"])).toEqual({
      kind: "providers",
      json: true,
      includeAuth: true,
    });

    expect(
      parseSmpArgs(["mcp", "--mode", "tools", "--transport", "http", "--port", "9123"]),
    ).toEqual({
      kind: "mcp",
      mode: "tools",
      transport: "http",
      port: 9123,
      host: "127.0.0.1",
    });
  });
});

describe("smp image", () => {
  it("parses a single-image request", () => {
    const cmd = parseSmpArgs([
      "image", "a red", "sword", "--name", "sword", "--aspect", "16:9", "--size", "512x512",
      "--format", "jpeg", "--ref", "a.png", "--ref", "b.png", "--style", "pixel art",
      "-o", "out", "--overwrite", "--retries", "1", "--json",
    ]);
    expect(cmd).toMatchObject({
      kind: "image",
      action: "generate",
      prompt: "a red sword",
      flags: {
        name: "sword", aspect: "16:9", size: "512x512", format: "jpg",
        references: ["a.png", "b.png"], style: "pixel art", outDir: "out",
        overwrite: true, retries: 1, json: true,
      },
    });
  });

  it("parses batch, quota and help", () => {
    expect(parseSmpArgs(["image", "batch", "p.json", "-c", "3", "--min-quota", "0", "--dry-run"])).toMatchObject({
      kind: "image", action: "batch", file: "p.json",
      flags: { concurrency: 3, minQuotaPct: 0, dryRun: true },
    });
    expect(parseSmpArgs(["image", "batch"])).toMatchObject({ action: "batch", file: null });
    expect(parseSmpArgs(["image", "quota", "--json"])).toMatchObject({ action: "quota", flags: { json: true } });
    expect(parseSmpArgs(["image", "--help"])).toMatchObject({ action: "help" });
  });

  it("keeps a prompt that starts with a dash", () => {
    expect(parseSmpArgs(["image", "- a red sword on white"])).toMatchObject({
      action: "generate", prompt: "- a red sword on white",
    });
  });

  it("reports a missing prompt as null", () => {
    expect(parseSmpArgs(["image", "--out", "x"])).toMatchObject({ action: "generate", prompt: null });
  });
});
