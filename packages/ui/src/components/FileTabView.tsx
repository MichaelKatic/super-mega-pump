import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { ImageOff, Loader2, Maximize2, Minimize2, RefreshCw, Save } from "lucide-react";
import { fileTabKey, usePumpStore } from "../store/usePumpStore.js";
import { HighlightedCode } from "./HighlightedCode.js";
import { FileTypeIcon } from "./FileTypeIcon.js";
import { isPreviewableImage, resolveImageSrc } from "../lib/imageSource.js";
import { noteLine, noteScroll } from "../store/useNavHistoryStore.js";
import { useNavRestore } from "../lib/useNavRestore.js";
import { applyEdit, handleCodeKey, langOfPath } from "../lib/codeEditKeys.js";
import { detectIndentUnit, lineColOf } from "../lib/codeEdit.js";
import { CodeFindBar, FindMarks, INITIAL_FIND, useMatches, type FindState } from "./CodeFindBar.js";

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


/** Checkerboard so transparent PNG/WebP areas are visible. */
const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundColor: "#0d1018",
  backgroundImage:
    "linear-gradient(45deg, #151a26 25%, transparent 25%, transparent 75%, #151a26 75%), linear-gradient(45deg, #151a26 25%, transparent 25%, transparent 75%, #151a26 75%)",
  backgroundSize: "20px 20px",
  backgroundPosition: "0 0, 10px 10px",
};

const ImagePreview: React.FC<{
  absolutePath: string;
  filename: string;
  /** Bumped by the Reload button to re-read the file from disk. */
  reloadNonce: number;
  onDimensions: (dims: { width: number; height: number } | null) => void;
}> = memo(({ absolutePath, filename, reloadNonce, onDimensions }) => {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [actualSize, setActualSize] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    setFailed(false);
    onDimensions(null);
    // Always re-read: an agent may have regenerated or overwritten the image since the
    // last time this path was cached.
    void resolveImageSrc({ path: absolutePath }, { fresh: true }).then((url) => {
      if (cancelled) return;
      if (url) setSrc(url);
      else setFailed(true);
    });
    return () => {
      cancelled = true;
    };
  }, [absolutePath, reloadNonce, onDimensions]);

  if (failed) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
        <ImageOff className="h-8 w-8 text-slate-500" />
        <p className="font-medium text-slate-200">{filename}</p>
        <p className="max-w-sm text-slate-500">
          Couldn&apos;t load this image. It may be missing, unreadable, over 20 MB, or not
          a valid image.
        </p>
      </div>
    );
  }
  if (!src) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
        <span>Loading {filename}…</span>
      </div>
    );
  }

  return (
    <div className="relative min-h-0 flex-1 overflow-auto" style={CHECKERBOARD_STYLE}>
      <button
        type="button"
        onClick={() => setActualSize((v) => !v)}
        title={actualSize ? "Fit to window" : "Show at actual size"}
        className="absolute right-3 top-3 z-10 inline-flex items-center gap-1 rounded bg-black/60 px-2 py-1 text-[11px] text-slate-200 backdrop-blur transition hover:bg-black/80"
      >
        {actualSize ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
        <span>{actualSize ? "Fit" : "100%"}</span>
      </button>
      <div
        className={
          actualSize
            ? "flex min-h-full min-w-full w-max items-center justify-center p-4"
            : "flex h-full w-full items-center justify-center p-4"
        }
      >
        <img
          src={src}
          alt={filename}
          draggable={false}
          onLoad={(e) =>
            onDimensions({
              width: e.currentTarget.naturalWidth,
              height: e.currentTarget.naturalHeight,
            })
          }
          onClick={() => setActualSize((v) => !v)}
          className={actualSize ? "max-w-none cursor-zoom-out" : "max-h-full max-w-full cursor-zoom-in object-contain"}
          style={{ imageRendering: actualSize ? "pixelated" : "auto" }}
        />
      </div>
    </div>
  );
});

const NL = String.fromCharCode(10);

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

  const tabId = `file:${projectId}:${relativePath}`;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [find, setFindState] = useState<FindState>(INITIAL_FIND);
  const [caret, setCaret] = useState({ line: 1, col: 1, selected: 0 });
  const setFind = (patch: Partial<FindState>) => setFindState((f) => ({ ...f, ...patch }));

  const noteCaretLine = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const line = ta.value.slice(0, ta.selectionStart).split(NL).length;
    noteLine(tabId, line, relativePath);
  };
  useNavRestore(tabId, (req) => {
    const ta = textareaRef.current;
    const box = scrollRef.current;
    if (req.line !== undefined && ta) {
      const lines = ta.value.split(NL);
      const offset = lines.slice(0, Math.max(0, req.line - 1)).join(NL).length + (req.line > 1 ? 1 : 0);
      ta.setSelectionRange(offset, offset);
      ta.focus({ preventScroll: true });
      if (box && req.scrollTop === undefined) {
        box.scrollTop = Math.max(0, (req.line - 5) * EDITOR_LINE_HEIGHT_PX);
      }
    }
    if (req.scrollTop !== undefined && box) box.scrollTop = req.scrollTop;
  });
  const [imageReloadNonce, setImageReloadNonce] = useState(0);
  const [imageDims, setImageDims] = useState<{ width: number; height: number } | null>(null);
  const isImage = isPreviewableImage(relativePath);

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

  const updateCaret = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const { line, col } = lineColOf(ta.value, ta.selectionStart);
    setCaret({ line, col, selected: ta.selectionEnd - ta.selectionStart });
  };

  const matches = useMatches(value, find);

  /** Selects a match in the editor and scrolls it into view (focus stays in the find bar). */
  const jumpTo = (pos: number, length: number) => {
    const ta = textareaRef.current;
    const box = scrollRef.current;
    if (ta) ta.setSelectionRange(pos, pos + length);
    if (box) {
      const top = (lineColOf(value, pos).line - 1) * EDITOR_LINE_HEIGHT_PX;
      if (top < box.scrollTop + EDITOR_LINE_HEIGHT_PX * 2 || top > box.scrollTop + box.clientHeight - EDITOR_LINE_HEIGHT_PX * 4) {
        box.scrollTop = Math.max(0, top - box.clientHeight / 3);
      }
    }
  };

  const closeFind = () => {
    setFind({ open: false });
    textareaRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void handleSave();
      return;
    }
    if (mod && !e.altKey && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "h")) {
      e.preventDefault();
      const ta = e.currentTarget;
      const picked = ta.value.slice(ta.selectionStart, ta.selectionEnd);
      setFind({
        open: true,
        showReplace: e.key.toLowerCase() === "h" || find.showReplace,
        ...(picked && !picked.includes(NL) ? { query: picked, current: 0 } : {}),
      });
      return;
    }
    if (e.key === "Escape" && find.open) {
      e.preventDefault();
      setFind({ open: false });
      return;
    }
    if (e.key === "F3" && matches.length > 0) {
      e.preventDefault();
      const next = (find.current + (e.shiftKey ? -1 : 1) + matches.length) % matches.length;
      setFind({ current: next });
      jumpTo(matches[next]!, find.query.length);
      return;
    }
    handleCodeKey(e, langOfPath(relativePath));
  };

  const indentLabel = useMemo(() => {
    const unit = detectIndentUnit(value);
    return unit === "\t" ? "Tab" : `Spaces: ${unit.length}`;
  }, [value]);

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
          {isImage && imageDims && (
            <span className="shrink-0 text-[10px] text-slate-500">
              {imageDims.width}×{imageDims.height}
            </span>
          )}
          {file?.truncated && !isImage && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
              Truncated at 512 KB (read-only)
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (isImage) setImageReloadNonce((n) => n + 1);
              void openFileTab(projectId, relativePath, {
                pin: true,
                forceReload: true,
              });
            }}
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
      ) : isImage && file ? (
        <ImagePreview
          absolutePath={file.absolutePath}
          filename={filename}
          reloadNonce={imageReloadNonce}
          onDimensions={setImageDims}
        />
      ) : file?.isBinary ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-xs text-slate-400">
          <FileTypeIcon filename={filename} className="h-8 w-8" />
          <p className="font-medium text-slate-200">{filename}</p>
          <p className="text-slate-500">
            Binary file ({formatSize(file.size)}) — text preview is not available.
          </p>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={(e) => noteScroll(tabId, e.currentTarget.scrollTop, relativePath)}
          className="min-h-0 flex-1 overflow-auto font-mono text-[12px]"
        >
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
              {find.open && matches.length > 0 && (
                <FindMarks
                  value={value}
                  matches={matches}
                  length={find.query.length}
                  current={Math.min(find.current, matches.length - 1)}
                  lineHeightPx={EDITOR_LINE_HEIGHT_PX}
                />
              )}
              <pre
                aria-hidden
                className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre px-4 py-3 font-mono text-[12px] smp-syn-plain"
                style={{ lineHeight: `${EDITOR_LINE_HEIGHT_PX}px`, tabSize: 4 }}
              >
                <HighlightedCode code={value} lang={language} />
              </pre>
              <textarea
                ref={textareaRef}
                onClick={noteCaretLine}
                onSelect={updateCaret}
                onKeyUp={(e) => {
                  if (/^(Arrow|Page|Home|End)/.test(e.key)) noteCaretLine();
                }}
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
        <CodeFindBar
          value={value}
          find={find}
          matches={matches}
          setFind={setFind}
          onJump={jumpTo}
          onReplace={(edit) => {
            const ta = textareaRef.current;
            if (ta) applyEdit(ta, edit);
          }}
          onClose={closeFind}
        />
        </div>
      )}
      {!isImage && !file?.isBinary && file && (
        <div className="flex shrink-0 items-center justify-end gap-4 border-t border-slate-800/80 bg-[#0b0f17] px-3 py-0.5 text-[10px] text-slate-500">
          <span>
            Ln {caret.line}, Col {caret.col}
            {caret.selected > 0 ? ` (${caret.selected} selected)` : ""}
          </span>
          <span>{indentLabel}</span>
          <span>{lineCount} lines</span>
          <span className="uppercase">{langOfPath(relativePath) || "text"}</span>
        </div>
      )}
    </div>
  );
});
