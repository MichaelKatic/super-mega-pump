/**
 * Live smoke test: sends a trivial prompt to every model in the catalog through
 * the real provider CLIs. Uses real quota, so it only runs when targeted:
 *
 *   pnpm --filter @pump/core test:models
 *
 * (or set SMP_LIVE_MODELS=1). Providers whose CLI isn't installed are skipped.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL_CATALOG } from "../models/modelRouter.js";
import { runAdapterTurn } from "../providers/headless.js";
import { findExecutable } from "../providers/claudeAdapter.js";

const LIVE =
  process.env.SMP_LIVE_MODELS === "1" ||
  (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === "live";

const CLI: Record<string, string> = { claude: "claude", codex: "codex", agy: "agy", ollama: "ollama" };

describe.skipIf(!LIVE)("live model smoke test", () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "smp-model-smoke-"));

  for (const model of MODEL_CATALOG) {
    it.concurrent(
      `${model.displayName} (${model.id}) answers a simple prompt`,
      async (ctx) => {
        if (!(await findExecutable(CLI[model.provider] ?? model.provider))) {
          ctx.skip();
          return;
        }
        const result = await runAdapterTurn({
          provider: model.provider,
          model: model.modelName,
          prompt: "Reply with exactly the word PONG and nothing else.",
          cwd,
          // The default chat mode, so the flags real chats use are exercised.
          permissionMode: "acceptEdits",
          noSessionPersistence: true,
        });
        const text = result.text.trim();
        expect(
          { exitCode: result.exitCode, errors: result.errors, text: text.slice(0, 300) },
          `${model.id} failed`,
        ).toMatchObject({ exitCode: 0, errors: [] });
        expect(text.toUpperCase()).toContain("PONG");
      },
      240_000,
    );
  }
});
