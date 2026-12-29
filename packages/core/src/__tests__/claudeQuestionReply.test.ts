import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeCodeAdapter, parseClaudeStreamLine } from "../providers/claudeAdapter.js";

const QUESTIONS = [
  {
    question: "What should the image show?",
    header: "Image",
    multiSelect: false,
    options: [{ label: "Weapon" }, { label: "Skin" }],
  },
];

/**
 * A stand-in for the `claude` CLI that behaves like the real one for AskUserQuestion:
 * it asks via a stdio permission request and records exactly what it is sent back.
 */
const FAKE_CLAUDE = `
const fs = require("fs");
const out = process.env.FAKE_CLAUDE_OUT;
let asked = false;
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.type === "user" && !asked) {
      asked = true;
      console.log(JSON.stringify({
        type: "control_request",
        request_id: "req-1",
        request: { subtype: "can_use_tool", tool_name: "AskUserQuestion",
                   input: { questions: ${JSON.stringify(QUESTIONS)} } },
      }));
    } else if (msg.type === "control_response") {
      fs.writeFileSync(out, line);
      process.exit(0);
    }
  }
});
`;

let dir: string;
let savedPath: string | undefined;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "smp-fake-claude-"));
  fs.writeFileSync(path.join(dir, "fake.js"), FAKE_CLAUDE);
  if (process.platform === "win32") {
    // resolveSpawnTarget runs the JS entry of an npm-style .cmd shim with node.
    fs.writeFileSync(path.join(dir, "claude.cmd"), '@ECHO off\r\nnode "%dp0%\\fake.js" %*\r\n');
  } else {
    fs.writeFileSync(path.join(dir, "claude"), `#!/usr/bin/env node\nrequire("./fake.js");\n`, {
      mode: 0o755,
    });
  }
  savedPath = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ""}`;
});
afterEach(() => {
  process.env.PATH = savedPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Runs one turn, answers the question the way SMP's UI does, returns what claude received. */
async function answerQuestion(
  respond: (handle: { respondControlRequest: Function }, promptId: string) => void,
): Promise<Record<string, any>> {
  const out = path.join(dir, "received.json");
  const adapter = new ClaudeCodeAdapter();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("fake claude never finished")), 15000);
    const handle = adapter.startTurn({
      cwd: dir,
      prompt: "hi",
      externalSessionId: null,
      account: null,
      env: { ...process.env, FAKE_CLAUDE_OUT: out },
      callbacks: {
        onExternalSessionId: () => {},
        onEvent: (type, payload) => {
          if (type === "question_prompt") respond(handle, String(payload.promptId));
        },
        onExit: () => {
          clearTimeout(timer);
          resolve();
        },
      },
    });
  });
  return JSON.parse(fs.readFileSync(out, "utf8"));
}

describe("answering a Claude AskUserQuestion", () => {
  it("carries the original questions in the question_prompt payload", () => {
    const events = parseClaudeStreamLine(
      JSON.stringify({
        type: "control_request",
        request_id: "req-1",
        request: { tool_name: "AskUserQuestion", input: { questions: QUESTIONS } },
      }),
    );
    const prompt = events.find((e) => e.eventType === "question_prompt");
    expect(prompt?.payload.input).toEqual({ questions: QUESTIONS });
  });

  it("echoes the questions back with the answer so Claude accepts it", async () => {
    const received = await answerQuestion((h, id) =>
      h.respondControlRequest(id, { approved: true, responseText: "A roblox banana guy" }),
    );
    expect(received.response).toMatchObject({ subtype: "success", request_id: "req-1" });
    const body = received.response.response;
    expect(body.behavior).toBe("allow");
    // The regression: `questions` was missing, which Claude rejects as a schema error.
    expect(body.updatedInput.questions).toEqual(QUESTIONS);
    expect(body.updatedInput.answers).toEqual({
      "What should the image show?": "A roblox banana guy",
    });
  });

  it("delivers a denial reason unchanged", async () => {
    const received = await answerQuestion((h, id) =>
      h.respondControlRequest(id, { approved: false, responseText: "Not now" }),
    );
    expect(received.response.response).toEqual({ behavior: "deny", message: "Not now" });
  });
});
