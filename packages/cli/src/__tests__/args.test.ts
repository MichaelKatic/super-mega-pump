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
