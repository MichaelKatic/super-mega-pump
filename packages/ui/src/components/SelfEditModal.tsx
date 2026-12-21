import React, { useEffect, useState } from "react";
import { PauseCircle, Play, Sparkles, Wrench, X } from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

export const SelfEditModal: React.FC = () => {
  const {
    transport,
    selfEditModalOpen,
    setSelfEditModalOpen,
    sendSelfEditPrompt,
    daemonStatus,
    gracefulDrain,
  } = usePumpStore();

  const [prompt, setPrompt] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!selfEditModalOpen || !transport) return;
    void transport.call("self.getRepoInfo", {}).then((info) => {
      if (info.repoPath) setRepoPath(info.repoPath);
    });
  }, [selfEditModalOpen, transport]);

  const backdrop = useModalLayer(selfEditModalOpen, () =>
    setSelfEditModalOpen(false),
  );

  if (!selfEditModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim()) return;
    setLoading(true);
    try {
      await sendSelfEditPrompt(prompt.trim(), repoPath.trim() || undefined);
      setPrompt("");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      {...backdrop}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
    >
      <div className="w-full max-w-xl rounded-xl border bg-[#0d1117] shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <Wrench className="h-4 w-4 text-violet-400" />
              Modify Super Mega Pump (Self-Edit)
            </h2>
            <p className="text-xs text-slate-400">
              Send an AI prompt directly to Super Mega Pump&apos;s own codebase while keeping background sessions safe.
            </p>
          </div>
          <button
            onClick={() => setSelfEditModalOpen(false)}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 p-5 text-xs">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">
              Super Mega Pump Source Repository
            </label>
            <input
              type="text"
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              placeholder="C:\path\to\super-mega-pump"
              className="w-full rounded border bg-[#090b10] px-2.5 py-1.5 font-mono text-[11px] text-slate-200 focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">
              What should the AI change in Super Mega Pump?
            </label>
            <textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="e.g. Add keyboard shortcut Ctrl+K to open the project search bar..."
              className="w-full rounded-lg border bg-[#090b10] p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
            />
          </div>

          {daemonStatus && daemonStatus.activeSessions > 0 && (
            <div className="flex items-center justify-between rounded-md border border-sky-500/30 bg-sky-500/10 px-3 py-2">
              <span className="text-[11px] text-sky-200">
                {daemonStatus.activeSessions} active session(s) running. Pause them cleanly before rebuilding daemon/core files.
              </span>
              <button
                type="button"
                onClick={() => void gracefulDrain()}
                className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500"
              >
                <PauseCircle className="h-3 w-3" />
                Pause Active
              </button>
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <span className="flex items-center gap-1 text-[11px] text-slate-500">
              <Sparkles className="h-3 w-3 text-cyan-400" />
              UI edits hot-reload without disturbing running chats
            </span>
            <button
              type="submit"
              disabled={!prompt.trim() || loading}
              className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              {loading ? "Starting..." : "Start Self-Edit Chat"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
