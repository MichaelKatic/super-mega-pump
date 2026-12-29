import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PumpStore, ToolPolicyManager, openPumpDatabase } from "../index.js";
import {
  buildCodeImagePrompt,
  buildCodexImagePrompt,
} from "../imagegen/backends.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "smp-img-test-"));

describe("image backends", () => {
  it("tells Codex to use its own image tool and where to save", () => {
    const prompt = buildCodexImagePrompt({ name: "map", prompt: "a pirate map", size: "800x600" }, "C:\out\map.png");
    expect(prompt).toContain("C:\out\map.png");
    expect(prompt).toContain("800x600");
    expect(prompt).toMatch(/built-in image generation tool/);
  });

  it("tells the coding model where to save the image and what not to use", () => {
    const prompt = buildCodeImagePrompt({ name: "chest", prompt: "a pirate map", size: "800x600" }, "C:\out\chest.png");
    expect(prompt).toContain("C:\out\chest.png");
    expect(prompt).toContain("800x600");
    expect(prompt).toMatch(/Do NOT use any AI image-generation tool/);
  });
});

describe("image tool for chats", () => {
  it("hands every Claude chat an image MCP server with the chosen engine and a notice", async () => {
    const home = tmp();
    const db = openPumpDatabase(path.join(home, "t.db"));
    try {
      const manager = new ToolPolicyManager(new PumpStore(db), home);
      manager.setImageConfigProvider(() => ({
        tool: "chatgpt",
        codeProvider: "claude",
        codeModel: "sonnet",
      }));
      const args = await manager.buildClaudeToolArgs("sess-1");
      const cfg = JSON.parse(fs.readFileSync(args.mcpConfigPath!, "utf8")) as {
        mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
      };
      const images = cfg.mcpServers["smp-images"];
      expect(images).toBeDefined();
      expect(images!.args.slice(-3)).toEqual(["mcp", "--mode", "images"]);
      expect(images!.env.SMP_IMAGE_TOOL).toBe("chatgpt");
      expect(args.systemPromptNotice).toMatch(/smp_generate_image/);
    } finally {
      db.close();
    }
  });
});
