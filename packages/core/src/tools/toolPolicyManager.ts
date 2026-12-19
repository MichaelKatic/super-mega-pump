import fs from "node:fs";
import path from "node:path";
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

export class ToolPolicyManager {
  private cachedCatalog: ToolDefinition[] | null = null;
  private scannedProjects = new Set<string>();
  private projectMcpsByProject = new Map<string, ToolDefinition[]>();

  constructor(
    private readonly store: PumpStore,
    private readonly pumpHomeDir: string,
  ) {}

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

    const tmpDir = path.join(this.pumpHomeDir, "tmp");
    fs.mkdirSync(tmpDir, { recursive: true });
    const mcpConfigPath = path.join(tmpDir, `mcp-${sessionId}.json`);
    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify({ mcpServers: enabledMcps }, null, 2),
      "utf8",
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

    return {
      disallowedTools,
      mcpConfigPath,
      strictMcpConfig: true,
      systemPromptNotice:
        noticeParts.length > 0 ? noticeParts.join(" ") : undefined,
    };
  }
}
