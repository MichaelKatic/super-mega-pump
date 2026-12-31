import React, { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ModelRoutingInfo, ProviderId } from "@pump/shared";
import { BRAND_META, ProviderBrandIcon, resolveAiBrand, type AiBrandKey } from "./OriginIcon.js";

/** Keep the carousel on screen at least this long, even when routing resolves instantly. */
const MIN_SELECTING_MS = 1800;
const CAROUSEL_STEP_MS = 520;

const SOURCE_TITLE: Record<ModelRoutingInfo["source"], string> = {
  task_rule: "Task rule",
  user_choice: "Your choice",
  prompt_mention: "Named in your message",
  fallback: "Fallback (usage limit)",
  auto_escalation: "Auto-escalated (heavy analysis)",
};

/** Cycles provider logos upward, one after another, while SMP decides. */
const ProviderCarousel: React.FC<{ brands: AiBrandKey[] }> = ({ brands }) => {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (brands.length < 2) return;
    const id = window.setInterval(() => setTick((t) => t + 1), CAROUSEL_STEP_MS);
    return () => window.clearInterval(id);
  }, [brands.length]);

  const cur = brands[tick % brands.length]!;
  const prev = tick > 0 ? brands[(tick - 1) % brands.length]! : null;
  const frame = (key: AiBrandKey, cls: string, k: string) => (
    <span key={k} className={`absolute inset-0 flex items-center justify-center ${cls}`}>
      <img
        src={BRAND_META[key].src}
        alt={BRAND_META[key].label}
        draggable={false}
        className="h-4 w-4 select-none object-contain"
      />
    </span>
  );

  return (
    <span
      className="relative inline-flex h-7 w-7 shrink-0 overflow-hidden rounded-lg bg-slate-500/10 ring-1 ring-slate-500/30"
      title="Choosing a model"
    >
      {prev && prev !== cur && frame(prev, "smp-carousel-out", `out-${tick}`)}
      {frame(cur, tick > 0 ? "smp-carousel-in" : "", `in-${tick}`)}
    </span>
  );
};

export const ModelSelectionRow: React.FC<{
  label: string;
  model?: string | null;
  startedAt: number;
  candidates: ProviderId[];
  routing?: ModelRoutingInfo;
  elapsed: string;
}> = ({ label, model, startedAt, candidates, routing, elapsed }) => {
  const [expanded, setExpanded] = useState(false);
  const equippedRef = useRef(false);
  const [locked, setLocked] = useState(false);

  // Hold the carousel for a beat so it is visible before the model locks in.
  const resolved = Boolean(routing) && /^Equipping /.test(label);
  useEffect(() => {
    if (!resolved) {
      equippedRef.current = false;
      setLocked(false);
      return;
    }
    const wait = Math.max(0, startedAt + MIN_SELECTING_MS - Date.now());
    const id = window.setTimeout(() => {
      equippedRef.current = true;
      setLocked(true);
    }, wait);
    return () => window.clearTimeout(id);
  }, [resolved, startedAt]);

  const brands = useMemo(() => {
    const keys = new Set<AiBrandKey>();
    for (const p of candidates) keys.add(resolveAiBrand({ provider: p }));
    if (keys.size === 0) (["claude", "gemini", "openai"] as AiBrandKey[]).forEach((k) => keys.add(k));
    return [...keys];
  }, [candidates]);

  const showEquipping = resolved && locked;
  const modelName = model ?? routing?.modelId ?? "";
  const provider = routing?.modelId.split(":")[0];

  return (
    <div className="py-1">
      <div className="flex items-center gap-3">
        <div className="shrink-0">
          {showEquipping ? (
            <ProviderBrandIcon
              provider={provider}
              model={modelName}
              size="md"
              framed
              playOnce
              title={`Model: ${modelName}`}
            />
          ) : (
            <ProviderCarousel brands={brands} />
          )}
        </div>
        <div className="flex min-w-0 items-center gap-2 text-[13px] text-slate-400">
          {showEquipping ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              title="Why this model?"
              className="group flex min-w-0 items-center gap-1.5 text-slate-300 hover:text-white"
            >
              <span>Equipping</span>
              <ProviderBrandIcon provider={provider} model={modelName} size="xs" />
              <span className="truncate font-medium">{modelName}</span>
              {expanded ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-slate-500 group-hover:text-slate-300" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-slate-500 group-hover:text-slate-300" />
              )}
            </button>
          ) : (
            <span className="animate-pulse truncate text-slate-300">
              {resolved ? "Selecting the best tool for the job" : label}
            </span>
          )}
          {elapsed && <span className="shrink-0 text-slate-500">{elapsed}</span>}
        </div>
      </div>

      {showEquipping && expanded && routing && (
        <div className="ml-10 mt-1.5 space-y-1 rounded-md border bg-[#090b10] px-3 py-2 text-[11px] text-slate-400">
          <div>
            <span className="text-slate-500">{SOURCE_TITLE[routing.source]}: </span>
            <span className="font-medium text-slate-200">{routing.ruleLabel}</span>
          </div>
          {routing.ruleDescription && <div>{routing.ruleDescription}</div>}
          {routing.fallbackFrom && (
            <div className={routing.source === "auto_escalation" ? "text-cyan-300" : "text-amber-300"}>
              {routing.source === "auto_escalation" ? (
                <>
                  Switched from {routing.fallbackFrom.displayName} — {routing.fallbackFrom.reason}.
                </>
              ) : (
                <>
                  {routing.fallbackFrom.reason}, so SMP moved to the next model in
                  {routing.fallbackGroupLabel ? ` “${routing.fallbackGroupLabel}”` : " its fallback group"}
                  {" "}(wanted {routing.fallbackFrom.displayName}).
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
