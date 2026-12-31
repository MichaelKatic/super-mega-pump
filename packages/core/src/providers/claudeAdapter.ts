import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import type {
  AccountProfile,
  ProviderAuthStatus,
  ProviderCapabilities,
  ProviderCliStatus,
} from "@pump/shared";
import type {
  ProviderAdapter,
  ProviderTurnHandle,
  ProviderTurnOptions,
} from "./types.js";

const execFileAsync = promisify(execFile);

export async function findExecutable(cmd: string): Promise<string | undefined> {
  return findExecutableSync(cmd);
}

/**
 * Resolves how to spawn a CLI without a shell. On Windows, npm installs CLIs as
 * `.cmd` shims that `spawn()` can't launch directly (ENOENT); for those we run the
 * shim's JS entry point with node instead, which keeps argument quoting intact.
 */
export function resolveSpawnTarget(cmd: string): { command: string; prefixArgs: string[] } {
  if (process.platform !== "win32") return { command: cmd, prefixArgs: [] };
  const exe = findExecutableSync(cmd);
  if (!exe) return { command: cmd, prefixArgs: [] };
  if (!/\.(cmd|bat)$/i.test(exe)) return { command: exe, prefixArgs: [] };
  try {
    const shim = fs.readFileSync(exe, "utf8");
    const m = shim.match(/"%~?dp0%?\\([^"]+\.(?:c|m)?js)"/i);
    if (m?.[1]) {
      const dir = path.dirname(exe);
      const script = path.join(dir, m[1]);
      const localNode = path.join(dir, "node.exe");
      if (fs.existsSync(script)) {
        return {
          command: fs.existsSync(localNode) ? localNode : "node",
          prefixArgs: [script],
        };
      }
    }
  } catch {
    // fall through
  }
  return { command: exe, prefixArgs: [] };
}

export function findExecutableSync(cmd: string): string | undefined {
  if (!cmd) return undefined;
  const isWin = process.platform === "win32";
  if (path.isAbsolute(cmd) || cmd.includes("/") || cmd.includes("\\")) {
    return fs.existsSync(cmd) ? cmd : undefined;
  }

  const pathEnv = process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const pathExts = isWin
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM")
        .split(";")
        .filter(Boolean)
    : [""];

  const hasExt = isWin && /\.[a-z0-9]+$/i.test(cmd);
  const candidates = hasExt ? [cmd] : pathExts.map((ext) => `${cmd}${ext}`);

  for (const dir of dirs) {
    for (const file of candidates) {
      const full = path.join(dir, file);
      try {
        const st = fs.statSync(full);
        if (st.isFile()) return full;
      } catch {
        // Not in this PATH entry
      }
    }
  }
  return undefined;
}

function extractTouchedFiles(toolName: string, input: Record<string, unknown>): string[] {
  const fileTools = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "edit_file", "write_file"]);
  if (!fileTools.has(toolName)) return [];
  const candidates = [input.file_path, input.path, input.Path, input.notebook_path];
  return candidates.filter((v): v is string => typeof v === "string" && v.length > 0);
}

/**
 * Pure parser for a single NDJSON line emitted by `claude --print --output-format stream-json`.
 * Exported for unit testing.
 */
export function parseClaudeStreamLine(
  line: string,
): Array<{ type: "external_session" | "event"; eventType?: Parameters<ProviderTurnOptions["callbacks"]["onEvent"]>[0]; payload: Record<string, unknown> }> {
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

  const out: Array<{
    type: "external_session" | "event";
    eventType?: Parameters<ProviderTurnOptions["callbacks"]["onEvent"]>[0];
    payload: Record<string, unknown>;
  }> = [];

  if (typeof data.session_id === "string" && data.session_id.length > 0) {
    out.push({
      type: "external_session",
      payload: { sessionId: data.session_id },
    });
  }

  const msgType = data.type;

  if (msgType === "system") {
    out.push({
      type: "event",
      eventType: "session_started",
      payload: {
        subtype: data.subtype ?? "init",
        model: data.model ?? null,
        sessionId: data.session_id ?? null,
        ...(typeof data.task_id === "string" && data.task_id
          ? { taskId: data.task_id }
          : {}),
      },
    });
    return out;
  }

  if (msgType === "stream_event" && data.event && typeof data.event === "object") {
    const ev = data.event as Record<string, unknown>;
    if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
      const delta = ev.delta as Record<string, unknown>;
      if (delta.type === "text_delta" && typeof delta.text === "string") {
        out.push({
          type: "event",
          eventType: "text_delta",
          payload: { text: delta.text },
        });
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
        out.push({
          type: "event",
          eventType: "thinking_delta",
          payload: { text: delta.thinking },
        });
      }
    }
    return out;
  }

  if (msgType === "assistant" && data.message && typeof data.message === "object") {
    const message = data.message as Record<string, unknown>;
    const content = Array.isArray(message.content) ? message.content : [];
    const textParts: string[] = [];

    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string") {
        textParts.push(b.text);
      } else if (b.type === "tool_use") {
        const toolName = typeof b.name === "string" ? b.name : "tool";
        const toolId = typeof b.id === "string" ? b.id : "";
        const input =
          b.input && typeof b.input === "object"
            ? (b.input as Record<string, unknown>)
            : {};

        if (toolName === "AskUserQuestion") {
          const questions = Array.isArray(input.questions) ? input.questions : [];
          const first = (questions[0] ?? input) as Record<string, unknown>;
          out.push({
            type: "event",
            eventType: "question_prompt",
            payload: {
              promptId: toolId || `q-${Date.now()}`,
              question:
                typeof first.question === "string"
                  ? first.question
                  : "Claude has a question:",
              options: Array.isArray(first.options) ? first.options : [],
              multiSelect: Boolean(first.multiSelect),
            },
          });
        } else {
          out.push({
            type: "event",
            eventType: "tool_call",
            payload: { toolId, toolName, input },
          });
          const touched = extractTouchedFiles(toolName, input);
          if (touched.length > 0) {
            out.push({
              type: "event",
              eventType: "files_touched",
              payload: { files: touched },
            });
          }
        }
      }
    }

    if (textParts.length > 0) {
      out.push({
        type: "event",
        eventType: "assistant_message",
        payload: { text: textParts.join("\n") },
      });
    }
    return out;
  }

  if (msgType === "user" && data.message && typeof data.message === "object") {
    const message = data.message as Record<string, unknown>;
    const content = Array.isArray(message.content) ? message.content : [];
    for (const block of content) {
      if (!block || typeof block !== "object") continue;
      const b = block as Record<string, unknown>;
      if (b.type === "tool_result") {
        out.push({
          type: "event",
          eventType: "tool_result",
          payload: {
            toolId: b.tool_use_id ?? "",
            isError: Boolean(b.is_error),
            content:
              typeof b.content === "string"
                ? b.content
                : JSON.stringify(b.content ?? ""),
          },
        });
      }
    }
    return out;
  }

  if (msgType === "control_request") {
    const req =
      data.request && typeof data.request === "object"
        ? (data.request as Record<string, unknown>)
        : {};
    const requestId = typeof data.request_id === "string" ? data.request_id : `req-${Date.now()}`;
    const toolName = typeof req.tool_name === "string" ? req.tool_name : "tool";
    const input =
      req.input && typeof req.input === "object"
        ? (req.input as Record<string, unknown>)
        : {};

    if (toolName === "AskUserQuestion") {
      const questions = Array.isArray(input.questions) ? input.questions : [];
      const first = (questions[0] ?? input) as Record<string, unknown>;
      out.push({
        type: "event",
        eventType: "question_prompt",
        payload: {
          promptId: requestId,
          question:
            typeof first.question === "string"
              ? first.question
              : "Claude needs your input:",
          options: Array.isArray(first.options) ? first.options : [],
          multiSelect: Boolean(first.multiSelect),
          // Claude requires the original `questions` echoed back in updatedInput when
          // the question is answered, so keep the full tool input with the prompt.
          input,
        },
      });
    } else {
      const descParts = [
        typeof req.description === "string" ? req.description.trim() : "",
        typeof req.decision_reason === "string" ? req.decision_reason.trim() : "",
      ].filter(Boolean);
      out.push({
        type: "event",
        eventType: "approval_request",
        payload: {
          requestId,
          toolName,
          description: descParts.length > 0 ? descParts.join(" — ") : `Approve ${toolName}?`,
          input,
        },
      });
    }
    return out;
  }

  if (msgType === "result") {
    if (data.usage && typeof data.usage === "object") {
      const u = data.usage as Record<string, unknown>;
      out.push({
        type: "event",
        eventType: "usage",
        payload: {
          inputTokens: typeof u.input_tokens === "number" ? u.input_tokens : 0,
          outputTokens: typeof u.output_tokens === "number" ? u.output_tokens : 0,
          cacheReadTokens:
            typeof u.cache_read_input_tokens === "number" ? u.cache_read_input_tokens : 0,
          cacheCreationTokens:
            typeof u.cache_creation_input_tokens === "number" ? u.cache_creation_input_tokens : 0,
          totalCostUsd: typeof data.total_cost_usd === "number" ? data.total_cost_usd : null,
        },
      });
    }
    if (data.structured_output !== undefined) {
      out.push({
        type: "event",
        eventType: "answer",
        payload: { value: data.structured_output },
      });
    }
    out.push({
      type: "event",
      eventType: "session_completed",
      payload: {
        subtype: data.subtype ?? "success",
        isError: Boolean(data.is_error),
        resultText: typeof data.result === "string" ? data.result : undefined,
        durationMs: data.duration_ms ?? null,
        totalCostUsd: data.total_cost_usd ?? null,
      },
    });
    return out;
  }

  return out;
}

export class ClaudeCodeAdapter implements ProviderAdapter {
  readonly provider = "claude" as const;
  readonly displayName = "Claude Code";
  readonly supportedInMilestone1 = true;
  readonly supported = true;
  readonly capabilities: ProviderCapabilities = {
    streaming: true,
    resume: true,
    structuredOutput: true,
    mcpConfig: true,
    authCheck: true,
  };

  async detectCli(): Promise<ProviderCliStatus> {
    const exe = await findExecutable("claude");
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
    if (env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_OAUTH_TOKEN) {
      return {
        signedIn: true,
        byToken: true,
        detail: env.CLAUDE_CODE_OAUTH_TOKEN ? "OAuth token configured" : "API key configured",
      };
    }
    const exe = await findExecutable("claude");
    if (!exe) {
      return { signedIn: false, detail: "claude CLI not installed" };
    }
    try {
      const { stdout } = await execFileAsync(exe, ["auth", "status"], {
        timeout: 5000,
        env,
        windowsHide: true,
      });
      const text = stdout.trim();
      try {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const loggedIn = Boolean(parsed.loggedIn ?? parsed.logged_in ?? parsed.authenticated);
        return {
          signedIn: loggedIn,
          account:
            typeof parsed.email === "string"
              ? parsed.email
              : typeof parsed.account === "string"
                ? parsed.account
                : undefined,
          plan: typeof parsed.subscriptionType === "string" ? parsed.subscriptionType : undefined,
        };
      } catch {
        const signedIn = /logged in|authenticated/i.test(text) && !/not logged in/i.test(text);
        return { signedIn, detail: text || undefined };
      }
    } catch {
      return { signedIn: false, detail: "Not signed in" };
    }
  }

  getLoginCommand(_account: AccountProfile | null): string[] {
    return ["claude", "auth", "login"];
  }

  startTurn(options: ProviderTurnOptions): ProviderTurnHandle {
    const args: string[] = [
      "--print",
      "--output-format",
      "stream-json",
      "--input-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--permission-prompt-tool",
      "stdio",
    ];

    if (options.permissionMode === "bypassPermissions") {
      args.push(
        "--permission-mode",
        "bypassPermissions",
        "--dangerously-skip-permissions",
      );
    } else if (options.permissionMode) {
      args.push("--permission-mode", options.permissionMode);
    } else {
      args.push("--permission-mode", "acceptEdits");
    }

    if (options.externalSessionId) {
      args.push("--resume", options.externalSessionId);
    }

    if (options.model) {
      args.push("--model", options.model);
    }

    if (options.toolPolicy?.disallowedTools.length) {
      args.push("--disallowedTools", ...options.toolPolicy.disallowedTools);
    }

    if (options.toolPolicy?.mcpConfigPath) {
      args.push("--mcp-config", options.toolPolicy.mcpConfigPath);
      if (options.toolPolicy.strictMcpConfig) {
        args.push("--strict-mcp-config");
      }
    }

    if (options.toolPolicy?.systemPromptNotice) {
      args.push("--append-system-prompt", options.toolPolicy.systemPromptNotice);
    }

    if (options.extraDirs?.length) {
      for (const dir of options.extraDirs) {
        args.push("--add-dir", dir);
      }
    }

    if (options.jsonSchema) {
      args.push("--json-schema", options.jsonSchema);
    }

    if (options.systemPromptFile) {
      args.push("--system-prompt-file", options.systemPromptFile);
    }

    if (options.disableTools) {
      args.push("--tools", "");
    }

    if (options.noSessionPersistence) {
      args.push("--no-session-persistence");
    }

    const target = resolveSpawnTarget("claude");
    const child = spawn(target.command, [...target.prefixArgs, ...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let interrupted = false;
    let exited = false;
    let completionTimer: ReturnType<typeof setTimeout> | null = null;
    // A background command Claude started in an earlier turn can finish right as a
    // resumed session starts. The CLI then reports an orphan `task_notification` (with
    // no matching `task_started` in this process) and runs an extra empty turn with its
    // own `result` before running the user's turn.
    // Normal long-running Bash/subagent tools inside this turn also emit `task_started`
    // followed by `task_notification` inline before their `tool_result`, with NO extra
    // `result` — those must not increment `notificationTurnsPending` or the process
    // would stay wedged forever waiting for more stream-json stdin.
    const inTurnTaskIds = new Set<string>();
    let inTurnTasksPending = 0;
    let notificationTurnsPending = 0;
    let ownResultSeen = false;
    let notificationIdleTimer: ReturnType<typeof setTimeout> | null = null;
    let exitGraceTimer: ReturnType<typeof setTimeout> | null = null;
    const pendingControlInputs = new Map<
      string,
      { toolName: string; input: Record<string, unknown>; question?: string }
    >();

    const finishRun = (
      code: number | null,
      wasInterrupted: boolean,
      detachStreams = false,
    ) => {
      if (exited) return;
      exited = true;
      if (completionTimer) {
        clearTimeout(completionTimer);
        completionTimer = null;
      }
      if (notificationIdleTimer) {
        clearTimeout(notificationIdleTimer);
        notificationIdleTimer = null;
      }
      if (exitGraceTimer) {
        clearTimeout(exitGraceTimer);
        exitGraceTimer = null;
      }
      rl.close();
      if (detachStreams) {
        // Detach stdio pipes so lingering background child processes (e.g. dev servers)
        // don't keep the turn hanging or leak late output into a finished turn.
        try {
          child.stdout.destroy();
          child.stderr.destroy();
        } catch {
          // ignore
        }
      }
      options.callbacks.onExit(code, wasInterrupted);
    };

    const scheduleCompletion = (completionCode: number) => {
      if (!child.stdin.destroyed) {
        child.stdin.end();
      }
      // If Claude spawned a background process (e.g. a dev server) that holds
      // stdout/stderr open or keeps the CLI alive after emitting `result`,
      // complete the turn cleanly after a short grace period without killing the server.
      if (!completionTimer) {
        completionTimer = setTimeout(() => {
          finishRun(completionCode, false, true);
        }, 1500);
      }
    };

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (exited) return;
      const parsed = parseClaudeStreamLine(line);
      for (const item of parsed) {
        if (item.type === "external_session") {
          const sid = item.payload.sessionId;
          if (typeof sid === "string") {
            options.callbacks.onExternalSessionId(sid);
          }
        } else if (item.eventType) {
          if (item.eventType === "approval_request") {
            const reqId = String(item.payload.requestId ?? "");
            const reqInput =
              item.payload.input && typeof item.payload.input === "object"
                ? (item.payload.input as Record<string, unknown>)
                : {};
            // In Brave mode (bypassPermissions), auto-approve any residual control_request immediately
            if (
              options.permissionMode === "bypassPermissions" &&
              reqId &&
              !child.killed &&
              !child.stdin.destroyed
            ) {
              child.stdin.write(
                JSON.stringify({
                  type: "control_response",
                  response: {
                    subtype: "success",
                    request_id: reqId,
                    response: {
                      behavior: "allow",
                      updatedInput: reqInput,
                    },
                  },
                }) + "\n",
              );
              continue;
            }
            if (reqId) {
              pendingControlInputs.set(reqId, {
                toolName: String(item.payload.toolName ?? "tool"),
                input: reqInput,
              });
            }
          } else if (item.eventType === "question_prompt") {
            const promptId = String(item.payload.promptId ?? "");
            if (promptId) {
              pendingControlInputs.set(promptId, {
                toolName: "AskUserQuestion",
                input:
                  item.payload.input && typeof item.payload.input === "object"
                    ? (item.payload.input as Record<string, unknown>)
                    : {},
                question:
                  typeof item.payload.question === "string"
                    ? item.payload.question
                    : undefined,
              });
            }
          }
          options.callbacks.onEvent(item.eventType, item.payload);
          const indicatesFollowupTurn =
            (item.eventType === "session_started" && item.payload.subtype === "init") ||
            item.eventType === "text_delta" ||
            item.eventType === "thinking_delta" ||
            item.eventType === "assistant_message" ||
            item.eventType === "tool_call" ||
            item.eventType === "tool_result" ||
            item.eventType === "approval_request" ||
            item.eventType === "question_prompt";
          if (notificationIdleTimer && indicatesFollowupTurn) {
            clearTimeout(notificationIdleTimer);
            notificationIdleTimer = null;
          }
          if (item.eventType === "session_started") {
            const subtype = item.payload.subtype;
            const taskId =
              typeof item.payload.taskId === "string" ? item.payload.taskId : undefined;
            if (subtype === "task_started") {
              if (taskId) inTurnTaskIds.add(taskId);
              inTurnTasksPending += 1;
              continue;
            }
            if (subtype === "task_notification") {
              // Ignore notifications for tasks started during this same turn (e.g. normal
              // Bash/Agent calls); those complete inline before tool_result and never emit
              // a separate `result` event.
              const matchedInTurn = taskId
                ? inTurnTaskIds.delete(taskId) ||
                  (inTurnTaskIds.size === 0 && inTurnTasksPending > 0)
                : inTurnTasksPending > 0;
              if (matchedInTurn) {
                inTurnTasksPending = Math.max(0, inTurnTasksPending - 1);
                continue;
              }
              if (!ownResultSeen) {
                notificationTurnsPending += 1;
                if (completionTimer) {
                  clearTimeout(completionTimer);
                  completionTimer = null;
                }
              }
              continue;
            }
          }
          if (item.eventType === "session_completed") {
            const completionCode = item.payload.isError ? 1 : 0;
            if (notificationTurnsPending > 0 && !ownResultSeen) {
              notificationTurnsPending -= 1;
              // Still waiting for the user's own turn to finish. Guard with an idle timer
              // in case Claude folded the notification into this same turn and emits no
              // follow-up turn.
              if (notificationIdleTimer) clearTimeout(notificationIdleTimer);
              notificationIdleTimer = setTimeout(() => {
                notificationIdleTimer = null;
                if (exited) return;
                ownResultSeen = true;
                notificationTurnsPending = 0;
                scheduleCompletion(completionCode);
              }, 4000);
              continue;
            }
            ownResultSeen = true;
            scheduleCompletion(completionCode);
          }
        }
      }
    });

    child.stderr.on("data", (chunk: Buffer) => {
      if (exited) return;
      const text = chunk.toString("utf8").trim();
      if (text) {
        options.callbacks.onEvent("error", { message: text, source: "stderr" });
      }
    });

    child.on("error", (err) => {
      options.callbacks.onEvent("error", {
        message: `Failed to spawn claude CLI: ${err.message}`,
      });
      finishRun(1, interrupted);
    });

    child.on("exit", (code) => {
      // If claude.exe exited but a detached grandchild still holds stdio open,
      // don't wait forever for `close` — flush briefly then finish.
      if (!exited && !exitGraceTimer) {
        exitGraceTimer = setTimeout(() => {
          finishRun(code, interrupted, true);
        }, 300);
      }
    });

    child.on("close", (code) => {
      finishRun(code, interrupted);
    });

    // Send initial user turn over stream-json stdin
    const userPayload = JSON.stringify({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "text", text: options.prompt }],
      },
    });
    child.stdin.write(userPayload + "\n");

    return {
      respondControlRequest(requestId, payload) {
        if (child.killed || child.stdin.destroyed) return;
        const pending = pendingControlInputs.get(requestId);
        pendingControlInputs.delete(requestId);

        let updatedInput: Record<string, unknown>;
        // Without the original `questions`, Claude rejects the answer as a schema error
        // and the model never sees it. In that case (e.g. the daemon restarted and lost
        // the prompt) deliver the answer as the tool's denial message instead, which the
        // model does read.
        const answeringWithoutQuestions =
          pending?.toolName === "AskUserQuestion" &&
          payload.approved &&
          !payload.updatedInput &&
          !Array.isArray(pending.input.questions);
        if (payload.updatedInput) {
          updatedInput = payload.updatedInput;
        } else if (pending?.toolName === "AskUserQuestion") {
          const answerText = payload.responseText ?? "";
          updatedInput = pending.question
            ? { ...pending.input, answers: { [pending.question]: answerText } }
            : { ...pending.input, answer: answerText };
        } else {
          updatedInput = pending?.input ?? {};
        }

        const responseMsg = payload.approved && !answeringWithoutQuestions
          ? {
              type: "control_response",
              response: {
                subtype: "success",
                request_id: requestId,
                response: {
                  behavior: "allow",
                  updatedInput,
                },
              },
            }
          : {
              type: "control_response",
              response: {
                subtype: "success",
                request_id: requestId,
                response: {
                  behavior: "deny",
                  message: answeringWithoutQuestions
                    ? `The user answered your question: ${payload.responseText ?? ""}`
                    : (payload.responseText ?? "User denied request"),
                },
              },
            };
        child.stdin.write(JSON.stringify(responseMsg) + "\n");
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
