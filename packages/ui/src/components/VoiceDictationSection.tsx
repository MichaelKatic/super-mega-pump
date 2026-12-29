import React, { useCallback, useEffect, useState } from "react";
import { Download, Mic } from "lucide-react";
import type { DictationCleanupMode, DictationStatus } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";

const CLEANUP_OPTIONS: Array<{ id: DictationCleanupMode; label: string; hint: string }> = [
  {
    id: "smart",
    label: "Smart (free, no AI)",
    hint: "Fixes known developer terms and snaps words onto names from your chat (e.g. “session canvas” → SessionCanvas). Instant and offline.",
  },
  {
    id: "ai",
    label: "AI context fix",
    hint: "Smart cleanup, then a cheap model repairs misheard words using the recent conversation. Uses the “Dictation Cleanup” model below; falls back to Smart if it fails.",
  },
  { id: "off", label: "Off (raw Whisper)", hint: "Insert exactly what Whisper heard." },
];

export const VoiceDictationSection: React.FC = () => {
  const transport = usePumpStore((s) => s.transport);
  const [status, setStatus] = useState<DictationStatus | null>(null);
  const [wordsDraft, setWordsDraft] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!transport) return;
    try {
      setStatus(await transport.call("dictation.getStatus", {}));
    } catch {
      // daemon older than this UI; hide quietly
    }
  }, [transport]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while a download is running
  const downloading = status?.download.state === "downloading";
  useEffect(() => {
    if (!downloading) return;
    const t = setInterval(() => void refresh(), 1000);
    return () => clearInterval(t);
  }, [downloading, refresh]);

  if (!transport || !status) return null;
  const { settings } = status;
  const current = status.models.find((m) => m.id === settings.whisperModel);
  const ready = status.runtimeInstalled && current?.installed;

  const update = (patch: Partial<typeof settings>) => {
    void transport
      .call("dictation.setSettings", patch)
      .then(setStatus)
      .catch(() => {});
  };

  return (
    <div className="space-y-2 rounded-md border bg-[#0d1117] p-3 text-xs">
      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
        <Mic className="h-3.5 w-3.5 text-cyan-400" />
        Voice dictation (free local Whisper)
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="text-slate-400" htmlFor="whisper-model">
          Speech model
        </label>
        <select
          id="whisper-model"
          value={settings.whisperModel}
          onChange={(e) => update({ whisperModel: e.target.value })}
          className="rounded-md border bg-[#0d1117] px-2 py-1 text-[11px] text-slate-200"
        >
          {status.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {m.sizeMb} MB{m.installed ? " ✓" : ""}
            </option>
          ))}
        </select>
        {!ready && !downloading && status.canAutoInstall && (
          <button
            type="button"
            onClick={() =>
              void transport
                .call("dictation.install", { model: settings.whisperModel })
                .then(setStatus)
                .catch(() => {})
            }
            className="inline-flex items-center gap-1 rounded bg-cyan-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-cyan-500"
          >
            <Download className="h-3 w-3" /> Download
          </button>
        )}
        {ready && <span className="text-emerald-400">Ready</span>}
        {downloading && (
          <span className="text-cyan-300">
            Downloading {status.download.item} {status.download.percent ?? 0}%
          </span>
        )}
        {status.download.state === "error" && (
          <span className="text-rose-400">{status.download.error}</span>
        )}
      </div>
      <div className="text-[11px] text-slate-500">{current?.description}</div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="text-slate-400" htmlFor="dictation-cleanup">
          Fix words using context
        </label>
        <select
          id="dictation-cleanup"
          value={settings.cleanup}
          onChange={(e) => update({ cleanup: e.target.value as DictationCleanupMode })}
          className="rounded-md border bg-[#0d1117] px-2 py-1 text-[11px] text-slate-200"
        >
          {CLEANUP_OPTIONS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
        {settings.cleanup === "ai" && status.cleanupModelName && (
          <span className="text-slate-400">
            using <span className="text-slate-200">{status.cleanupModelName}</span>
          </span>
        )}
      </div>
      <div className="text-[11px] text-slate-500">
        {CLEANUP_OPTIONS.find((o) => o.id === settings.cleanup)?.hint}
        {settings.cleanup === "ai" &&
          " Cheap picks: Claude Haiku, GPT-6 Luna, or the free offline Llama 3.2 3B (needs Ollama)."}
      </div>

      <div>
        <label className="text-slate-400" htmlFor="dictation-words">
          Always spell these words (comma or line separated)
        </label>
        <textarea
          id="dictation-words"
          rows={2}
          value={wordsDraft ?? settings.customWords}
          onChange={(e) => setWordsDraft(e.target.value)}
          onBlur={() => {
            if (wordsDraft !== null && wordsDraft !== settings.customWords) {
              update({ customWords: wordsDraft });
            }
            setWordsDraft(null);
          }}
          placeholder="Priya, Wojciech, Kubernetes, SuperMegaPump"
          className="mt-1 w-full rounded-md border bg-[#0d1117] px-2 py-1.5 text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
        />
      </div>
    </div>
  );
};
