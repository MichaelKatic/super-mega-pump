import React, { memo, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Loader2, RefreshCw, Save } from "lucide-react";
import { fileTabKey, usePumpStore } from "../store/usePumpStore.js";
import { HighlightedCode } from "./HighlightedCode.js";
import { FileTypeIcon } from "./FileTypeIcon.js";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countLines(text: string): number {
  if (!text) return 1;
  let count = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) count++;
  }
  return count;
}

function buildLineNumbers(count: number): string {
  const parts = new Array<string>(count);
  for (let i = 0; i < count; i++) {
    parts[i] = String(i + 1);
  }
  return parts.join("\n");
}

const EDITOR_LINE_HEIGHT_PX = 19.2;

export const FileTabView: React.FC<{
  projectId: string;
  relativePath: string;
}> = memo(({ projectId, relativePath }) => {
  const key = fileTabKey(projectId, relativePath);
  const {
    connected,
    file,
    draft,
    loading,
    openFileTab,
    updateFileDraft,
    saveFileTab,
  } = usePumpStore(
    useShallow((s) => ({
      connected: s.connected,
      file: s.fileContentsByKey[key] ?? null,
      draft: s.fileDraftsByKey[key],
      loading: Boolean(s.fileLoadingByKey[key]),
      openFileTab: s.openFileTab,
      updateFileDraft: s.updateFileDraft,
      saveFileTab: s.saveFileTab,
    })),
  );

  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!connected || file !== null || loading) return;
    void openFileTab(projectId, relativePath);
  }, [connected, file, loading, openFileTab, projectId, relativePath]);

  const value = draft !== undefined ? draft : (file?.content ?? "");
  const isDirty = file !== null && draft !== undefined && draft !== file.content;

  const lineCount = useMemo(() => countLines(value), [value]);
  const maxLineLen = useMemo(
    () =>
      value
        .split("\n")
        .reduce((m, l) => Math.max(m, l.replace(/\t/g, "    ").length), 1),
    [value],
  );
  const language = useMemo(
    () => relativePath.split(".").pop() ?? "",
    [relativePath],
  );
  const lineNumbersText = useMemo(() => buildLineNumbers(lineCount), [lineCount]);

  const handleSave = async () => {
    if (!isDirty || saving || file?.truncated || file?.isBinary) return;
    setSaving(true);
    try {
      await saveFileTab(projectId, relativePath);
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSave();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const target = e.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = value.slice(0, start) + "  " + value.slice(end);
      updateFileDraft(projectId, relativePath, next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  const filename = relativePath.split("/").pop() || relativePath;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      {/* Breadcrumb & actions */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-800/80 bg-[#0b0f17] px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FileTypeIcon filename={filename} />
          <span className="truncate font-mono text-[11px] text-slate-300">
            {relativePath}
          </span>
          {file && (
            <span className="shrink-0 text-[10px] text-slate-500">
              {formatSize(file.size)}
            </span>
          )}
          {file?.truncated && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
              Truncated at 512 KB (read-only)
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              void openFileTab(projectId, relativePath, {
                pin: true,
                forceReload: true,
              })
            }
            title="Reload from disk"
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Reload</span>
          </button>
          {!file?.isBinary && !file?.truncated && (
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!isDirty || saving}
              title="Save file (Ctrl+S)"
              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                isDirty
                  ? "bg-cyan-600 text-white hover:bg-cyan-500"
                  : "text-slate-500 opacity-60"
              }`}
            >
              <Save className="h-3 w-3" />
              <span>{saving ? "Saving…" : "Save"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {loading && !file ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          <span>Loading {filename}…</span>
        </div>
      ) : file?.isBinary ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
          <FileTypeIcon filename={filename} className="h-8 w-8" />
          <p className="font-medium text-slate-200">{filename}</p>
          <p className="text-slate-500">
            Binary file ({formatSize(file.size)}) — text preview is not available.
          </p>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto font-mono text-[12px]">
          <div
            className="flex"
            style={{ minHeight: "100%", width: "max-content", minWidth: "100%" }}
          >
            <pre
              aria-hidden
              className="m-0 sticky left-0 z-10 shrink-0 select-none self-stretch border-r border-slate-800/70 bg-[#0b0f17] px-3 py-3 text-right font-mono text-[11px] text-slate-600"
              style={{ lineHeight: `${EDITOR_LINE_HEIGHT_PX}px` }}
            >
              {lineNumbersText}
            </pre>
            <div
              className="relative flex-1"
              style={{
                minHeight: lineCount * EDITOR_LINE_HEIGHT_PX + 24,
                minWidth: `calc(${maxLineLen}ch + 2rem)`,
              }}
            >
              <pre
                aria-hidden
                className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre px-4 py-3 font-mono text-[12px] smp-syn-plain"
                style={{ lineHeight: `${EDITOR_LINE_HEIGHT_PX}px`, tabSize: 4 }}
              >
                <HighlightedCode code={value} lang={language} />
              </pre>
              <textarea
                value={value}
                readOnly={Boolean(file?.truncated)}
                spellCheck={false}
                wrap="off"
                onChange={(e) => updateFileDraft(projectId, relativePath, e.target.value)}
                onKeyDown={handleKeyDown}
                className="absolute inset-0 h-full w-full resize-none overflow-hidden whitespace-pre bg-transparent px-4 py-3 font-mono text-[12px] text-transparent outline-none selection:bg-cyan-500/30"
                style={{
                  lineHeight: `${EDITOR_LINE_HEIGHT_PX}px`,
                  tabSize: 4,
                  caretColor: "var(--smp-text)",
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
