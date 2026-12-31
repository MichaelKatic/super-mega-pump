#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createClaudeStreamState,
  detectAllProviders,
  formatClaudeStreamEvent,
  resolveProviderAdapter,
  runAdapterTurn,
  startPumpDaemon,
} from "@pump/core";
import {
  describeChatWait,
  readChat,
  searchChats,
  startSmpMcpServer,
  waitForOtherChats,
} from "@pump/mcp-server";
import { parseSmpArgs } from "./args.js";
import { runImageCommand } from "./image.js";

const SMP_VERSION = "0.1.0";

const HELP_TEXT = `Super Mega Pump CLI (smp v${SMP_VERSION})

Usage:
  smp -p "<prompt>" [options]      Run a prompt (or pipe via stdin)
  smp run "<prompt>" [options]     Run a prompt explicitly
  smp providers [--json]           List AI adapters, versions & auth status
  smp whoami [--provider <id>]     Zero-token auth check (alias: smp auth status)
  smp login [provider]             Launch provider login flow
  smp daemon [status|start|stop]   Manage the detached pump-daemon
  smp image "<prompt>" [options]   Generate an image with Nano Banana (see: smp image --help)
  smp image batch <file>           Generate many images, resumable and quota-aware
  smp mcp [options]                Start the Super Mega Pump MCP server
  smp wait-chats --session <id> [--all] [--max-wait <sec>]
                                   Block until this chat's other chats (project, or --all) finish
  smp chats search "<words>" --session <id> [--all]   Search other chats (chat history)
  smp chats read <chatId> --session <id> [--max <n>]  Read another chat for context

Run options:
  --provider, -P <claude|codex|agy|ollama|auto>   Target provider (default: auto)
  --model, -m <model>                             Model override
  --output-format <text|json|stream-json|claude-stream-json>
  --resume <sessionId>                            Resume provider session
  --permission-mode <acceptEdits|auto|manual|plan|bypassPermissions>
  --add-dir <dir>                                 Additional readable dir (repeatable)
  --json-schema <schema-or-file>                  Structured JSON output schema
  --system-prompt-file <file>                     System prompt file
  --no-tools                                      Run as plain model (no CLI tools)
  --no-session-persistence                        Do not persist session history
  --cwd <dir>                                     Working directory

MCP options:
  --mode <client|tools|images|browser|chats>  MCP mode (default: client)
  --transport <stdio|http>         Transport (default: stdio)
  --port <port>                    HTTP port when --transport http (default: 47832)
`;

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function getDaemonStatePath(): string {
  const home =
    process.env.PUMP_HOME_DIR ?? path.join(os.homedir(), ".super-mega-pump");
  return path.join(home, "daemon.json");
}

async function main(): Promise<number> {
  const cmd = parseSmpArgs(process.argv.slice(2));

  if (cmd.kind === "help") {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (cmd.kind === "version") {
    process.stdout.write(`smp ${SMP_VERSION}\n`);
    return 0;
  }

  if (cmd.kind === "providers") {
    const providers = await detectAllProviders({ includeAuth: cmd.includeAuth });
    if (cmd.json) {
      process.stdout.write(JSON.stringify({ providers }, null, 2) + "\n");
      return 0;
    }
    for (const p of providers) {
      const status = p.installed ? "installed" : "missing";
      const auth = p.auth
        ? p.auth.signedIn
          ? `signed-in${p.auth.account ? ` (${p.auth.account})` : ""}`
          : "signed-out"
        : "";
      process.stdout.write(
        `${p.provider.padEnd(8)} ${p.displayName.padEnd(26)} ${status.padEnd(10)} ${auth} ${p.version ?? ""}\n`,
      );
    }
    return 0;
  }

  if (cmd.kind === "whoami") {
    const providers = await detectAllProviders({ includeAuth: true });
    const target =
      cmd.provider === "auto"
        ? providers.find((p) => p.installed && p.auth?.signedIn) ??
          providers.find((p) => p.installed) ??
          null
        : providers.find((p) => p.provider === cmd.provider) ?? null;

    const summary = {
      signedIn: Boolean(target?.auth?.signedIn),
      provider: target?.provider ?? null,
      account: target?.auth?.account,
      plan: target?.auth?.plan,
      byToken: target?.auth?.byToken,
      detail: target?.auth?.detail,
    };

    if (cmd.json) {
      process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    } else if (summary.signedIn) {
      process.stdout.write(
        `Signed in via ${summary.provider}${summary.account ? ` (${summary.account})` : ""}${summary.plan ? ` [${summary.plan}]` : ""}\n`,
      );
    } else {
      process.stdout.write(
        `Not signed in${summary.detail ? `: ${summary.detail}` : ""}\n`,
      );
    }
    return summary.signedIn ? 0 : 1;
  }

  if (cmd.kind === "login") {
    const adapter = await resolveProviderAdapter(cmd.provider);
    const loginCmd = adapter.getLoginCommand(null);
    if (loginCmd.length === 0) {
      process.stderr.write(`No login command for ${adapter.provider}\n`);
      return 1;
    }
    const child = spawn(loginCmd[0]!, loginCmd.slice(1), {
      stdio: "inherit",
    });
    return new Promise<number>((resolve) => {
      child.on("close", (code) => resolve(code ?? 0));
      child.on("error", (err) => {
        process.stderr.write(`Failed to launch login: ${err.message}\n`);
        resolve(1);
      });
    });
  }

  if (cmd.kind === "daemon") {
    const statePath = getDaemonStatePath();
    if (cmd.action === "start") {
      const handle = await startPumpDaemon({ port: cmd.port ?? 47831 });
      process.stdout.write(
        `[smp] daemon listening on ws://127.0.0.1:${handle.port} (pid=${process.pid})\n`,
      );
      await new Promise<void>((resolve) => {
        const stop = async () => {
          await handle.close();
          resolve();
        };
        process.on("SIGINT", () => void stop());
        process.on("SIGTERM", () => void stop());
      });
      return 0;
    }

    if (!fs.existsSync(statePath)) {
      process.stdout.write("pump-daemon is not running.\n");
      return cmd.action === "status" ? 1 : 0;
    }

    const state = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
      port: number;
      token: string;
      pid: number;
    };

    if (cmd.action === "stop") {
      try {
        const res = await fetch(`http://127.0.0.1:${state.port}/shutdown`, {
          method: "POST",
          headers: { Authorization: `Bearer ${state.token}` },
          signal: AbortSignal.timeout(2000),
        });
        process.stdout.write(
          res.ok
            ? `Stopped pump-daemon (pid=${state.pid}).\n`
            : `Failed to stop pump-daemon (${res.status}).\n`,
        );
        return res.ok ? 0 : 1;
      } catch {
        process.stdout.write("pump-daemon is not reachable.\n");
        return 1;
      }
    }

    try {
      const res = await fetch(`http://127.0.0.1:${state.port}/health`, {
        signal: AbortSignal.timeout(1500),
      });
      if (!res.ok) {
        process.stdout.write("pump-daemon is not responding.\n");
        return 1;
      }
      const health = await res.json();
      process.stdout.write(JSON.stringify(health, null, 2) + "\n");
      return 0;
    } catch {
      process.stdout.write("pump-daemon is not running.\n");
      return 1;
    }
  }

  if (cmd.kind === "image") {
    return runImageCommand(cmd);
  }

  if (cmd.kind === "wait-chats") {
    if (!cmd.sessionId) {
      process.stderr.write("smp wait-chats: --session <id> is required.\n");
      return 2;
    }
    const outcome = await waitForOtherChats({
      sessionId: cmd.sessionId,
      scope: cmd.scope,
      maxWaitSeconds: cmd.maxWaitSeconds ?? 540,
    });
    process.stdout.write(describeChatWait(outcome, cmd.scope).replace(
      "Call smp_wait_for_chats again",
      "Run this command again",
    ) + "\n");
    return outcome.status === "error" ? 1 : outcome.status === "done" ? 0 : 3;
  }

  if (cmd.kind === "chats") {
    if (!cmd.arg) {
      process.stderr.write(`smp chats ${cmd.action}: ${cmd.action === "read" ? "a chat id" : "a search query"} is required.\n`);
      return 2;
    }
    try {
      const text =
        cmd.action === "read"
          ? await readChat({ callerSessionId: cmd.sessionId ?? undefined, chatId: cmd.arg, maxMessages: cmd.max })
          : await searchChats({
              callerSessionId: cmd.sessionId ?? undefined,
              query: cmd.arg,
              scope: cmd.scope,
              limit: cmd.max,
            });
      process.stdout.write(text.replace(/smp_read_chat \(chatId\)/g, "`smp chats read <chatId>`") + "\n");
      return 0;
    } catch (err) {
      process.stderr.write(`smp chats: ${err instanceof Error ? err.message : String(err)}\n`);
      return 1;
    }
  }

  if (cmd.kind === "mcp") {
    await startSmpMcpServer({
      mode: cmd.mode,
      transport: cmd.transport,
      port: cmd.port,
      host: cmd.host,
    });
    if (cmd.transport === "http") {
      await new Promise<void>(() => {
        // Keep HTTP server alive until SIGINT/SIGTERM
      });
    }
    return 0;
  }

  // Run mode
  const prompt = (cmd.prompt ?? (await readStdin())).trim();
  if (!prompt) {
    process.stderr.write("smp: no prompt provided. Use -p \"...\" or pipe via stdin.\n");
    return 2;
  }

  const adapter = await resolveProviderAdapter(cmd.provider);
  const claudeState = createClaudeStreamState(
    adapter.provider,
    cmd.model,
    cmd.resume ?? null,
  );
  let streamedAnyText = false;

  const result = await runAdapterTurn({
    prompt,
    cwd: cmd.cwd ?? process.cwd(),
    provider: adapter.provider,
    model: cmd.model,
    resumeSessionId: cmd.resume ?? null,
    permissionMode: cmd.permissionMode,
    extraDirs: cmd.extraDirs,
    jsonSchema: cmd.jsonSchema,
    systemPromptFile: cmd.systemPromptFile,
    disableTools: cmd.disableTools,
    noSessionPersistence: cmd.noSessionPersistence,
    onExternalSessionId(sid) {
      claudeState.sessionId = sid;
      if (cmd.outputFormat === "stream-json") {
        process.stdout.write(
          JSON.stringify({ type: "session", sessionId: sid, provider: adapter.provider }) + "\n",
        );
      }
    },
    onEvent(type, payload) {
      if (cmd.outputFormat === "stream-json") {
        process.stdout.write(
          JSON.stringify({
            type,
            provider: adapter.provider,
            ...payload,
          }) + "\n",
        );
        return;
      }

      if (cmd.outputFormat === "claude-stream-json") {
        const formatted = formatClaudeStreamEvent(type, payload, claudeState);
        if (formatted) {
          process.stdout.write(JSON.stringify(formatted) + "\n");
        }
        return;
      }

      if (cmd.outputFormat === "text") {
        if (type === "text_delta" && typeof payload.text === "string") {
          streamedAnyText = true;
          process.stdout.write(payload.text);
        } else if (type === "error" && typeof payload.message === "string") {
          process.stderr.write(`smp: ${payload.message}\n`);
        }
      }
    },
  });

  if (cmd.outputFormat === "json") {
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } else if (cmd.outputFormat === "text" && !streamedAnyText && result.text) {
    process.stdout.write(result.text + "\n");
  }

  return result.exitCode ?? 0;
}

void main().then((code) => {
  if (code !== 0) process.exit(code);
});
