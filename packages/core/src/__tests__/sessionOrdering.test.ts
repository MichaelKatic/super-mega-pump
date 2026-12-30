import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PumpStore, openPumpDatabase } from "../index.js";

describe("new session ordering", () => {
  it("puts a new chat above manually ordered siblings instead of after them", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pump-order-"));
    const db = openPumpDatabase(path.join(dir, "t.db"));
    const store = new PumpStore(db);
    const project = store.upsertProject({ name: "demo", rootPath: dir });
    const mk = (title: string, placeAtTop = false) =>
      store.createSession({
        projectId: project.id,
        provider: "claude",
        title,
        cwd: dir,
        placeAtTop,
      });

    // No manual order yet: new chats stay unordered (pure recency).
    const a = mk("a", true);
    expect(a.sortOrder).toBe(0);

    const b = mk("b");
    store.moveAndReorderSessions(b.id, null, [b.id, a.id]);

    const c = mk("c", true);
    expect(c.sortOrder).toBe(1);
    const order = Object.fromEntries(
      store.listSessions(project.id).map((s) => [s.title, s.sortOrder]),
    );
    expect(order).toEqual({ c: 1, b: 2, a: 3 });

    // Imports (no placeAtTop) don't disturb the manual order.
    expect(mk("imported").sortOrder).toBe(0);
    db.close();
  });
});
