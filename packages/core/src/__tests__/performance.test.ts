import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import { openPumpDatabase } from "../db/database.js";
import { PumpStore } from "../db/repositories.js";

describe("Core SQLite store performance regression budgets", () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const dir = tmpDirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it("keeps starSession, listSessions, appendEvent, getEvents, and pruneNoiseSessions within latency budgets on 500 sessions", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smp-perf-"));
    tmpDirs.push(dir);
    const db = openPumpDatabase(path.join(dir, "pump.db"));
    const store = new PumpStore(db);

    try {
      const project = store.upsertProject({
        name: "perf-repo",
        rootPath: dir,
        gitRemote: null,
        defaultBranch: "main",
      });

      const sessionIds: string[] = [];
      for (let i = 0; i < 500; i++) {
        const s = store.createSession({
          projectId: project.id,
          provider: "claude",
          accountId: null,
          title: `Session ${i}`,
          cwd: dir,
        });
        sessionIds.push(s.id);
      }

      // 1. Starring 50 sessions must stay well under 250ms total (<5ms/op)
      const tStar0 = performance.now();
      for (let i = 0; i < 50; i++) {
        store.updateSession(sessionIds[i]!, { starred: i % 2 === 0 });
      }
      const starMs = performance.now() - tStar0;
      expect(starMs).toBeLessThan(250);

      // 2. Listing 500 sessions must complete in <40ms
      const tList0 = performance.now();
      const listed = store.listSessions(project.id);
      const listMs = performance.now() - tList0;
      expect(listed).toHaveLength(500);
      expect(listMs).toBeLessThan(40);

      // 3. Appending 200 events must complete in <250ms
      const targetId = sessionIds[0]!;
      const tAppend0 = performance.now();
      for (let i = 0; i < 200; i++) {
        store.appendEvent(targetId, "text_delta", { text: `token-${i}` });
      }
      const appendMs = performance.now() - tAppend0;
      expect(appendMs).toBeLessThan(250);

      // 4. Reading 200 events must complete in <25ms
      const tRead0 = performance.now();
      const events = store.getEvents(targetId);
      const readMs = performance.now() - tRead0;
      expect(events).toHaveLength(200);
      expect(readMs).toBeLessThan(25);

      // 5. Pruning noise across 500 sessions must complete in <60ms
      const tPrune0 = performance.now();
      store.pruneNoiseSessions();
      const pruneMs = performance.now() - tPrune0;
      expect(pruneMs).toBeLessThan(60);

      console.info(
        `[core-perf] star50=${starMs.toFixed(1)}ms list500=${listMs.toFixed(1)}ms append200=${appendMs.toFixed(1)}ms read200=${readMs.toFixed(1)}ms prune500=${pruneMs.toFixed(1)}ms`,
      );
    } finally {
      db.close();
    }
  });
});
