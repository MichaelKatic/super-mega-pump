import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ToolDefinition } from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";
import { findExecutable } from "../providers/claudeAdapter.js";

const execFileAsync = promisify(execFile);

interface BuiltinCliSpec {
  id: string;
  name: string;
  command: string;
  description: string;
  categoryLabel: string;
  defaultEnabled: boolean;
  versionArg?: string;
  extraPaths?: () => string[];
}

function findUnityHubPaths(): string[] {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const base = "C:\\Program Files\\Unity\\Hub\\Editor";
    if (fs.existsSync(base)) {
      for (const ver of fs.readdirSync(base)) {
        const exe = path.join(base, ver, "Editor", "Unity.exe");
        if (fs.existsSync(exe)) candidates.push(exe);
      }
    }
  } else if (process.platform === "darwin") {
    const base = "/Applications/Unity/Hub/Editor";
    if (fs.existsSync(base)) {
      for (const ver of fs.readdirSync(base)) {
        const exe = path.join(
          base,
          ver,
          "Unity.app",
          "Contents",
          "MacOS",
          "Unity",
        );
        if (fs.existsSync(exe)) candidates.push(exe);
      }
    }
  } else {
    const base = path.join(os.homedir(), "Unity", "Hub", "Editor");
    if (fs.existsSync(base)) {
      for (const ver of fs.readdirSync(base)) {
        const exe = path.join(base, ver, "Editor", "Unity");
        if (fs.existsSync(exe)) candidates.push(exe);
      }
    }
  }
  return candidates;
}

const NATIVE_TOOLS: ToolDefinition[] = [
  {
    id: "native:read",
    kind: "native",
    name: "File Read & Search",
    description: "Read files, list directories, glob, and search codebases.",
    installed: true,
    categoryLabel: "Native",
    sourceLabel: "Built-in",
    defaultEnabled: true,
  },
  {
    id: "native:edit",
    kind: "native",
    name: "File Edit & Write",
    description: "Create new files and modify existing source files.",
    installed: true,
    categoryLabel: "Native",
    sourceLabel: "Built-in",
    defaultEnabled: true,
  },
  {
    id: "native:bash",
    kind: "native",
    name: "Shell Execution",
    description: "Run terminal/shell commands (required for CLI tools below).",
    installed: true,
    categoryLabel: "Native",
    sourceLabel: "Built-in",
    defaultEnabled: true,
  },
  {
    id: "native:web",
    kind: "native",
    name: "Web Search & Fetch",
    description: "Search the web and fetch documentation URLs.",
    installed: true,
    categoryLabel: "Native",
    sourceLabel: "Built-in",
    defaultEnabled: true,
  },
];

const KNOWN_CLI_SPECS: BuiltinCliSpec[] = [
  {
    id: "cli:git",
    name: "Git",
    command: "git",
    description: "Version control operations (status, diff, commit, branch).",
    categoryLabel: "VCS",
    defaultEnabled: true,
  },
  {
    id: "cli:gh",
    name: "GitHub CLI",
    command: "gh",
    description: "Create PRs, inspect issues, and interact with GitHub.",
    categoryLabel: "VCS",
    defaultEnabled: true,
  },
  {
    id: "cli:aws",
    name: "AWS CLI",
    command: "aws",
    description: "Manage AWS cloud resources, S3, Lambda, and IAM.",
    categoryLabel: "Cloud",
    defaultEnabled: false,
  },
  {
    id: "cli:gcloud",
    name: "Google Cloud CLI",
    command: "gcloud",
    description: "Manage Google Cloud Platform services and deployments.",
    categoryLabel: "Cloud",
    defaultEnabled: false,
  },
  {
    id: "cli:az",
    name: "Azure CLI",
    command: "az",
    description: "Manage Microsoft Azure resources.",
    categoryLabel: "Cloud",
    defaultEnabled: false,
  },
  {
    id: "cli:unity",
    name: "Unity Editor CLI",
    command: "Unity",
    description: "Build, test, and run headless Unity Editor batch commands.",
    categoryLabel: "Game Engine",
    defaultEnabled: false,
    extraPaths: findUnityHubPaths,
  },
  {
    id: "cli:godot",
    name: "Godot CLI",
    command: "godot",
    description: "Run and export Godot Engine projects headlessly.",
    categoryLabel: "Game Engine",
    defaultEnabled: false,
  },
  {
    id: "cli:blender",
    name: "Blender CLI",
    command: "blender",
    description: "Headless 3D asset processing and Python scripting.",
    categoryLabel: "3D / Media",
    defaultEnabled: false,
  },
  {
    id: "cli:docker",
    name: "Docker",
    command: "docker",
    description: "Build and manage containers and compose stacks.",
    categoryLabel: "Containers",
    defaultEnabled: true,
  },
  {
    id: "cli:kubectl",
    name: "kubectl",
    command: "kubectl",
    description: "Interact with Kubernetes clusters.",
    categoryLabel: "Containers",
    defaultEnabled: false,
  },
  {
    id: "cli:terraform",
    name: "Terraform",
    command: "terraform",
    description: "Infrastructure-as-code plan and apply.",
    categoryLabel: "Cloud",
    defaultEnabled: false,
  },
  {
    id: "cli:node",
    name: "Node.js",
    command: "node",
    description: "Execute Node.js scripts and JavaScript tooling.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
    versionArg: "-v",
  },
  {
    id: "cli:pnpm",
    name: "pnpm",
    command: "pnpm",
    description: "Manage JavaScript/TypeScript packages and monorepos.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
  },
  {
    id: "cli:python",
    name: "Python",
    command: process.platform === "win32" ? "python" : "python3",
    description: "Run Python scripts, tests, and tooling.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
  },
  {
    id: "cli:uv",
    name: "uv",
    command: "uv",
    description: "Fast Python virtual environments and package runner.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
  },
  {
    id: "cli:cargo",
    name: "Cargo (Rust)",
    command: "cargo",
    description: "Build, test, and manage Rust crates.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
  },
  {
    id: "cli:go",
    name: "Go CLI",
    command: "go",
    description: "Build, test, and run Go modules.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
    versionArg: "version",
  },
  {
    id: "cli:dotnet",
    name: ".NET CLI",
    command: "dotnet",
    description: "Build and test C#/.NET and Unity scripts.",
    categoryLabel: "Runtime",
    defaultEnabled: true,
  },
  {
    id: "cli:psql",
    name: "PostgreSQL CLI",
    command: "psql",
    description: "Connect to and query PostgreSQL databases.",
    categoryLabel: "Database",
    defaultEnabled: false,
  },
];

export async function probeSingleCli(spec: {
  id: string;
  name: string;
  command: string;
  description: string;
  categoryLabel: string;
  defaultEnabled: boolean;
  isCustom?: boolean;
  versionArg?: string;
  extraPaths?: () => string[];
}): Promise<ToolDefinition> {
  let exe = await findExecutable(spec.command);
  if (!exe && spec.extraPaths) {
    exe = spec.extraPaths()[0];
  }

  let version: string | undefined;
  const isWindowsStoreStub =
    exe && exe.toLowerCase().includes("\\windowsapps\\");
  if (
    exe &&
    !isWindowsStoreStub &&
    spec.id !== "cli:unity" &&
    spec.id !== "cli:blender"
  ) {
    const isBatch =
      process.platform === "win32" &&
      (exe.toLowerCase().endsWith(".cmd") || exe.toLowerCase().endsWith(".bat"));
    if (!isBatch) {
      try {
        const { stdout } = await execFileAsync(
          exe,
          [spec.versionArg ?? "--version"],
          { timeout: 1000, windowsHide: true },
        );
        version = stdout.split(/\r?\n/)[0]?.trim().slice(0, 60);
      } catch {
        version = undefined;
      }
    }
  }

  return {
    id: spec.id,
    kind: "cli",
    name: spec.name,
    description: spec.description,
    command: spec.command,
    installed: Boolean(exe && !isWindowsStoreStub),
    executablePath: exe,
    version,
    categoryLabel: spec.categoryLabel,
    sourceLabel: spec.isCustom ? "Custom" : "Machine PATH",
    isCustom: spec.isCustom,
    defaultEnabled: spec.defaultEnabled,
  };
}

function discoverMcpServersFromDisk(): ToolDefinition[] {
  const home = os.homedir();
  const configFiles = [
    { file: path.join(home, ".claude.json"), label: "~/.claude.json" },
    {
      file: path.join(home, ".claude", "settings.json"),
      label: "~/.claude/settings.json",
    },
    {
      file: path.join(home, ".gemini", "antigravity", "mcp_config.json"),
      label: "~/.gemini/antigravity/mcp_config.json",
    },
  ];

  const found = new Map<string, ToolDefinition>();

  for (const src of configFiles) {
    if (!fs.existsSync(src.file)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(src.file, "utf8")) as Record<
        string,
        unknown
      >;
      const servers = parsed.mcpServers;
      if (!servers || typeof servers !== "object") continue;

      for (const [name, cfg] of Object.entries(
        servers as Record<string, unknown>,
      )) {
        if (!cfg || typeof cfg !== "object") continue;
        const cfgObj = cfg as Record<string, unknown>;
        const id = `mcp:${name}`;
        if (found.has(id)) continue;

        const cmdText =
          typeof cfgObj.command === "string"
            ? `${cfgObj.command} ${Array.isArray(cfgObj.args) ? cfgObj.args.join(" ") : ""}`.trim()
            : typeof cfgObj.url === "string"
              ? cfgObj.url
              : "MCP server";

        found.set(id, {
          id,
          kind: "mcp",
          name,
          description: cmdText,
          command: typeof cfgObj.command === "string" ? cfgObj.command : undefined,
          installed: true,
          categoryLabel: "MCP Server",
          sourceLabel: src.label,
          defaultEnabled: true,
          mcpConfig: cfgObj,
        });
      }
    } catch {
      // Ignore malformed MCP config files
    }
  }

  return Array.from(found.values());
}

export async function detectToolCatalog(
  store: PumpStore,
): Promise<ToolDefinition[]> {
  const custom = store.listCustomTools();

  const customCliSpecs = custom
    .filter((c) => c.kind === "cli")
    .map((c) => ({
      id: c.id,
      name: c.name,
      command: c.command,
      description: c.description || `Custom CLI tool (${c.command})`,
      categoryLabel: "Custom CLI",
      defaultEnabled: true,
      isCustom: true,
    }));

  const cliResults = await Promise.all([
    ...KNOWN_CLI_SPECS.map((s) => probeSingleCli(s)),
    ...customCliSpecs.map((s) => probeSingleCli(s)),
  ]);

  const diskMcps = discoverMcpServersFromDisk();
  const customMcps: ToolDefinition[] = custom
    .filter((c) => c.kind === "mcp")
    .map((c) => {
      let mcpConfig: Record<string, unknown> = {};
      try {
        mcpConfig = JSON.parse(c.configJson) as Record<string, unknown>;
      } catch {
        mcpConfig = { command: c.command };
      }
      return {
        id: c.id,
        kind: "mcp",
        name: c.name,
        description: c.description || c.command,
        command: c.command,
        installed: true,
        categoryLabel: "MCP Server",
        sourceLabel: "Custom",
        isCustom: true,
        defaultEnabled: true,
        mcpConfig,
      };
    });

  // Sort installed CLIs first, then uninstalled
  cliResults.sort((a, b) => {
    if (a.installed !== b.installed) return a.installed ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return [...NATIVE_TOOLS, ...cliResults, ...diskMcps, ...customMcps];
}

export interface ProjectToolDetectionResult {
  detections: Array<{ toolId: string; reason: string }>;
  projectMcps: ToolDefinition[];
}

export function detectProjectTools(projectRoot: string): ProjectToolDetectionResult {
  const detections: Array<{ toolId: string; reason: string }> = [];
  const projectMcps: ToolDefinition[] = [];
  if (!projectRoot || !fs.existsSync(projectRoot)) {
    return { detections, projectMcps };
  }

  const seen = new Set<string>();
  const add = (toolId: string, reason: string) => {
    if (seen.has(toolId)) return;
    seen.add(toolId);
    detections.push({ toolId, reason });
  };

  const exists = (rel: string) => fs.existsSync(path.join(projectRoot, rel));

  if (exists(".git")) add("cli:git", ".git repository");
  if (exists(".github")) add("cli:gh", ".github workflows");

  if (exists("package.json")) {
    add("cli:node", "package.json");
    if (exists("pnpm-lock.yaml") || exists("pnpm-workspace.yaml")) {
      add("cli:pnpm", "pnpm-lock.yaml");
    } else if (exists("yarn.lock")) {
      add("cli:yarn", "yarn.lock");
    } else if (exists("bun.lockb") || exists("bun.lock")) {
      add("cli:bun", "bun.lock");
    } else {
      add("cli:npm", "package.json");
    }
  }

  if (exists("Cargo.toml")) {
    add("cli:cargo", "Cargo.toml");
    add("cli:rustc", "Cargo.toml");
  }
  if (exists("go.mod")) add("cli:go", "go.mod");
  if (exists("pyproject.toml") || exists("requirements.txt")) {
    add("cli:python", exists("pyproject.toml") ? "pyproject.toml" : "requirements.txt");
    if (exists("uv.lock")) add("cli:uv", "uv.lock");
  }
  if (exists("Dockerfile") || exists("docker-compose.yml") || exists("docker-compose.yaml")) {
    add("cli:docker", exists("Dockerfile") ? "Dockerfile" : "docker-compose");
  }
  if (exists("ProjectSettings/ProjectVersion.txt")) {
    add("cli:unity", "Unity ProjectSettings");
  }
  if (exists("vercel.json")) add("cli:vercel", "vercel.json");
  if (exists("firebase.json")) add("cli:firebase", "firebase.json");
  if (exists("wrangler.toml") || exists("wrangler.jsonc")) {
    add("cli:wrangler", "wrangler config");
  }
  if (exists("samconfig.toml") || exists("serverless.yml")) {
    add("cli:aws", "AWS config");
  }

  try {
    const entries = fs.readdirSync(projectRoot);
    if (entries.some((e) => e.endsWith(".csproj") || e.endsWith(".sln"))) {
      add("cli:dotnet", ".NET solution");
    }
    if (entries.some((e) => e.endsWith(".tf"))) {
      add("cli:terraform", "Terraform .tf files");
    }
  } catch {
    // Ignore unreadable root
  }

  // Detect project-level MCP server configs (.mcp.json, .claude/settings.json, .cursor/mcp.json)
  const mcpConfigFiles = [
    { rel: ".mcp.json", label: ".mcp.json" },
    { rel: "mcp.json", label: "mcp.json" },
    { rel: path.join(".claude", "settings.json"), label: ".claude/settings.json" },
    { rel: path.join(".cursor", "mcp.json"), label: ".cursor/mcp.json" },
  ];
  for (const cfg of mcpConfigFiles) {
    const full = path.join(projectRoot, cfg.rel);
    if (!fs.existsSync(full)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, "utf8")) as Record<string, unknown>;
      const servers = parsed.mcpServers;
      if (servers && typeof servers === "object") {
        for (const [name, rawVal] of Object.entries(servers as Record<string, unknown>)) {
          if (!rawVal || typeof rawVal !== "object") continue;
          const val = rawVal as Record<string, unknown>;
          const id = `mcp:${name}`;
          add(id, cfg.label);
          const cmd = typeof val.command === "string" ? val.command : "mcp";
          const args = Array.isArray(val.args) ? val.args.join(" ") : "";
          projectMcps.push({
            id,
            kind: "mcp",
            name,
            description: `${cmd} ${args}`.trim() || `Project MCP server (${cfg.label})`,
            command: cmd,
            installed: true,
            categoryLabel: "Project MCP",
            sourceLabel: cfg.label,
            defaultEnabled: true,
            mcpConfig: val,
          });
        }
      }
    } catch {
      // Ignore malformed project MCP JSON
    }
  }

  return { detections, projectMcps };
}
