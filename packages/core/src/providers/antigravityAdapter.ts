import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import { promisify } from "node:util";
import type {
  AccountProfile,
  ProviderAuthStatus,
  ProviderCapabilities,
  ProviderCliStatus,
} from "@pump/shared";
import { findExecutable } from "./claudeAdapter.js";
import type { ParsedProviderEvent } from "./codexAdapter.js";
import type {
  ProviderAdapter,
  ProviderTurnHandle,
  ProviderTurnOptions,
} from "./types.js";

const execFileAsync = promisify(execFile);

/**
 * Pure parser for a single stdout line emitted by Antigravity CLI (`agy`).
 * Supports NDJSON event lines as well as plain text streaming fallback.
 */
export function parseAntigravityStreamLine(line: string): ParsedProviderEvent[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return [
      {
        type: "event",
        eventType: "text_delta",
        payload: { text: line + "\n" },
      },
    ];
  }

  const out: ParsedProviderEvent[] = [];
  const sid =
    typeof data.session_id === "string"
      ? data.session_id
      : typeof data.conversation_id === "string"
        ? data.conversation_id
        : null;
  if (sid) {
    out.push({ type: "external_session", payload: { sessionId: sid } });
  }

  const msgType = typeof data.type === "string" ? data.type : "";
  if (msgType === "init" || msgType === "session_started" || msgType === "system") {
    out.push({
      type: "event",
      eventType: "session_started",
      payload: {
        subtype: data.subtype ?? "init",
        model: data.model ?? null,
        sessionId: sid,
      },
    });
    return out;
  }

  if (msgType === "text_delta" || msgType === "delta" || msgType === "chunk") {
    const text =
      typeof data.text === "string"
        ? data.text
        : typeof data.delta === "string"
          ? data.delta
          : "";
    if (text) {
      out.push({ type: "event", eventType: "text_delta", payload: { text } });
    }
    return out;
  }

  if (msgType === "thinking" || msgType === "thinking_delta") {
    const text = typeof data.text === "string" ? data.text : "";
    if (text) {
      out.push({ type: "event", eventType: "thinking_delta", payload: { text } });
    }
    return out;
  }

  if (msgType === "assistant" || msgType === "message") {
    const text =
      typeof data.text === "string"
        ? data.text
        : typeof data.content === "string"
          ? data.content
          : "";
    if (text) {
      out.push({
        type: "event",
        eventType: "assistant_message",
        payload: { text },
      });
    }
    return out;
  }

  if (msgType === "tool_call" || msgType === "tool_use") {
    out.push({
      type: "event",
      eventType: "tool_call",
      payload: {
        toolId: typeof data.id === "string" ? data.id : "",
        toolName:
          typeof data.name === "string"
            ? data.name
            : typeof data.tool === "string"
              ? data.tool
              : "tool",
        input:
          data.input && typeof data.input === "object"
            ? (data.input as Record<string, unknown>)
            : {},
      },
    });
    return out;
  }

  if (msgType === "tool_result") {
    out.push({
      type: "event",
      eventType: "tool_result",
      payload: {
        toolId: typeof data.tool_use_id === "string" ? data.tool_use_id : "",
        content:
          typeof data.content === "string"
            ? data.content
            : JSON.stringify(data.content ?? ""),
        isError: Boolean(data.is_error),
      },
    });
    return out;
  }

  if (msgType === "result" || msgType === "done" || msgType === "completed") {
    out.push({
      type: "event",
      eventType: "session_completed",
      payload: {
        subtype: data.subtype ?? "success",
        isError: Boolean(data.is_error),
        resultText: typeof data.result === "string" ? data.result : undefined,
      },
    });
    return out;
  }

  if (msgType === "error") {
    out.push({
      type: "event",
      eventType: "error",
      payload: {
        message:
          typeof data.message === "string" ? data.message : "Antigravity CLI error",
      },
    });
    return out;
  }

  return out;
}

export class AntigravityAdapter implements ProviderAdapter {
  readonly provider = "agy" as const;
  readonly displayName = "Antigravity CLI (Google)";
  readonly supportedInMilestone1 = true;
  readonly supported = true;
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    resume: true,
    structuredOutput: false,
    mcpConfig: true,
    authCheck: true,
  };

  async detectCli(): Promise<ProviderCliStatus> {
    const exe = await findExecutable("agy");
    if (!exe) {
      return {
        provider: this.provider,
        displayName: this.displayName,
        installed: false,
        supportedInMilestone1: true,
        supported: true,
        capabilities: this.capabilities,
      };
    }
    let version: string | undefined;
    try {
      const { stdout } = await execFileAsync(exe, ["--version"], {
        timeout: 3000,
        windowsHide: true,
      });
      version = stdout.trim();
    } catch {
      version = undefined;
    }
    return {
      provider: this.provider,
      displayName: this.displayName,
      installed: true,
      executablePath: exe,
      version,
      supportedInMilestone1: true,
      supported: true,
      capabilities: this.capabilities,
    };
  }

  async checkAuth(
    _account: AccountProfile | null,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<ProviderAuthStatus> {
    if (env.GEMINI_API_KEY || env.GOOGLE_API_KEY) {
      return {
        signedIn: true,
        byToken: true,
        detail: "Google/Gemini API key configured",
      };
    }
    const exe = await findExecutable("agy");
    if (!exe) {
      return { signedIn: false, detail: "agy CLI not installed" };
    }
    try {
      const { stdout } = await execFileAsync(exe, ["auth", "status"], {
        timeout: 5000,
        env,
        windowsHide: true,
      });
      const text = stdout.trim();
      const signedIn =
        /logged in|signed in|authenticated|active/i.test(text) &&
        !/not logged in|not signed in/i.test(text);
      return { signedIn, detail: text || undefined };
    } catch {
      return { signedIn: false, detail: "Not signed in" };
    }
  }

  getLoginCommand(_account: AccountProfile | null): string[] {
    return ["agy", "login"];
  }

  startTurn(options: ProviderTurnOptions): ProviderTurnHandle {
    const args: string[] = ["--print", "--output-format", "stream-json"];

    if (options.externalSessionId) {
      args.push("--resume", options.externalSessionId);
    }

    if (options.model) {
      args.push("--model", options.model);
    }

    let promptText = options.prompt;
    const preambles: string[] = [];
    if (options.systemPromptFile && fs.existsSync(options.systemPromptFile)) {
      try {
        preambles.push(fs.readFileSync(options.systemPromptFile, "utf8").trim());
      } catch {
        // ignore
      }
    }
    if (options.toolPolicy?.systemPromptNotice) {
      preambles.push(options.toolPolicy.systemPromptNotice);
    }
    if (preambles.length > 0) {
      promptText = `${preambles.join("\n\n")}\n\n---\n\n${promptText}`;
    }

    const child = spawn("agy", args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let interrupted = false;
    let exited = false;
    let sawCompleted = false;
    let collectedText = "";

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const parsed = parseAntigravityStreamLine(line);
      for (const item of parsed) {
        if (item.type === "external_session") {
          const sid = item.payload.sessionId;
          if (typeof sid === "string") {
            options.callbacks.onExternalSessionId(sid);
          }
        } else if (item.eventType) {
          if (item.eventType === "text_delta" && typeof item.payload.text === "string") {
            collectedText += item.payload.text;
          } else if (item.eventType === "session_completed") {
            sawCompleted = true;
          }
          options.callbacks.onEvent(item.eventType, item.payload);
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        options.callbacks.onEvent("error", { message: text, source: "stderr" });
      }
    });

    child.on("error", (err) => {
      options.callbacks.onEvent("error", {
        message: `Failed to spawn agy CLI: ${err.message}`,
      });
      if (!exited) {
        exited = true;
        options.callbacks.onExit(1, interrupted);
      }
    });

    child.on("close", (code) => {
      rl.close();
      if (!sawCompleted && code === 0 && collectedText.trim()) {
        options.callbacks.onEvent("assistant_message", {
          text: collectedText.trim(),
        });
        options.callbacks.onEvent("session_completed", {
          subtype: "success",
          isError: false,
          resultText: collectedText.trim(),
        });
      }
      if (!exited) {
        exited = true;
        options.callbacks.onExit(code, interrupted);
      }
    });

    child.stdin.write(promptText);
    child.stdin.end();

    return {
      respondControlRequest() {},
      async pause() {
        interrupted = true;
        if (exited) return;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (!exited) child.kill("SIGKILL");
            resolve();
          }, 5000);
          child.once("close", () => {
            clearTimeout(timer);
            resolve();
          });
          child.kill("SIGINT");
        });
      },
      abort() {
        interrupted = true;
        if (!exited) {
          child.kill("SIGTERM");
        }
      },
    };
  }
}

export function createAntigravityAdapter(): ProviderAdapter {
  return new AntigravityAdapter();
}
