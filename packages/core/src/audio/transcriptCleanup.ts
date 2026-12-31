import { spawn } from "node:child_process";
import type { DictationCleanupMode, ModelCatalogEntry } from "@pump/shared";

/** Terms speech engines routinely get wrong in a coding context. */
const BUILTIN_TERMS = [
  "TypeScript",
  "JavaScript",
  "GitHub",
  "Electron",
  "Vitest",
  "pnpm",
  "npm",
  "Node.js",
  "React",
  "Tailwind",
  "SQLite",
  "WebSocket",
  "Claude",
  "Codex",
  "Gemini",
  "Antigravity",
  "Ollama",
  "Whisper",
  "daemon",
  "refactor",
  "regex",
  "JSON",
  "API",
  "CLI",
  "UI",
  "tsconfig",
  "localhost",
];

/** Multi-word mishearings that don't follow from the vocabulary alone. */
const PHRASE_FIXES: Array<[RegExp, string]> = [
  [/\btype\s+script\b/gi, "TypeScript"],
  [/\bjava\s+script\b/gi, "JavaScript"],
  [/\bget\s*hub\b/gi, "GitHub"],
  [/\bnode\s+(?:dot\s+)?js\b/gi, "Node.js"],
  [/\bp\s*n\s*p\s*m\b/gi, "pnpm"],
  [/\bn\s*p\s*m\b/gi, "npm"],
  [/\bview\s*test\b/gi, "Vitest"],
  [/\bweb\s+socket(s?)\b/gi, "WebSocket$1"],
  [/\b(?:cloud|clod|clawed)\s+code\b/gi, "Claude Code"],
  [/\b(?:cloud|clod)\s+(opus|sonnet|haiku)\b/gi, "Claude $1"],
  [/\bsequel\s*lite\b/gi, "SQLite"],
  [/\bj\s*son\b/gi, "JSON"],
  [/\bc\s*l\s*i\b/g, "CLI"],
];

const FILLER_RE = /(?:^|\s)(?:um+|uh+|erm?|hmm+)(?=[\s,.!?]|$),?/gi;

/** Split an identifier like `SessionCanvas`, `session-canvas` or `snake_case` into lowercase words. */
export function splitIdentifier(term: string): string[] {
  return term
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_\-./]+/)
    .map((w) => w.toLowerCase())
    .filter(Boolean);
}

/**
 * Pull likely project terms out of free text: identifiers, file names and
 * capitalised product names the speaker is likely to say out loud.
 */
export function extractVocabulary(...sources: Array<string | undefined>): string[] {
  const found = new Set<string>();
  const text = sources.filter(Boolean).join("\n");
  const add = (t: string) => {
    const term = t.replace(/^[`'"(\[]+|[`'")\].,:;!?]+$/g, "");
    if (term.length >= 3 && term.length <= 48) found.add(term);
  };
  for (const m of text.matchAll(/`([^`\n]{3,48})`/g)) add(m[1]!);
  for (const m of text.matchAll(/\b[A-Za-z0-9_-]+\.[a-z]{1,5}\b/g)) add(m[0]);
  // camelCase / PascalCase / snake_case / kebab-case identifiers
  for (const m of text.matchAll(
    /\b(?:[a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+|[a-z0-9]+(?:_[a-z0-9]+)+|[a-z0-9]+(?:-[a-z0-9]+){1,4})\b/g,
  )) {
    add(m[0]);
  }
  return [...found].slice(0, 200);
}

export function parseCustomWords(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(/[\n,]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Deterministic, free cleanup: drops fillers, fixes known developer-term
 * mishearings, and snaps words/phrases onto the project's own vocabulary
 * (e.g. "session canvas" -> "SessionCanvas", "decison" -> "decision").
 */
export function smartCleanup(text: string, vocabulary: string[]): string {
  let out = text.replace(FILLER_RE, " ").replace(/\s+/g, " ").trim();
  for (const [re, rep] of PHRASE_FIXES) out = out.replace(re, rep);

  const terms = [...new Set([...vocabulary, ...BUILTIN_TERMS])];

  // 1. Spoken multi-word forms of identifiers -> the identifier itself
  const multi = terms
    .map((t) => ({ term: t, words: splitIdentifier(t) }))
    .filter((x) => x.words.length >= 2 && x.words.length <= 5)
    .sort((a, b) => b.words.length - a.words.length);
  for (const { term, words } of multi) {
    // Skip terms that are already spoken as a normal phrase in the transcript
    const re = new RegExp(`\\b${words.map(escapeRe).join("[\\s_-]+")}\\b`, "gi");
    out = out.replace(re, (m) => (m === term ? m : term));
  }

  // 2. Single words: canonical casing, then conservative fuzzy snapping.
  // The joined form ("sessioncanvas") lets one spoken token map onto an identifier.
  const joined = (t: string) => t.toLowerCase().replace(/[\s_\-.]/g, "");
  const byKey = new Map<string, string>();
  for (const t of terms) if (joined(t).length >= 2) byKey.set(joined(t), t);
  const identifierLike = [...byKey].filter(([, t]) => /[A-Z].*[A-Z]|[_-]|[a-z][A-Z]/.test(t));
  out = out.replace(/[A-Za-z][A-Za-z0-9]*/g, (word, offset: number) => {
    const lower = word.toLowerCase();
    const exact = byKey.get(lower);
    if (exact) {
      // Leave ordinary sentence-initial words alone when the term is all-lowercase prose
      return exact === lower && word !== lower && offset === 0 ? word : exact;
    }
    if (word.length < 7) return word;
    for (const [candidate, canonical] of identifierLike) {
      if (
        candidate.length >= 7 &&
        candidate[0] === lower[0] &&
        editDistanceAtMostOne(candidate, lower)
      ) {
        return canonical;
      }
    }
    return word;
  });
  return out;
}

function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** True when an AI rewrite stayed a light touch-up and didn't rephrase or answer. */
export function isFaithfulRewrite(original: string, rewritten: string): boolean {
  const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const o = squash(original);
  const r = squash(rewritten);
  if (!r || o.length > 3000 || r.length > 4500) return false;
  if (o.length === 0) return true;
  // Compare letters/digits only so merged words ("session canvas" -> SessionCanvas),
  // casing and punctuation fixes all count as small edits.
  return levenshtein(o, r) / Math.max(o.length, r.length) <= 0.3;
}

export function buildCleanupPrompt(
  text: string,
  vocabulary: string[],
  context: string | undefined,
): string {
  return [
    "You correct speech-to-text transcription errors in a developer's dictated message.",
    "Fix ONLY words that were clearly misheard, using the context and vocabulary below (wrong homophones, split or merged words, mangled identifiers, wrong casing of names).",
    "Do not rephrase, reorder, summarise, add, translate, or answer the message. Keep the speaker's wording, tone and punctuation.",
    "If nothing needs fixing, return the text unchanged. Output ONLY the corrected text, no quotes or commentary.",
    "",
    vocabulary.length ? `Known project terms: ${vocabulary.slice(0, 80).join(", ")}` : "",
    context ? `Recent conversation context (for reference only):\n${context.slice(-1500)}` : "",
    "",
    "Transcript to correct:",
    text,
  ]
    .filter((l, i, arr) => l !== "" || arr[i - 1] !== "")
    .join("\n");
}

function runSpawn(
  command: string,
  args: string[],
  stdin: string,
  timeoutMs: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    try {
      const child = spawn(command, args, {
        windowsHide: true,
        stdio: ["pipe", "pipe", "ignore"],
        shell: process.platform === "win32",
      });
      const timer = setTimeout(() => {
        child.kill();
        finish(null);
      }, timeoutMs);
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
      });
      child.on("error", () => {
        clearTimeout(timer);
        finish(null);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        finish(code === 0 ? out.trim() : null);
      });
      child.stdin.on("error", () => {});
      child.stdin.end(stdin);
    } catch {
      finish(null);
    }
  });
}

/** Providers we know how to call for a one-shot text rewrite. */
export const CLEANUP_PROVIDERS = ["claude", "codex", "ollama"] as const;

export function supportsCleanup(model: ModelCatalogEntry | undefined): boolean {
  return !!model && (CLEANUP_PROVIDERS as readonly string[]).includes(model.provider);
}

/** Runs one cheap model call. Returns null on any failure so callers can fall back. */
export async function runCleanupModel(
  model: ModelCatalogEntry,
  prompt: string,
): Promise<string | null> {
  const timeout = 30_000;
  switch (model.provider) {
    case "claude":
      return runSpawn(
        "claude",
        ["--print", "--output-format", "text", "--model", model.modelName, "--no-session-persistence"],
        prompt,
        timeout,
      );
    case "codex":
      return runSpawn(
        "codex",
        ["exec", "--skip-git-repo-check", "--sandbox", "read-only", "-m", model.modelName, "-"],
        prompt,
        timeout,
      );
    case "ollama": {
      try {
        const resp = await fetch("http://127.0.0.1:11434/api/generate", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: model.modelName,
            prompt,
            stream: false,
            options: { temperature: 0 },
          }),
          signal: AbortSignal.timeout(timeout),
        });
        if (!resp.ok) return null;
        const data = (await resp.json()) as { response?: string };
        return data.response?.replace(/<think>[\s\S]*?<\/think>/g, "").trim() || null;
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}

export async function cleanupTranscript(options: {
  text: string;
  mode: DictationCleanupMode;
  vocabulary: string[];
  context?: string;
  model?: ModelCatalogEntry;
  /** Injected for tests. */
  runModel?: typeof runCleanupModel;
}): Promise<{ text: string; usedAi: boolean; note?: string }> {
  if (options.mode === "off" || !options.text.trim()) {
    return { text: options.text, usedAi: false };
  }
  const smart = smartCleanup(options.text, options.vocabulary);
  if (options.mode !== "ai") return { text: smart, usedAi: false };

  if (!options.model || !supportsCleanup(options.model)) {
    return {
      text: smart,
      usedAi: false,
      note: "AI cleanup model isn't supported for text rewrites; used smart cleanup only.",
    };
  }
  const run = options.runModel ?? runCleanupModel;
  const reply = await run(
    options.model,
    buildCleanupPrompt(smart, options.vocabulary, options.context),
  );
  if (reply && isFaithfulRewrite(smart, reply)) {
    return { text: reply.trim(), usedAi: true };
  }
  return {
    text: smart,
    usedAi: false,
    note: reply
      ? "AI cleanup changed too much; kept smart cleanup."
      : "AI cleanup unavailable; used smart cleanup.",
  };
}
