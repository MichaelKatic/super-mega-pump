import type { ProviderId } from "@pump/shared";

export type OutputFormat =
  | "text"
  | "json"
  | "stream-json"
  | "claude-stream-json";

export interface ImageFlags {
  outDir?: string;
  name?: string;
  aspect?: string;
  size?: string;
  format?: "png" | "jpg";
  references: string[];
  style?: string;
  model?: string;
  overwrite: boolean;
  retries?: number;
  concurrency?: number;
  minQuotaPct?: number;
  timeoutSec?: number;
  dryRun: boolean;
  json: boolean;
}

export type ImageCommand =
  | { action: "generate"; prompt: string | null; flags: ImageFlags }
  | { action: "batch"; file: string | null; flags: ImageFlags }
  | { action: "quota"; flags: ImageFlags }
  | { action: "help"; flags: ImageFlags };

export type SmpCommand =
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "providers"; json: boolean; includeAuth: boolean }
  | { kind: "whoami"; provider: ProviderId | "auto"; json: boolean }
  | { kind: "login"; provider: ProviderId | "auto" }
  | { kind: "daemon"; action: "status" | "start" | "stop"; port?: number }
  | ({ kind: "image" } & ImageCommand)
  | {
      kind: "wait-chats";
      sessionId: string | null;
      scope: "project" | "all";
      maxWaitSeconds?: number;
    }
  | {
      kind: "chats";
      action: "search" | "read";
      sessionId: string | null;
      /** Search query, or the chat id to read. */
      arg: string;
      scope: "project" | "all";
      max?: number;
    }
  | {
      kind: "mcp";
      mode: "client" | "tools" | "images" | "browser" | "chats";
      transport: "stdio" | "http";
      port: number;
      host: string;
    }
  | {
      kind: "run";
      prompt: string | null;
      provider: ProviderId | "auto";
      model?: string;
      outputFormat: OutputFormat;
      resume?: string;
      permissionMode?:
        | "acceptEdits"
        | "auto"
        | "manual"
        | "plan"
        | "bypassPermissions";
      extraDirs: string[];
      jsonSchema?: string;
      systemPromptFile?: string;
      disableTools: boolean;
      noSessionPersistence: boolean;
      cwd?: string;
    };

const VALID_PROVIDERS = new Set(["claude", "codex", "agy", "ollama", "auto"]);
const VALID_FORMATS = new Set([
  "text",
  "json",
  "stream-json",
  "claude-stream-json",
]);

function parseProvider(value: string | undefined): ProviderId | "auto" {
  if (!value || !VALID_PROVIDERS.has(value)) return "auto";
  return value as ProviderId | "auto";
}

/**
 * Pure CLI argument parser for `smp`. Exported for unit testing.
 */
export function parseSmpArgs(argv: readonly string[]): SmpCommand {
  if (argv.length === 0) return { kind: "help" };

  const first = argv[0];
  if (first === "-h" || first === "--help" || first === "help") {
    return { kind: "help" };
  }
  if (first === "-v" || first === "--version" || first === "version") {
    return { kind: "version" };
  }

  if (first === "providers") {
    const json = argv.includes("--json");
    const includeAuth = !argv.includes("--no-auth");
    return { kind: "providers", json, includeAuth };
  }

  if (first === "whoami" || (first === "auth" && argv[1] === "status")) {
    const json = argv.includes("--json");
    let provider: ProviderId | "auto" = "auto";
    for (let i = 1; i < argv.length; i++) {
      if ((argv[i] === "--provider" || argv[i] === "-P") && argv[i + 1]) {
        provider = parseProvider(argv[++i]);
      }
    }
    return { kind: "whoami", provider, json };
  }

  if (first === "login" || (first === "auth" && argv[1] === "login")) {
    const offset = first === "auth" ? 2 : 1;
    const provider = parseProvider(argv[offset]);
    return { kind: "login", provider };
  }

  if (first === "daemon") {
    const sub = argv[1];
    const action: "status" | "start" | "stop" =
      sub === "start" || sub === "stop" || sub === "status" ? sub : "status";
    let port: number | undefined;
    for (let i = 2; i < argv.length; i++) {
      if (argv[i] === "--port" && argv[i + 1]) {
        const parsed = Number.parseInt(argv[++i]!, 10);
        if (Number.isFinite(parsed)) port = parsed;
      }
    }
    return { kind: "daemon", action, port };
  }

  if (first === "image" || first === "img") {
    return { kind: "image", ...parseImageArgs(argv.slice(1)) };
  }

  if (first === "wait-chats") {
    let sessionId: string | null = process.env.SMP_SESSION_ID ?? null;
    let scope: "project" | "all" = "project";
    let maxWaitSeconds: number | undefined;
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--session" && argv[i + 1]) sessionId = argv[++i]!;
      else if (a === "--all") scope = "all";
      else if (a === "--max-wait" && argv[i + 1]) {
        const n = Number.parseInt(argv[++i]!, 10);
        if (Number.isFinite(n)) maxWaitSeconds = n;
      }
    }
    return { kind: "wait-chats", sessionId, scope, maxWaitSeconds };
  }

  if (first === "chats") {
    const action = argv[1] === "read" ? "read" : "search";
    let sessionId: string | null = process.env.SMP_SESSION_ID ?? null;
    let scope: "project" | "all" = "project";
    let max: number | undefined;
    const rest: string[] = [];
    for (let i = 2; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "--session" && argv[i + 1]) sessionId = argv[++i]!;
      else if (a === "--all") scope = "all";
      else if ((a === "--max" || a === "--limit") && argv[i + 1]) {
        const n = Number.parseInt(argv[++i]!, 10);
        if (Number.isFinite(n)) max = n;
      } else rest.push(a);
    }
    return { kind: "chats", action, sessionId, arg: rest.join(" ").trim(), scope, max };
  }

  if (first === "mcp") {
    let mode: "client" | "tools" | "images" | "browser" | "chats" = "client";
    let transport: "stdio" | "http" = "stdio";
    let port = 47832;
    let host = "127.0.0.1";
    for (let i = 1; i < argv.length; i++) {
      const a = argv[i];
      if (a === "--mode" && argv[i + 1]) {
        const v = argv[++i];
        if (v === "client" || v === "tools" || v === "images" || v === "browser" || v === "chats") mode = v;
      } else if (a === "--transport" && argv[i + 1]) {
        const v = argv[++i];
        if (v === "stdio" || v === "http") transport = v;
      } else if (a === "--port" && argv[i + 1]) {
        const p = Number.parseInt(argv[++i]!, 10);
        if (Number.isFinite(p)) port = p;
      } else if (a === "--host" && argv[i + 1]) {
        host = argv[++i]!;
      }
    }
    return { kind: "mcp", mode, transport, port, host };
  }

  // Default / drop-in run mode (`smp -p "..."`, `smp --print`, `smp run "..."`)
  const startIdx = first === "run" ? 1 : 0;
  let prompt: string | null = null;
  let provider: ProviderId | "auto" = "auto";
  let model: string | undefined;
  let outputFormat: OutputFormat = "text";
  let resume: string | undefined;
  let permissionMode:
    | "acceptEdits"
    | "auto"
    | "manual"
    | "plan"
    | "bypassPermissions"
    | undefined;
  const extraDirs: string[] = [];
  let jsonSchema: string | undefined;
  let systemPromptFile: string | undefined;
  let disableTools = false;
  let noSessionPersistence = false;
  let cwd: string | undefined;
  const positionals: string[] = [];

  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-p" || arg === "--print") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-")) {
        prompt = next;
        i++;
      }
    } else if ((arg === "--provider" || arg === "-P") && argv[i + 1]) {
      provider = parseProvider(argv[++i]);
    } else if ((arg === "--model" || arg === "-m") && argv[i + 1]) {
      model = argv[++i];
    } else if (arg === "--output-format" && argv[i + 1]) {
      const fmt = argv[++i]!;
      if (VALID_FORMATS.has(fmt)) outputFormat = fmt as OutputFormat;
    } else if (arg === "--resume" && argv[i + 1]) {
      resume = argv[++i];
    } else if (arg === "--permission-mode" && argv[i + 1]) {
      permissionMode = argv[++i] as typeof permissionMode;
    } else if (arg === "--add-dir" && argv[i + 1]) {
      extraDirs.push(argv[++i]!);
    } else if (arg === "--json-schema" && argv[i + 1]) {
      jsonSchema = argv[++i];
    } else if (arg === "--system-prompt-file" && argv[i + 1]) {
      systemPromptFile = argv[++i];
    } else if (arg === "--tools") {
      const next = argv[i + 1];
      if (next !== undefined) {
        if (next.trim() === "") disableTools = true;
        i++;
      }
    } else if (arg === "--no-tools") {
      disableTools = true;
    } else if (arg === "--no-session-persistence") {
      noSessionPersistence = true;
    } else if (arg === "--cwd" && argv[i + 1]) {
      cwd = argv[++i];
    } else if (
      arg === "--verbose" ||
      arg === "--include-partial-messages" ||
      arg === "--standalone"
    ) {
      // Accepted for drop-in Claude CLI compatibility
    } else if (
      (arg === "--input-format" || arg === "--permission-prompts") &&
      argv[i + 1]
    ) {
      // Accepted for drop-in Claude CLI compatibility
      i++;
    } else if (!arg.startsWith("-")) {
      positionals.push(arg);
    }
  }

  if (prompt === null && positionals.length > 0) {
    prompt = positionals.join(" ");
  }

  return {
    kind: "run",
    prompt,
    provider,
    model,
    outputFormat,
    resume,
    permissionMode,
    extraDirs,
    jsonSchema,
    systemPromptFile,
    disableTools,
    noSessionPersistence,
    cwd,
  };
}

function toInt(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * Parses `smp image ...`:
 *   smp image "<prompt>" [flags]       one image
 *   smp image batch <file> [flags]     many images from a prompt file
 *   smp image quota                    Antigravity Gemini quota left
 */
export function parseImageArgs(args: readonly string[]): ImageCommand {
  const flags: ImageFlags = { references: [], overwrite: false, dryRun: false, json: false };
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const next = args[i + 1];
    const takeValue = () => args[++i];
    if ((a === "--out" || a === "-o") && next !== undefined) flags.outDir = takeValue();
    else if ((a === "--name" || a === "-n") && next !== undefined) flags.name = takeValue();
    else if (a === "--aspect" && next !== undefined) flags.aspect = takeValue();
    else if (a === "--size" && next !== undefined) flags.size = takeValue();
    else if (a === "--format" && next !== undefined) {
      const v = takeValue();
      if (v === "png" || v === "jpg") flags.format = v;
      else if (v === "jpeg") flags.format = "jpg";
    } else if ((a === "--ref" || a === "--reference") && next !== undefined) flags.references.push(takeValue()!);
    else if (a === "--style" && next !== undefined) flags.style = takeValue();
    else if ((a === "--model" || a === "-m") && next !== undefined) flags.model = takeValue();
    else if (a === "--overwrite") flags.overwrite = true;
    else if (a === "--retries" && next !== undefined) flags.retries = toInt(takeValue());
    else if ((a === "--concurrency" || a === "-c") && next !== undefined) flags.concurrency = toInt(takeValue());
    else if (a === "--min-quota" && next !== undefined) flags.minQuotaPct = toInt(takeValue());
    else if (a === "--timeout" && next !== undefined) flags.timeoutSec = toInt(takeValue());
    else if (a === "--dry-run") flags.dryRun = true;
    else if (a === "--json") flags.json = true;
    else if (a === "-h" || a === "--help") return { action: "help", flags };
    // A prompt may legitimately start with "-" (e.g. "- a red sword"); only treat
    // single-token dashed words as flags.
    else if (!a.startsWith("-") || /\s/.test(a)) positionals.push(a);
  }

  const sub = positionals[0];
  if (sub === "quota") return { action: "quota", flags };
  if (sub === "help") return { action: "help", flags };
  if (sub === "batch") return { action: "batch", file: positionals[1] ?? null, flags };
  return {
    action: "generate",
    prompt: positionals.length ? positionals.join(" ") : null,
    flags,
  };
}
