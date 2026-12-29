import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProviderId } from "@pump/shared";
import {
  detectAllProviders,
  generateImageWithTool,
  getImageQuota,
  isImageTool,
  getProjectChanges,
  runAdapterTurn,
  runImageBatch,
  type ImageJob,
  type ImageToolOptions,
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

  registerImageMcpTools(server);
}

const IMAGE_JOB_PROPS = {
  prompt: { type: "string", description: "What the image should show." },
  name: {
    type: "string",
    description: "Output file name without extension (letters, digits, . _ -). Defaults to a slug of the prompt.",
  },
  aspect: { type: "string", description: 'Aspect ratio such as "16:9", "1:1", "9:16".' },
  size: { type: "string", description: 'Exact pixel size such as "512x512".' },
  format: { type: "string", enum: ["png", "jpg"] },
  references: {
    type: "array",
    items: { type: "string" },
    description: "Absolute paths of reference images for style/subject consistency.",
  },
  style: { type: "string", description: "Art direction for this image." },
} as const;

function toImageJob(raw: unknown, index: number): ImageJob | string {
  if (!raw || typeof raw !== "object") return `jobs[${index}] must be an object`;
  const o = raw as Record<string, unknown>;
  if (typeof o.prompt !== "string" || !o.prompt.trim()) return `jobs[${index}].prompt is required`;
  return {
    name: typeof o.name === "string" && o.name.trim() ? o.name : `image-${index + 1}`,
    prompt: o.prompt,
    ...(typeof o.aspect === "string" ? { aspect: o.aspect } : {}),
    ...(typeof o.size === "string" ? { size: o.size } : {}),
    ...(o.format === "png" || o.format === "jpg" ? { format: o.format } : {}),
    ...(Array.isArray(o.references)
      ? { references: o.references.filter((r): r is string => typeof r === "string") }
      : {}),
    ...(typeof o.style === "string" ? { style: o.style } : {}),
  };
}

/**
 * Which engine draws images (and with what key / model) is chosen in Models → Image
 * generation. The daemon writes the choice into this server's environment when a chat starts.
 */
function imageToolEnv(): Pick<ImageToolOptions, "tool" | "codeModel"> {
  const raw = process.env.SMP_IMAGE_TOOL;
  const tool = isImageTool(raw) ? raw : "nano_banana";
  const provider = process.env.SMP_IMAGE_CODE_PROVIDER;
  return {
    tool,
    ...(provider
      ? {
          codeModel: {
            provider: provider as ProviderId,
            model: process.env.SMP_IMAGE_CODE_MODEL ?? null,
          },
        }
      : {}),
  };
}

export function registerImageMcpTools(server: McpServer): void {
  server.registerTool({
    name: "smp_generate_image",
    description:
      "Generate one image with the engine the user picked in Models → Image generation (Nano Banana / Gemini through their Antigravity login, ChatGPT image generation through the Codex CLI, or a coding model drawing it procedurally). This IS your image-generation tool: never say you cannot generate images, and never ask the user for an API key; call this. Takes up to a minute or two. Saves the file to outDir and returns its path and pixel size. For more than a few images use smp_generate_images. The chat client displays every generated image inline automatically, so never answer with just the file path or a link: refer to the image itself and mention the path at most as a side note.",
    inputSchema: {
      type: "object",
      required: ["prompt", "outDir"],
      properties: {
        ...IMAGE_JOB_PROPS,
        outDir: { type: "string", description: "Directory to save the image in (created if missing)." },
        overwrite: { type: "boolean", description: "Regenerate even if the file already exists." },
      },
    },
    async handler(args) {
      const job = toImageJob(args, 0);
      if (typeof job === "string") return jsonText({ error: job }, true);
      if (typeof args.outDir !== "string" || !args.outDir.trim()) {
        return jsonText({ error: "outDir is required" }, true);
      }
      const result = await generateImageWithTool(job, {
        outDir: args.outDir,
        overwrite: args.overwrite === true,
        ...imageToolEnv(),
      });
      return jsonText(result, result.status === "failed");
    },
  });

  server.registerTool({
    name: "smp_generate_images",
    description:
      "Generate many images with the engine chosen in Models → Image generation. Runs up to 4 in parallel, skips images that already exist (so it is safe to re-run after an interruption), and stops early if Antigravity quota gets low (Nano Banana only). Each image takes about a minute; large batches can outlast an MCP client's timeout, so for those prefer the `smp image batch <file>` CLI. The chat client displays each finished image inline automatically; never just hand the user file paths.",
    inputSchema: {
      type: "object",
      required: ["jobs", "outDir"],
      properties: {
        jobs: {
          type: "array",
          items: { type: "object", required: ["prompt"], properties: IMAGE_JOB_PROPS },
          description: "Images to generate.",
        },
        outDir: { type: "string", description: "Directory to save images in (created if missing)." },
        style: { type: "string", description: "Art direction applied to every image without its own style." },
        concurrency: { type: "number", description: "Parallel runs, 1-4 (default 2)." },
        minQuotaPct: {
          type: "number",
          description: "Stop when remaining Antigravity quota drops below this percent (default 5, 0 disables).",
        },
        overwrite: { type: "boolean" },
      },
    },
    async handler(args) {
      if (!Array.isArray(args.jobs) || args.jobs.length === 0) {
        return jsonText({ error: "jobs must be a non-empty array" }, true);
      }
      if (typeof args.outDir !== "string" || !args.outDir.trim()) {
        return jsonText({ error: "outDir is required" }, true);
      }
      const jobs: ImageJob[] = [];
      for (let i = 0; i < args.jobs.length; i++) {
        const job = toImageJob(args.jobs[i], i);
        if (typeof job === "string") return jsonText({ error: job }, true);
        jobs.push(job);
      }
      const env = imageToolEnv();
      const summary = await runImageBatch(jobs, {
        ...(env.tool !== "nano_banana"
          ? {
              generate: (job: ImageJob) =>
                generateImageWithTool(job, {
                  outDir: args.outDir as string,
                  overwrite: args.overwrite === true,
                  ...(typeof args.style === "string" ? { style: args.style } : {}),
                  ...env,
                }),
            }
          : {}),
        outDir: args.outDir,
        ...(typeof args.style === "string" ? { style: args.style } : {}),
        ...(typeof args.concurrency === "number" ? { concurrency: args.concurrency } : {}),
        ...(typeof args.minQuotaPct === "number" ? { minQuotaPct: args.minQuotaPct } : {}),
        overwrite: args.overwrite === true,
      });
      return jsonText(summary, summary.failed > 0 && summary.ok === 0 && summary.exists === 0);
    },
  });

  server.registerTool({
    name: "smp_image_quota",
    description:
      "Report how much Antigravity Gemini quota remains (the pool image generation draws from), so large image jobs can be sized or deferred.",
    inputSchema: { type: "object", properties: {} },
    async handler() {
      const quota = await getImageQuota();
      return quota
        ? jsonText({ quota })
        : jsonText({ quota: null, detail: "Could not read quota. Is agy installed and signed in?" });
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
