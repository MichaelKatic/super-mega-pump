import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ManagedProcess } from "@pump/shared";
import { ProcessManager, extractBackgroundOutputFile } from "../processes/processManager.js";

describe("ProcessManager background commands", () => {
  it("keeps a CLI-backgrounded command running and flags it when the output file reports an exit", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pump-bg-"));
    const outFile = path.join(dir, "bx1.output");
    const updates: ManagedProcess[] = [];
    const pm = new ProcessManager(
      (p) => updates.push(p),
      () => {},
    );
    try {
      pm.recordChatToolStart({
        toolId: "t1",
        projectId: "p1",
        sessionId: "s1",
        sessionTitle: "Chat",
        cwd: dir,
        commandLine: "pnpm check",
        background: true,
      });
      const bgStarted = pm.recordChatToolFinish({
        toolId: "t1",
        isError: false,
        output: `Command running in background with ID: bx1. Output is being written to: ${outFile}. You will be notified when it completes.`,
      });
      expect(bgStarted?.id).toBe("agent-t1");
      expect(bgStarted?.outputFile).toBe(outFile);
      const proc = pm.list("p1")[0]!;
      expect(proc.status).toBe("running");
      expect(proc.outputFile).toBe(outFile);

      // The turn ending must not mark it finished.
      pm.finishAllForSession("s1");
      expect(pm.list("p1")[0]!.status).toBe("running");

      fs.writeFileSync(outFile, "checking...\n\n[exited with code 2]\n");
      const deadline = Date.now() + 6000;
      while (Date.now() < deadline && pm.list("p1")[0]!.status === "running") {
        await new Promise((r) => setTimeout(r, 100));
      }
      const done = pm.list("p1")[0]!;
      expect(done.status).toBe("failed");
      expect(done.exitCode).toBe(2);
      expect(done.notifyPending).toBe(true);
      expect(pm.getLogs(done.id).logs).toContain("checking...");

      expect(pm.dismissNotice(done.id)?.notifyPending).toBe(false);

      const linked = pm.setContinuedSession(done.id, "side-1", "Background: pnpm check");
      expect(linked?.continuedSessionId).toBe("side-1");
      expect(linked?.continuedSessionTitle).toBe("Background: pnpm check");
      expect(pm.list("p1")[0]!.continuedSessionId).toBe("side-1");
    } finally {
      await pm.stopAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);

  it("ignores diff/source output that mentions the background regex strings", async () => {
    const pm = new ProcessManager(() => {}, () => {});
    try {
      pm.recordChatToolStart({
        toolId: "t-diff",
        projectId: "p1",
        sessionId: "s1",
        sessionTitle: "Chat",
        cwd: os.tmpdir(),
        commandLine: "git show HEAD -- packages/core/src/processes/processManager.ts",
      });
      const bgResult = pm.recordChatToolFinish({
        toolId: "t-diff",
        isError: false,
        output: [
          "commit fa08d3f8",
          "diff --git a/packages/core/src/processes/processManager.ts b/packages/core/src/processes/processManager.ts",
          "+const BG_OUTPUT_PATH_REGEX = /Output is being written to:\\s*(.+?\\.output)/i;",
          "+const BG_STARTED_REGEX = /(running in (?:the )?background|moved to the background)/i;",
        ].join("\n"),
      });
      expect(bgResult).toBeNull();

      const proc = pm.list("p1")[0]!;
      expect(proc.status).toBe("exited");
      expect(proc.background).toBeFalsy();
      expect(proc.outputFile).toBeUndefined();
    } finally {
      await pm.stopAll();
    }
  });

  it("recognizes timeout-moved-to-background notices with absolute paths", () => {
    const winPath =
      "C:\\Users\\mkatic\\AppData\\Local\\Temp\\claude\\abc\\tasks\\b4y75wbzk.output";
    expect(
      extractBackgroundOutputFile(
        `Command did not complete within its 300s timeout and was moved to the background (ID: b4y75wbzk). Output is being written to: ${winPath}. You will be notified when it completes.`,
      ),
    ).toBe(winPath);
    expect(
      extractBackgroundOutputFile(
        "Output is being written to: \\s*(.+?\\.output)\nmoved to the background",
      ),
    ).toBeNull();
  });

  it("stops polling if a background command's output file never appears on disk", async () => {
    const missingFile = path.join(os.tmpdir(), `pump-missing-${Date.now()}.output`);
    const pm = new ProcessManager(
      () => {},
      () => {},
      { bgPollMs: 30, bgMissingFileTimeoutMs: 80 },
    );
    try {
      pm.recordChatToolStart({
        toolId: "t-miss",
        projectId: "p1",
        sessionId: "s1",
        sessionTitle: "Chat",
        cwd: os.tmpdir(),
        commandLine: "pnpm check",
        background: true,
      });
      pm.recordChatToolFinish({
        toolId: "t-miss",
        isError: false,
        output: `Command running in background with ID: bx2. Output is being written to: ${missingFile}. You will be notified when it completes.`,
      });
      expect(pm.list("p1")[0]!.status).toBe("running");

      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && pm.list("p1")[0]!.status === "running") {
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(pm.list("p1")[0]!.status).toBe("exited");
    } finally {
      await pm.stopAll();
    }
  });
});
