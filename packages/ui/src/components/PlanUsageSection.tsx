import React, { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Cpu, Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import type { InstalledToolPlan, ProviderId } from "@pump/shared";

const formatReset = (ms?: number): string => {
  if (!ms) return "";
  const diff = ms - Date.now();
  if (diff <= 0) return "resets now";
  const mins = Math.round(diff / 60000);
  if (mins < 60) return `resets in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `resets in ${hrs}h ${mins % 60}m`;
  return `resets ${new Date(ms).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  })}`;
};

export const usageColor = (pct: number): string =>
  pct >= 90 ? "bg-rose-500" : pct >= 70 ? "bg-amber-400" : "bg-emerald-400";

const TOOLTIP_WIDTH = 256;
const VIEWPORT_MARGIN = 8;

/**
 * Rendered in a portal with fixed positioning so scrolling panels/modals can't clip
 * it; opens above the anchor when there isn't room below, and stays in the viewport.
 */
const UsageTooltip: React.FC<{ plan: InstalledToolPlan; anchor: DOMRect }> = ({
  plan,
  anchor,
}) => {
  const limits = plan.usageLimits ?? [];
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const below = anchor.bottom + 6;
    const top =
      below + h <= vh - VIEWPORT_MARGIN
        ? below
        : Math.max(VIEWPORT_MARGIN, anchor.top - 6 - h);
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, anchor.right - TOOLTIP_WIDTH),
      vw - TOOLTIP_WIDTH - VIEWPORT_MARGIN,
    );
    setPos({ top, left });
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      style={{
        position: "fixed",
        top: pos?.top ?? anchor.bottom + 6,
        left: pos?.left ?? anchor.right - TOOLTIP_WIDTH,
        width: TOOLTIP_WIDTH,
        maxHeight: `calc(100vh - ${VIEWPORT_MARGIN * 2}px)`,
        visibility: pos ? "visible" : "hidden",
      }}
      className="pointer-events-none z-[1000] overflow-y-auto rounded-lg border bg-[#0d1117] p-2.5 text-left text-[11px] shadow-2xl"
    >
      <div className="mb-1.5 font-semibold text-slate-100">
        {plan.planName} usage
      </div>
      {limits.length === 0 ? (
        <p className="text-slate-400">
          {plan.usageNote ?? "No usage data available."}
        </p>
      ) : (
        <div className="space-y-2">
          {limits.map((l) => (
            <div key={l.id}>
              <div className="flex items-center justify-between gap-2 text-slate-300">
                <span className="truncate">{l.label}</span>
                <span className="font-mono text-slate-100">
                  {Math.round(l.usedPct)}%
                </span>
              </div>
              <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full rounded-full ${usageColor(l.usedPct)}`}
                  style={{ width: `${Math.max(1, l.usedPct)}%` }}
                />
              </div>
              {l.resetsAt && (
                <div className="mt-0.5 text-[10px] text-slate-500">
                  {formatReset(l.resetsAt)}
                </div>
              )}
            </div>
          ))}
          <div className="border-t pt-1.5 text-[10px] text-slate-500">
            Combined = highest individual limit.
          </div>
          {plan.usageNote && (
            <div className="text-[10px] text-slate-500">{plan.usageNote}</div>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
};

/** Hover target that shows the usage breakdown for a plan. */
const UsageHover: React.FC<{ plan: InstalledToolPlan; children: React.ReactNode }> = ({
  plan,
  children,
}) => {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return (
    <div
      className="relative shrink-0 cursor-default text-right"
      onMouseEnter={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
      onMouseLeave={() => setAnchor(null)}
    >
      {children}
      {anchor && <UsageTooltip plan={plan} anchor={anchor} />}
    </div>
  );
};

const usageFallbackLabel = (plan: InstalledToolPlan): string =>
  plan.usageStatus === "error"
    ? "Usage check failed"
    : plan.usageStatus === "unavailable"
      ? "Usage unavailable"
      : "Checking…";

export const PlanUsageSection: React.FC<{
  plans: InstalledToolPlan[];
  refreshing: boolean;
  onRefresh: () => void;
  onInstall: (
    provider: ProviderId,
  ) => Promise<{ ok: boolean; output: string; manualUrl?: string }>;
  onOpenUrl: (url: string) => void;
}> = ({ plans, refreshing, onRefresh, onInstall, onOpenUrl }) => {
  const [installing, setInstalling] = useState<ProviderId | null>(null);
  const [installResult, setInstallResult] = useState<{
    provider: ProviderId;
    ok: boolean;
    text: string;
  } | null>(null);

  const runInstall = async (provider: ProviderId) => {
    setInstalling(provider);
    setInstallResult(null);
    try {
      const res = await onInstall(provider);
      if (res.manualUrl) {
        onOpenUrl(res.manualUrl);
        setInstallResult({
          provider,
          ok: true,
          text: "Opened the download page. Install it there, then press Refresh.",
        });
      } else {
        setInstallResult({
          provider,
          ok: res.ok,
          text: res.ok ? "Installed. Re-checking…" : res.output || "Install failed.",
        });
        if (res.ok) onRefresh();
      }
    } catch (err) {
      setInstallResult({
        provider,
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setInstalling(null);
    }
  };

  return (
  <div className="rounded-lg border bg-[#090b10] p-3.5">
    <div className="mb-2.5 flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
        <Cpu className="h-4 w-4 text-violet-400" />
        Installed AI Tools & Subscription Plans
      </div>
      <button
        type="button"
        onClick={onRefresh}
        disabled={refreshing}
        title="Re-check installed tools and live plan usage"
        className="inline-flex items-center gap-1 rounded border border-slate-800 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-50"
      >
        <RefreshCw className={`h-3 w-3 ${refreshing ? "animate-spin" : ""}`} />
        <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
      </button>
    </div>

    <div className="space-y-2.5">
      {plans.map((plan) => (
        <div
          key={plan.provider}
          className="rounded-md border bg-[#0d1117] p-2.5 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-medium text-slate-100">
              {plan.displayName}
            </span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                plan.installed
                  ? "bg-emerald-500/15 text-emerald-400"
                  : plan.appInstalled
                    ? "bg-amber-500/15 text-amber-300"
                    : "bg-slate-800 text-slate-400"
              }`}
            >
              {plan.installed
                ? (plan.version ?? "Detected")
                : plan.appInstalled
                  ? "App installed"
                  : "Not detected"}
            </span>
          </div>
          {!plan.installed ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void runInstall(plan.provider)}
                disabled={installing !== null}
                className="inline-flex items-center gap-1 rounded border border-cyan-500/50 bg-cyan-500/10 px-2 py-1 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
              >
                {installing === plan.provider ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : plan.provider === "agy" ? (
                  <ExternalLink className="h-3 w-3" />
                ) : (
                  <Download className="h-3 w-3" />
                )}
                {installing === plan.provider
                  ? "Installing…"
                  : plan.provider === "agy"
                    ? "Get Antigravity CLI"
                    : "Install CLI"}
              </button>
              {installResult?.provider === plan.provider && (
                <span
                  className={`min-w-0 flex-1 whitespace-pre-wrap break-words text-[10px] ${
                    installResult.ok ? "text-emerald-300" : "text-rose-300"
                  }`}
                >
                  {installResult.text}
                </span>
              )}
            </div>
          ) : null}
          <div className="mt-2 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="truncate text-slate-200">{plan.planName}</div>
              <div className="text-[10px] text-slate-500">
                {Math.round(plan.monthlyCostUsd) > 0
                  ? `$${Math.round(plan.monthlyCostUsd)}/mo`
                  : "No monthly fee"}
              </div>
            </div>
            <UsageHover plan={plan}>
              {plan.usageStatus === "live" ? (
                <>
                  <div className="font-mono text-sm text-slate-100">
                    {Math.round(plan.utilizationPct)}%
                    <span className="ml-1 font-sans text-[10px] text-slate-500">
                      used
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full ${usageColor(plan.utilizationPct)}`}
                      style={{ width: `${Math.max(1, plan.utilizationPct)}%` }}
                    />
                  </div>
                </>
              ) : (
                <div className="text-[11px] text-slate-500">
                  {usageFallbackLabel(plan)}
                </div>
              )}
            </UsageHover>
          </div>
        </div>
      ))}
    </div>
  </div>
);
};
