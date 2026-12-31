import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPumpDatabase } from "../db/database.js";
import { PumpStore } from "../db/repositories.js";
import {
  SessionTitler,
  buildTitleTranscript,
  cleanTitle,
  defaultTitleFromMessages,
} from "../sessions/sessionTitler.js";

const dirs: string[] = [];
const closers: Array<() => void> = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smp-titler-"));
  dirs.push(tmp);
  const db = openPumpDatabase(path.join(tmp, "t.db"));
  closers.push(() => db.close());
  const store = new PumpStore(db);
  const project = store.upsertProject({ name: "p", rootPath: tmp });
  const make = (source: "pump" | "external_cli", titleCustom = false) => {
    const s = store.createSession({
      projectId: project.id,
      provider: "claude",
      title: "Old title",
      cwd: tmp,
      source,
      ...(source === "external_cli" ? { originTool: "claude_code" as const } : {}),
    });
    if (titleCustom) store.updateSession(s.id, { titleCustom: true });
    for (let i = 0; i < 6; i++) {
      store.appendEvent(s.id, i % 2 === 0 ? "user_message" : "assistant_message", {
        text: `message ${i}`,
      });
    }
    return store.getSession(s.id)!;
  };
  return { store, make };
}

const wait = () => new Promise((r) => setTimeout(r, 900));

describe("title helpers", () => {
  it("cleans model output into a short title", () => {
    expect(cleanTitle('Title: "Fix the login bug."')).toBe("Fix the login bug");
    expect(cleanTitle("")).toBeNull();
  });

  it("keeps long transcripts bounded and includes the latest messages", () => {
    const msgs = Array.from({ length: 200 }, (_, i) => ({
      role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
      text: `message-${i} ` + "x".repeat(300),
    }));
    const t = buildTitleTranscript(msgs);
    expect(t.length).toBeLessThan(15_500);
    expect(t).toContain("message-0 ");
    expect(t).toContain("message-199 ");
  });

  it("derives the default title from the first user message", () => {
    expect(
      defaultTitleFromMessages([
        { role: "assistant", text: "hi" },
        { role: "user", text: "  Build   the thing \n now " },
      ]),
    ).toBe("Build the thing now");
  });
});

describe("SessionTitler", () => {
  it("renames imported chats when enabled, never user-named ones", async () => {
    const { store, make } = setup();
    const titler = new SessionTitler(store, () => {}, async () => "Generated name");
    const auto = make("external_cli");
    const custom = make("external_cli", true);

    titler.onImported(auto); // disabled: nothing happens
    await wait();
    expect(store.getSession(auto.id)!.title).toBe("Old title");

    titler.setSettings({ autoRenameImported: true });
    titler.onImported(custom);
    await wait();
    expect(store.getSession(custom.id)!.title).toBe("Old title");
    expect(store.getSession(auto.id)!.title).toBe("Generated name");
  });

  it("morphs titles after enough new messages and skips custom names", async () => {
    const { store, make } = setup();
    let n = 0;
    const titler = new SessionTitler(store, () => {}, async () => `Title ${++n}`);
    titler.setSettings({ morphingNames: true });
    const s = make("pump");
    const custom = make("pump", true);

    titler.onTurnCompleted(s.id);
    titler.onTurnCompleted(custom.id);
    await wait();
    expect(store.getSession(s.id)!.title).toBe("Title 1");
    expect(store.getSession(custom.id)!.title).toBe("Old title");

    // Too few new messages: no regeneration
    store.appendEvent(s.id, "user_message", { text: "one more" });
    titler.onTurnCompleted(s.id);
    await wait();
    expect(store.getSession(s.id)!.title).toBe("Title 1");

    for (let i = 0; i < 4; i++) store.appendEvent(s.id, "user_message", { text: `m${i}` });
    titler.onTurnCompleted(s.id);
    await wait();
    expect(store.getSession(s.id)!.title).toBe("Title 2");
  });

  it("never queues or renames imported internal helper prompt sessions", async () => {
    const { store } = setup();
    const project = store.listProjects()[0]!;
    let calls = 0;
    const titler = new SessionTitler(store, () => {}, async () => {
      calls++;
      return "Should not run";
    });
    titler.setSettings({ autoRenameImported: true });

    const helperSession = store.createSession({
      projectId: project.id,
      provider: "claude",
      title: "Write a short, specific title (3 to 7 words) for the...",
      cwd: project.rootPath,
      source: "external_cli",
      originTool: "claude_code",
    });
    store.appendEvent(helperSession.id, "user_message", {
      text: "Write a short, specific title (3 to 7 words) for the conversation below.",
      importedFrom: "claude_code",
    });

    titler.onImported(store.getSession(helperSession.id)!);
    await wait();
    expect(calls).toBe(0);
  });
});
