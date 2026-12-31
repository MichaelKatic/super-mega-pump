import React from "react";
import type { OriginTool, ProviderId } from "@pump/shared";
import { useSyncedIconAnimation } from "../lib/iconAnimationSync.js";
import claudeIcon from "../assets/icons/claude.svg";
import geminiIcon from "../assets/icons/gemini.svg";
import ollamaIcon from "../assets/icons/ollama.svg";
import openaiIcon from "../assets/icons/openai.svg";
import smpPIcon from "../assets/logo-p.png";

export type AiBrandKey = "claude" | "gemini" | "openai" | "ollama" | "pump";

export const BRAND_META: Record<
  AiBrandKey,
  { src: string; label: string; badgeBg: string }
> = {
  claude: {
    src: claudeIcon,
    label: "Claude (Anthropic)",
    badgeBg: "bg-orange-500/15 ring-orange-500/30",
  },
  gemini: {
    src: geminiIcon,
    label: "Google Gemini",
    badgeBg: "bg-sky-500/15 ring-sky-500/30",
  },
  openai: {
    src: openaiIcon,
    label: "OpenAI",
    badgeBg: "bg-emerald-500/15 ring-emerald-500/30",
  },
  ollama: {
    src: ollamaIcon,
    label: "Ollama (Local)",
    badgeBg: "bg-slate-500/15 ring-slate-500/30",
  },
  pump: {
    src: smpPIcon,
    label: "Super Mega Pump",
    badgeBg: "bg-violet-500/15 ring-violet-500/30",
  },
};

export function resolveAiBrand(opts: {
  origin?: OriginTool | null;
  provider?: ProviderId | string | null;
  model?: string | null;
}): AiBrandKey {
  const modelLower = (opts.model ?? "").toLowerCase();
  if (modelLower.includes("claude") || modelLower.includes("sonnet") || modelLower.includes("opus") || modelLower.includes("haiku") || modelLower.includes("fable")) {
    return "claude";
  }
  if (modelLower.includes("gemini") || modelLower.includes("antigravity")) {
    return "gemini";
  }
  if (modelLower.includes("gpt") || modelLower.includes("o1") || modelLower.includes("o3") || modelLower.includes("codex") || modelLower.includes("openai")) {
    return "openai";
  }
  if (modelLower.includes("ollama") || modelLower.includes("llama") || modelLower.includes("qwen") || modelLower.includes("deepseek") || modelLower.includes("local:")) {
    return "ollama";
  }

  const prov = (opts.provider ?? "").toLowerCase();
  if (prov === "claude") return "claude";
  if (prov === "agy" || prov === "gemini") return "gemini";
  if (prov === "codex" || prov === "openai") return "openai";
  if (prov === "ollama") return "ollama";

  switch (opts.origin) {
    case "claude_code":
      return "claude";
    case "antigravity":
    case "gemini_cli":
      return "gemini";
    case "codex":
      return "openai";
    default:
      return "pump";
  }
}

export const ProviderBrandIcon: React.FC<{
  origin?: OriginTool | null;
  provider?: ProviderId | string | null;
  model?: string | null;
  size?: "xs" | "sm" | "md";
  framed?: boolean;
  working?: boolean;
  /** One jump with a single color blast, then rest (used when a model is locked in). */
  playOnce?: boolean;
  /** Finished while you were elsewhere: keep the color wash (no jumping) until read. */
  unread?: boolean;
  /** Internal: when wrapped by OriginIcon, let OriginIcon manage screen-space sync. */
  syncManaged?: boolean;
  title?: string;
}> = ({
  origin,
  provider,
  model,
  size = "sm",
  framed = false,
  working = false,
  playOnce = false,
  unread = false,
  syncManaged = false,
  title,
}) => {
  const syncRef = useSyncedIconAnimation(
    !syncManaged && (working || unread),
    `${working ? 1 : 0}:${unread ? 1 : 0}`,
  );
  const brand = resolveAiBrand({ origin, provider, model });
  const meta = BRAND_META[brand];
  const imgSize =
    size === "xs" ? "h-3.5 w-3.5" : size === "md" ? "h-4 w-4" : "h-4 w-4";
  const frameSize =
    size === "md" ? "h-7 w-7 rounded-lg" : "h-5 w-5 rounded-md";

  const safeMaskUrl = `url("${meta.src.replace(/"/g, '\\"')}")`;

  const iconVisual = working || unread || playOnce ? (
    <span
      className={`${working ? "smp-working-icon-jump" : playOnce ? "smp-working-icon-jump-once" : ""} relative inline-flex shrink-0 items-center justify-center ${imgSize}`}
    >
      <img
        src={meta.src}
        alt={meta.label}
        draggable={false}
        className={`${imgSize} select-none object-contain`}
      />
      <span
        aria-hidden
        className={`${playOnce && !working ? "smp-working-icon-wipe-once" : "smp-working-icon-wipe"} pointer-events-none absolute inset-0`}
        style={{
          WebkitMaskImage: safeMaskUrl,
          maskImage: safeMaskUrl,
          maskMode: "alpha",
          WebkitMaskSize: "contain",
          maskSize: "contain",
          WebkitMaskRepeat: "no-repeat",
          maskRepeat: "no-repeat",
          WebkitMaskPosition: "center",
          maskPosition: "center",
          opacity: 0.85,
        }}
      />
    </span>
  ) : (
    <img
      src={meta.src}
      alt={meta.label}
      title={framed ? undefined : (title ?? meta.label)}
      draggable={false}
      className={`${imgSize} shrink-0 select-none object-contain`}
    />
  );

  if (framed) {
    return (
      <span
        ref={syncRef}
        title={title ?? meta.label}
        className={`inline-flex shrink-0 items-center justify-center ring-1 ${frameSize} ${meta.badgeBg}`}
      >
        {iconVisual}
      </span>
    );
  }

  return (
    <span
      ref={syncRef}
      title={title ?? meta.label}
      className="inline-flex shrink-0 items-center justify-center"
    >
      {iconVisual}
    </span>
  );
};

const ORIGIN_LABELS: Record<OriginTool, string> = {
  pump: "Super Mega Pump",
  claude_code: "Claude Code",
  antigravity: "Antigravity (Google Gemini)",
  codex: "OpenAI Codex",
  gemini_cli: "Google Gemini CLI",
};

const STAR_POINTS =
  "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2";

// Star shape as a mask, so the working color wipe paints only inside the star.
const STAR_MASK_URL = `url("data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><polygon points='${STAR_POINTS}' fill='black' stroke='black' stroke-width='2' stroke-linejoin='round'/></svg>`,
)}")`;

/**
 * Small star on the icon's bottom-right corner (no extra layout space). While the chat
 * is working it spins on the same 2s cycle as the icon's jump, with the same color wipe.
 */
const StarBadge: React.FC<{ working: boolean }> = ({ working }) => (
  <span
    aria-label="Starred"
    className={`pointer-events-none absolute -bottom-1 -right-1 inline-flex h-2 w-2 ${
      working ? "smp-star-spin" : ""
    }`}
  >
    <svg
      viewBox="0 0 24 24"
      className="h-2 w-2 text-amber-400 drop-shadow-[0_0_1px_rgba(0,0,0,0.9)]"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <polygon points={STAR_POINTS} />
    </svg>
    {working && (
      <span
        aria-hidden
        className="smp-working-icon-wipe absolute inset-0"
        style={{
          WebkitMaskImage: STAR_MASK_URL,
          maskImage: STAR_MASK_URL,
          WebkitMaskSize: "contain",
          maskSize: "contain",
          WebkitMaskRepeat: "no-repeat",
          maskRepeat: "no-repeat",
          WebkitMaskPosition: "center",
          maskPosition: "center",
          opacity: 0.85,
        }}
      />
    )}
  </span>
);

export const OriginIcon: React.FC<{
  origin: OriginTool;
  showLabel?: boolean;
  working?: boolean;
  unread?: boolean;
  /** Overlay a small star on the icon's bottom-right corner (no extra layout space). */
  starred?: boolean;
}> = ({ origin, showLabel = false, working = false, unread = false, starred = false }) => {
  const label = ORIGIN_LABELS[origin] ?? "Super Mega Pump";
  const syncRef = useSyncedIconAnimation(
    working || unread,
    `${working ? 1 : 0}:${unread ? 1 : 0}:${starred ? 1 : 0}`,
  );
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5"
      title={
        working
          ? `${label} — working…`
          : unread
            ? `${label} — finished, unread`
            : `Originated in ${label}`
      }
    >
      <span ref={syncRef} className="relative inline-flex shrink-0">
        <ProviderBrandIcon
          origin={origin}
          size="xs"
          working={working}
          unread={unread}
          syncManaged
          title={working ? `${label} — working…` : `Originated in ${label}`}
        />
        {starred && <StarBadge working={working} />}
      </span>
      {showLabel && (
        <span className="text-[11px] font-medium text-slate-300">{label}</span>
      )}
    </span>
  );
};
