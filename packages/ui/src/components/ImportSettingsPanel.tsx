import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, Upload } from "lucide-react";
import type { ImportSettingsSnapshot, ImportToolId } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";

/** Settings → Import: choose which local AI tools' chats are imported, rescan, or import a ChatGPT export. */
export function ImportSettingsPanel(): React.ReactElement {
  const transport = usePumpStore((s) => s.transport);
  const connected = usePumpStore((s) => s.connected);
  const refreshAll = usePumpStore((s) => s.refreshAll);
  const [snap, setSnap] = useState<ImportSettingsSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [importingGpt, setImportingGpt] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!transport || !connected) return;
    let cancelled = false;
    void transport
      .call("import.getSettings", {})
      .then((s) => !cancelled && setSnap(s))
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [transport, connected]);

  const save = useCallback(
    async (update: {
      tools?: Partial<Record<ImportToolId, boolean>>;
      autoImportNew?: boolean;
    }) => {
      if (!transport) return;
      setBusy(true);
      setError(null);
      try {
        setSnap(await transport.call("import.setSettings", update));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [transport],
  );

  const handleImportChatGpt = useCallback(async () => {
    if (!transport || importingGpt) return;
    const desktop = (
      window as unknown as {
        pumpDesktop?: { selectImportFile?: () => Promise<string | null> };
      }
    ).pumpDesktop;
    if (!desktop?.selectImportFile) {
      setError("Relaunch Super Mega Pump once to enable the ChatGPT export file picker.");
      return;
    }
    setError(null);
    setStatusMessage(null);
    const filePath = await desktop.selectImportFile();
    if (!filePath) return;

    setImportingGpt(true);
    try {
      const res = await transport.call("import.chatgptExport", { filePath });
      await refreshAll();
      setStatusMessage(
        `ChatGPT import finished: ${res.importedCount} imported, ${res.updatedCount} updated (${res.totalParsed} conversations read).`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImportingGpt(false);
    }
  }, [transport, importingGpt, refreshAll]);

  const handleRescanLocal = useCallback(async () => {
    if (!transport || rescanning) return;
    setError(null);
    setStatusMessage(null);
    setRescanning(true);
    try {
      const res = await transport.call("collector.scanAll", {});
      await refreshAll();
      setStatusMessage(
        `Local rescan finished: ${res.importedCount} imported, ${res.updatedCount} updated.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRescanning(false);
    }
  }, [transport, rescanning, refreshAll]);

  if (!snap) {
    return (
      <p className="text-xs text-slate-400">
        {connected ? "Looking for installed tools…" : "Connecting to the Super Mega Pump daemon…"}
        {error && <span className="ml-2 text-rose-400">{error}</span>}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {snap.tools.map((t) => (
        <label
          key={t.id}
          className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-[#090b10] p-4 transition hover:border-slate-700"
        >
          <input
            type="checkbox"
            checked={t.enabled}
            disabled={busy}
            onChange={(e) => void save({ tools: { [t.id]: e.target.checked } })}
            className="mt-0.5 h-4 w-4 accent-cyan-500"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
              <span>Import {t.label} chats</span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  t.detected ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-700/40 text-slate-400"
                }`}
              >
                {t.detected ? (t.hasChats ? "installed · chats found" : "installed") : "not installed"}
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Conversations are read from the tool&apos;s local history and kept in sync.
              Turning this off stops syncing; chats already imported stay.
            </p>
          </div>
        </label>
      ))}

      <div className="rounded-xl border border-slate-800 bg-[#090b10] p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-slate-100">
              Import ChatGPT web / app chats
            </div>
            <p className="mt-0.5 text-[11px] text-slate-400">
              ChatGPT web and desktop conversations live in OpenAI&apos;s cloud rather than local files.
              Export them from ChatGPT (<strong>Settings → Data controls → Export data</strong>) and
              select the downloaded <code>.zip</code> or <code>conversations.json</code> here to import
              them into <strong>Chats</strong>. Re-importing later updates existing chats without duplicates.
            </p>
          </div>
          <button
            type="button"
            disabled={importingGpt || !connected}
            onClick={() => void handleImportChatGpt()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{importingGpt ? "Importing…" : "Choose export…"}</span>
          </button>
        </div>
      </div>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-[#090b10] p-4 transition hover:border-slate-700">
        <input
          type="checkbox"
          checked={snap.autoImportNew}
          disabled={busy}
          onChange={(e) => void save({ autoImportNew: e.target.checked })}
          className="mt-0.5 h-4 w-4 accent-cyan-500"
        />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-slate-100">
            Automatically import chats from tools I install later
          </div>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Any supported tool you haven&apos;t made an explicit choice for follows this setting.
          </p>
        </div>
      </label>

      <div className="flex items-center justify-between gap-2 pt-1">
        <div className="min-w-0 flex-1 text-[11px]">
          {statusMessage && <span className="text-emerald-300">{statusMessage}</span>}
          {error && <span className="text-rose-400">{error}</span>}
        </div>
        <button
          type="button"
          disabled={rescanning || !connected}
          onClick={() => void handleRescanLocal()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${rescanning ? "animate-spin" : ""}`} />
          <span>{rescanning ? "Rescanning…" : "Rescan local chats now"}</span>
        </button>
      </div>
    </div>
  );
}
