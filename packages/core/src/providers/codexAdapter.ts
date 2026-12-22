import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import type {
  AccountProfile,
  NormalizedEventType,
  ProviderAuthStatus,
  ProviderCapabilities,
  ProviderCliStatus,
} from "@pump/shared";
import { findExecutable, resolveSpawnTarget } from "./claudeAdapter.js";
import type {
  ProviderAdapter,
  ProviderTurnHandle,
  ProviderTurnOptions,
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface ParsedProviderEvent {
  type: "external_session" | "event";
  eventType?: NormalizedEventType;
  payload: Record<string, unknown>;
}

/**
 * Pure parser for a single NDJSON line emitted by `codex exec --json`.
 * Exported for unit testing.
 */
export function parseCodexStreamLine(line: string): ParsedProviderEvent[] {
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
        payload: { text: trimmed + "\n" },
      },
    ];
  }

  const out: ParsedProviderEvent[] = [];
  const evType = typeof data.type === "string" ? data.type : "";

  if (evType === "thread.started") {
    const threadId = typeof data.thread_id === "string" ? data.thread_id : null;
    if (threadId) {
      out.push({ type: "external_session", payload: { sessionId: threadId } });
    }
    out.push({
      type: "event",
      eventType: "session_started",
      payload: {
        subtype: "init",
        model: data.model ?? null,
        sessionId: threadId,
      },
    });
    return out;
  }

  if (
    (evType === "item.started" ||
      evType === "item.updated" ||
      evType === "item.completed") &&
    data.item &&
    typeof data.item === "object"
  ) {
    const item = data.item as Record<string, unknown>;
    const itemType = typeof item.type === "string" ? item.type : "";
    const itemId = typeof item.id === "string" ? item.id : "";

    if (itemType === "agent_message") {
      const text = typeof item.text === "string" ? item.text : "";
      if (text) {
        if (evType === "item.completed") {
          out.push({
            type: "event",
            eventType: "assistant_message",
            payload: { text },
          });
        } else {
          out.push({
            type: "event",
            eventType: "text_delta",
            payload: { text },
          });
        }
      }
      return out;
    }

    if (itemType === "reasoning") {
      const text = typeof item.text === "string" ? item.text : "";
      if (text) {
        out.push({
          type: "event",
          eventType: "thinking_delta",
          payload: { text },
        });
      }
      return out;
    }

    if (itemType === "command_execution") {
      const command = typeof item.command === "string" ? item.command : "";
      if (evType === "item.started") {
        out.push({
          type: "event",
          eventType: "tool_call",
          payload: {
            toolId: itemId,
            toolName: "Bash",
            input: { command },
          },
        });
      } else if (evType === "item.completed") {
        const output =
          typeof item.aggregated_output === "string"
            ? item.aggregated_output
            : "";
        const exitCode = typeof item.exit_code === "number" ? item.exit_code : 0;
        out.push({
          type: "event",
          eventType: "tool_result",
          payload: {
            toolId: itemId,
            content: output,
            isError: exitCode !== 0 || item.status === "failed",
          },
        });
      }
      return out;
    }

    if (itemType === "file_change") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const files = changes
        .map((c) =>
          c && typeof c === "object" && typeof (c as Record<string, unknown>).path === "string"
            ? ((c as Record<string, unknown>).path as string)
            : null,
        )
        .filter((f): f is string => Boolean(f));

      if (evType === "item.started") {
        out.push({
          type: "event",
          eventType: "tool_call",
          payload: {
            toolId: itemId,
            toolName: "Edit",
            input: { files },
          },
        });
      } else if (evType === "item.completed") {
        if (files.length > 0) {
          out.push({
            type: "event",
            eventType: "files_touched",
            payload: { files },
          });
        }
        out.push({
          type: "event",
          eventType: "tool_result",
          payload: {
            toolId: itemId,
            content: files.join(", "),
            isError: item.status === "failed",
          },
        });
      }
      return out;
    }

    if (itemType === "mcp_tool_call" || itemType === "web_search") {
      const toolName =
        itemType === "web_search"
          ? "WebSearch"
          : typeof item.tool === "string"
            ? item.tool
            : "mcp_tool";
      if (evType === "item.started") {
        out.push({
          type: "event",
          eventType: "tool_call",
          payload: {
            toolId: itemId,
            toolName,
            input:
              item.arguments && typeof item.arguments === "object"
                ? (item.arguments as Record<string, unknown>)
                : { query: item.query ?? "" },
          },
        });
      } else if (evType === "item.completed") {
        out.push({
          type: "event",
          eventType: "tool_result",
          payload: {
            toolId: itemId,
            content:
              typeof item.result === "string"
                ? item.result
                : JSON.stringify(item.result ?? ""),
            isError: item.status === "failed",
          },
        });
      }
      return out;
    }

    return out;
  }

  if (evType === "turn.completed") {
    if (data.usage && typeof data.usage === "object") {
      const u = data.usage as Record<string, unknown>;
      out.push({
        type: "event",
        eventType: "usage",
        payload: {
          inputTokens: typeof u.input_tokens === "number" ? u.input_tokens : 0,
          outputTokens: typeof u.output_tokens === "number" ? u.output_tokens : 0,
          cacheReadTokens:
            typeof u.cached_input_tokens === "number" ? u.cached_input_tokens : 0,
          totalCostUsd: null,
        },
      });
    }
    out.push({
      type: "event",
      eventType: "session_completed",
      payload: {
        subtype: "success",
        isError: false,
      },
    });
    return out;
  }

  if (evType === "turn.failed" || evType === "error") {
    const errObj =
      data.error && typeof data.error === "object"
        ? (data.error as Record<string, unknown>)
        : data;
    const message =
      typeof errObj.message === "string"
        ? errObj.message
        : "Codex execution failed";
    out.push({
      type: "event",
      eventType: "error",
      payload: { message },
    });
    return out;
  }

  return out;
}

/**
 * Maps Pump permission modes onto `codex exec` flags. (`--full-auto` was removed
 * from codex-cli; `--approve-for-me` is its replacement.)
 */
export function codexPermissionArgs(
  mode: ProviderTurnOptions["permissionMode"],
  disableTools?: boolean,
): string[] {
  const m = mode ?? "acceptEdits";
  if (m === "bypassPermissions") return ["--dangerously-bypass-approvals-and-sandbox"];
  if (m === "plan" || m === "manual" || disableTools) return ["--sandbox", "read-only"];
  return ["--approve-for-me"];
}

export class CodexAdapter implements ProviderAdapter {
  readonly provider = "codex" as const;
  readonly displayName = "OpenAI Codex";
  readonly supportedInMilestone1 = true;
  readonly supported = true;
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    resume: true,
    structuredOutput: true,
    mcpConfig: false,
    authCheck: true,
  };

  async detectCli(): Promise<ProviderCliStatus> {
    const exe = await findExecutable("codex");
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
    if (env.OPENAI_API_KEY) {
      return {
        signedIn: true,
        byToken: true,
        detail: "OPENAI_API_KEY configured",
      };
    }
    const exe = await findExecutable("codex");
    if (!exe) {
      return { signedIn: false, detail: "codex CLI not installed" };
    }
    try {
      const { stdout } = await execFileAsync(exe, ["login", "status"], {
        timeout: 5000,
        env,
        windowsHide: true,
      });
      const text = stdout.trim();
      const signedIn =
        /logged in|signed in|authenticated/i.test(text) &&
        !/not logged in|not signed in/i.test(text);
      return { signedIn, detail: text || undefined };
    } catch {
      return { signedIn: false, detail: "Not signed in" };
    }
  }

  getLoginCommand(_account: AccountProfile | null): string[] {
    return ["codex", "login"];
  }

  startTurn(options: ProviderTurnOptions): ProviderTurnHandle {
    const args: string[] = ["exec"];
    let tempSchemaPath: string | null = null;

    if (options.externalSessionId) {
      args.push("resume", options.externalSessionId);
    }

    args.push("--json", "--skip-git-repo-check");

    if (options.model) {
      args.push("--model", options.model);
    }

    args.push(...codexPermissionArgs(options.permissionMode, options.disableTools));

    if (options.extraDirs?.length) {
      for (const dir of options.extraDirs) {
        args.push("--add-dir", dir);
      }
    }

    if (options.jsonSchema) {
      if (fs.existsSync(options.jsonSchema)) {
        args.push("--output-schema", options.jsonSchema);
      } else {
        tempSchemaPath = path.join(
          os.tmpdir(),
          `smp-codex-schema-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
        );
        fs.writeFileSync(tempSchemaPath, options.jsonSchema, "utf8");
        args.push("--output-schema", tempSchemaPath);
      }
    }

    // Read prompt from stdin
    args.push("-");

    const target = resolveSpawnTarget("codex");
    const child = spawn(target.command, [...target.prefixArgs, ...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let interrupted = false;
    let exited = false;
    let lastAssistantText = "";

    const cleanupTemp = () => {
      if (tempSchemaPath) {
        try {
          fs.unlinkSync(tempSchemaPath);
        } catch {
          // ignore
        }
        tempSchemaPath = null;
      }
    };

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const parsed = parseCodexStreamLine(line);
      for (const item of parsed) {
        if (item.type === "external_session") {
          const sid = item.payload.sessionId;
          if (typeof sid === "string") {
            options.callbacks.onExternalSessionId(sid);
          }
        } else if (item.eventType) {
          if (
            item.eventType === "assistant_message" &&
            typeof item.payload.text === "string"
          ) {
            lastAssistantText = item.payload.text;
          }
          if (item.eventType === "session_completed" && options.jsonSchema && lastAssistantText) {
            try {
              const parsedAnswer = JSON.parse(lastAssistantText);
              options.callbacks.onEvent("answer", { value: parsedAnswer });
            } catch {
              // ignore non-JSON fallback
            }
          }
          options.callbacks.onEvent(item.eventType, item.payload);
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      // Codex prints advisory "WARNING: ..." notes on stderr; they aren't failures.
      if (text && !/^WARNING:/i.test(text)) {
        options.callbacks.onEvent("error", { message: text, source: "stderr" });
      }
    });

    child.on("error", (err) => {
      cleanupTemp();
      options.callbacks.onEvent("error", {
        message: `Failed to spawn codex CLI: ${err.message}`,
      });
      if (!exited) {
        exited = true;
        options.callbacks.onExit(1, interrupted);
      }
    });

    child.on("close", (code) => {
      rl.close();
      cleanupTemp();
      if (!exited) {
        exited = true;
        options.callbacks.onExit(code, interrupted);
      }
    });

    // Compose prompt with optional system prompt file / notice
    let promptText = options.prompt;
    const preambles: string[] = [];
    if (options.systemPromptFile && fs.existsSync(options.systemPromptFile)) {
      try {
        preambles.push(fs.readFileSync(options.systemPromptFile, "utf8").trim());
      } catch {
        // ignore unreadable system prompt file
      }
    }
    if (options.toolPolicy?.systemPromptNotice) {
      preambles.push(options.toolPolicy.systemPromptNotice);
    }
    if (preambles.length > 0) {
      promptText = `${preambles.join("\n\n")}\n\n---\n\n${promptText}`;
    }

    child.stdin.write(promptText);
    child.stdin.end();

    return {
      respondControlRequest() {
        // Codex exec runs non-interactively
      },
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

export function createCodexAdapter(): ProviderAdapter {
  return new CodexAdapter();
}
