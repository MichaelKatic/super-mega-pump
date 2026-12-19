import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProviderId } from "@pump/shared";
import {
  detectAllProviders,
  getProjectChanges,
  runAdapterTurn,
} from "@pump/core";
import { McpServer, type McpToolResult } from "./protocol.js";

function jsonText(value: unknown, isError = false): McpToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function readDaemonStateFile(): { port: number; token: string } | null {
  try {
    const home =
      process.env.PUMP_HOME_DIR ?? path.join(os.homedir(), ".super-mega-pump");
    const raw = fs.readFileSync(path.join(home, "daemon.json"), "utf8");
    const parsed = JSON.parse(raw) as { port?: number; token?: string };
    if (typeof parsed.port === "number" && typeof parsed.token === "string") {
      return { port: parsed.port, token: parsed.token };
    }
    return null;
  } catch {
    return null;
  }
}

export function registerClientMcpTools(server: McpServer): void {
  server.registerTool({
    name: "smp_list_providers",
    description:
      "List all AI provider adapters in Super Mega Pump (claude, codex, agy, ollama) with installation paths, versions, capabilities, and zero-token auth status.",
    inputSchema: {
      type: "object",
      properties: {
        includeAuth: {
          type: "boolean",
          description: "Check zero-token sign-in status for each provider (default true).",
        },
      },
    },
    async handler(args) {
      const includeAuth = args.includeAuth !== false;
      const providers = await detectAllProviders({ includeAuth });
      return jsonText({ providers });
    },
  });

  server.registerTool({
    name: "smp_whoami",
    description:
      "Zero-token authentication check across Super Mega Pump providers. Returns which providers are installed and signed in.",
    inputSchema: {
      type: "object",
      properties: {
        provider: {
          type: "string",
          enum: ["claude", "codex", "agy", "ollama", "auto"],
          description: "Optional specific provider to inspect.",
        },
      },
    },
    async handler(args) {
      const providers = await detectAllProviders({ includeAuth: true });
      const requested = typeof args.provider === "string" ? args.provider : "auto";
      if (requested !== "auto") {
        const match = providers.find((p) => p.provider === requested);
        return jsonText(match ?? { error: `Unknown provider: ${requested}` }, !match);
      }
      const primary =
        providers.find((p) => p.installed && p.auth?.signedIn) ??
        providers.find((p) => p.installed) ??
        null;
      return jsonText({
        signedIn: Boolean(primary?.auth?.signedIn),
        primaryProvider: primary?.provider ?? null,
        account: primary?.auth?.account,
        plan: primary?.auth?.plan,
        providers,
      });
    },
  });

  server.registerTool({
    name: "smp_run_turn",
    description:
      "Execute a prompt through Super Mega Pump using any configured AI provider adapter (claude, codex, agy, ollama, or auto) with optional session resume and structured JSON schema output.",
    inputSchema: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", description: "Prompt to execute." },
        provider: {
          type: "string",
          enum: ["claude", "codex", "agy", "ollama", "auto"],
          description: "Target AI provider (defaults to auto).",
        },
        model: { type: "string", description: "Optional model override." },
        cwd: { type: "string", description: "Working directory for the turn." },
        resumeSessionId: {
          type: "string",
          description: "Optional provider session/thread ID to resume.",
        },
        permissionMode: {
          type: "string",
          enum: ["acceptEdits", "auto", "manual", "plan", "bypassPermissions"],
        },
        jsonSchema: {
          type: "string",
          description: "Optional JSON Schema string for structured output.",
        },
        disableTools: {
          type: "boolean",
          description: "Run as plain model without CLI tools.",
        },
      },
    },
    async handler(args) {
      const prompt = typeof args.prompt === "string" ? args.prompt : "";
      if (!prompt.trim()) {
        return jsonText({ error: "prompt is required" }, true);
      }
      const result = await runAdapterTurn({
        prompt,
        provider:
          typeof args.provider === "string"
            ? (args.provider as ProviderId | "auto")
            : "auto",
        model: typeof args.model === "string" ? args.model : undefined,
        cwd: typeof args.cwd === "string" ? args.cwd : process.cwd(),
        resumeSessionId:
          typeof args.resumeSessionId === "string" ? args.resumeSessionId : null,
        permissionMode:
          typeof args.permissionMode === "string"
            ? (args.permissionMode as
                | "acceptEdits"
                | "auto"
                | "manual"
                | "plan"
                | "bypassPermissions")
            : undefined,
        jsonSchema:
          typeof args.jsonSchema === "string" ? args.jsonSchema : undefined,
        disableTools: args.disableTools === true,
        noSessionPersistence: args.disableTools === true,
      });

      return jsonText(result, result.exitCode !== 0 && result.errors.length > 0);
    },
  });

  server.registerTool({
    name: "smp_get_diff",
    description:
      "Inspect git working-tree changes (modified, staged, untracked files) in a repository.",
    inputSchema: {
      type: "object",
      properties: {
        cwd: {
          type: "string",
          description: "Repository path (defaults to current working directory).",
        },
      },
    },
    async handler(args) {
      const cwd = typeof args.cwd === "string" ? args.cwd : process.cwd();
      const changes = await getProjectChanges("mcp", cwd);
      return jsonText({ cwd, changes });
    },
  });

  server.registerTool({
    name: "smp_daemon_status",
    description:
      "Check whether the local Super Mega Pump detached daemon is running and reachable.",
    inputSchema: {
      type: "object",
      properties: {},
    },
    async handler() {
      const state = readDaemonStateFile();
      if (!state) {
        return jsonText({ running: false, detail: "No daemon.json found" });
      }
      try {
        const res = await fetch(`http://127.0.0.1:${state.port}/health`, {
          signal: AbortSignal.timeout(1500),
        });
        if (!res.ok) {
          return jsonText({ running: false, port: state.port });
        }
        const health = await res.json();
        return jsonText({ running: true, port: state.port, health });
      } catch {
        return jsonText({ running: false, port: state.port });
      }
    },
  });
}

export function registerBuiltinAdapterTools(server: McpServer): void {
  server.registerTool({
    name: "ask_user_question",
    description:
      "Ask the user a structured clarifying question with optional multiple-choice options.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string" },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              description: { type: "string" },
            },
          },
        },
      },
    },
    async handler(args) {
      return jsonText({
        status: "prompt_recorded",
        question: args.question ?? "",
        options: Array.isArray(args.options) ? args.options : [],
      });
    },
  });

  server.registerTool({
    name: "capture_screen",
    description:
      "Capture a screenshot of the active workspace/display via Super Mega Pump desktop host.",
    inputSchema: {
      type: "object",
      properties: {
        display: { type: "number" },
      },
    },
    async handler() {
      return jsonText({
        available: false,
        detail:
          "Desktop screen capture requires an active Super Mega Pump desktop host connection.",
      });
    },
  });

  server.registerTool({
    name: "browser_status",
    description:
      "Check connection status of the Super Mega Pump browser extension bridge (Milestone 4).",
    inputSchema: {
      type: "object",
      properties: {},
    },
    async handler() {
      return jsonText({
        connected: false,
        milestone: 4,
        detail: "WXT browser extension bridge is scheduled for Milestone 4.",
      });
    },
  });
}
