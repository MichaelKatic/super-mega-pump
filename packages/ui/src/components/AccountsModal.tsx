import React, { useState } from "react";
import { CheckCircle2, Plus, Star, Terminal, Trash2, X, XCircle } from "lucide-react";
import type { ProviderId } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

export const AccountsModal: React.FC = () => {
  const {
    accountsModalOpen,
    setAccountsModalOpen,
    providers,
    accounts,
    createAccount,
    setDefaultAccount,
    deleteAccount,
    openLoginTerminal,
  } = usePumpStore();

  const [provider, setProvider] = useState<ProviderId>("claude");
  const [label, setLabel] = useState("");

  const backdrop = useModalLayer(accountsModalOpen, () =>
    setAccountsModalOpen(false),
  );

  if (!accountsModalOpen) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) return;
    await createAccount(provider, label.trim());
    setLabel("");
  };

  return (
    <div
      {...backdrop}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-2xl rounded-xl border bg-[#0d1117] shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-white">
              AI Accounts & CLI Profiles
            </h2>
            <p className="text-xs text-slate-400">
              Each profile stores isolated credentials locally—switch accounts without re-logging in.
            </p>
          </div>
          <button
            onClick={() => setAccountsModalOpen(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {/* CLI Detection */}
          <div>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Detected Local CLIs
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {providers.map((p) => (
                <div
                  key={p.provider}
                  className="rounded-lg border bg-[#090b10] p-2.5 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-200">
                      {p.displayName}
                    </span>
                    {p.installed ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : (
                      <XCircle className="h-4 w-4 text-slate-600" />
                    )}
                  </div>
                  <div className="mt-1 truncate text-[11px] text-slate-400">
                    {p.installed
                      ? p.version || p.executablePath
                      : "Not found on PATH"}
                  </div>
                  {!(p.supported ?? p.supportedInMilestone1) && (
                    <div className="mt-1 text-[10px] text-sky-400">
                      Adapter coming soon
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Add Isolated Account */}
          <form onSubmit={(e) => void handleCreate(e)} className="flex gap-2">
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as ProviderId)}
              className="rounded-md border bg-[#090b10] px-2.5 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
            >
              <option value="claude">Claude Code</option>
              <option value="codex">OpenAI Codex</option>
              <option value="agy">Antigravity CLI (Google)</option>
            </select>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Profile label (e.g. Work, Personal, Max)"
              className="flex-1 rounded-md border bg-[#090b10] px-3 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Profile
            </button>
          </form>

          {/* Existing Profiles */}
          <div className="max-h-60 space-y-2 overflow-y-auto">
            {accounts.length === 0 && (
              <p className="rounded-lg border border-dashed p-4 text-center text-xs text-slate-400">
                No isolated profiles created yet. By default, CLIs use your system login; add profiles here to switch between multiple subscriptions.
              </p>
            )}
            {accounts.map((acc) => {
              const loginCmd =
                acc.provider === "claude"
                  ? ["claude", "auth", "login"]
                  : acc.provider === "codex"
                    ? ["codex", "login"]
                    : ["agy", "login"];

              return (
                <div
                  key={acc.id}
                  className="flex items-center justify-between rounded-lg border bg-[#090b10] px-3 py-2 text-xs"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-slate-100">
                        {acc.label}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {acc.provider}
                      </span>
                      {acc.isDefault && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-400">
                          Default
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-slate-500">
                      {acc.configDir}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => openLoginTerminal(acc.id, loginCmd)}
                      className="inline-flex items-center gap-1 rounded border bg-[#131922] px-2 py-1 text-[11px] text-slate-200 hover:border-cyan-500"
                    >
                      <Terminal className="h-3 w-3" />
                      Login in Terminal
                    </button>
                    {!acc.isDefault && (
                      <button
                        onClick={() => void setDefaultAccount(acc.id)}
                        title="Set as default"
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-amber-300"
                      >
                        <Star className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => void deleteAccount(acc.id)}
                      title="Delete profile"
                      className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
