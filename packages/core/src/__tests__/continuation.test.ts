import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PumpStore, openPumpDatabase } from "../index.js";
import {
  clearContinuationIds,
  getAllContinuationIds,
  getContinuationId,
  setContinuationId,
} from "../daemon/continuation.js";

describe("per-provider continuation ids", () => {
  it("keeps each provider's CLI session id separate and reads the legacy key as Claude's", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pump-cont-"));
    const db = openPumpDatabase(path.join(dir, "t.db"));
    const store = new PumpStore(db);
    store.setSetting("pump_continuation_id:s1", "claude-legacy");

    // A Claude id must never be handed to agy (`conversation not found`).
    expect(getContinuationId(store, "s1", "agy")).toBeNull();
    expect(getContinuationId(store, "s1", "claude")).toBe("claude-legacy");

    setContinuationId(store, "s1", "agy", "agy-conv");
    expect(getContinuationId(store, "s1", "agy")).toBe("agy-conv");
    expect(getAllContinuationIds(store, "s1")).toEqual({ claude: "claude-legacy", agy: "agy-conv" });

    clearContinuationIds(store, "s1");
    expect(getAllContinuationIds(store, "s1")).toEqual({});
    db.close();
  });
});
