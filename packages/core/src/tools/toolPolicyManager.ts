import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  EffectiveToolItem,
  EffectiveToolPolicy,
  ToolDefinition,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import {
  detectProjectTools,
  detectToolCatalog,
  probeSingleCli,
} from "./toolCatalog.js";

export interface CompiledClaudeToolArgs {
  disallowedTools: string[];
  mcpConfigPath?: string;
  strictMcpConfig: boolean;
  systemPromptNotice?: string;
}

/** What the built-in image-generation MCP server is told about the user's engine choice. */
export interface ImageMcpConfig {
  tool: string;
  codeProvider?: string | null;
  codeModel?: string | null;
}

/** Where the `smp` CLI (which hosts the MCP server) lives, in a dev checkout or a packaged app. */
function resolveCliBin(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const resources = (process as unknown as { resourcesPath?: string }).resourcesPath;
  const candidates = [
    process.env.SMP_CLI_BIN,
    path.resolve(here, "../../../cli/dist/bin.js"),
    resources ? path.resolve(resources, "cli/bin.js") : undefined,
    resources ? path.resolve(resources, "dist/cli/bin.js") : undefined,
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

export class ToolPolicyManager {
  private imageConfig: (() => ImageMcpConfig) | null = null;
  private cachedCatalog: ToolDefinition[] | null = null;
  private scannedProjects = new Set<string>();
  private projectMcpsByProject = new Map<string, ToolDefinition[]>();

  constructor(
    private readonly store: PumpStore,
    private readonly pumpHomeDir: string,
  ) {}

  /** Lets the daemon say which image engine / model / key to hand to chat sessions. */
  setImageConfigProvider(provider: () => ImageMcpConfig): void {
    this.imageConfig = provider;
  }

  private buildImageMcp(): Record<string, unknown> | null {
    const cli = resolveCliBin();
    if (!cli) return null;
    const cfg = this.imageConfig?.() ?? { tool: "nano_banana" };
    const env: Record<string, string> = {
      // Harmless under plain node; makes an Electron binary behave like node.
      ELECTRON_RUN_AS_NODE: "1",
      SMP_IMAGE_TOOL: cfg.tool,
    };
    if (cfg.codeProvider) env.SMP_IMAGE_CODE_PROVIDER = cfg.codeProvider;
    if (cfg.codeModel) env.SMP_IMAGE_CODE_MODEL = cfg.codeModel;
    return { command: "node", args: [cli, "mcp", "--mode", "images"], env };
  }

  private buildBrowserMcp(): Record<string, unknown> | null {
    const cli = resolveCliBin();
    if (!cli) return null;
    return {
      command: "node",
      args: [cli, "mcp", "--mode", "browser"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  }

  /** "Wait for other chats" tool; the session id tells the daemon which chat is waiting. */
  private buildChatsMcp(sessionId: string): Record<string, unknown> | null {
    const cli = resolveCliBin();
    if (!cli) return null;
    return {
      command: "node",
      args: [cli, "mcp", "--mode", "chats"],
      env: { ELECTRON_RUN_AS_NODE: "1", SMP_SESSION_ID: sessionId },
    };
  }

  async getCatalog(refresh = false): Promise<ToolDefinition[]> {
    if (!this.cachedCatalog || refresh) {
      this.cachedCatalog = await detectToolCatalog(this.store);
    }
    return this.cachedCatalog;
  }

  scanProjectTools(projectId: string, projectRoot: string, force = false): void {
    if (!force && this.scannedProjects.has(projectId)) return;
    const { detections, projectMcps } = detectProjectTools(projectRoot);
    if (detections.length > 0) {
      this.store.recordProjectDetectedTools(projectId, detections);
    }
    if (projectMcps.length > 0) {
      this.projectMcpsByProject.set(projectId, projectMcps);
    }
    this.scannedProjects.add(projectId);
  }

  flagToolCall(projectId: string, toolName: string, input: unknown): void {
    const lower = toolName.toLowerCase();
    // 1. Flag MCP tool calls (e.g., mcp__playwright__click -> mcp:playwright)
    if (lower.startsWith("mcp__")) {
      const parts = toolName.split("__");
      if (parts[1]) {
        this.store.recordProjectToolUsage(projectId, `mcp:${parts[1]}`);
      }
      return;
    }

    // 2. Flag Native tools
    if (["read", "glob", "grep", "ls", "list_dir", "view_file"].includes(lower)) {
      this.store.recordProjectToolUsage(projectId, "native:read");
    } else if (["edit", "write", "multiedit", "notebookedit", "write_file", "edit_file"].includes(lower)) {
      this.store.recordProjectToolUsage(projectId, "native:edit");
    } else if (["webfetch", "websearch", "search_web"].includes(lower)) {
      this.store.recordProjectToolUsage(projectId, "native:web");
    } else if (["bash", "shell", "run_command", "exec"].includes(lower)) {
      this.store.recordProjectToolUsage(projectId, "native:bash");
      // Also inspect the shell command to flag CLI tools invoked inside it
      const cmdStr =
        input && typeof input === "object"
          ? String(
              (input as Record<string, unknown>).command ??
                (input as Record<string, unknown>).cmd ??
                (input as Record<string, unknown>).CommandLine ??
                "",
            )
          : typeof input === "string"
            ? input
            : "";
      if (cmdStr) {
        const catalog = this.cachedCatalog ?? [];
        const tokens = cmdStr
          .split(/[\s;&|()]+/)
          .map((t) => t.replace(/^["']|["']$/g, "").toLowerCase())
          .filter(Boolean);
        for (const tool of catalog) {
          if (tool.kind === "cli" && tool.command) {
            const cmdLower = tool.command.toLowerCase();
            if (tokens.some((tok) => tok === cmdLower || tok.endsWith(`/${cmdLower}`) || tok.endsWith(`\\${cmdLower}`) || tok === `${cmdLower}.exe`)) {
              this.store.recordProjectToolUsage(projectId, tool.id);
            }
          }
        }
      }
    }
  }

  async getEffectivePolicy(
    sessionId?: string,
    projectId?: string,
  ): Promise<EffectiveToolPolicy> {
    const resolvedProjectId =
      projectId ?? (sessionId ? this.store.getSession(sessionId)?.projectId : undefined);
    if (resolvedProjectId) {
      const proj = this.store.getProject(resolvedProjectId);
      if (proj) this.scanProjectTools(proj.id, proj.rootPath);
    }

    const baseCatalog = await this.getCatalog(false);
    const projectMcps = resolvedProjectId
      ? (this.projectMcpsByProject.get(resolvedProjectId) ?? [])
      : [];
    const seenIds = new Set(baseCatalog.map((t) => t.id));
    const catalog = [
      ...baseCatalog,
      ...projectMcps.filter((m) => !seenIds.has(m.id)),
    ];

    const globalMap = this.store.getToolPolicies("global");
    const sessionMap = sessionId
      ? this.store.getToolPolicies(`session:${sessionId}`)
      : new Map<string, boolean>();
    const usageMap = resolvedProjectId
      ? this.store.listProjectToolUsage(resolvedProjectId)
      : new Map();

    const tools: EffectiveToolItem[] = catalog.map((tool) => {
      const globalEnabled = globalMap.has(tool.id)
        ? globalMap.get(tool.id)!
        : tool.defaultEnabled;
      const overridden = sessionId ? sessionMap.has(tool.id) : false;
      const enabled = overridden ? sessionMap.get(tool.id)! : globalEnabled;
      const usage = usageMap.get(tool.id);

      return {
        ...tool,
        globalEnabled,
        enabled,
        overridden,
        usedInProject: Boolean(usage && usage.useCount > 0),
        projectUsageCount: usage?.useCount ?? 0,
        lastUsedAt: usage?.lastUsedAt ?? null,
        detectedInProject: Boolean(usage?.detectedInProject),
        detectedReason: usage?.detectedReason ?? null,
      };
    });

    return {
      scope: sessionId ? "session" : "global",
      sessionId,
      projectId: resolvedProjectId,
      tools,
    };
  }

  async setGlobal(toolId: string, enabled: boolean): Promise<EffectiveToolPolicy> {
    this.store.setToolPolicy("global", toolId, enabled);
    return this.getEffectivePolicy();
  }

  async setSessionOverride(
    sessionId: string,
    toolId: string,
    enabled: boolean | null,
  ): Promise<EffectiveToolPolicy> {
    const scope = `session:${sessionId}`;
    if (enabled === null) {
      this.store.deleteToolPolicy(scope, toolId);
    } else {
      this.store.setToolPolicy(scope, toolId, enabled);
    }
    return this.getEffectivePolicy(sessionId);
  }

  async resetSession(sessionId: string): Promise<EffectiveToolPolicy> {
    this.store.clearToolPolicies(`session:${sessionId}`);
    return this.getEffectivePolicy(sessionId);
  }

  async addCustomCli(input: {
    name: string;
    command: string;
    description?: string;
  }): Promise<ToolDefinition[]> {
    const slug = input.command
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-|-$/g, "");
    const id = `cli:custom:${slug || Date.now()}`;
    this.store.addCustomTool({
      id,
      kind: "cli",
      name: input.name,
      command: input.command,
      description: input.description,
    });
    if (this.cachedCatalog) {
      const probed = await probeSingleCli({
        id,
        name: input.name,
        command: input.command,
        description: input.description || `Custom CLI tool (${input.command})`,
        categoryLabel: "Custom CLI",
        defaultEnabled: true,
        isCustom: true,
      });
      this.cachedCatalog = [
        ...this.cachedCatalog.filter((t) => t.id !== id),
        probed,
      ];
      return this.cachedCatalog;
    }
    return this.getCatalog(true);
  }

  async removeCustomTool(toolId: string): Promise<ToolDefinition[]> {
    this.store.removeCustomTool(toolId);
    this.store.deleteToolPolicy("global", toolId);
    if (this.cachedCatalog) {
      this.cachedCatalog = this.cachedCatalog.filter((t) => t.id !== toolId);
      return this.cachedCatalog;
    }
    return this.getCatalog(true);
  }

  async addCustomMcp(input: {
    name: string;
    command: string;
    args?: string[];
    env?: Record<string, string>;
  }): Promise<ToolDefinition[]> {
    const id = `mcp:${input.name}`;
    const cfg = {
      command: input.command,
      args: input.args ?? [],
      ...(input.env && Object.keys(input.env).length > 0 ? { env: input.env } : {}),
    };
    this.store.addCustomTool({
      id,
      kind: "mcp",
      name: input.name,
      command: input.command,
      description: `${input.command} ${(input.args ?? []).join(" ")}`.trim(),
      configJson: JSON.stringify(cfg),
    });
    if (this.cachedCatalog) {
      const mcpDef: ToolDefinition = {
        id,
        kind: "mcp",
        name: input.name,
        description: `${input.command} ${(input.args ?? []).join(" ")}`.trim(),
        command: input.command,
        installed: true,
        categoryLabel: "MCP Server",
        sourceLabel: "Custom",
        isCustom: true,
        defaultEnabled: true,
        mcpConfig: cfg,
      };
      this.cachedCatalog = [
        ...this.cachedCatalog.filter((t) => t.id !== id),
        mcpDef,
      ];
      return this.cachedCatalog;
    }
    return this.getCatalog(true);
  }

  async buildClaudeToolArgs(sessionId: string): Promise<CompiledClaudeToolArgs> {
    const policy = await this.getEffectivePolicy(sessionId);
    const disallowedTools: string[] = [];
    const enabledMcps: Record<string, Record<string, unknown>> = {};
    const disabledCliNames: string[] = [];
    const enabledCliNames: string[] = [];

    for (const item of policy.tools) {
      if (item.kind === "native" && !item.enabled) {
        if (item.id === "native:read") {
          disallowedTools.push("Read", "Glob", "Grep");
        } else if (item.id === "native:edit") {
          disallowedTools.push("Edit", "Write", "MultiEdit", "NotebookEdit");
        } else if (item.id === "native:bash") {
          disallowedTools.push("Bash", "PowerShell");
        } else if (item.id === "native:web") {
          disallowedTools.push("WebSearch", "WebFetch");
        }
      } else if (item.kind === "cli" && item.command) {
        if (item.enabled && item.installed) {
          enabledCliNames.push(item.command);
        } else if (!item.enabled) {
          disabledCliNames.push(item.command);
          disallowedTools.push(
            `Bash(${item.command} *)`,
            `Bash(${item.command})`,
            `PowerShell(${item.command} *)`,
          );
        }
      } else if (item.kind === "mcp" && item.enabled && item.mcpConfig) {
        enabledMcps[item.name] = item.mcpConfig;
      }
    }

    // Every chat can generate images with the engine chosen in Models → Image generation.
    const imageMcp = enabledMcps["smp-images"] ? null : this.buildImageMcp();
    if (imageMcp) enabledMcps["smp-images"] = imageMcp;

    const browserMcp = enabledMcps["smp-browser"] ? null : this.buildBrowserMcp();
    if (browserMcp) enabledMcps["smp-browser"] = browserMcp;

    const chatsMcp = enabledMcps["smp-chats"] ? null : this.buildChatsMcp(sessionId);
    if (chatsMcp) enabledMcps["smp-chats"] = chatsMcp;

    const tmpDir = path.join(this.pumpHomeDir, "tmp");
    fs.mkdirSync(tmpDir, { recursive: true });
    const mcpConfigPath = path.join(tmpDir, `mcp-${sessionId}.json`);
    // May contain an API key, so keep it readable by this user only.
    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify({ mcpServers: enabledMcps }, null, 2),
      { encoding: "utf8", mode: 0o600 },
    );

    const noticeParts: string[] = [];
    if (disabledCliNames.length > 0) {
      noticeParts.push(
        `Disabled CLI tools for this session (DO NOT invoke): ${disabledCliNames.join(", ")}.`,
      );
    }
    if (enabledCliNames.length > 0) {
      noticeParts.push(
        `Permitted machine CLI tools for this session: ${enabledCliNames.join(", ")}.`,
      );
    }

    if (imageMcp) {
      noticeParts.push(
        "Image generation: you HAVE an image tool, `smp_generate_image` / `smp_generate_images` from the MCP server `smp-images`. The user chose the engine (Nano Banana, ChatGPT or code-drawn) in Models → Image generation. Never say you cannot generate images and never ask for an API key; call the tool. The chat shows generated images itself, so do not just hand over a file path.",
      );
    }

    if (browserMcp) {
      noticeParts.push(
        "Browser control: the MCP server `smp-browser` (tools named browser_*) drives the user's real Chrome through the SMP extension, with their sign-ins. Call `browser_status` first; if the extension is not connected, tell the user to install it from apps/extension/chrome. Use browser_tabs to see tabs, browser_read_page to get text plus element refs, then browser_click / browser_type with those refs, and browser_screenshot to look at a page.",
      );
    }

    {
      // Every provider sees this; only Claude gets MCP, so give the CLI form too.
      const cli = resolveCliBin();
      noticeParts.push(
        `Waiting for other chats: the user may run several SMP chats at once. If they ask you to wait for, or not start until, other chats are done (in this project, or all chats), pause at that point by calling \`smp_wait_for_chats\` (MCP server \`smp-chats\`; scope "project" or "all")${
          cli
            ? `, or if you don't have that tool, run: node "${cli}" wait-chats --session ${sessionId} [--all] (exit 0 = done, 3 = still waiting: run it again)`
            : ""
        }. Don't skip or fake the wait. Afterwards re-read files the other chats may have changed.`,
      );
      noticeParts.push(
        `Chat history: to find or use the user's other chats (in this project or another one, including imported Claude Code, Codex, Antigravity and ChatGPT chats), use \`smp_search_chats\` then \`smp_read_chat\` (MCP server \`smp-chats\`)${
          cli
            ? `, or if you don't have those tools: node "${cli}" chats search "<words>" --session ${sessionId} [--all] and node "${cli}" chats read <chatId> --session ${sessionId}`
            : ""
        }. Reading a chat this way shows the user a "Using context from chat …" card that links to it, so never read SMP's database (pump.db), transcript/brain files, daemon session lists or running processes to inspect another chat. ANY time you look at what another chat said, did or is doing (including checking whether it is stuck or what it is working on), you MUST first call \`smp_read_chat\` for that chat so the user sees the card; if you only know its title, find it with \`smp_search_chats\`. When you rely on another chat, name it by title.`,
      );
    }

    return {
      disallowedTools,
      mcpConfigPath,
      strictMcpConfig: true,
      systemPromptNotice:
        noticeParts.length > 0 ? noticeParts.join(" ") : undefined,
    };
  }
}
