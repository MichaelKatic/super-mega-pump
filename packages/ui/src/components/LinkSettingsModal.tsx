import React, { memo } from "react";
import { AppWindow, ExternalLink, Globe, X } from "lucide-react";
import {
  useLinkPrefsStore,
  type LinkOpenMode,
} from "../store/useLinkPrefsStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

const LINK_OPTIONS: Array<{
  mode: LinkOpenMode;
  title: string;
  description: string;
  icon: React.ReactNode;
}> = [
  {
    mode: "tab",
    title: "Open as Tab in Super Mega Pump",
    description:
      "Opens links right inside the main workspace tab bar (supports dragging and splitting).",
    icon: <Globe className="h-4 w-4 text-cyan-400" />,
  },
  {
    mode: "external",
    title: "Open in Default Browser",
    description:
      "Opens links in your system's default web browser (Chrome, Edge, Firefox, etc.).",
    icon: <ExternalLink className="h-4 w-4 text-emerald-400" />,
  },
  {
    mode: "popup",
    title: "Open in SMP Window",
    description:
      "Opens links in a separate Super Mega Pump browser popup window.",
    icon: <AppWindow className="h-4 w-4 text-violet-400" />,
  },
];

export const LinkSettingsModal: React.FC = memo(() => {
  const defaultLinkAction = useLinkPrefsStore((s) => s.defaultLinkAction);
  const setDefaultLinkAction = useLinkPrefsStore((s) => s.setDefaultLinkAction);
  const setLinkSettingsOpen = useLinkPrefsStore((s) => s.setLinkSettingsOpen);

  const backdrop = useModalLayer(true, () => setLinkSettingsOpen(false));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      {...backdrop}
    >
      <div className="w-full max-w-md rounded-xl border border-slate-700/80 bg-[#0d1117] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Link Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={() => setLinkSettingsOpen(false)}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4">
          <p className="text-xs text-slate-400">
            Choose the default action when you click a link in Super Mega Pump.
            You can always right-click any link to pick a different option.
          </p>

          <div className="space-y-2">
            {LINK_OPTIONS.map((opt) => {
              const selected = defaultLinkAction === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => setDefaultLinkAction(opt.mode)}
                  className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition ${
                    selected
                      ? "border-cyan-500/60 bg-cyan-500/10 text-slate-100"
                      : "border-slate-800 bg-[#090b10] text-slate-300 hover:border-slate-700 hover:bg-slate-900/60"
                  }`}
                >
                  <span className="mt-0.5 shrink-0">{opt.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2 text-xs font-semibold">
                      <span>{opt.title}</span>
                      {selected && (
                        <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                          Default
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">
                      {opt.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setLinkSettingsOpen(false)}
            className="rounded-md bg-cyan-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-cyan-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
});
