import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPumpDatabase } from "../db/database.js";
import { PumpStore } from "../db/repositories.js";
import {
  CodeAnalysisLoadTracker,
  isHeavyAnalysisPrompt,
} from "../models/analysisEscalation.js";
import { ModelRoutingManager } from "../models/modelRouter.js";

const tmpDirs: string[] = [];

function makeRouter(): ModelRoutingManager {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "smp-escalation-"));
  tmpDirs.push(dir);
  const db = openPumpDatabase(path.join(dir, "pump.sqlite"));
  const store = new PumpStore(db);
  return new ModelRoutingManager(store);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors on Windows
    }
  }
});

describe("isHeavyAnalysisPrompt", () => {
  it("detects multi-file and whole-codebase analysis prompts", () => {
    expect(isHeavyAnalysisPrompt("Audit all files in the auth layer for races")).toBe(true);
    expect(isHeavyAnalysisPrompt("Find the root cause across the codebase")).toBe(true);
    expect(
      isHeavyAnalysisPrompt(
        "Compare Sidebar.tsx, WorkspaceTabs.tsx, usePumpStore.ts, and renderer.tsx",
      ),
    ).toBe(true);
  });

  it("does not flag small focused prompts", () => {
    expect(isHeavyAnalysisPrompt("Fix typo in README.md")).toBe(false);
    expect(isHeavyAnalysisPrompt("Rename button label in TopToolbar.tsx")).toBe(false);
  });
});

describe("CodeAnalysisLoadTracker", () => {
  it("escalates once 6 distinct code files are read", () => {
    const tracker = new CodeAnalysisLoadTracker();
    for (let i = 1; i <= 5; i++) {
      tracker.recordToolCall("read_file", { Path: `/repo/src/file${i}.ts` }, `t${i}`);
      expect(tracker.check().escalate).toBe(false);
    }
    tracker.recordToolCall("read_file", { Path: "/repo/src/file6.ts" }, "t6");
    const check = tracker.check();
    expect(check.escalate).toBe(true);
    expect(check.filesCount).toBe(6);
    expect(tracker.getAnalyzedFiles()).toHaveLength(6);
  });

  it("ignores image files and base64 blobs when measuring code load", () => {
    const tracker = new CodeAnalysisLoadTracker();
    for (let i = 1; i <= 8; i++) {
      tracker.recordToolCall("Read", { file_path: `/repo/paste-${i}.png` }, `img${i}`);
      tracker.recordToolResult(`img${i}`, `data:image/png;base64,${"A".repeat(50_000)}`);
    }
    expect(tracker.check().escalate).toBe(false);
    expect(tracker.getAnalyzedFiles()).toHaveLength(0);
  });

  it("escalates on heavy cumulative code read across >=4 files", () => {
    const tracker = new CodeAnalysisLoadTracker();
    for (let i = 1; i <= 4; i++) {
      tracker.recordToolCall("Read", { file_path: `/repo/mod${i}.ts` }, `r${i}`);
      tracker.recordToolResult(`r${i}`, "x".repeat(10_000));
    }
    const check = tracker.check();
    expect(check.escalate).toBe(true);
    expect(check.analyzedChars).toBe(40_000);
  });

  it("records file mutations so mid-edit runs are never interrupted", () => {
    const tracker = new CodeAnalysisLoadTracker();
    expect(tracker.hasMutatedFiles).toBe(false);
    tracker.recordToolCall("edit_file", { Path: "/repo/a.ts" }, "e1");
    expect(tracker.hasMutatedFiles).toBe(true);
  });
});

describe("ModelRoutingManager heavy-analysis escalation", () => {
  it("picks a frontier model upfront for heavy multi-file analysis prompts", () => {
    const router = makeRouter();
    const heavy = router.selectModelForPrompt(
      "Trace the root cause across the entire codebase",
    );
    expect(heavy?.tier).toBe("frontier");

    const simple = router.selectModelForPrompt("Rename this button text");
    expect(simple?.id).toBe("codex:gpt-6.2-sol");
  });

  it("escalates balanced/fast models to an installed frontier model and skips already-frontier models", () => {
    const router = makeRouter();
    const fromBalanced = router.selectPowerfulModel(
      "codex:gpt-6.2-sol",
      (p) => p === "claude" || p === "codex" || p === "agy",
    );
    expect(fromBalanced?.tier).toBe("frontier");
    expect(fromBalanced?.id).toBe("claude:opus");

    // When Claude CLI isn't installed, falls through to the next installed frontier model
    const withoutClaude = router.selectPowerfulModel(
      "codex:gpt-6.2-sol",
      (p) => p === "codex" || p === "agy",
    );
    expect(withoutClaude?.tier).toBe("frontier");
    expect(withoutClaude?.provider).not.toBe("claude");

    // Already on a frontier model -> no escalation needed
    const alreadyFrontier = router.selectPowerfulModel("claude:opus", () => true);
    expect(alreadyFrontier).toBeUndefined();
  });
});
