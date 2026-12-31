import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccountProfileManager } from "../accounts/profileManager.js";
import { SessionRunner } from "../daemon/sessionRunner.js";
import { openPumpDatabase } from "../db/database.js";
import { PumpStore } from "../db/repositories.js";
import { ModelRoutingManager } from "../models/modelRouter.js";
import { AiNotesManager } from "../notes/aiNotesManager.js";
import { ProcessManager } from "../processes/processManager.js";
import { ClaudeCodeAdapter } from "../providers/claudeAdapter.js";
import { ToolPolicyManager } from "../tools/toolPolicyManager.js";

function writeFakeClaude(dir: string, script: string): void {
  fs.writeFileSync(path.join(dir, "fake.js"), script);
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(dir, "claude.cmd"), '@ECHO off\r\nnode "%dp0%\\fake.js" %*\r\n');
  } else {
    fs.writeFileSync(path.join(dir, "claude"), `#!/usr/bin/env node\nrequire("./fake.js");\n`, {
      mode: 0o755,
    });
  }
}

function runFakeTurn(dir: string, prompt: string, timeoutMs = 15000): Promise<unknown[]> {
  const completions: unknown[] = [];
  return new Promise<unknown[]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fake claude never finished")), timeoutMs);
    new ClaudeCodeAdapter().startTurn({
      cwd: dir,
      prompt,
      externalSessionId: null,
      account: null,
      env: { ...process.env },
      callbacks: {
        onExternalSessionId: () => {},
        onEvent: (type, payload) => {
          if (type === "session_completed") completions.push(payload.resultText);
        },
        onExit: () => {
          clearTimeout(timer);
          resolve(completions);
        },
      },
    });
  });
}

let dir: string;
let savedPath: string | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "smp-fake-claude-"));
  savedPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;
});
afterEach(() => {
  process.env.PATH = savedPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("Claude background task notifications", () => {
  it("does not end the turn on an orphan notification's own result", async () => {
    writeFakeClaude(
      dir,
      `
      const sys = (subtype) => console.log(JSON.stringify({ type: "system", subtype, session_id: "s1" }));
      const result = (text) => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
      let started = false;
      process.stdin.on("data", () => {
        if (started) return;
        started = true;
        sys("task_notification");
        sys("init");
        result("");
        sys("init");
        setTimeout(() => {
          console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Here is the result." }] } }));
          result("Here is the result.");
        }, 2500);
      });
      process.stdin.on("end", () => setTimeout(() => process.exit(0), 50));
      `,
    );
    const completions = await runFakeTurn(dir, "The background command you started has finished");
    expect(completions).toEqual(["", "Here is the result."]);
  }, 20000);

  it("completes immediately when task_started and task_notification occur inline during a turn", async () => {
    writeFakeClaude(
      dir,
      `
      const sys = (subtype, extra = {}) => console.log(JSON.stringify({ type: "system", subtype, session_id: "s1", ...extra }));
      const result = (text) => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
      let started = false;
      process.stdin.on("data", () => {
        if (started) return;
        started = true;
        sys("init");
        sys("task_started", { task_id: "t1" });
        sys("task_notification", { task_id: "t1" });
        sys("task_started", { task_id: "t2" });
        sys("task_notification", { task_id: "t2" });
        console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "All done." }] } }));
        result("All done.");
      });
      process.stdin.on("end", () => setTimeout(() => process.exit(0), 50));
      `,
    );
    const startedAt = Date.now();
    const completions = await runFakeTurn(dir, "Run tests", 5000);
    expect(completions).toEqual(["All done."]);
    // Should finish quickly (via stdin.end()) rather than hitting any idle timeout.
    expect(Date.now() - startedAt).toBeLessThan(2500);
  }, 10000);

  it("does not hang if an orphan task_notification is folded into the turn with only one result", async () => {
    writeFakeClaude(
      dir,
      `
      const sys = (subtype) => console.log(JSON.stringify({ type: "system", subtype, session_id: "s1" }));
      const result = (text) => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
      let started = false;
      process.stdin.on("data", () => {
        if (started) return;
        started = true;
        sys("init");
        sys("task_notification");
        console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Folded reply." }] } }));
        result("Folded reply.");
      });
      process.stdin.on("end", () => setTimeout(() => process.exit(0), 50));
      `,
    );
    const completions = await runFakeTurn(dir, "Continue", 10000);
    expect(completions).toEqual(["Folded reply."]);
  }, 15000);

  it("drains queued follow-up prompts in SessionRunner after a turn with inline task_started/task_notification", async () => {
    writeFakeClaude(
      dir,
      `
      const sys = (subtype, extra = {}) => console.log(JSON.stringify({ type: "system", subtype, session_id: "s1", ...extra }));
      const assistant = (text) => console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }));
      const result = (text) => console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
      let buf = "";
      let handled = false;
      process.stdin.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        if (handled || !buf.includes("\\n")) return;
        handled = true;
        const isFirst = buf.includes("First task");
        sys("init");
        if (isFirst) {
          sys("task_started", { task_id: "t1" });
          sys("task_notification", { task_id: "t1" });
          setTimeout(() => {
            assistant("First done.");
            result("First done.");
          }, 350);
        } else {
          assistant("Second done.");
          result("Second done.");
        }
      });
      process.stdin.on("end", () => setTimeout(() => process.exit(0), 50));
      `,
    );

    const homeDir = path.join(dir, "home");
    const projectDir = path.join(dir, "proj");
    fs.mkdirSync(homeDir, { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });

    const db = openPumpDatabase(path.join(homeDir, "pump.db"));
    const store = new PumpStore(db);
    const accounts = new AccountProfileManager(store, path.join(homeDir, "profiles"));
    const toolPolicies = new ToolPolicyManager(store, homeDir);
    const processes = new ProcessManager(() => {}, () => {});
    const modelRouter = new ModelRoutingManager(store);
    const aiNotes = new AiNotesManager(store, () => "Default");
    const runner = new SessionRunner(
      store,
      accounts,
      toolPolicies,
      processes,
      modelRouter,
      aiNotes,
      () => {},
      () => {},
      () => {},
    );

    try {
      const project = store.upsertProject({ name: "demo", rootPath: projectDir });
      const session = store.createSession({
        projectId: project.id,
        provider: "claude",
        title: "Queue drain regression",
        cwd: projectDir,
      });

      await runner.sendPrompt(session.id, "First task", "bypassPermissions", "claude:claude-sonnet-4-5");
      expect(runner.isRunning(session.id)).toBe(true);

      // Enqueue a follow-up while the first turn is still running.
      const queuedSession = await runner.sendPrompt(
        session.id,
        "Queued follow-up",
        "bypassPermissions",
        "claude:claude-sonnet-4-5",
      );
      expect(queuedSession.queuedPrompts?.length).toBe(1);

      // Wait until both turns complete and the queue has drained.
      const deadline = Date.now() + 12000;
      while (Date.now() < deadline) {
        const cur = store.getSession(session.id)!;
        const replies = store
          .getEvents(session.id)
          .filter((e) => e.type === "assistant_message")
          .map((e) => String(e.payload.text ?? ""));
        if (
          !runner.isRunning(session.id) &&
          cur.status === "completed" &&
          (cur.queuedPrompts?.length ?? 0) === 0 &&
          replies.includes("Second done.")
        ) {
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      const finalSession = store.getSession(session.id)!;
      const assistantReplies = store
        .getEvents(session.id)
        .filter((e) => e.type === "assistant_message")
        .map((e) => String(e.payload.text ?? ""));

      expect(runner.getActiveCount()).toBe(0);
      expect(finalSession.status).toBe("completed");
      expect(finalSession.queuedPrompts).toEqual([]);
      expect(assistantReplies).toEqual(["First done.", "Second done."]);
    } finally {
      await processes.stopAll();
      db.close();
    }
  }, 15000);
});
