import React, { memo } from "react";
import { ArrowRight, Check, Sparkles, X } from "lucide-react";

export interface ExtractedDecisionOption {
  index: number;
  label: string;
  description?: string;
  recommended?: boolean;
  replyText: string;
}

export interface ExtractedDecision {
  kind: "options" | "confirm";
  prompt?: string;
  options: ExtractedDecisionOption[];
}

const QUESTION_CUE_RE =
  /(\?\s*$|which\s+(one|option|approach|way)|want\s+me\s+to|would\s+you\s+(like|prefer)|should\s+i|how\s+would\s+you\s+like|let\s+me\s+know\s+(which|if)|pick\s+(an?\s+)?option|choose\s+(an?\s+)?option|go\s+with\s+option)/i;

const CONFIRM_CUE_RE =
  /(want\s+me\s+to|would\s+you\s+like\s+me\s+to|should\s+i|shall\s+i|do\s+you\s+want\s+me\s+to|ready\s+for\s+me\s+to)\b[^?\n]{3,160}\?\s*$/i;

function stripMarkdown(s: string): string {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export function extractDecisionPrompt(rawText: string): ExtractedDecision | null {
  const text = rawText.trim();
  if (!text) return null;

  // Strip fenced code blocks before scanning for options
  const withoutCode = text.replace(/```[\s\S]*?```/g, "");
  const lines = withoutCode.replace(/\r\n/g, "\n").split("\n");

  // 1. Detect numbered/option lists (2..6 items) paired with a decision cue
  const hasDecisionCue = QUESTION_CUE_RE.test(withoutCode);
  if (hasDecisionCue) {
    const parsedOptions: Array<{
      index: number;
      label: string;
      description?: string;
      recommended: boolean;
    }> = [];

    for (const rawLine of lines) {
      const m = rawLine.match(/^\s*(?:option\s+)?(\d+)[.)]\s+(.+)$/i);
      if (!m) continue;
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num < 1 || num > 6) continue;
      // Only accept sequential 1, 2, 3...
      if (num !== parsedOptions.length + 1) continue;

      const body = m[2]!.trim();
      let label = "";
      let description: string | undefined;

      // Match "**Label:** desc", "**Label** - desc", "Label: desc"
      const boldSplit = body.match(/^\*\*([^*]{2,80})\*\*[:\s—–-]*(.*)$/);
      if (boldSplit) {
        label = boldSplit[1]!.replace(/:$/, "").trim();
        description = boldSplit[2] ? stripMarkdown(boldSplit[2]) : undefined;
      } else {
        const colonSplit = body.match(/^([^:]{2,70}):\s+(.+)$/);
        if (colonSplit) {
          label = stripMarkdown(colonSplit[1]!);
          description = stripMarkdown(colonSplit[2]!);
        } else {
          label = stripMarkdown(body).slice(0, 72);
        }
      }

      if (!label) continue;
      const isRec = /\brecommended\b/i.test(body);
      parsedOptions.push({
        index: num,
        label,
        description: description || undefined,
        recommended: isRec,
      });
    }

    if (parsedOptions.length >= 2 && parsedOptions.length <= 6) {
      // Check if the prose recommends a specific option number (e.g. "I'd go with option 1" or "I recommend 2")
      const recMatch = withoutCode.match(
        /(?:go\s+with|recommend|suggest|start\s+with|prefer)\s+(?:option\s+)?#?(\d)\b/i,
      );
      if (recMatch) {
        const recNum = Number(recMatch[1]);
        for (const opt of parsedOptions) {
          if (opt.index === recNum) opt.recommended = true;
        }
      }

      // Extract trailing question line if present
      const nonEmptyLines = lines.map((l) => l.trim()).filter(Boolean);
      const lastLine = nonEmptyLines[nonEmptyLines.length - 1] ?? "";
      const prompt = lastLine.endsWith("?") ? stripMarkdown(lastLine) : undefined;

      return {
        kind: "options",
        prompt,
        options: parsedOptions.map((o) => ({
          index: o.index,
          label: o.label,
          description: o.description,
          recommended: o.recommended,
          replyText: `Go with option ${o.index}: ${o.label}`,
        })),
      };
    }
  }

  // 2. Detect direct Yes/No confirmation questions at the end of the response
  const nonEmptyLines = lines.map((l) => l.trim()).filter(Boolean);
  const lastLine = nonEmptyLines[nonEmptyLines.length - 1] ?? "";
  if (CONFIRM_CUE_RE.test(lastLine)) {
    return {
      kind: "confirm",
      prompt: stripMarkdown(lastLine),
      options: [
        {
          index: 1,
          label: "Yes, go ahead",
          recommended: true,
          replyText: "Yes, go ahead.",
        },
        {
          index: 2,
          label: "No, hold off",
          replyText: "No, hold off for now.",
        },
      ],
    };
  }

  return null;
}

export const DecisionPromptCard: React.FC<{
  decision: ExtractedDecision;
  onSelect: (replyText: string) => void;
}> = memo(({ decision, onSelect }) => {
  if (decision.kind === "confirm") {
    return (
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => onSelect(decision.options[0]!.replyText)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-100 transition hover:border-cyan-400 hover:bg-cyan-500/25"
        >
          <Check className="h-3.5 w-3.5 text-cyan-300" />
          <span>{decision.options[0]!.label}</span>
        </button>
        <button
          type="button"
          onClick={() => onSelect(decision.options[1]!.replyText)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-[#0d1117] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-600 hover:bg-slate-800 hover:text-white"
        >
          <X className="h-3.5 w-3.5 text-slate-400" />
          <span>{decision.options[1]!.label}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="mt-3 rounded-xl border border-slate-800/90 bg-[#0d1117]/90 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-cyan-300">
          <Sparkles className="h-3.5 w-3.5" />
          <span>Choose an option</span>
        </span>
        <span className="text-[10px] text-slate-500">
          Click to reply immediately
        </span>
      </div>

      <div className="space-y-1.5">
        {decision.options.map((opt) => (
          <button
            key={opt.index}
            type="button"
            onClick={() => onSelect(opt.replyText)}
            className={`group flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition ${
              opt.recommended
                ? "border-cyan-500/45 bg-cyan-500/10 hover:border-cyan-400 hover:bg-cyan-500/18"
                : "border-slate-800 bg-[#090b10] hover:border-slate-600 hover:bg-slate-900/80"
            }`}
          >
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-semibold ${
                opt.recommended
                  ? "bg-cyan-500/25 text-cyan-200"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {opt.index}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-100">
                <span>{opt.label}</span>
                {opt.recommended && (
                  <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                    Recommended
                  </span>
                )}
              </span>
              {opt.description && (
                <span className="mt-0.5 line-clamp-2 block text-[11px] leading-relaxed text-slate-400">
                  {opt.description}
                </span>
              )}
            </span>
            <ArrowRight className="mt-1 h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-cyan-300" />
          </button>
        ))}
      </div>
    </div>
  );
});
