/**
 * Detects when a prompt or live tool execution requires analyzing lots of code
 * across many files so Auto routing can automatically escalate to a more
 * powerful (frontier-tier) model.
 */

const HEAVY_ANALYSIS_PROMPT_RE =
  /\b(all files|every file|many files|multiple files|entire (?:repo|repository|codebase|project|app)|whole (?:repo|repository|codebase|project|app)|across the (?:repo|repository|codebase|project|app)|deep (?:debug(?:ging)?|dive|analysis|audit)|root[- ]cause|full (?:audit|codebase|review|trace)|analyze (?:all|the whole|the entire|lots of))\b/i;

const FILE_REF_RE =
  /\b[\w./\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|cs|go|rs|java|kt|cpp|c|h|hpp|rb|php|swift|vue|svelte|json|yaml|yml|sql)\b/gi;

const MUTATING_TOOLS = new Set([
  "edit",
  "edit_file",
  "multiedit",
  "write",
  "write_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "notebookedit",
]);

const READ_TOOLS = new Set([
  "read",
  "read_file",
  "view_file",
  "view_file_outline",
  "view_code_item",
]);

const SEARCH_TOOLS = new Set([
  "grep",
  "grep_search",
  "glob",
  "find_by_name",
  "list_dir",
  "search",
]);

const SHELL_TOOLS = new Set([
  "bash",
  "powershell",
  "run_command",
  "execute_command",
]);

const SHELL_INSPECT_RE =
  /\b(select-string|get-content|rg|grep|findstr|git\s+(?:show|diff|log|grep)|cat|head|tail|wc\s+-l)\b/i;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|bmp|ico|svg)$/i;

export interface AnalysisEscalationCheck {
  escalate: boolean;
  reason: string;
  filesCount: number;
  analysisCalls: number;
  analyzedChars: number;
}

export interface AnalysisEscalationThresholds {
  /** Escalate once at least this many distinct files are analyzed. */
  minUniqueFiles: number;
  /** Escalate once at least this many read/search calls run alongside minFilesForCalls. */
  minAnalysisCalls: number;
  minFilesForCalls: number;
  /** Escalate once cumulative analyzed text exceeds this size across minFilesForChars. */
  minAnalyzedChars: number;
  minFilesForChars: number;
}

export const DEFAULT_ANALYSIS_THRESHOLDS: AnalysisEscalationThresholds = {
  minUniqueFiles: 6,
  minAnalysisCalls: 8,
  minFilesForCalls: 3,
  minAnalyzedChars: 35_000,
  minFilesForChars: 4,
};

/**
 * Returns true when a user prompt upfront signals heavy multi-file or whole-codebase analysis.
 */
export function isHeavyAnalysisPrompt(prompt: string): boolean {
  if (HEAVY_ANALYSIS_PROMPT_RE.test(prompt)) return true;
  const refs = prompt.match(FILE_REF_RE);
  if (!refs) return false;
  const unique = new Set(refs.map((r) => r.toLowerCase()));
  return unique.size >= 4;
}

function normalizePathKey(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function extractFilePathFromInput(input: Record<string, unknown>): string | null {
  for (const key of [
    "file_path",
    "path",
    "Path",
    "TargetFile",
    "AbsolutePath",
    "SearchPath",
  ]) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) {
      return val.trim();
    }
  }
  return null;
}

function extractShellCommand(input: Record<string, unknown>): string {
  for (const key of ["command", "CommandLine", "cmd"]) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) return val;
  }
  return "";
}

/**
 * Tracks read/search activity within a single turn so SessionRunner can detect
 * when a lighter model is analyzing many files or large amounts of code and
 * automatically escalate to a frontier model.
 */
export class CodeAnalysisLoadTracker {
  private readonly uniqueFiles = new Map<string, string>();
  private readonly analysisToolIds = new Set<string>();
  private lastCallWasAnalysis = false;
  private analysisCalls = 0;
  private analyzedChars = 0;
  private mutatedFiles = false;

  constructor(
    private readonly thresholds: AnalysisEscalationThresholds = DEFAULT_ANALYSIS_THRESHOLDS,
  ) {}

  get hasMutatedFiles(): boolean {
    return this.mutatedFiles;
  }

  getAnalyzedFiles(limit = 25): string[] {
    return Array.from(this.uniqueFiles.values()).slice(0, limit);
  }

  recordToolCall(
    toolName: string,
    input: Record<string, unknown>,
    toolId?: string,
  ): void {
    const lower = toolName.toLowerCase();
    this.lastCallWasAnalysis = false;

    if (MUTATING_TOOLS.has(lower)) {
      this.mutatedFiles = true;
      return;
    }

    if (READ_TOOLS.has(lower)) {
      const fp = extractFilePathFromInput(input);
      if (fp && !IMAGE_EXT_RE.test(fp)) {
        const key = normalizePathKey(fp);
        if (!this.uniqueFiles.has(key)) this.uniqueFiles.set(key, fp);
      }
      this.analysisCalls += 1;
      this.lastCallWasAnalysis = true;
      if (toolId) this.analysisToolIds.add(toolId);
      return;
    }

    if (SEARCH_TOOLS.has(lower)) {
      this.analysisCalls += 1;
      this.lastCallWasAnalysis = true;
      if (toolId) this.analysisToolIds.add(toolId);
      return;
    }

    if (SHELL_TOOLS.has(lower)) {
      const cmd = extractShellCommand(input);
      if (cmd && SHELL_INSPECT_RE.test(cmd)) {
        this.analysisCalls += 1;
        this.lastCallWasAnalysis = true;
        if (toolId) this.analysisToolIds.add(toolId);
        const matches = cmd.match(FILE_REF_RE);
        if (matches) {
          for (const m of matches) {
            if (!IMAGE_EXT_RE.test(m)) {
              const key = normalizePathKey(m);
              if (!this.uniqueFiles.has(key)) this.uniqueFiles.set(key, m);
            }
          }
        }
      }
    }
  }

  recordToolResult(toolId: string | undefined, content: string): void {
    const isTracked =
      (toolId && this.analysisToolIds.delete(toolId)) ||
      (!toolId && this.lastCallWasAnalysis);
    if (!isTracked || !content) return;
    // Skip binary/base64 payloads so pasted screenshots don't skew code size
    if (content.startsWith("data:image/")) return;
    this.analyzedChars += Math.min(content.length, 60_000);
  }

  check(): AnalysisEscalationCheck {
    const filesCount = this.uniqueFiles.size;
    const analysisCalls = this.analysisCalls;
    const analyzedChars = this.analyzedChars;

    if (filesCount >= this.thresholds.minUniqueFiles) {
      return {
        escalate: true,
        reason: `Analyzing ${filesCount} files across the codebase — switching to a more powerful model`,
        filesCount,
        analysisCalls,
        analyzedChars,
      };
    }
    if (
      analysisCalls >= this.thresholds.minAnalysisCalls &&
      filesCount >= this.thresholds.minFilesForCalls
    ) {
      return {
        escalate: true,
        reason: `Heavy code analysis (${analysisCalls} reads/searches across ${filesCount} files) — switching to a more powerful model`,
        filesCount,
        analysisCalls,
        analyzedChars,
      };
    }
    if (
      analyzedChars >= this.thresholds.minAnalyzedChars &&
      filesCount >= this.thresholds.minFilesForChars
    ) {
      const approxK = Math.round(analyzedChars / 1000);
      return {
        escalate: true,
        reason: `Analyzing ~${approxK}k chars of code across ${filesCount} files — switching to a more powerful model`,
        filesCount,
        analysisCalls,
        analyzedChars,
      };
    }
    return {
      escalate: false,
      reason: "",
      filesCount,
      analysisCalls,
      analyzedChars,
    };
  }
}
