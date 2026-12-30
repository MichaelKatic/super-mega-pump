import React, { useCallback, useEffect, useState } from "react";
import { ChevronDown, Download, Loader2 } from "lucide-react";
import type { ImageGenSettings, ImageToolId } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";

function useImageGenSettings() {
  const transport = usePumpStore((s) => s.transport);
  const [settings, setSettings] = useState<ImageGenSettings | null>(null);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    if (!transport) return;
    try {
      setSettings(await transport.call("imagegen.getSettings", {}));
      setFailed(false);
    } catch {
      // daemon older than this UI (needs rebuild + relaunch)
      setFailed(true);
    }
  }, [transport]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = async (tool: ImageToolId) => {
    if (!transport) return;
    setSettings(await transport.call("imagegen.setSettings", { tool }));
  };

  return { transport, settings, failed, refresh, save };
}

/** Engine picker for the locked "Image Generation" task row. */
export const ImageEngineDropdown: React.FC = () => {
  const { settings, failed, refresh, save } = useImageGenSettings();
  if (!settings) {
    return (
      <button
        type="button"
        onClick={() => void refresh()}
        disabled={!failed}
        title={
          failed
            ? "Couldn't load image engines — the background service may be out of date. Relaunch Super Mega Pump, then click to retry."
            : "Loading image engines…"
        }
        className="w-52 shrink-0 rounded-md border bg-[#0d1117] px-2.5 py-1.5 text-left text-[11px] text-amber-300 disabled:text-slate-500"
      >
        {failed ? "Engines unavailable — retry" : "Loading…"}
      </button>
    );
  }
  const current = settings.tools.find((t) => t.id === settings.tool);
  return (
    <div className="relative w-52 shrink-0">
      <select
        value={settings.tool}
        onChange={(e) => void save(e.target.value as ImageToolId)}
        title={current?.description}
        className="w-full cursor-pointer appearance-none rounded-md border bg-[#0d1117] py-1.5 pl-2.5 pr-7 text-left font-mono text-[11px] text-fuchsia-300 hover:border-cyan-500 focus:border-cyan-500 focus:outline-none"
      >
        {settings.tools.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
            {t.available ? "" : " (unavailable)"}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
    </div>
  );
};

/** Bottom-right "Install Codex CLI" prompt, shown while ChatGPT image generation can't run. */
export const CodexInstallPrompt: React.FC = () => {
  const { transport, settings, refresh } = useImageGenSettings();
  const [installing, setInstalling] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  if (!transport || !settings || settings.codexInstalled) return null;

  const install = async () => {
    setInstalling(true);
    setMsg(null);
    try {
      const res = await transport.call("providers.installCli", { provider: "codex" });
      setMsg(
        res.ok
          ? "Installed. Run `codex login` once to sign in with ChatGPT."
          : res.output || "Install failed.",
      );
      await refresh();
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : "Install failed.");
    } finally {
      setInstalling(false);
    }
  };

  return (
    <div className="flex items-center justify-end gap-2 text-[11px]">
      <span className="text-slate-500">ChatGPT image generation needs the Codex CLI.</span>
      {msg && <span className="text-slate-400">{msg}</span>}
      <button
        type="button"
        disabled={installing}
        onClick={() => void install()}
        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
      >
        {installing ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
        Install Codex CLI
      </button>
    </div>
  );
};
