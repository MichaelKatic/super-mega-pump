import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AiNoteReference,
  AiNoteRule,
  AiNotesChangeProposal,
  ProjectAiNotesState,
} from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";

export const MASTER_NOTES_FILENAME = "AI_TOOLING.pump.md";

const STATIC_INSTRUCTION_PATHS = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".claude/CLAUDE.md",
  "AGENTS.md",
  "GEMINI.md",
  ".cursorrules",
  ".windsurfrules",
  ".github/copilot-instructions.md",
  "CONVENTIONS.md",
];

const RULE_DIRS = [".cursor/rules", ".agents/rules", ".gemini/rules"];

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "to",
  "for",
  "of",
  "in",
  "on",
  "with",
  "from",
  "this",
  "that",
  "project",
  "please",
  "make",
  "sure",
  "change",
  "update",
  "remove",
  "delete",
  "rule",
  "rules",
  "notes",
  "always",
  "never",
  "stop",
  "use",
  "using",
  "instead",
  "dont",
  "don't",
  "do",
  "not",
  "about",
  "when",
  "all",
  "we",
  "you",
  "ai",
]);

function sha256File(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(data).digest("hex");
}

function tokenizeSignificant(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}

function hasNegativePolarity(text: string): boolean {
  return /\b(never|don't|do not|stop using|avoid|remove|disable|forbid|no longer)\b/i.test(
    text,
  );
}

function hasPositivePolarity(text: string): boolean {
  return /\b(always|prefer|must|use|enforce|enable|require)\b/i.test(text);
}

function isPureRemovalPhrase(text: string): boolean {
  const trimmed = text.trim();
  return (
    /^(remove|delete|drop|undo|clear|forget)\b/i.test(trimmed) &&
    !/\b(instead|replace with|use .* instead|switch to)\b/i.test(trimmed)
  );
}

export function discoverProjectInstructionFiles(rootPath: string): string[] {
  if (!fs.existsSync(rootPath)) return [];
  const found: string[] = [];

  for (const rel of STATIC_INSTRUCTION_PATHS) {
    const abs = path.join(rootPath, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      found.push(abs);
    }
  }

  for (const relDir of RULE_DIRS) {
    const absDir = path.join(rootPath, relDir);
    if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) continue;
    for (const entry of fs.readdirSync(absDir)) {
      if (entry.endsWith(".md") || entry.endsWith(".mdc")) {
        const abs = path.join(absDir, entry);
        if (fs.statSync(abs).isFile()) found.push(abs);
      }
    }
  }

  return Array.from(new Set(found.map((p) => path.resolve(p))));
}

export function summarizeUserDirective(requestText: string): string {
  return requestText
    .trim()
    .replace(/^(please\s+|for this project[,\s]+|from now on[,\s]+|remember to\s+|update (the )?ai (notes|instructions)[,\s]*(to\s+)?)/i, "")
    .trim()
    .replace(/^./, (c) => c.toUpperCase());
}

export function looksLikeProjectDirective(prompt: string): boolean {
  const p = prompt.trim();
  if (p.length < 12 || p.length > 600) return false;
  return /\b(for this project|in this project|in this repo|from now on|remember to always|update (?:the )?ai (?:notes|instructions)|change the way you|always use|never use)\b/i.test(
    p,
  );
}

export class AiNotesManager {
  constructor(
    private readonly store: PumpStore,
    private readonly getNotesModelLabel: () => string,
  ) {}

  getMasterPath(rootPath: string): string {
    return path.join(rootPath, MASTER_NOTES_FILENAME);
  }

  getProjectState(projectId: string, rescan = false): ProjectAiNotesState {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }

    const masterPath = this.getMasterPath(project.rootPath);
    const hasMasterOnDisk = fs.existsSync(masterPath);
    const storedRefs = this.store.listAiNoteReferences(projectId);

    // First-time initialization when opening a project
    if (!hasMasterOnDisk && storedRefs.length === 0) {
      return this.regenerateNotes(projectId);
    }

    const diskFiles = discoverProjectInstructionFiles(project.rootPath);
    const storedByPath = new Map(storedRefs.map((r) => [path.resolve(r.filePath), r]));

    let needsRegeneration = !hasMasterOnDisk;
    const references: AiNoteReference[] = [];

    for (const stored of storedRefs) {
      const abs = path.resolve(stored.filePath);
      const exists = fs.existsSync(abs);
      const currentSha = exists ? sha256File(abs) : null;
      const changed = !exists || currentSha !== stored.sha256;
      if (changed) needsRegeneration = true;
      references.push({
        ...stored,
        currentSha256: currentSha,
        changedOnDisk: changed && exists,
        missingOnDisk: !exists,
      });
    }

    for (const abs of diskFiles) {
      if (!storedByPath.has(abs)) {
        needsRegeneration = true;
        const currentSha = sha256File(abs);
        references.push({
          id: `pending-${abs}`,
          projectId,
          filePath: abs,
          relativePath: path.relative(project.rootPath, abs).replaceAll("\\", "/"),
          sha256: "",
          currentSha256: currentSha,
          changedOnDisk: true,
          missingOnDisk: false,
          lastSyncedAt: 0,
        });
      }
    }

    if (rescan && needsRegeneration) {
      return this.regenerateNotes(projectId);
    }

    const masterContent = hasMasterOnDisk
      ? fs.readFileSync(masterPath, "utf8")
      : "";
    const rules = this.store.listAiNoteRules(projectId);
    const lastGeneratedAt =
      storedRefs.reduce((m, r) => Math.max(m, r.lastSyncedAt), 0) || null;

    return {
      projectId,
      masterFilePath: masterPath,
      masterContent,
      needsRegeneration,
      references,
      rules,
      lastGeneratedAt,
    };
  }

  regenerateNotes(projectId: string): ProjectAiNotesState {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }

    const now = Date.now();
    const diskFiles = discoverProjectInstructionFiles(project.rootPath);
    const storedRefs = new Map(
      this.store
        .listAiNoteReferences(projectId)
        .map((r) => [path.resolve(r.filePath), r]),
    );

    const activeRefs: AiNoteReference[] = [];
    const referenceSections: string[] = [];

    for (const abs of diskFiles) {
      const rel = path.relative(project.rootPath, abs).replaceAll("\\", "/");
      const hash = sha256File(abs);
      const existing = storedRefs.get(abs);
      const id = existing?.id ?? crypto.randomUUID();

      this.store.upsertAiNoteReference({
        id,
        projectId,
        filePath: abs,
        relativePath: rel,
        sha256: hash,
        lastSyncedAt: now,
      });

      activeRefs.push({
        id,
        projectId,
        filePath: abs,
        relativePath: rel,
        sha256: hash,
        currentSha256: hash,
        changedOnDisk: false,
        missingOnDisk: false,
        lastSyncedAt: now,
      });

      try {
        const content = fs.readFileSync(abs, "utf8").trim();
        if (content) {
          referenceSections.push(
            `### Source: \`${rel}\` (sha256: \`${hash.slice(0, 12)}\`)\n\n${content}`,
          );
        }
      } catch {
        // Ignore unreadable reference
      }
    }

    const rules = this.store.listAiNoteRules(projectId);
    const activeRules = rules.filter((r) => r.active);
    const modelLabel = this.getNotesModelLabel();

    const docParts: string[] = [
      `<!-- Generated by Super Mega Pump (${MASTER_NOTES_FILENAME}) | Model: ${modelLabel} | Updated: ${new Date(now).toISOString()} -->`,
      `# ${project.name} — Master AI Tooling Instructions`,
      ``,
      `## Project Directives & User Rules`,
      ...(activeRules.length > 0
        ? activeRules.map(
            (r) => `- ${r.ruleSummary} *(from request: "${r.requestText}")*`,
          )
        : [`- _No custom user directives recorded yet._`]),
      ``,
      `## Referenced Instruction Files (${activeRefs.length})`,
      ...(activeRefs.length > 0
        ? activeRefs.map(
            (ref) =>
              `- \`${ref.relativePath}\` — \`sha256:${ref.sha256.slice(0, 12)}\``,
          )
        : [`- _No instruction files detected in repository._`]),
      ``,
      ...(referenceSections.length > 0
        ? [`## Consolidated Source Instructions`, ``, ...referenceSections]
        : []),
    ];

    const masterContent = docParts.join("\n").trim() + "\n";
    const masterPath = this.getMasterPath(project.rootPath);
    fs.writeFileSync(masterPath, masterContent, "utf8");

    // Keep AI_TOOLING.pump.md out of `git status` by adding it to .git/info/exclude
    try {
      const excludeFile = path.join(project.rootPath, ".git", "info", "exclude");
      if (fs.existsSync(path.dirname(excludeFile))) {
        const existing = fs.existsSync(excludeFile)
          ? fs.readFileSync(excludeFile, "utf8")
          : "";
        if (!existing.split(/\r?\n/).some((l) => l.trim() === MASTER_NOTES_FILENAME)) {
          const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
          fs.appendFileSync(excludeFile, `${prefix}${MASTER_NOTES_FILENAME}\n`, "utf8");
        }
      }
    } catch {
      // Non-fatal if repo is not a git repo or .git is a worktree file
    }

    return {
      projectId,
      masterFilePath: masterPath,
      masterContent,
      needsRegeneration: false,
      references: activeRefs,
      rules,
      lastGeneratedAt: now,
    };
  }

  proposeChange(projectId: string, requestText: string): AiNotesChangeProposal {
    const activeRules = this.store
      .listAiNoteRules(projectId)
      .filter((r) => r.active);

    const reqTokens = tokenizeSignificant(requestText);
    const isRemovalRequest = isPureRemovalPhrase(requestText);
    const reqNeg = hasNegativePolarity(requestText);
    const reqPos = hasPositivePolarity(requestText);

    const conflictingRules: AiNoteRule[] = [];

    for (const rule of activeRules) {
      const ruleTokens = tokenizeSignificant(`${rule.ruleSummary} ${rule.requestText}`);
      let overlap = 0;
      for (const t of reqTokens) {
        if (ruleTokens.has(t)) overlap++;
      }
      if (overlap === 0) continue;

      const ruleNeg = hasNegativePolarity(rule.ruleSummary);
      const rulePos = hasPositivePolarity(rule.ruleSummary);
      const polarityConflict =
        (reqNeg && !ruleNeg && (rulePos || overlap >= 1)) ||
        (reqPos && !reqNeg && ruleNeg && overlap >= 1) ||
        (/\binstead of\b/i.test(requestText) && overlap >= 1);

      if (isRemovalRequest || polarityConflict || overlap >= 2) {
        conflictingRules.push(rule);
      }
    }

    return {
      requiresConfirmation: conflictingRules.length > 0,
      conflictingRules,
      isRemovalRequest,
      proposedRuleSummary: summarizeUserDirective(requestText),
      pendingRequestText: requestText,
    };
  }

  applyChange(input: {
    projectId: string;
    requestText: string;
    removeRuleIds?: string[];
  }): ProjectAiNotesState {
    for (const ruleId of input.removeRuleIds ?? []) {
      this.store.setAiNoteRuleActive(ruleId, false);
    }

    const pureRemoval =
      isPureRemovalPhrase(input.requestText) &&
      (input.removeRuleIds?.length ?? 0) > 0;

    if (!pureRemoval && input.requestText.trim().length > 0) {
      this.store.addAiNoteRule({
        id: crypto.randomUUID(),
        projectId: input.projectId,
        requestText: input.requestText.trim(),
        ruleSummary: summarizeUserDirective(input.requestText),
        sourceType: "user_request",
        sourceRef: null,
        active: true,
        createdAt: Date.now(),
      });
    }

    return this.regenerateNotes(input.projectId);
  }

  toggleRule(
    projectId: string,
    ruleId: string,
    active: boolean,
  ): ProjectAiNotesState {
    this.store.setAiNoteRuleActive(ruleId, active);
    return this.regenerateNotes(projectId);
  }

  removeRule(projectId: string, ruleId: string): ProjectAiNotesState {
    this.store.deleteAiNoteRule(ruleId);
    return this.regenerateNotes(projectId);
  }
}
