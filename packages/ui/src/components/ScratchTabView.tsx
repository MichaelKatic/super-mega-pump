import React, { memo, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Check, Copy, FilePenLine, Save } from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";

export const ScratchTabView: React.FC<{
  tabId: string;
  title: string;
}> = memo(({ tabId, title }) => {
  const {
    value,
    updateScratchContent,
    renameScratchTab,
    activeProjectId,
    transport,
    openFileTab,
    closeTab,
    loadDirectory,
  } = usePumpStore(
    useShallow((s) => ({
      value: s.scratchContentById[tabId] ?? "",
      updateScratchContent: s.updateScratchContent,
      renameScratchTab: s.renameScratchTab,
      activeProjectId: s.activeProjectId,
      transport: s.transport,
      openFileTab: s.openFileTab,
      closeTab: s.closeTab,
      loadDirectory: s.loadDirectory,
    })),
  );

  const [copied, setCopied] = useState(false);
  const [savePath, setSavePath] = useState("");
  const [showSavePrompt, setShowSavePrompt] = useState(false);
  const [saving, setSaving] = useState(false);

  const lineCount = useMemo(
    () => (value ? value.split("\n").length : 1),
    [value],
  );
  const maxLineLen = useMemo(
    () =>
      value
        .split("\n")
        .reduce((m, l) => Math.max(m, l.replace(/\t/g, "    ").length), 1),
    [value],
  );

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSaveToProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const rel = savePath.trim().replace(/^\/+/, "");
    if (!rel || !activeProjectId || !transport || saving) return;
    setSaving(true);
    try {
      await transport.call("fs.writeFile", {
        projectId: activeProjectId,
        relativePath: rel,
        content: value,
      });
      setShowSavePrompt(false);
      setSavePath("");
      await loadDirectory(activeProjectId, "");
      await openFileTab(activeProjectId, rel, { pin: true });
      closeTab(tabId);
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (activeProjectId) {
        setSavePath((prev) => prev || `${title}.txt`);
        setShowSavePrompt(true);
      }
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = value.slice(0, start) + "  " + value.slice(end);
      updateScratchContent(tabId, next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b0f17] px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FilePenLine className="h-3.5 w-3.5 shrink-0 text-amber-300" />
          <input
            type="text"
            value={title}
            onChange={(e) => renameScratchTab(tabId, e.target.value)}
            aria-label="Tab name"
            className="w-40 rounded bg-transparent px-1 font-mono text-[11px] text-slate-200 outline-none focus:bg-slate-800/70 focus:ring-1 focus:ring-cyan-500/40"
          />
          <span className="text-[10px] text-slate-500">
            {lineCount} {lineCount === 1 ? "line" : "lines"} · {value.length} chars
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            {copied ? (
              <Check className="h-3 w-3 text-emerald-400" />
            ) : (
              <Copy className="h-3 w-3" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          {activeProjectId && (
            <button
              type="button"
              onClick={() => {
                setSavePath((prev) => prev || `${title}.txt`);
                setShowSavePrompt((v) => !v);
              }}
              title="Save as file in active project (Ctrl+S)"
              className="inline-flex items-center gap-1 rounded bg-cyan-600/20 px-2 py-0.5 text-[11px] font-medium text-cyan-200 transition hover:bg-cyan-600/35"
            >
              <Save className="h-3 w-3" />
              <span>Save to Project</span>
            </button>
          )}
        </div>
      </div>

      {showSavePrompt && activeProjectId && (
        <form
          onSubmit={(e) => void handleSaveToProject(e)}
          className="flex shrink-0 items-center gap-2 border-b border-slate-800/80 bg-[#0d121b] px-3 py-1.5 text-xs"
        >
          <span className="text-[11px] text-slate-400">Relative path:</span>
          <input
            type="text"
            autoFocus
            value={savePath}
            onChange={(e) => setSavePath(e.target.value)}
            placeholder="notes/scratch.md"
            className="min-w-0 flex-1 rounded border border-slate-700 bg-[#090b10] px-2 py-0.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500"
          />
          <button
            type="submit"
            disabled={saving || !savePath.trim()}
            className="rounded bg-cyan-600 px-2.5 py-0.5 text-[11px] font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
          >
            {saving ? "Saving…" : "Write File"}
          </button>
          <button
            type="button"
            onClick={() => setShowSavePrompt(false)}
            className="rounded px-2 py-0.5 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            Cancel
          </button>
        </form>
      )}

      <div className="min-h-0 flex-1 overflow-auto font-mono text-[12px]">
        <div
          className="flex"
          style={{ minHeight: "100%", width: "max-content", minWidth: "100%" }}
        >
          <div
            aria-hidden
            className="sticky left-0 z-10 shrink-0 select-none self-stretch border-r border-slate-800/70 bg-[#0b0f17] px-3 py-3 text-right text-[11px] text-slate-600"
            style={{ lineHeight: "19.2px" }}
          >
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
          <div
            className="relative flex-1"
            style={{
              minHeight: lineCount * 19.2 + 24,
              minWidth: `calc(${maxLineLen}ch + 2rem)`,
            }}
          >
            <textarea
              autoFocus
              value={value}
              spellCheck={false}
              wrap="off"
              placeholder="Start typing notes, code, prompts, or snippets… (Ctrl+S to save into your project)"
              onChange={(e) => updateScratchContent(tabId, e.target.value)}
              onKeyDown={handleKeyDown}
              className="absolute inset-0 h-full w-full resize-none overflow-hidden whitespace-pre bg-transparent px-4 py-3 font-mono text-[12px] text-slate-200 placeholder:text-slate-600 outline-none selection:bg-cyan-500/30"
              style={{ lineHeight: "19.2px" }}
            />
          </div>
        </div>
      </div>
    </div>
  );
});
