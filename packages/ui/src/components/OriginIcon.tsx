import React from "react";
import type { OriginTool } from "@pump/shared";

const ORIGIN_META: Record<
  OriginTool,
  { short: string; label: string; style: string }
> = {
  pump: {
    short: "SM",
    label: "Super Mega Pump",
    style: "bg-gradient-to-br from-violet-500/30 to-cyan-500/30 text-cyan-200 border-cyan-500/40",
  },
  claude_code: {
    short: "C",
    label: "Claude Code",
    style: "bg-orange-500/20 text-orange-300 border-orange-500/40",
  },
  antigravity: {
    short: "AG",
    label: "Antigravity",
    style: "bg-sky-500/20 text-sky-300 border-sky-500/40",
  },
  codex: {
    short: "CX",
    label: "OpenAI Codex",
    style: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  },
  gemini_cli: {
    short: "GM",
    label: "Gemini CLI",
    style: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40",
  },
};

export const OriginIcon: React.FC<{
  origin: OriginTool;
  showLabel?: boolean;
}> = ({ origin, showLabel = false }) => {
  const meta = ORIGIN_META[origin] ?? ORIGIN_META.pump;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1"
      title={`Originated in ${meta.label}`}
    >
      <span
        className={`inline-flex h-4 min-w-4 items-center justify-center rounded border px-1 font-mono text-[9px] font-bold leading-none ${meta.style}`}
      >
        {meta.short}
      </span>
      {showLabel && (
        <span className="text-[11px] font-medium text-slate-300">
          {meta.label}
        </span>
      )}
    </span>
  );
};
