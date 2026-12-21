import { describe, expect, it } from "vitest";
import { installPlanFor } from "../providers/cliInstaller.js";

describe("installPlanFor", () => {
  it("uses fixed npm installs for Claude Code and Codex", () => {
    expect(installPlanFor("claude")).toEqual({
      command: "npm",
      args: ["install", "-g", "@anthropic-ai/claude-code"],
    });
    expect(installPlanFor("codex").args).toEqual(["install", "-g", "@openai/codex"]);
  });

  it("installs Antigravity with its PowerShell script on Windows and links elsewhere", () => {
    const win = installPlanFor("agy", "win32");
    expect(win.command).toBe("powershell");
    expect(win.args?.join(" ")).toContain("antigravity.google/cli/install.ps1");
    expect(installPlanFor("agy", "linux").manualUrl).toMatch(/^https:\/\//);
  });

  it("installs Ollama with winget on Windows and links elsewhere", () => {
    expect(installPlanFor("ollama", "win32").command).toBe("winget");
    expect(installPlanFor("ollama", "linux").manualUrl).toMatch(/ollama\.com/);
  });
});
