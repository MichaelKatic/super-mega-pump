import React from "react";
import type { RunnerKind } from "@pump/shared";

interface RunnerMeta {
  short: string;
  title: string;
  bg: string;
  text: string;
}

const RUNNER_META: Record<RunnerKind, RunnerMeta> = {
  npm: {
    short: "npm",
    title: "npm",
    bg: "bg-red-500/20 border-red-500/40",
    text: "text-red-300",
  },
  pnpm: {
    short: "p",
    title: "pnpm",
    bg: "bg-amber-500/20 border-amber-500/40",
    text: "text-amber-300",
  },
  yarn: {
    short: "Y",
    title: "Yarn",
    bg: "bg-sky-500/20 border-sky-500/40",
    text: "text-sky-300",
  },
  bun: {
    short: "B",
    title: "Bun",
    bg: "bg-pink-500/20 border-pink-500/40",
    text: "text-pink-200",
  },
  python: {
    short: "py",
    title: "Python",
    bg: "bg-blue-500/20 border-blue-500/40",
    text: "text-blue-300",
  },
  uv: {
    short: "uv",
    title: "uv",
    bg: "bg-fuchsia-500/20 border-fuchsia-500/40",
    text: "text-fuchsia-300",
  },
  cargo: {
    short: "Rs",
    title: "Cargo (Rust)",
    bg: "bg-orange-500/20 border-orange-500/40",
    text: "text-orange-300",
  },
  go: {
    short: "Go",
    title: "Go",
    bg: "bg-cyan-500/20 border-cyan-500/40",
    text: "text-cyan-300",
  },
  dotnet: {
    short: ".N",
    title: ".NET",
    bg: "bg-violet-500/20 border-violet-500/40",
    text: "text-violet-300",
  },
  docker: {
    short: "Dk",
    title: "Docker",
    bg: "bg-sky-600/20 border-sky-500/40",
    text: "text-sky-300",
  },
  make: {
    short: "Mk",
    title: "Make",
    bg: "bg-slate-500/20 border-slate-500/40",
    text: "text-slate-300",
  },
  rojo: {
    short: "Rj",
    title: "Rojo",
    bg: "bg-rose-500/20 border-rose-500/40",
    text: "text-rose-300",
  },
  custom: {
    short: "$_",
    title: "Shell",
    bg: "bg-slate-700/40 border-slate-600/50",
    text: "text-slate-300",
  },
};

export const RunnerIcon: React.FC<{
  kind: RunnerKind;
  showLabel?: boolean;
}> = ({ kind, showLabel = false }) => {
  const meta = RUNNER_META[kind] ?? RUNNER_META.custom;
  return (
    <span className="inline-flex items-center gap-1" title={meta.title}>
      <span
        className={`inline-flex h-4 min-w-4 items-center justify-center rounded border px-1 font-mono text-[9px] font-bold leading-none ${meta.bg} ${meta.text}`}
      >
        {meta.short}
      </span>
      {showLabel && (
        <span className="text-[11px] font-medium text-slate-300">
          {meta.title}
        </span>
      )}
    </span>
  );
};
