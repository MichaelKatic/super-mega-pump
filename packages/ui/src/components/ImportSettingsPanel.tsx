import React, { useCallback, useEffect, useState } from "react";
import type { ImportSettingsSnapshot, ImportToolId } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";

/** Settings → Import: choose which local AI tools' chats are imported (and whether new tools are). */
export function ImportSettingsPanel(): React.ReactElement {
  const transport = usePumpStore((s) => s.transport);
  const connected = usePumpStore((s) => s.connected);
  const [snap, setSnap] = useState<ImportSettingsSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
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

      {error && <p className="text-[11px] text-rose-400">{error}</p>}
    </div>
  );
}
