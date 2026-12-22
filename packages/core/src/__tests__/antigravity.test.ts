import { describe, expect, it } from "vitest";
import {
  agyPermissionArgs,
  buildAgyArgs,
  parseAntigravityStreamLine,
} from "../providers/antigravityAdapter.js";
import { parseAgyUsage } from "../models/planUsage.js";
import { LEGACY_MODEL_IDS, MODEL_CATALOG } from "../models/modelRouter.js";

const line = (o: unknown) => JSON.stringify(o);

describe("agy 1.6 print-mode args", () => {
  it("never passes the prompt or a bare --print (agy treats --print as taking a value)", () => {
    const args = buildAgyArgs({ externalSessionId: "c1", model: "gemini-4-neon-low", permissionMode: "acceptEdits" });
    expect(args).toContain("--print=");
    expect(args).not.toContain("--print");
    expect(args.slice(0, 4)).toEqual(["--input-format", "stream-json", "--output-format", "stream-json"]);
    expect(args).toEqual(expect.arrayContaining(["--conversation", "c1", "--model", "gemini-4-neon-low", "--mode", "accept-edits"]));
    expect(args[args.length - 1]).toBe("--print=");
  });

  it("maps permission modes", () => {
    expect(agyPermissionArgs("bypassPermissions")).toEqual(["--dangerously-skip-permissions"]);
    expect(agyPermissionArgs("plan")).toEqual(["--mode", "plan"]);
    expect(agyPermissionArgs("auto")).toEqual(["--mode", "auto"]);
    expect(agyPermissionArgs("manual")).toEqual([]);
  });
});

describe("parseAntigravityStreamLine (event format)", () => {
  it("parses init into session id + model", () => {
    const out = parseAntigravityStreamLine(
      line({ event: "init", conversation_id: "conv1", init: { model: "gemini-4-neon-low" } }),
    );
    expect(out[0]).toEqual({ type: "external_session", payload: { sessionId: "conv1" } });
    expect(out[1]?.eventType).toBe("session_started");
    expect(out[1]?.payload.model).toBe("gemini-4-neon-low");
  });

  it("streams agent text and marks step completion", () => {
    const delta = parseAntigravityStreamLine(
      line({ event: "step_update", step_update: { conversation_id: "c", step_index: 3, state: "ACTIVE", step_type: "agent_response", text_delta: "a.txt" } }),
    );
    expect(delta).toEqual([{ type: "event", eventType: "text_delta", payload: { text: "a.txt", agyStepIndex: 3 } }]);
    const done = parseAntigravityStreamLine(
      line({ event: "step_update", step_update: { conversation_id: "c", step_index: 3, state: "DONE", step_type: "agent_response", text_delta: "\n" } }),
    );
    expect(done.map((e) => e.eventType)).toEqual(["text_delta", "assistant_message"]);
    expect(done[1]?.payload.agyStepDone).toBe(3);
  });

  it("parses tool start and finish", () => {
    const start = parseAntigravityStreamLine(
      line({ event: "step_update", step_update: { conversation_id: "c", step_index: 2, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "ls" } } } }),
    );
    expect(start[0]?.eventType).toBe("tool_call");
    expect(start[0]?.payload).toMatchObject({ toolId: "c:2", toolName: "run_command", input: { CommandLine: "ls" } });
    const end = parseAntigravityStreamLine(
      line({ event: "step_update", step_update: { conversation_id: "c", step_index: 2, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { output: "a.txt" } } }),
    );
    expect(end[0]?.eventType).toBe("tool_result");
    expect(end[0]?.payload).toMatchObject({ toolId: "c:2", content: "a.txt", isError: false });
  });

  it("parses success and error results", () => {
    const ok = parseAntigravityStreamLine(
      line({ event: "result", result: { conversation_id: "c", status: "SUCCESS", response: "OK\n", usage: { input_tokens: 10, output_tokens: 2 } } }),
    );
    expect(ok.map((e) => e.eventType ?? e.type)).toEqual(["external_session", "usage", "session_completed"]);
    expect(ok[2]?.payload).toMatchObject({ subtype: "success", isError: false, resultText: "OK" });

    const bad = parseAntigravityStreamLine(
      line({ event: "result", result: { status: "ERROR", response: "", error: "boom" } }),
    );
    expect(bad.map((e) => e.eventType)).toEqual(["error", "session_completed"]);
    expect(bad[0]?.payload.message).toBe("boom");
    expect(bad[1]?.payload.isError).toBe(true);
  });
});

describe("parseAgyUsage", () => {
  it("converts remaining_fraction buckets into used % limits", () => {
    const limits = parseAgyUsage({
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.978, reset_time: "2026-12-27T19:09:27Z" },
                { id: "gemini-5h", window: "5h", remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    });
    expect(limits).toEqual([
      { id: "agy:gemini-weekly", label: "Gemini Models (Weekly)", window: "Weekly", usedPct: 2.2, resetsAt: Date.parse("2026-12-27T19:09:27Z") },
      { id: "agy:gemini-5h", label: "Gemini Models (5-hour)", window: "5-hour", usedPct: 0, resetsAt: undefined },
    ]);
  });
});

describe("model catalog", () => {
  it("maps every retired id onto an entry that exists", () => {
    const ids = new Set(MODEL_CATALOG.map((m) => m.id));
    for (const target of Object.values(LEGACY_MODEL_IDS)) expect(ids.has(target)).toBe(true);
  });
});
