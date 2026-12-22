import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PumpStore, openPumpDatabase } from "../index.js";
import {
  findMissingAssistantMessages,
  recoverSessionFromTranscript,
} from "../daemon/sessionRecovery.js";
import type { ScraperRoots } from "../collector/multiToolCollector.js";
import type { JournalEvent } from "@pump/shared";

const tempDirs: string[] = [];
function tmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}
afterEach(() => {
  while (tempDirs.length) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // transient Windows handle lock
    }
  }
});

const ev = (seq: number, type: string, text: string): JournalEvent =>
  ({ id: seq, sessionId: "s", seq, type, payload: { text }, createdAt: seq }) as JournalEvent;

describe("findMissingAssistantMessages", () => {
  it("returns assistant messages after the last user message that Pump lacks", () => {
    const pump = [ev(1, "user_message", "fix the bug"), ev(2, "assistant_message", "looking")];
    const ext = [
      { role: "user" as const, text: "fix the bug" },
      { role: "assistant" as const, text: "looking" },
      { role: "assistant" as const, text: "found it, patching" },
      { role: "assistant" as const, text: "done" },
    ];
    expect(findMissingAssistantMessages(pump, ext)).toEqual(["found it, patching", "done"]);
  });

  it("is idempotent when the journal already has everything", () => {
    const pump = [ev(1, "user_message", "hi"), ev(2, "assistant_message", "hello")];
    const ext = [
      { role: "user" as const, text: "hi" },
      { role: "assistant" as const, text: "hello" },
    ];
    expect(findMissingAssistantMessages(pump, ext)).toEqual([]);
  });

  it("does nothing when the last user message is not in the transcript", () => {
    const pump = [ev(1, "user_message", "something else")];
    const ext = [
      { role: "user" as const, text: "unrelated" },
      { role: "assistant" as const, text: "reply" },
    ];
    expect(findMissingAssistantMessages(pump, ext)).toEqual([]);
  });

  it("tolerates wrapped prompts and Codex duplicate user lines, never recovers user text", () => {
    const pump = [ev(1, "user_message", "add tests")];
    const ext = [
      { role: "user" as const, text: "PREAMBLE\n\n---\n\nadd tests" },
      { role: "user" as const, text: "PREAMBLE\n\n---\n\nadd tests" },
      { role: "user" as const, text: "Continue from where you were paused" },
      { role: "assistant" as const, text: "tests added" },
    ];
    expect(findMissingAssistantMessages(pump, ext)).toEqual(["tests added"]);
  });
});

function setup(provider: "claude" | "codex" | "agy", externalSessionId: string) {
  const root = tmp("pump-recover-");
  const cwd = path.join(root, "proj");
  fs.mkdirSync(cwd, { recursive: true });
  const roots: ScraperRoots = {
    claudeProjectsDir: path.join(root, "claude"),
    antigravityBrainDir: path.join(root, "brain"),
    codexSessionsDir: path.join(root, "codex"),
    geminiTmpDir: path.join(root, "gemini"),
  };
  const db = openPumpDatabase(path.join(root, "t.db"));
  const store = new PumpStore(db);
  const project = store.upsertProject({ name: "proj", rootPath: cwd });
  const session = store.createSession({
    projectId: project.id,
    provider,
    accountId: null,
    title: "t",
    cwd,
    externalSessionId,
  });
  store.appendEvent(session.id, "user_message", { text: "do the thing" });
  store.appendEvent(session.id, "assistant_message", { text: "starting" });
  return { root, cwd, roots, store, session, db };
}

const lines = (...o: unknown[]) => o.map((x) => JSON.stringify(x)).join("\n") + "\n";

describe("recoverSessionFromTranscript", () => {
  it("recovers a cut-off Claude turn from ~/.claude/projects", async () => {
    const id = "11111111-1111-1111-1111-111111111111";
    const { cwd, roots, store, session, db } = setup("claude", id);
    const dir = path.join(roots.claudeProjectsDir, path.resolve(cwd).replace(/[:\\/]/g, "-"));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${id}.jsonl`),
      lines(
        { type: "user", cwd, sessionId: id, message: { content: "do the thing" } },
        { type: "assistant", cwd, sessionId: id, message: { content: [{ type: "text", text: "starting" }] } },
        { type: "assistant", cwd, sessionId: id, message: { content: [{ type: "text", text: "all finished" }] } },
      ),
    );
    const added = await recoverSessionFromTranscript(store, session.id, roots);
    expect(added.map((e) => e.payload.text)).toEqual(["all finished"]);
    expect(added[0]!.payload.recoveredFromTranscript).toBe(true);
    // second run adds nothing
    expect(await recoverSessionFromTranscript(store, session.id, roots)).toEqual([]);
    db.close();
  });

  it("recovers a cut-off Codex turn from ~/.codex/sessions", async () => {
    const id = "22222222-2222-2222-2222-222222222222";
    const { cwd, roots, store, session, db } = setup("codex", id);
    const dir = path.join(roots.codexSessionsDir, "2026", "12", "22");
    fs.mkdirSync(dir, { recursive: true });
    const msg = (role: string, text: string) => ({
      type: "response_item",
      payload: { type: "message", role, content: [{ type: "input_text", text }] },
    });
    fs.writeFileSync(
      path.join(dir, `rollout-2026-12-22T10-00-00-${id}.jsonl`),
      lines(
        { type: "session_meta", payload: { id, cwd } },
        msg("user", "do the thing"),
        msg("assistant", "starting"),
        msg("assistant", "codex result"),
      ),
    );
    const added = await recoverSessionFromTranscript(store, session.id, roots);
    expect(added.map((e) => e.payload.text)).toEqual(["codex result"]);
    db.close();
  });

  it("recovers a cut-off Antigravity turn from the brain transcript", async () => {
    const id = "33333333-3333-3333-3333-333333333333";
    const { cwd, roots, store, session, db } = setup("agy", id);
    const dir = path.join(roots.antigravityBrainDir, id, ".system_generated", "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "transcript.jsonl"),
      lines(
        { type: "USER_INPUT", content: `<USER_REQUEST>do the thing</USER_REQUEST> in ${cwd}`, created_at: "2026-12-22T10:00:00Z" },
        { type: "PLANNER_RESPONSE", content: "starting", created_at: "2026-12-22T10:00:01Z" },
        { type: "PLANNER_RESPONSE", content: "agy result", created_at: "2026-12-22T10:00:02Z" },
      ),
    );
    const added = await recoverSessionFromTranscript(store, session.id, roots);
    expect(added.map((e) => e.payload.text)).toEqual(["agy result"]);
    db.close();
  });

  it("does nothing when no transcript exists", async () => {
    const { roots, store, session, db } = setup("claude", "nope");
    expect(await recoverSessionFromTranscript(store, session.id, roots)).toEqual([]);
    db.close();
  });
});
