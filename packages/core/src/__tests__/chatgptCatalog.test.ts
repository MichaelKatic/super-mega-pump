import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  chatGptConversationUrl,
  loadCodexChatGptCatalog,
} from "../collector/chatgptImport.js";

function makeCodexDb(dir: string): void {
  const db = new Database(path.join(dir, "codex.db"));
  db.exec(`CREATE TABLE local_thread_catalog (
    host_id TEXT, thread_id TEXT, display_title TEXT, source_created_at REAL,
    source_updated_at REAL, source_kind TEXT, missing_candidate INTEGER DEFAULT 0)`);
  const ins = db.prepare(
    "INSERT INTO local_thread_catalog VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  ins.run("chatgpt:x", "6ae79031-2910-83e9-93d0-fce264c1f77c", "Movie guessing app", 1798500000.5, 1798580849.576, "chatgpt", 0);
  ins.run("chatgpt:x", "6ae65464-31f8-83ea-9fe8-45c1acf58815", "  Valve\n Sizes ", 1798400000, null, "chatgpt", 0);
  ins.run("chatgpt:x", "6ae6324c-9108-83eb-9bc7-cc03cb63637a", "Gone", 1798400000, 1798400001, "chatgpt", 1);
  ins.run("local", "01a07409-2793-7c33-a6e1-a4812242d2a9", "Codex thread", 1788653152, 1798669355, "vscode", 0);
  ins.run("chatgpt:x", "bad id; rm -rf", "Unsafe", 1, 2, "chatgpt", 0);
  db.close();
}

describe("Codex Desktop ChatGPT catalog", () => {
  it("imports only ChatGPT rows with safe ids, normalised titles and ms timestamps", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smp-cg-catalog-"));
    try {
      makeCodexDb(dir);
      const entries = loadCodexChatGptCatalog(
        dir,
        (f) => new Database(f, { readonly: true, fileMustExist: true }),
      ).sort((a, b) => b.updatedAt - a.updatedAt);
      expect(entries.map((e) => e.title)).toEqual(["Movie guessing app", "Valve Sizes"]);
      expect(entries[0]!.externalSessionId).toBe("chatgpt:6ae79031-2910-83e9-93d0-fce264c1f77c");
      expect(entries[0]!.createdAt).toBe(1798500000500);
      expect(entries[0]!.updatedAt).toBe(1798580849576);
      // Missing updated time falls back to created time.
      expect(entries[1]!.updatedAt).toBe(entries[1]!.createdAt);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns nothing when codex.db is absent", () => {
    expect(
      loadCodexChatGptCatalog(path.join(os.tmpdir(), "smp-no-such-dir"), () => {
        throw new Error("should not open");
      }),
    ).toEqual([]);
  });

  it("builds chatgpt.com links only for safe ids", () => {
    expect(chatGptConversationUrl("chatgpt:6ae79031-2910-83e9-93d0-fce264c1f77c")).toBe(
      "https://chatgpt.com/c/6ae79031-2910-83e9-93d0-fce264c1f77c",
    );
    expect(chatGptConversationUrl("chatgpt:../../evil")).toBeNull();
  });
});
