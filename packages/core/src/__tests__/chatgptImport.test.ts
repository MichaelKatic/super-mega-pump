import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  extractConversationsJsonFromZip,
  loadChatGptExportFile,
  parseChatGptConversationsJson,
} from "../collector/chatgptImport.js";
import {
  encodeClaudeProjectDirName,
  findClaudeProjectDirsForRoot,
} from "../collector/multiToolCollector.js";

/** Builds a minimal single-entry ZIP archive (stored or deflate) for testing. */
function makeZip(fileName: string, content: Buffer, deflate: boolean): Buffer {
  const nameBuf = Buffer.from(fileName, "utf8");
  const payload = deflate ? zlib.deflateRawSync(content) : content;
  const method = deflate ? 8 : 0;

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(method, 8);
  localHeader.writeUInt32LE(payload.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(localHeader, 30);

  const cdOffset = localHeader.length + payload.length;
  const cdHeader = Buffer.alloc(46 + nameBuf.length);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(method, 10);
  cdHeader.writeUInt32LE(payload.length, 20);
  cdHeader.writeUInt32LE(content.length, 24);
  cdHeader.writeUInt16LE(nameBuf.length, 28);
  cdHeader.writeUInt32LE(0, 42);
  nameBuf.copy(cdHeader, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdHeader.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([localHeader, payload, cdHeader, eocd]);
}

describe("ChatGPT export parser", () => {
  const sampleExport = JSON.stringify([
    {
      id: "conv-123",
      title: "Roblox Progression Monetization",
      create_time: 1735500000.5,
      update_time: 1735500600.25,
      current_node: "n3",
      mapping: {
        root: { id: "root", parent: null, children: ["n1"], message: null },
        n1: {
          id: "n1",
          parent: "root",
          children: ["n2", "n2-abandoned"],
          message: {
            author: { role: "user" },
            content: { content_type: "text", parts: ["How should progression work?"] },
          },
        },
        "n2-abandoned": {
          id: "n2-abandoned",
          parent: "n1",
          children: [],
          message: {
            author: { role: "assistant" },
            content: { content_type: "text", parts: ["Abandoned branch reply"] },
          },
        },
        n2: {
          id: "n2",
          parent: "n1",
          children: ["n3"],
          message: {
            author: { role: "assistant" },
            content: { content_type: "text", parts: ["Start with short reward loops."] },
          },
        },
        n3: {
          id: "n3",
          parent: "n2",
          children: [],
          message: {
            author: { role: "user" },
            content: {
              content_type: "multimodal_text",
              parts: [{ content_type: "image_asset_pointer", asset_pointer: "file://img" }, "Thoughts?"],
            },
          },
        },
      },
    },
    {
      id: "conv-empty",
      title: "Empty",
      mapping: {
        n0: {
          id: "n0",
          parent: null,
          children: [],
          message: {
            author: { role: "system" },
            content: { content_type: "text", parts: ["System prompt"] },
          },
        },
      },
    },
  ]);

  it("reconstructs the active branch from current_node and skips empty/system-only chats", () => {
    const convs = parseChatGptConversationsJson(sampleExport);
    expect(convs).toHaveLength(1);
    const c = convs[0]!;
    expect(c.externalSessionId).toBe("chatgpt:conv-123");
    expect(c.title).toBe("Roblox Progression Monetization");
    expect(c.createdAt).toBe(1735500000500);
    expect(c.updatedAt).toBe(1735500600250);
    expect(c.messages).toEqual([
      { role: "user", text: "How should progression work?" },
      { role: "assistant", text: "Start with short reward loops." },
      { role: "user", text: "[Image attachment]\nThoughts?" },
    ]);
  });

  it("extracts conversations.json from a deflated ChatGPT export ZIP", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pump-chatgpt-"));
    try {
      const zipPath = path.join(dir, "chatgpt-export.zip");
      fs.writeFileSync(zipPath, makeZip("conversations.json", Buffer.from(sampleExport, "utf8"), true));
      const jsons = extractConversationsJsonFromZip(fs.readFileSync(zipPath));
      expect(jsons).toHaveLength(1);
      const convs = loadChatGptExportFile(zipPath);
      expect(convs).toHaveLength(1);
      expect(convs[0]!.title).toBe("Roblox Progression Monetization");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Claude project directory matching", () => {
  it("encodes spaces, dots, and underscores as hyphens like Claude Code", () => {
    expect(encodeClaudeProjectDirName("C:\\Users\\me\\Desktop\\christmas planning")).toContain(
      "christmas-planning",
    );
    expect(encodeClaudeProjectDirName("C:\\Users\\me\\.super-mega-pump\\chats")).toContain(
      "--super-mega-pump-chats",
    );
  });

  it("matches exact project dir plus subdirectory/worktree folders", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pump-claude-dirs-"));
    try {
      const root = path.join(dir, "my-app");
      const enc = encodeClaudeProjectDirName(root);
      const claudeProjects = path.join(dir, "claude-projects");
      fs.mkdirSync(path.join(claudeProjects, enc), { recursive: true });
      fs.mkdirSync(path.join(claudeProjects, `${enc}-apps-desktop`), { recursive: true });
      fs.mkdirSync(path.join(claudeProjects, `${enc}--claude-worktrees-foo`), { recursive: true });
      fs.mkdirSync(path.join(claudeProjects, "unrelated-project"), { recursive: true });

      const found = findClaudeProjectDirsForRoot(claudeProjects, root);
      expect(found.map((f) => ({ name: path.basename(f.dir), exact: f.isExactRoot }))).toEqual([
        { name: enc, exact: true },
        { name: `${enc}--claude-worktrees-foo`, exact: false },
        { name: `${enc}-apps-desktop`, exact: false },
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
