import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ManagedProcess } from "@pump/shared";
import { ProcessManager } from "../processes/processManager.js";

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
      pm.recordChatToolFinish({
        toolId: "t1",
        isError: false,
        output: `Command running in background with ID: bx1. Output is being written to: ${outFile}. You will be notified when it completes.`,
      });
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
    } finally {
      await pm.stopAll();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 15000);
});
