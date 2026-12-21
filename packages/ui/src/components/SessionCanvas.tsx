import React, {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileCheck2,
  Flame,
  GitBranch,
  Loader2,
  Mic,
  MicOff,
  Paperclip,
  Pencil,
  Play,
  RotateCcw,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  User,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import type {
  ChatImageAttachment,
  JournalEvent,
  ModelCatalogEntry,
  OriginTool,
  ProviderId,
} from "@pump/shared";
import { useChatDraftsStore } from "../store/useChatDraftsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";
import {
  DecisionPromptCard,
  extractDecisionPrompt,
} from "./DecisionPromptCard.js";
import { MarkdownMessage } from "./MarkdownMessage.js";
import { OriginIcon, ProviderBrandIcon } from "./OriginIcon.js";

const EMPTY_EVENTS: JournalEvent[] = [];
const INITIAL_VISIBLE_MESSAGES = 60;

interface AttachedImageDraft {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  thumbnailDataUrl: string;
  base64: string;
}

const imagePreviewCache = new Map<string, string>();

function createImageThumbnail(
  dataUrl: string,
  maxDim = 560,
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) {
          resolve(dataUrl);
          return;
        }
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const tw = Math.max(1, Math.round(w * scale));
        const th = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = tw;
        canvas.height = th;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, tw, th);
        const thumb = canvas.toDataURL("image/jpeg", 0.82);
        resolve(thumb.length < dataUrl.length ? thumb : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

const MessageImagePreview: React.FC<{ img: MessageImageView }> = memo(({ img }) => {
  const cached = img.savedPath ? imagePreviewCache.get(img.savedPath) : undefined;
  const [resolvedSrc, setResolvedSrc] = useState<string>(
    img.dataUrl || cached || "",
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (img.dataUrl) {
      setResolvedSrc(img.dataUrl);
      setFailed(false);
      return;
    }
    if (!img.savedPath) return;
    const hit = imagePreviewCache.get(img.savedPath);
    if (hit) {
      setResolvedSrc(hit);
      setFailed(false);
      return;
    }
    const desktop = (
      window as unknown as {
        pumpDesktop?: {
          readImageDataUrl?: (p: string) => Promise<string | null>;
        };
      }
    ).pumpDesktop;
    if (!desktop?.readImageDataUrl) return;
    let cancelled = false;
    void desktop
      .readImageDataUrl(img.savedPath)
      .then((url) => {
        if (cancelled || !url) return;
        imagePreviewCache.set(img.savedPath!, url);
        setResolvedSrc(url);
        setFailed(false);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [img.dataUrl, img.savedPath]);

  return (
    <div
      className="self-start overflow-hidden rounded-lg border border-cyan-500/30 bg-[#090b10]"
      title={img.savedPath || img.name}
    >
      {resolvedSrc && !failed ? (
        <img
          src={resolvedSrc}
          alt={img.name}
          onError={() => setFailed(true)}
          className="block max-h-48 max-w-[260px] object-contain"
        />
      ) : (
        <div className="px-2.5 py-1.5 font-mono text-[11px] text-cyan-200">
          {img.name}
        </div>
      )}
    </div>
  );
});

interface MessageImageView {
  name: string;
  mimeType?: string;
  dataUrl?: string;
  savedPath?: string;
}

type ToolDisplayItem = {
  kind: "tool";
  key: string;
  toolName: string;
  input: unknown;
  result?: string;
  isError?: boolean;
  startedAt?: number;
  finishedAt?: number;
};

type DisplayItem =
  | {
      kind: "user";
      key: string;
      seq?: number;
      text: string;
      images?: MessageImageView[];
    }
  | {
      kind: "assistant";
      key: string;
      seq?: number;
      text: string;
      thinking?: string;
      model?: string;
      provider?: string;
    }
  | ToolDisplayItem
  | { kind: "tool_group"; key: string; tools: ToolDisplayItem[] }
  | {
      kind: "question";
      key: string;
      promptId: string;
      question: string;
      options: Array<{ label: string; description?: string }>;
      resolution?: { approved: boolean; text: string };
    }
  | {
      kind: "approval";
      key: string;
      requestId: string;
      toolName: string;
      description: string;
      input: unknown;
      resolution?: { approved: boolean; text: string };
    }
  | { kind: "error"; key: string; message: string };

function groupConsecutiveTools(items: DisplayItem[]): DisplayItem[] {
  const out: DisplayItem[] = [];
  let currentTools: ToolDisplayItem[] = [];

  const flushTools = () => {
    if (currentTools.length === 0) return;
    out.push({
      kind: "tool_group",
      key: `tool-group-${currentTools[0]!.key}`,
      tools: currentTools,
    });
    currentTools = [];
  };

  for (const item of items) {
    if (item.kind === "tool") {
      currentTools.push(item);
    } else {
      flushTools();
      out.push(item);
    }
  }
  flushTools();
  return out;
}

export function buildDisplayItems(events: JournalEvent[]): DisplayItem[] {
  const items: DisplayItem[] = [];
  let streamingText = "";
  let streamingThinking = "";
  let streamingModel: string | undefined;
  let streamingProvider: string | undefined;

  const flushStream = (keySuffix: string) => {
    if (streamingText || streamingThinking) {
      items.push({
        kind: "assistant",
        key: `stream-${keySuffix}`,
        text: streamingText,
        thinking: streamingThinking || undefined,
        model: streamingModel,
        provider: streamingProvider,
      });
      streamingText = "";
      streamingThinking = "";
      streamingModel = undefined;
      streamingProvider = undefined;
    }
  };

  for (const ev of events) {
    const p = ev.payload;
    switch (ev.type) {
      case "user_message": {
        flushStream(`u-${ev.seq}`);
        const inResponseTo =
          typeof p.inResponseTo === "string" && p.inResponseTo ? p.inResponseTo : null;
        if (inResponseTo) {
          const matched = [...items]
            .reverse()
            .find(
              (x) =>
                (x.kind === "approval" && x.requestId === inResponseTo) ||
                (x.kind === "question" && x.promptId === inResponseTo),
            );
          if (matched && (matched.kind === "approval" || matched.kind === "question")) {
            matched.resolution = {
              approved: p.approved !== false,
              text: String(p.text ?? ""),
            };
            break;
          }
        }
        items.push({
          kind: "user",
          key: `ev-${ev.seq}`,
          seq: ev.seq,
          text: String(p.text ?? ""),
          images: Array.isArray(p.images)
            ? (p.images as MessageImageView[])
            : undefined,
        });
        break;
      }

      case "text_delta":
        streamingText += String(p.text ?? "");
        if (typeof p.model === "string" && p.model) streamingModel = p.model;
        if (typeof p.provider === "string" && p.provider) streamingProvider = p.provider;
        break;

      case "thinking_delta":
        streamingThinking += String(p.text ?? "");
        break;

      case "assistant_message":
        // Prefer full assistant message block over duplicate deltas
        streamingText = "";
        items.push({
          kind: "assistant",
          key: `ev-${ev.seq}`,
          seq: ev.seq,
          text: String(p.text ?? ""),
          thinking: streamingThinking || undefined,
          model:
            (typeof p.model === "string" && p.model) ||
            streamingModel ||
            undefined,
          provider:
            (typeof p.provider === "string" && p.provider) ||
            streamingProvider ||
            undefined,
        });
        streamingThinking = "";
        streamingModel = undefined;
        streamingProvider = undefined;
        break;

      case "tool_call":
        flushStream(`t-${ev.seq}`);
        items.push({
          kind: "tool",
          key: `ev-${ev.seq}`,
          toolName: String(p.toolName ?? "tool"),
          input: p.input ?? {},
          startedAt: ev.createdAt,
        });
        break;

      case "tool_result": {
        const lastTool = [...items].reverse().find((x) => x.kind === "tool");
        if (lastTool && lastTool.kind === "tool" && lastTool.result === undefined) {
          lastTool.result = String(p.content ?? "");
          lastTool.isError = Boolean(p.isError);
          lastTool.finishedAt = ev.createdAt;
        }
        break;
      }

      case "question_prompt":
        flushStream(`q-${ev.seq}`);
        items.push({
          kind: "question",
          key: `ev-${ev.seq}`,
          promptId: String(p.promptId ?? ev.seq),
          question: String(p.question ?? "Input needed:"),
          options: Array.isArray(p.options)
            ? (p.options as Array<{ label: string; description?: string }>)
            : [],
        });
        break;

      case "approval_request":
        flushStream(`a-${ev.seq}`);
        items.push({
          kind: "approval",
          key: `ev-${ev.seq}`,
          requestId: String(p.requestId ?? ev.seq),
          toolName: String(p.toolName ?? "tool"),
          description: String(p.description ?? "Approve tool call?"),
          input: p.input ?? {},
        });
        break;

      case "error":
        flushStream(`e-${ev.seq}`);
        items.push({
          kind: "error",
          key: `ev-${ev.seq}`,
          message: String(p.message ?? "Unknown error"),
        });
        break;

      default:
        break;
    }
  }

  flushStream("tail");
  return items;
}

interface SubagentPayload {
  conversationId?: string;
  role?: string;
  typeName?: string;
  prompt?: string;
  transcript?: Array<{ role: "assistant" | "tool" | "system"; text: string }>;
}

function getFileBadge(fileName: string): { label: string; colorClass: string } | null {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = fileName.slice(dot + 1).toLowerCase();
  switch (ext) {
    case "ts":
    case "tsx":
      return { label: "TS", colorClass: "text-sky-400" };
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return { label: "JS", colorClass: "text-amber-300" };
    case "html":
    case "htm":
    case "xml":
    case "svg":
      return { label: "</>", colorClass: "text-orange-400" };
    case "css":
    case "scss":
      return { label: "#", colorClass: "text-blue-400" };
    case "json":
      return { label: "{}", colorClass: "text-yellow-300" };
    case "md":
    case "mdx":
      return { label: "MD", colorClass: "text-slate-300" };
    case "py":
      return { label: "PY", colorClass: "text-emerald-400" };
    case "cs":
      return { label: "C#", colorClass: "text-violet-400" };
    case "sh":
    case "ps1":
    case "bat":
      return { label: "$_", colorClass: "text-emerald-300" };
    default:
      return null;
  }
}

function getBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

function truncateTask(s: string, max = 72): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

interface FormattedToolStep {
  verb: string;
  fileName?: string;
  fileBadge?: { label: string; colorClass: string } | null;
  lineRange?: string;
  detail?: string;
}

function formatToolStep(
  tool: ToolDisplayItem,
  tense: "present" | "past",
): FormattedToolStep {
  const input =
    tool.input && typeof tool.input === "object"
      ? (tool.input as Record<string, unknown>)
      : {};
  const name = tool.toolName;
  const lower = name.toLowerCase();

  const filePath =
    typeof input.file_path === "string"
      ? input.file_path
      : typeof input.path === "string"
        ? input.path
        : typeof input.Path === "string"
          ? input.Path
          : typeof input.TargetFile === "string"
            ? input.TargetFile
            : "";

  const startLine =
    typeof input.offset === "number"
      ? input.offset
      : typeof input.StartLine === "number"
        ? input.StartLine
        : undefined;
  const endLine =
    typeof input.limit === "number" && startLine !== undefined
      ? startLine + input.limit - 1
      : typeof input.EndLine === "number"
        ? input.EndLine
        : undefined;
  const lineRange =
    startLine !== undefined && endLine !== undefined
      ? `#L${startLine}-${endLine}`
      : startLine !== undefined
        ? `#L${startLine}`
        : undefined;

  if (
    lower === "bash" ||
    lower === "powershell" ||
    lower === "run_command" ||
    lower === "execute_command"
  ) {
    const desc =
      (typeof input.description === "string" && input.description.trim()) ||
      (typeof input.toolSummary === "string" && input.toolSummary.trim()) ||
      (typeof input.command === "string" && input.command.trim()) ||
      (typeof input.CommandLine === "string" && input.CommandLine.trim()) ||
      name;
    return {
      verb: tense === "present" ? "Running" : "Ran",
      detail: truncateTask(desc),
    };
  }

  if (lower === "read" || lower === "read_file" || lower === "view_file") {
    const base = filePath ? getBaseName(filePath) : "file";
    return {
      verb: tense === "present" ? "Reading" : "Analyzed",
      fileName: base,
      fileBadge: getFileBadge(base),
      lineRange,
    };
  }

  if (
    lower === "edit" ||
    lower === "edit_file" ||
    lower === "multiedit" ||
    lower === "replace_file_content"
  ) {
    const base = filePath ? getBaseName(filePath) : "file";
    return {
      verb: tense === "present" ? "Editing" : "Edited",
      fileName: base,
      fileBadge: getFileBadge(base),
    };
  }

  if (lower === "write" || lower === "write_file" || lower === "write_to_file") {
    const base = filePath ? getBaseName(filePath) : "file";
    return {
      verb: tense === "present" ? "Writing" : "Wrote",
      fileName: base,
      fileBadge: getFileBadge(base),
    };
  }

  if (lower === "grep" || lower === "grep_search") {
    const pat =
      (typeof input.pattern === "string" && input.pattern) ||
      (typeof input.query === "string" && input.query) ||
      "";
    return {
      verb: tense === "present" ? "Searching" : "Searched",
      detail: pat ? truncateTask(pat, 56) : "codebase",
    };
  }

  if (lower === "glob" || lower === "find_by_name") {
    const pat = typeof input.pattern === "string" ? input.pattern : "";
    return {
      verb: tense === "present" ? "Finding" : "Found",
      detail: pat ? truncateTask(pat, 56) : "files",
    };
  }

  if (lower === "websearch" || lower === "search_web" || lower === "webfetch") {
    const q =
      (typeof input.query === "string" && input.query) ||
      (typeof input.url === "string" && input.url) ||
      "";
    return {
      verb: tense === "present" ? "Searching" : "Searched",
      detail: q ? truncateTask(q, 56) : "the web",
    };
  }

  if (lower === "task" || lower === "agent" || lower === "invoke_subagent") {
    const desc =
      (typeof input.description === "string" && input.description) ||
      (typeof input.role === "string" && input.role) ||
      (typeof input.prompt === "string" && input.prompt) ||
      "subagent";
    return {
      verb: tense === "present" ? "Running" : "Ran",
      detail: truncateTask(desc, 64),
    };
  }

  const fallbackDesc =
    (typeof input.description === "string" && input.description) ||
    (typeof input.toolSummary === "string" && input.toolSummary) ||
    (filePath ? getBaseName(filePath) : "");
  return {
    verb: tense === "present" ? `Running ${name}` : name,
    detail: fallbackDesc ? truncateTask(fallbackDesc, 60) : undefined,
  };
}

function formatDurationShort(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 1) return "";
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

const ToolCard: React.FC<{
  item: Extract<DisplayItem, { kind: "tool" }>;
}> = memo(({ item }) => {
  const [open, setOpen] = useState(false);

  if (item.toolName === "invoke_subagent" && item.input && typeof item.input === "object") {
    const sub = item.input as SubagentPayload;
    const roleLabel = sub.role || "Subagent";
    const typeLabel = sub.typeName || "agent";
    const transcript = Array.isArray(sub.transcript) ? sub.transcript : [];

    return (
      <div className="text-xs">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="group inline-flex max-w-full items-center gap-1.5 text-left text-[13px] text-slate-400 transition hover:text-slate-200"
        >
          <Bot className="h-3.5 w-3.5 shrink-0 text-violet-400/80" />
          <span className="truncate">
            Spawned subagent: <span className="text-slate-300">{roleLabel}</span>
          </span>
          <span className="shrink-0 font-mono text-[10px] text-violet-300/80">
            {typeLabel}
          </span>
          <span className="shrink-0 text-[11px] text-slate-500">
            ({transcript.length})
          </span>
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-slate-500" />
          )}
        </button>

        {open && (
          <div className="mt-2 space-y-2.5 border-l border-slate-800/90 pl-3 text-xs">
            {sub.prompt && (
              <div>
                <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                  Delegated Prompt
                </div>
                <div className="max-h-32 overflow-auto whitespace-pre-wrap rounded border border-slate-800/70 bg-[#0d1117] p-2 text-[11px] text-slate-300">
                  {sub.prompt}
                </div>
              </div>
            )}

            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Subagent Transcript
                {sub.conversationId ? ` (${sub.conversationId.slice(0, 8)})` : ""}
              </div>
              {transcript.length === 0 ? (
                <div className="italic text-[11px] text-slate-500">
                  No transcript entries recorded.
                </div>
              ) : (
                <div className="max-h-64 space-y-1.5 overflow-auto">
                  {transcript.map((entry, idx) => (
                    <div
                      key={idx}
                      className={`rounded border p-2 text-[11px] leading-relaxed ${
                        entry.role === "assistant"
                          ? "border-violet-500/20 bg-violet-500/5 text-slate-200"
                          : "border-slate-800/80 bg-[#0d1117] font-mono text-slate-400"
                      }`}
                    >
                      <div className="mb-0.5 text-[9px] font-semibold uppercase text-slate-500">
                        {entry.role}
                      </div>
                      <div className="whitespace-pre-wrap">{entry.text}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  const formatted = formatToolStep(
    item,
    item.result === undefined ? "present" : "past",
  );

  return (
    <div className="text-[13px] leading-snug">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="group inline-flex max-w-full items-center gap-1.5 text-left text-slate-400 transition hover:text-slate-200"
      >
        <span className="shrink-0">{formatted.verb}</span>
        {formatted.fileName && (
          <span className="inline-flex min-w-0 items-center gap-1">
            {formatted.fileBadge && (
              <span
                className={`shrink-0 font-mono text-[10px] font-bold tracking-tight ${formatted.fileBadge.colorClass}`}
              >
                {formatted.fileBadge.label}
              </span>
            )}
            <span className="truncate text-slate-300 group-hover:text-slate-100">
              {formatted.fileName}
            </span>
            {formatted.lineRange && (
              <span className="shrink-0 font-mono text-[11px] text-slate-500">
                {formatted.lineRange}
              </span>
            )}
          </span>
        )}
        {formatted.detail && (
          <span className="truncate text-slate-300 group-hover:text-slate-100">
            {formatted.detail}
          </span>
        )}
        {item.isError && (
          <span className="shrink-0 text-[11px] text-rose-400">error</span>
        )}
        {open ? (
          <ChevronDown className="h-3 w-3 shrink-0 text-slate-500 transition group-hover:text-slate-300" />
        ) : (
          <ChevronRight className="h-3 w-3 shrink-0 text-slate-500 transition group-hover:text-slate-300" />
        )}
      </button>
      {open && (
        <div className="mt-1.5 space-y-2 border-l border-slate-800/90 pl-3 font-mono text-[11px]">
          <div>
            <div className="mb-0.5 text-[10px] uppercase text-slate-500">Input</div>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-[#0d1117]/80 p-2 text-slate-300">
              {JSON.stringify(item.input, null, 2)}
            </pre>
          </div>
          {item.result !== undefined && (
            <div>
              <div className="mb-0.5 text-[10px] uppercase text-slate-500">
                Output
              </div>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-[#0d1117]/80 p-2 text-slate-300">
                {item.result}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const ComposerModelOverridePicker: React.FC<{
  value: string; // "auto" or ModelCatalogEntry.id
  catalog: ModelCatalogEntry[];
  autoModelLabel?: string;
  onChange: (modelId: string) => void;
}> = memo(({ value, catalog, autoModelLabel, onChange }) => {
  const [open, setOpen] = useState(false);
  const [expandedProvider, setExpandedProvider] = useState<ProviderId | null>(
    "claude",
  );
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const selected = value === "auto" ? null : catalog.find((m) => m.id === value) ?? null;

  const grouped = useMemo(() => {
    const map = new Map<
      ProviderId,
      { label: string; models: ModelCatalogEntry[] }
    >();
    for (const m of catalog) {
      const existing = map.get(m.provider);
      if (existing) existing.models.push(m);
      else map.set(m.provider, { label: m.providerLabel, models: [m] });
    }
    return Array.from(map.entries());
  }, [catalog]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          setExpandedProvider(selected?.provider ?? "claude");
        }}
        title={
          selected
            ? `Model override: ${selected.displayName} (${selected.relativeCostMultiplier}x)`
            : autoModelLabel
              ? `Auto model routing (currently ${autoModelLabel})`
              : "Auto model routing"
        }
        className="inline-flex items-center gap-1.5 rounded border border-slate-700/80 bg-[#131922] px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:border-cyan-500/60 hover:text-white"
      >
        {selected ? (
          <ProviderBrandIcon provider={selected.provider} size="xs" />
        ) : (
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
        )}
        <span className="max-w-[160px] truncate">
          {selected ? selected.displayName : "Auto"}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
      </button>

      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-1.5 w-64 rounded-lg border border-slate-700/90 bg-[#0d1117] p-1.5 shadow-2xl">
          {/* Auto (default model routing) */}
          <button
            type="button"
            onClick={() => {
              onChange("auto");
              setOpen(false);
            }}
            className={`mb-1 flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs transition ${
              value === "auto"
                ? "bg-cyan-500/20 font-medium text-cyan-200"
                : "text-slate-200 hover:bg-slate-800"
            }`}
          >
            <span className="flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
              <span>Auto</span>
            </span>
            <span className="truncate pl-2 text-[10px] text-slate-400">
              {autoModelLabel ?? "Model Routing"}
            </span>
          </button>

          <div className="my-1 border-t border-slate-800/80" />

          {grouped.map(([provId, group]) => {
            const isExpanded = expandedProvider === provId;
            return (
              <div key={provId} className="mb-0.5">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedProvider(isExpanded ? null : provId)
                  }
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                >
                  <span className="flex items-center gap-1.5">
                    <ProviderBrandIcon provider={provId} size="xs" />
                    <span>{group.label}</span>
                  </span>
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>
                {isExpanded && (
                  <div className="ml-2 space-y-0.5 border-l border-slate-800 pl-2">
                    {group.models.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          onChange(m.id);
                          setOpen(false);
                        }}
                        className={`flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] ${
                          m.id === value
                            ? "bg-cyan-500/20 text-cyan-200"
                            : "text-slate-300 hover:bg-slate-800/70"
                        }`}
                      >
                        <span className="truncate">{m.displayName}</span>
                        <span className="ml-2 text-[10px] text-slate-500">
                          {m.relativeCostMultiplier}x
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

type PermissionModeValue =
  | "acceptEdits"
  | "auto"
  | "bypassPermissions"
  | "manual"
  | "plan";

const PERMISSION_MODES: Array<{
  value: PermissionModeValue;
  label: string;
  description: string;
  icon: React.ReactNode;
}> = [
  {
    value: "bypassPermissions",
    label: "Brave",
    description: "Auto-accept all edits and risky commands without asking",
    icon: <Flame className="h-3.5 w-3.5 shrink-0 text-rose-400" />,
  },
  {
    value: "acceptEdits",
    label: "Accept Edits",
    description: "Auto-approve file edits; ask before risky commands",
    icon: <FileCheck2 className="h-3.5 w-3.5 shrink-0 text-cyan-400" />,
  },
  {
    value: "auto",
    label: "Auto",
    description: "Run tools and edits autonomously",
    icon: <Zap className="h-3.5 w-3.5 shrink-0 text-emerald-400" />,
  },
  {
    value: "manual",
    label: "Manual Approval",
    description: "Ask permission before edits or commands",
    icon: <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />,
  },
  {
    value: "plan",
    label: "Plan Only",
    description: "Read-only research & planning without edits",
    icon: <ClipboardList className="h-3.5 w-3.5 shrink-0 text-violet-400" />,
  },
];

const PERMISSION_MODE_STORAGE_KEY = "smp-permission-mode-v1";

function loadSavedPermissionMode(): PermissionModeValue {
  try {
    if (typeof window === "undefined") return "acceptEdits";
    const raw = window.localStorage.getItem(PERMISSION_MODE_STORAGE_KEY);
    if (
      raw === "acceptEdits" ||
      raw === "auto" ||
      raw === "bypassPermissions" ||
      raw === "manual" ||
      raw === "plan"
    ) {
      return raw;
    }
  } catch {
    // ignore
  }
  return "acceptEdits";
}

function savePermissionMode(mode: PermissionModeValue): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(PERMISSION_MODE_STORAGE_KEY, mode);
    }
  } catch {
    // ignore
  }
}

const PermissionModePicker: React.FC<{
  value: PermissionModeValue;
  onChange: (next: PermissionModeValue) => void;
}> = memo(({ value, onChange }) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current =
    PERMISSION_MODES.find((m) => m.value === value) ?? PERMISSION_MODES[0]!;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={current.description}
        className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] font-medium transition ${
          value === "bypassPermissions"
            ? "border-rose-500/60 bg-rose-500/15 text-rose-200 hover:border-rose-400 hover:text-white"
            : "border-slate-700/80 bg-[#131922] text-slate-200 hover:border-cyan-500/60 hover:text-white"
        }`}
      >
        {current.icon}
        <span>{current.label}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
      </button>

      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-1.5 w-56 rounded-lg border border-slate-700/90 bg-[#0d1117] p-1 shadow-2xl">
          {PERMISSION_MODES.map((m) => (
            <button
              key={m.value}
              type="button"
              onClick={() => {
                onChange(m.value);
                setOpen(false);
              }}
              className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition ${
                m.value === value
                  ? "bg-cyan-500/20 text-cyan-100"
                  : "text-slate-200 hover:bg-slate-800"
              }`}
            >
              <span className="mt-0.5">{m.icon}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium">{m.label}</span>
                <span className="block text-[10px] leading-tight text-slate-400">
                  {m.description}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

const ToolGroupCard: React.FC<{
  tools: ToolDisplayItem[];
  isWorking: boolean;
}> = memo(({ tools, isWorking }) => {
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isWorking) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isWorking]);

  const firstStart = tools.find((t) => typeof t.startedAt === "number")?.startedAt;
  const lastEnd = [...tools]
    .reverse()
    .find((t) => typeof t.finishedAt === "number" || typeof t.startedAt === "number");
  const endMs = isWorking
    ? nowMs
    : (lastEnd?.finishedAt ?? lastEnd?.startedAt ?? firstStart ?? nowMs);
  const durationLabel =
    firstStart !== undefined ? formatDurationShort(Math.max(0, endMs - firstStart)) : "";

  const activeTool = tools[tools.length - 1];
  const currentStep = activeTool ? formatToolStep(activeTool, "present") : null;
  const currentTitle = currentStep
    ? [
        currentStep.verb,
        currentStep.fileName
          ? `${currentStep.fileName}${currentStep.lineRange ? ` ${currentStep.lineRange}` : ""}`
          : currentStep.detail,
      ]
        .filter(Boolean)
        .join(" ")
    : "Working";

  const errorCount = tools.filter((t) => t.isError).length;

  return (
    <div className="py-0.5 text-[13px]">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="group inline-flex max-w-full items-center gap-2 text-left text-slate-400 transition hover:text-slate-200"
      >
        <span className={`truncate ${isWorking ? "text-slate-300" : "text-slate-400"}`}>
          {isWorking ? currentTitle : "Work done"}
        </span>
        {durationLabel ? (
          <span className="shrink-0 text-slate-500">{durationLabel}</span>
        ) : (
          !isWorking && (
            <span className="shrink-0 text-slate-500">
              {tools.length} {tools.length === 1 ? "step" : "steps"}
            </span>
          )
        )}
        {errorCount > 0 && (
          <span className="shrink-0 text-[11px] text-rose-400/90">
            {errorCount} {errorCount === 1 ? "error" : "errors"}
          </span>
        )}
        {open ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:text-slate-300" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500 transition group-hover:text-slate-300" />
        )}
      </button>

      {open && (
        <div className="mt-2.5 space-y-2 pl-4">
          {tools.map((t) => (
            <ToolCard key={t.key} item={t} />
          ))}
          {isWorking && (
            <div className="animate-pulse pt-0.5 text-[13px] text-slate-500">
              Working
            </div>
          )}
        </div>
      )}
    </div>
  );
});

const LiveAiActivityRow: React.FC<{
  origin?: OriginTool;
  provider?: ProviderId;
  label: string;
  model?: string | null;
  startedAt?: number;
}> = memo(({ origin, provider, label, model, startedAt }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const elapsed =
    startedAt !== undefined
      ? formatDurationShort(Math.max(0, nowMs - startedAt))
      : "";

  return (
    <div className="flex items-center gap-3 py-1">
      <div className="shrink-0">
        <ProviderBrandIcon
          origin={origin}
          provider={provider}
          model={model ?? undefined}
          size="md"
          framed
          working
          title={model ? `Model: ${model}` : label}
        />
      </div>
      <div className="flex min-w-0 items-center gap-2 text-[13px] text-slate-400">
        <span className="animate-pulse truncate text-slate-300">{label}</span>
        {elapsed && <span className="shrink-0 text-slate-500">{elapsed}</span>}
      </div>
    </div>
  );
});

const MessageItemRow: React.FC<{
  item: DisplayItem;
  isLastItem?: boolean;
  isLatestUserMessage?: boolean;
  sessionRunning?: boolean;
  sessionOrigin?: OriginTool;
  sessionProvider?: ProviderId;
  respondInput: (promptId: string, response: string, approved?: boolean) => Promise<void>;
  onQuickReply?: (text: string) => void;
  onStartSideChat?: (
    seq: number | null,
    role: "user" | "assistant",
    text: string,
  ) => void;
  onRequestRewind?: (seq: number, role: "user" | "assistant", text: string) => void;
  onEditLatestUserMessage?: (seq: number, newText: string) => void;
}> = memo(({
  item,
  isLastItem,
  isLatestUserMessage,
  sessionRunning,
  sessionOrigin,
  sessionProvider,
  respondInput,
  onQuickReply,
  onStartSideChat,
  onRequestRewind,
  onEditLatestUserMessage,
}) => {
  const [customAnswer, setCustomAnswer] = useState("");
  const [editingMsg, setEditingMsg] = useState(false);
  const [editDraft, setEditDraft] = useState("");

  if (item.kind === "user") {
    return (
      <div className="group flex flex-col items-end gap-1">
        <div className="flex max-w-2xl items-start gap-2.5 rounded-xl bg-cyan-600/20 px-4 py-2.5 text-sm text-slate-100 ring-1 ring-cyan-500/30">
          <div className="min-w-0 flex-1 space-y-2">
            {item.images && item.images.length > 0 && (
              <div className="flex flex-wrap items-start gap-2">
                {item.images.map((img, idx) => (
                  <MessageImagePreview key={`${img.savedPath || img.name}-${idx}`} img={img} />
                ))}
              </div>
            )}
            {editingMsg ? (
              <div className="min-w-[280px] space-y-2">
                <textarea
                  autoFocus
                  rows={3}
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      const trimmed = editDraft.trim();
                      if (trimmed && item.seq && onEditLatestUserMessage) {
                        setEditingMsg(false);
                        onEditLatestUserMessage(item.seq, trimmed);
                      }
                    } else if (e.key === "Escape") {
                      setEditingMsg(false);
                    }
                  }}
                  className="w-full resize-none rounded-md border border-cyan-500/60 bg-[#090b10] p-2 text-xs text-slate-100 focus:outline-none"
                />
                <div className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditingMsg(false)}
                    className="rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const trimmed = editDraft.trim();
                      if (trimmed && item.seq && onEditLatestUserMessage) {
                        setEditingMsg(false);
                        onEditLatestUserMessage(item.seq, trimmed);
                      }
                    }}
                    className="rounded bg-cyan-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-cyan-500"
                  >
                    Save &amp; Resend
                  </button>
                </div>
              </div>
            ) : (
              item.text && (
                <div className="whitespace-pre-wrap leading-relaxed">{item.text}</div>
              )
            )}
          </div>
          <User className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
        </div>
        {(onRequestRewind || (isLatestUserMessage && onEditLatestUserMessage) || onStartSideChat) && (
          <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
            {onRequestRewind && typeof item.seq === "number" && (
              <button
                type="button"
                onClick={() => onRequestRewind(item.seq!, "user", item.text)}
                title="Rewind conversation to this point"
                className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-amber-300"
              >
                <RotateCcw className="h-3.5 w-3.5" />
              </button>
            )}
            {isLatestUserMessage && onEditLatestUserMessage && typeof item.seq === "number" && (
              <button
                type="button"
                onClick={() => {
                  setEditDraft(item.text);
                  setEditingMsg(true);
                }}
                title="Edit and resend this message"
                className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-cyan-300"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
            {onStartSideChat && (
              <button
                type="button"
                onClick={() => onStartSideChat(item.seq ?? null, "user", item.text)}
                title="Start a side chat branched from this message"
                className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-cyan-300"
              >
                <GitBranch className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  if (item.kind === "assistant") {
    const fallbackModelLabel =
      item.model ??
      (sessionOrigin === "antigravity"
        ? "Google Gemini (Antigravity)"
        : sessionOrigin === "codex"
          ? "OpenAI Codex"
          : sessionOrigin === "claude_code"
            ? "Claude"
            : sessionProvider === "agy"
              ? "Google Gemini"
              : sessionProvider === "codex"
                ? "OpenAI"
                : sessionProvider === "ollama"
                  ? "Ollama (Local)"
                  : "Claude");
    return (
      <div className="group flex items-start gap-3">
        <div className="mt-0.5 shrink-0">
          <ProviderBrandIcon
            origin={sessionOrigin}
            provider={item.provider ?? sessionProvider}
            model={item.model}
            size="md"
            framed
            title={`Model: ${fallbackModelLabel}`}
          />
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          {item.thinking && (
            <details className="rounded-md border bg-[#0d1117] px-3 py-1.5 text-xs text-slate-400">
              <summary className="cursor-pointer select-none font-medium text-slate-300">
                Thinking
              </summary>
              <div className="mt-1.5 whitespace-pre-wrap text-[11px] leading-relaxed">
                {item.thinking}
              </div>
            </details>
          )}
          <MarkdownMessage text={item.text} />
          {isLastItem && !sessionRunning && onQuickReply && (() => {
            const decision = extractDecisionPrompt(item.text);
            return decision ? (
              <DecisionPromptCard decision={decision} onSelect={onQuickReply} />
            ) : null;
          })()}
          {(onRequestRewind || onStartSideChat) && item.text.trim() && (
            <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
              {onRequestRewind && typeof item.seq === "number" && (
                <button
                  type="button"
                  onClick={() => onRequestRewind(item.seq!, "assistant", item.text)}
                  title="Rewind conversation to this point"
                  className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-amber-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
              {onStartSideChat && (
                <button
                  type="button"
                  onClick={() =>
                    onStartSideChat(item.seq ?? null, "assistant", item.text)
                  }
                  title="Start a side chat branched from this message"
                  className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-cyan-300"
                >
                  <GitBranch className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (item.kind === "tool") {
    return <ToolCard item={item} />;
  }

  if (item.kind === "tool_group") {
    const isWorking = Boolean(sessionRunning) && Boolean(isLastItem);
    return <ToolGroupCard tools={item.tools} isWorking={isWorking} />;
  }

  if (item.kind === "question") {
    return (
      <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-semibold text-amber-300">
            Agent Question
          </div>
          {item.resolution && (
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
              Answered: {item.resolution.text}
            </span>
          )}
        </div>
        <p className="mt-1 text-sm text-slate-100">{item.question}</p>
        {!item.resolution && (
          <>
            {item.options.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {item.options.map((opt) => (
                  <button
                    key={opt.label}
                    onClick={() => void respondInput(item.promptId, opt.label, true)}
                    className="rounded-md border border-amber-500/40 bg-[#0d1117] px-3 py-1.5 text-xs text-slate-100 hover:bg-amber-500/15"
                  >
                    <div className="font-medium">{opt.label}</div>
                    {opt.description && (
                      <div className="text-[10px] text-slate-400">
                        {opt.description}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
            <div className="mt-3 flex gap-2">
              <input
                type="text"
                value={customAnswer}
                onChange={(e) => setCustomAnswer(e.target.value)}
                placeholder="Or type a custom answer..."
                className="flex-1 rounded-md border bg-[#090b10] px-2.5 py-1.5 text-xs text-slate-200 focus:border-amber-400 focus:outline-none"
              />
              <button
                onClick={async () => {
                  if (!customAnswer.trim()) return;
                  const ans = customAnswer.trim();
                  setCustomAnswer("");
                  await respondInput(item.promptId, ans, true);
                }}
                className="rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
              >
                Reply
              </button>
            </div>
          </>
        )}
      </div>
    );
  }

  if (item.kind === "approval") {
    const inputObj =
      item.input && typeof item.input === "object"
        ? (item.input as Record<string, unknown>)
        : null;
    const commandStr =
      typeof inputObj?.command === "string" ? inputObj.command : null;
    return (
      <div
        className={`rounded-xl border p-4 ${
          item.resolution
            ? item.resolution.approved
              ? "border-emerald-500/25 bg-emerald-500/5"
              : "border-rose-500/25 bg-rose-500/5"
            : "border-cyan-500/30 bg-cyan-500/5"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-cyan-300">
            Permission Request · {item.toolName}
          </span>
          {item.resolution && (
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-medium ${
                item.resolution.approved
                  ? "bg-emerald-500/15 text-emerald-300"
                  : "bg-rose-500/15 text-rose-300"
              }`}
            >
              {item.resolution.approved ? "Approved" : "Denied"}
            </span>
          )}
        </div>
        <p className="mt-1 text-xs text-slate-200">{item.description}</p>
        {commandStr ? (
          <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap rounded border border-slate-800 bg-[#090b10] px-2.5 py-2 font-mono text-xs text-cyan-200">
            $ {commandStr}
          </pre>
        ) : (
          <pre className="mt-2 max-h-32 overflow-auto rounded border border-slate-800 bg-[#090b10] p-2 font-mono text-[11px] text-slate-300">
            {JSON.stringify(item.input, null, 2)}
          </pre>
        )}
        {!item.resolution && (
          <div className="mt-3 flex gap-2">
            <button
              onClick={() => void respondInput(item.requestId, "Approved", true)}
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
            >
              <Check className="h-3.5 w-3.5" />
              Approve
            </button>
            <button
              onClick={() => void respondInput(item.requestId, "Denied by user", false)}
              className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              <X className="h-3.5 w-3.5" />
              Deny
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="whitespace-pre-wrap">{item.message}</span>
    </div>
  );
});

export const SessionCanvas: React.FC = memo(() => {
  const {
    projects,
    sessions,
    accounts,
    modelCatalog,
    taskRules,
    activeProjectId,
    activeSessionId,
    sendPrompt,
    updateQueuedPrompt,
    setSessionPermissionMode,
    rewindSession,
    abortSession,
    respondInput,
    createSession,
    createSideChat,
    selectSession,
    renameSession,
    transcribeAudio,
    loadOlderEvents,
  } = usePumpStore(
    useShallow((s) => ({
      projects: s.projects,
      sessions: s.sessions,
      accounts: s.accounts,
      modelCatalog: s.modelCatalog,
      taskRules: s.taskRules,
      activeProjectId: s.activeProjectId,
      activeSessionId: s.activeSessionId,
      sendPrompt: s.sendPrompt,
      updateQueuedPrompt: s.updateQueuedPrompt,
      setSessionPermissionMode: s.setSessionPermissionMode,
      rewindSession: s.rewindSession,
      abortSession: s.abortSession,
      respondInput: s.respondInput,
      createSession: s.createSession,
      createSideChat: s.createSideChat,
      selectSession: s.selectSession,
      renameSession: s.renameSession,
      transcribeAudio: s.transcribeAudio,
      loadOlderEvents: s.loadOlderEvents,
    })),
  );
  const events = usePumpStore((s) =>
    s.activeSessionId ? (s.eventsBySession[s.activeSessionId] ?? EMPTY_EVENTS) : EMPTY_EVENTS,
  );
  const loadingEvents = usePumpStore((s) =>
    s.activeSessionId ? Boolean(s.loadingEventsBySession[s.activeSessionId]) : false,
  );
  const loadingOlder = usePumpStore((s) =>
    s.activeSessionId ? Boolean(s.loadingOlderBySession[s.activeSessionId]) : false,
  );
  const hasMoreBefore = usePumpStore((s) =>
    s.activeSessionId ? Boolean(s.hasMoreBeforeBySession[s.activeSessionId]) : false,
  );
  const liveActivity = usePumpStore((s) =>
    s.activeSessionId ? s.activityBySession[s.activeSessionId] : undefined,
  );

  const draftKey = activeSessionId
    ? `session:${activeSessionId}`
    : activeProjectId
      ? `project:${activeProjectId}`
      : "global";
  const draft = useChatDraftsStore((s) => s.drafts[draftKey] ?? "");
  const setStoredDraft = useChatDraftsStore((s) => s.setDraft);
  const clearStoredDraft = useChatDraftsStore((s) => s.clearDraft);
  const setDraft = useCallback(
    (value: string | ((prev: string) => string)) => {
      if (typeof value === "string" && value === "") {
        clearStoredDraft(draftKey);
      } else {
        setStoredDraft(draftKey, value);
      }
    },
    [draftKey, setStoredDraft, clearStoredDraft],
  );
  const [attachedImages, setAttachedImages] = useState<AttachedImageDraft[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string>("auto");
  const [permissionMode, setPermissionMode] = useState<PermissionModeValue>(
    () => loadSavedPermissionMode(),
  );
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [audioHint, setAudioHint] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingQueuedItemId, setEditingQueuedItemId] = useState<string | null>(
    null,
  );
  const [rewindTarget, setRewindTarget] = useState<{
    seq: number;
    role: "user" | "assistant";
    text: string;
  } | null>(null);
  const [rewindRevertFiles, setRewindRevertFiles] = useState(true);
  const [rewinding, setRewinding] = useState(false);
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_MESSAGES);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const cursorRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const interimRangeRef = useRef<{ start: number; length: number } | null>(null);
  const programmaticSelectionRef = useRef(false);
  const recordingActiveRef = useRef(false);
  const nativeSpeechUnsubRef = useRef<(() => void) | null>(null);
  const recognitionRef = useRef<{
    stop: () => void;
    abort: () => void;
  } | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledSessionRef = useRef<string | null>(null);
  const prependScrollHeightRef = useRef<number | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );
  const parentSession = useMemo(
    () =>
      activeSession?.parentSessionId
        ? sessions.find((s) => s.id === activeSession.parentSessionId) ?? null
        : null,
    [sessions, activeSession?.parentSessionId],
  );
  const handleStartSideChat = useCallback(
    (seq: number | null, role: "user" | "assistant", text: string) => {
      if (!activeSessionId) return;
      void createSideChat(activeSessionId, seq, role, text);
    },
    [activeSessionId, createSideChat],
  );
  const items = useMemo(
    () => groupConsecutiveTools(buildDisplayItems(events)),
    [events],
  );

  // Auto-resize the composer textarea from 1 line tall up to max 160px as lines are added
  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  // Reset message window when switching conversations
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_MESSAGES);
    setEditingTitle(false);
    prependScrollHeightRef.current = null;
  }, [activeSessionId]);

  const hiddenCount = Math.max(0, items.length - visibleCount);
  const visibleItems = useMemo(
    () => (hiddenCount > 0 ? items.slice(hiddenCount) : items),
    [items, hiddenCount],
  );

  // Preserve viewport position when older messages are prepended above the user
  useLayoutEffect(() => {
    const el = timelineRef.current;
    const prevHeight = prependScrollHeightRef.current;
    if (!el || prevHeight === null) return;
    const delta = el.scrollHeight - prevHeight;
    if (delta > 0) {
      el.scrollTop += delta;
    }
    prependScrollHeightRef.current = null;
  }, [visibleItems.length]);

  const triggerLoadOlder = useCallback(() => {
    const el = timelineRef.current;
    if (hiddenCount > 0) {
      if (el) prependScrollHeightRef.current = el.scrollHeight;
      setVisibleCount((c) => c + 60);
      return;
    }
    if (activeSessionId && hasMoreBefore && !loadingOlder) {
      if (el) prependScrollHeightRef.current = el.scrollHeight;
      setVisibleCount((c) => c + 120);
      void loadOlderEvents(activeSessionId, 120);
    }
  }, [activeSessionId, hasMoreBefore, hiddenCount, loadOlderEvents, loadingOlder]);

  const handleTimelineScroll = useCallback(() => {
    const el = timelineRef.current;
    if (!el) return;
    if (el.scrollTop < 180 && (hiddenCount > 0 || (hasMoreBefore && !loadingOlder))) {
      triggerLoadOlder();
    }
  }, [hasMoreBefore, hiddenCount, loadingOlder, triggerLoadOlder]);

  // Always start at the bottom when opening a conversation (once its events load),
  // and stay pinned to the bottom when new messages arrive if the user hasn't scrolled up.
  useEffect(() => {
    const el = timelineRef.current;
    if (!el || !activeSessionId || items.length === 0) return;
    const isNewSession = lastScrolledSessionRef.current !== activeSessionId;
    if (isNewSession) {
      lastScrolledSessionRef.current = activeSessionId;
      requestAnimationFrame(() => {
        if (timelineRef.current) {
          timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
        }
      });
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 140) {
      requestAnimationFrame(() => {
        if (timelineRef.current) {
          timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
        }
      });
    }
  }, [activeSessionId, items.length]);

  const autoModelLabel = useMemo(() => {
    const rule = taskRules.find((r) => r.taskKey === "task:pump_routing" && r.enabled);
    const entry = rule ? modelCatalog.find((m) => m.id === rule.modelId) : undefined;
    return entry?.displayName;
  }, [taskRules, modelCatalog]);

  const addImageFiles = useCallback((files: File[]) => {
    for (const file of files) {
      if (!file.type.startsWith("image/")) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = typeof reader.result === "string" ? reader.result : "";
        const commaIdx = dataUrl.indexOf(",");
        if (!dataUrl || commaIdx < 0) return;
        const base64 = dataUrl.slice(commaIdx + 1);
        void createImageThumbnail(dataUrl).then((thumbnailDataUrl) => {
          setAttachedImages((prev) => [
            ...prev,
            {
              id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              name: file.name || `pasted-image.${file.type.split("/")[1] || "png"}`,
              mimeType: file.type || "image/png",
              dataUrl,
              thumbnailDataUrl,
              base64,
            },
          ]);
        });
      };
      reader.readAsDataURL(file);
    }
  }, []);

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const isImageFile = (f: File) =>
        f.type.startsWith("image/") ||
        /\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name);
      const fromItems = Array.from(e.clipboardData?.items ?? [])
        .filter((it) => it.kind === "file")
        .map((it) => it.getAsFile())
        .filter((f): f is File => f !== null && isImageFile(f));
      const fromFiles = Array.from(e.clipboardData?.files ?? []).filter(
        isImageFile,
      );
      const imageFiles = fromItems.length > 0 ? fromItems : fromFiles;
      if (imageFiles.length === 0) return;
      const hasPlainText = Boolean(e.clipboardData?.getData("text/plain"));
      if (!hasPlainText) {
        e.preventDefault();
      }
      addImageFiles(imageFiles);
    },
    [addImageFiles],
  );

  useEffect(() => {
    setEditingQueuedItemId(null);
  }, [activeSessionId]);

  const queuedItems = useMemo(() => {
    if (!activeSession) return [];
    if (activeSession.queuedPrompts && activeSession.queuedPrompts.length > 0) {
      return activeSession.queuedPrompts;
    }
    if (activeSession.queuedPrompt) {
      return [
        { id: "legacy-0", text: activeSession.queuedPrompt, createdAt: 0 },
      ];
    }
    return [];
  }, [activeSession]);

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();

    // If editing a queued follow-up message, save it back into its queue slot
    if (editingQueuedItemId && activeSession) {
      const targetId = editingQueuedItemId;
      setEditingQueuedItemId(null);
      setDraft("");
      if (text) {
        await updateQueuedPrompt(activeSession.id, "edit", targetId, text);
      } else {
        await updateQueuedPrompt(activeSession.id, "remove", targetId);
      }
      return;
    }

    const imagesToSend: ChatImageAttachment[] = attachedImages.map((img) => ({
      name: img.name,
      mimeType: img.mimeType,
      base64: img.base64,
      thumbnailDataUrl: img.thumbnailDataUrl,
    }));
    if (!text && imagesToSend.length === 0) return;
    setDraft("");
    setAttachedImages([]);

    if (!activeSession && activeProject) {
      const overrideEntry =
        selectedModelId !== "auto"
          ? modelCatalog.find((m) => m.id === selectedModelId)
          : undefined;
      const provider: ProviderId = overrideEntry?.provider ?? "claude";
      const accId =
        accounts.find((a) => a.provider === provider && a.isDefault)?.id ?? null;
      await createSession(provider, accId);
    }

    const sendPromise = sendPrompt(
      text,
      permissionMode,
      selectedModelId === "auto" ? undefined : selectedModelId,
      imagesToSend.length > 0 ? imagesToSend : undefined,
    );
    requestAnimationFrame(() => {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    });
    await sendPromise;
  };

  const syncCursorFromTextarea = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    cursorRef.current = {
      start: el.selectionStart ?? el.value.length,
      end: el.selectionEnd ?? el.value.length,
    };
  }, []);

  // Insert dictated text right at the user's current cursor position,
  // preserving any edits the user makes while still recording.
  const insertDictatedText = useCallback(
    (rawText: string, mode: "final" | "interim") => {
      const cleaned = rawText.trim();
      if (!cleaned && mode === "final") {
        // Clear any leftover interim slice
        const range = interimRangeRef.current;
        if (range) {
          interimRangeRef.current = null;
          setDraft((prev) => prev.slice(0, range.start) + prev.slice(range.start + range.length));
        }
        return;
      }

      setDraft((prev) => {
        const range = interimRangeRef.current;
        const replaceStart = range
          ? Math.min(range.start, prev.length)
          : Math.min(cursorRef.current.start, prev.length);
        const replaceEnd = range
          ? Math.min(range.start + range.length, prev.length)
          : Math.min(cursorRef.current.end, prev.length);

        const before = prev.slice(0, replaceStart);
        const after = prev.slice(replaceEnd);

        const needsLeadingSpace =
          cleaned.length > 0 && before.length > 0 && !/\s$/.test(before);
        const needsTrailingSpace =
          cleaned.length > 0 && after.length > 0 && !/^\s/.test(after);

        const inserted =
          (needsLeadingSpace ? " " : "") +
          cleaned +
          (needsTrailingSpace ? " " : "");

        const nextValue = before + inserted + after;
        const nextCaret = before.length + inserted.length;

        cursorRef.current = { start: nextCaret, end: nextCaret };
        if (mode === "interim") {
          interimRangeRef.current =
            inserted.length > 0
              ? { start: before.length, length: inserted.length }
              : null;
        } else {
          interimRangeRef.current = null;
        }

        requestAnimationFrame(() => {
          const el = composerRef.current;
          if (el && document.activeElement === el) {
            programmaticSelectionRef.current = true;
            el.selectionStart = nextCaret;
            el.selectionEnd = nextCaret;
          }
        });

        return nextValue;
      });
    },
    [],
  );

  // Stop any active speech recognition / recorder on unmount
  useEffect(() => {
    return () => {
      recordingActiveRef.current = false;
      nativeSpeechUnsubRef.current?.();
      nativeSpeechUnsubRef.current = null;
      const desktop = (
        window as unknown as {
          pumpDesktop?: { stopNativeSpeech?: () => Promise<{ ok: boolean }> };
        }
      ).pumpDesktop;
      void desktop?.stopNativeSpeech?.().catch(() => {});
      try {
        recognitionRef.current?.abort();
      } catch {
        // ignore
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const transcribeBlob = async (blob: Blob) => {
    if (blob.size < 256) {
      setAudioHint("No audio recorded (recording was empty or too short).");
      return;
    }
    setTranscribing(true);
    setAudioHint(null);
    try {
      const arrayBuf = await blob.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]!);
      }
      const base64 = btoa(binary);
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const res = await Promise.race([
        transcribeAudio(base64, blob.type || "audio/webm"),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error("Transcription timed out after 30s.")),
            30_000,
          );
        }),
      ]).finally(() => {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      });
      if (res.text) {
        insertDictatedText(res.text, "final");
      } else if (res.warning) {
        setAudioHint(res.warning);
      } else {
        setAudioHint("No speech detected in recording.");
      }
    } catch (err: unknown) {
      setAudioHint(
        err instanceof Error
          ? `Transcription failed: ${err.message}`
          : "Transcription failed",
      );
    } finally {
      setTranscribing(false);
    }
  };

  const startMediaRecorderFallback = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
        }
        const blob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || "audio/webm",
        });
        if (blob.size < 256) {
          setAudioHint("No audio recorded (stopped too quickly).");
          return;
        }
        void transcribeBlob(blob);
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      recordingActiveRef.current = true;
      setRecording(true);
    } catch (err: unknown) {
      recordingActiveRef.current = false;
      setRecording(false);
      setAudioHint(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : "Could not access microphone",
      );
    }
  };

  const toggleRecording = async () => {
    const desktop = (
      window as unknown as {
        pumpDesktop?: {
          startNativeSpeech?: () => Promise<{ ok: boolean; error?: string }>;
          stopNativeSpeech?: () => Promise<{ ok: boolean }>;
          onNativeSpeechEvent?: (
            cb: (ev: {
              type: "ready" | "interim" | "final" | "stopped" | "error";
              text?: string;
              message?: string;
            }) => void,
          ) => () => void;
        };
      }
    ).pumpDesktop;

    if (recording) {
      recordingActiveRef.current = false;
      interimRangeRef.current = null;
      setRecording(false);
      nativeSpeechUnsubRef.current?.();
      nativeSpeechUnsubRef.current = null;
      void desktop?.stopNativeSpeech?.().catch(() => {});
      if (recognitionRef.current) {
        const rec = recognitionRef.current;
        recognitionRef.current = null;
        try {
          rec.stop();
        } catch {
          // ignore
        }
      }
      if (mediaRecorderRef.current) {
        const rec = mediaRecorderRef.current;
        if (rec.state !== "inactive") {
          try {
            rec.stop();
          } catch {
            // ignore if already stopped
          }
        }
      }
      return;
    }

    setAudioHint(null);
    interimRangeRef.current = null;

    // 1. Prefer native offline Windows speech recognition in Electron main process
    // (100% offline, zero API key, live cursor streaming while allowing concurrent edits)
    if (desktop?.startNativeSpeech && desktop?.onNativeSpeechEvent) {
      nativeSpeechUnsubRef.current?.();
      nativeSpeechUnsubRef.current = desktop.onNativeSpeechEvent((ev) => {
        if (ev.type === "interim" && ev.text) {
          insertDictatedText(ev.text, "interim");
        } else if (ev.type === "final" && ev.text) {
          insertDictatedText(ev.text, "final");
        } else if (ev.type === "error") {
          recordingActiveRef.current = false;
          setRecording(false);
          interimRangeRef.current = null;
          setAudioHint(ev.message ?? "Native speech recognition failed.");
        } else if (ev.type === "stopped") {
          recordingActiveRef.current = false;
          setRecording(false);
          interimRangeRef.current = null;
        }
      });
      const res = await desktop.startNativeSpeech();
      if (res.ok) {
        recordingActiveRef.current = true;
        setRecording(true);
        composerRef.current?.focus();
        return;
      }
      nativeSpeechUnsubRef.current?.();
      nativeSpeechUnsubRef.current = null;
    }

    // Prefer live browser SpeechRecognition so words stream directly into the cursor
    // while allowing full concurrent editing in the textarea.
    type SpeechRecognitionCtor = new () => {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      onresult: ((ev: {
        resultIndex: number;
        results: ArrayLike<{
          isFinal: boolean;
          0: { transcript: string };
        }>;
      }) => void) | null;
      onerror: ((ev: { error: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
      abort: () => void;
    };

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const SpeechRec = win.SpeechRecognition ?? win.webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        const rec = new SpeechRec();
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = navigator.language || "en-US";

        rec.onresult = (ev) => {
          let finalChunk = "";
          let interimChunk = "";
          for (let i = ev.resultIndex; i < ev.results.length; i++) {
            const res = ev.results[i];
            if (!res) continue;
            const text = res[0]?.transcript ?? "";
            if (res.isFinal) finalChunk += text;
            else interimChunk += text;
          }
          if (finalChunk.trim()) {
            insertDictatedText(finalChunk, "final");
          }
          if (interimChunk.trim()) {
            insertDictatedText(interimChunk, "interim");
          } else if (finalChunk.trim()) {
            interimRangeRef.current = null;
          }
        };

        rec.onerror = (ev) => {
          if (ev.error === "no-speech" || ev.error === "aborted") return;
          // If live Web Speech service is unavailable (e.g. offline/network), fall back to MediaRecorder
          if (ev.error === "network" || ev.error === "service-not-allowed") {
            recognitionRef.current = null;
            interimRangeRef.current = null;
            try {
              rec.abort();
            } catch {
              // ignore
            }
            void startMediaRecorderFallback();
            return;
          }
          recordingActiveRef.current = false;
          recognitionRef.current = null;
          interimRangeRef.current = null;
          setRecording(false);
          setAudioHint(`Speech recognition error: ${ev.error}`);
        };

        rec.onend = () => {
          // Keep listening seamlessly across natural pauses until the user clicks Stop
          if (recordingActiveRef.current && recognitionRef.current === rec) {
            interimRangeRef.current = null;
            try {
              rec.start();
            } catch {
              recordingActiveRef.current = false;
              recognitionRef.current = null;
              setRecording(false);
            }
          }
        };

        recognitionRef.current = rec;
        recordingActiveRef.current = true;
        setRecording(true);
        rec.start();
        composerRef.current?.focus();
        return;
      } catch {
        recognitionRef.current = null;
        recordingActiveRef.current = false;
      }
    }

    await startMediaRecorderFallback();
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#090b10]">
      {/* Conversation Title Header */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b bg-[#0d1117]/80 px-4 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {activeSession && (
              <span className="shrink-0">
                <OriginIcon
                  origin={activeSession.originTool}
                  working={activeSession.status === "running"}
                />
              </span>
            )}
            {activeSession && editingTitle ? (
              <input
                autoFocus
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = titleDraft.trim();
                  setEditingTitle(false);
                  if (trimmed && trimmed !== activeSession.title) {
                    void renameSession(activeSession.id, trimmed);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const trimmed = titleDraft.trim();
                    setEditingTitle(false);
                    if (trimmed && trimmed !== activeSession.title) {
                      void renameSession(activeSession.id, trimmed);
                    }
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setEditingTitle(false);
                  }
                }}
                className="min-w-0 flex-1 rounded border border-cyan-500/60 bg-[#090b10] px-2 py-0.5 text-sm font-semibold text-white outline-none"
              />
            ) : (
              <>
                <h1
                  onDoubleClick={() => {
                    if (!activeSession) return;
                    setTitleDraft(activeSession.title);
                    setEditingTitle(true);
                  }}
                  title={activeSession ? "Double-click to rename conversation" : undefined}
                  className="truncate text-sm font-semibold text-slate-100"
                >
                  {activeSession
                    ? activeSession.title
                    : activeProject
                      ? `${activeProject.name} — New Session`
                      : "Welcome to Super Mega Pump"}
                </h1>
                {activeSession && (
                  <button
                    type="button"
                    onClick={() => {
                      setTitleDraft(activeSession.title);
                      setEditingTitle(true);
                    }}
                    title="Rename conversation"
                    className="shrink-0 rounded p-0.5 text-slate-500 transition hover:bg-slate-800 hover:text-cyan-300"
                  >
                    <Pencil className="h-3 w-3" />
                  </button>
                )}
              </>
            )}
          </div>
          {activeProject && (
            <div className="flex items-center gap-2 truncate text-[11px] text-slate-500">
              <span className="truncate">{activeProject.rootPath}</span>
              {parentSession && (
                <button
                  type="button"
                  onClick={() => void selectSession(parentSession.id, { pin: true })}
                  title={`Back to parent conversation: ${parentSession.title}`}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-medium text-violet-300 hover:bg-violet-500/25"
                >
                  <GitBranch className="h-2.5 w-2.5" />
                  <span className="max-w-[180px] truncate">
                    From: {parentSession.title}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      </header>

      {/* Conversation Timeline */}
      <div
        ref={timelineRef}
        onScroll={handleTimelineScroll}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5"
      >
        {!activeProject && (
          <div className="mx-auto mt-16 max-w-lg rounded-xl border bg-[#0d1117] p-6 text-center">
            <h2 className="text-base font-semibold text-white">
              Local-First AI Coding Workspace
            </h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Open a project folder from the left sidebar to launch Claude Code with isolated account profiles, inspect live diffs, and run quick PR reviews 100% offline.
            </p>
          </div>
        )}

        {activeProject && activeSession && loadingEvents && items.length === 0 && (
          <div className="mx-auto mt-14 flex max-w-sm flex-col items-center justify-center gap-2.5 rounded-xl border border-slate-800/80 bg-[#0d1117]/70 p-6 text-center">
            <Loader2 className="h-5 w-5 animate-spin text-cyan-400" />
            <p className="text-xs font-medium text-slate-300">
              Loading recent messages…
            </p>
          </div>
        )}

        {activeProject && !loadingEvents && items.length === 0 && (
          <div className="mx-auto mt-14 max-w-lg rounded-xl border border-dashed bg-[#0d1117]/60 p-6 text-center">
            <Bot className="mx-auto mb-2 h-7 w-7 text-cyan-400" />
            <p className="text-xs text-slate-300">
              Ready in <strong>{activeProject.name}</strong>. Send a prompt below to start coding.
            </p>
          </div>
        )}

        {loadingOlder && (
          <div className="flex items-center justify-center gap-2 pb-1 text-[11px] text-slate-400">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
            <span>Loading older messages…</span>
          </div>
        )}

        {!loadingOlder && (hiddenCount > 0 || hasMoreBefore) && (
          <div className="flex items-center justify-center gap-2 pb-1">
            <button
              type="button"
              onClick={triggerLoadOlder}
              className="rounded-md border border-slate-700/80 bg-[#0d1117] px-3 py-1 text-[11px] font-medium text-cyan-300 transition hover:border-cyan-500/60 hover:bg-slate-800/80"
            >
              {hiddenCount > 0
                ? `Load older messages (${hiddenCount}${hasMoreBefore ? "+" : ""} hidden)`
                : "Load older messages"}
            </button>
          </div>
        )}

        {(() => {
          let latestUserIdx = -1;
          for (let i = visibleItems.length - 1; i >= 0; i--) {
            if (visibleItems[i]?.kind === "user") {
              latestUserIdx = i;
              break;
            }
          }
          return visibleItems.map((item, idx) => (
            <MessageItemRow
              key={item.key}
              item={item}
              isLastItem={idx === visibleItems.length - 1}
              isLatestUserMessage={idx === latestUserIdx}
              sessionRunning={activeSession?.status === "running"}
              sessionOrigin={activeSession?.originTool}
              sessionProvider={activeSession?.provider}
              respondInput={respondInput}
              onQuickReply={(replyText) => {
                void sendPrompt(
                  replyText,
                  permissionMode,
                  selectedModelId === "auto" ? undefined : selectedModelId,
                );
                requestAnimationFrame(() => {
                  endRef.current?.scrollIntoView({ behavior: "smooth" });
                });
              }}
              onStartSideChat={activeSessionId ? handleStartSideChat : undefined}
              onRequestRewind={
                activeSessionId
                  ? (seq, role, text) => {
                      setRewindRevertFiles(true);
                      setRewindTarget({ seq, role, text });
                    }
                  : undefined
              }
              onEditLatestUserMessage={
                activeSessionId
                  ? (seq, newText) => {
                      void rewindSession(activeSessionId, seq, {
                        includeTarget: false,
                        revertFiles: false,
                        editedPrompt: newText,
                      });
                    }
                  : undefined
              }
            />
          ));
        })()}
        {activeSession?.status === "running" &&
          visibleItems[visibleItems.length - 1]?.kind !== "tool_group" && (
            <LiveAiActivityRow
              origin={activeSession.originTool}
              provider={activeSession.provider}
              label={liveActivity?.label ?? "Thinking..."}
              model={liveActivity?.model}
              startedAt={liveActivity?.startedAt ?? activeSession.updatedAt}
            />
          )}
        <div ref={endRef} />
      </div>

      {/* Prompt Composer */}
      {activeProject && (
        <form
          onSubmit={(e) => void handleSend(e)}
          className="shrink-0 border-t bg-[#0d1117] p-3"
        >
          {queuedItems.length > 0 && activeSession && (
            <div className="mb-2 space-y-1.5">
              <div className="flex items-center justify-between px-1 text-[10px] font-medium uppercase tracking-wider text-slate-400">
                <span>Queued follow-ups ({queuedItems.length})</span>
                <span className="normal-case tracking-normal text-slate-500">
                  Sends automatically when current turn finishes
                </span>
              </div>
              {queuedItems.map((qItem, qIdx) => {
                const isBeingEdited = editingQueuedItemId === qItem.id;
                return (
                  <div
                    key={qItem.id}
                    className={`flex items-start justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                      isBeingEdited
                        ? "border-cyan-500/60 bg-cyan-500/10 text-cyan-100"
                        : "border-slate-800/90 bg-[#090b10] text-slate-200"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <span className="mt-0.5 shrink-0 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        #{qIdx + 1}
                      </span>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        {qItem.images && qItem.images.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {qItem.images.map((img, imgIdx) => (
                              <div
                                key={`${img.savedPath || img.name}-${imgIdx}`}
                                className="overflow-hidden rounded border border-cyan-500/30 bg-[#0d1117]"
                                title={img.name}
                              >
                                {img.dataUrl ? (
                                  <img
                                    src={img.dataUrl}
                                    alt={img.name}
                                    className="block h-10 w-10 object-cover"
                                  />
                                ) : (
                                  <span className="block px-1.5 py-0.5 font-mono text-[10px] text-cyan-200">
                                    {img.name}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                        {qItem.text && (
                          <span className="block line-clamp-2 whitespace-pre-wrap break-words leading-relaxed">
                            {qItem.text}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          if (editingQueuedItemId === qItem.id) {
                            setEditingQueuedItemId(null);
                            setDraft("");
                          }
                          void updateQueuedPrompt(
                            activeSession.id,
                            "send_now",
                            qItem.id,
                          );
                          requestAnimationFrame(() => {
                            endRef.current?.scrollIntoView({ behavior: "smooth" });
                          });
                        }}
                        title="Send now (interrupts current worker)"
                        className="rounded p-1 text-emerald-400 transition hover:bg-emerald-500/15 hover:text-emerald-300"
                      >
                        <Send className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingQueuedItemId(qItem.id);
                          setDraft(qItem.text);
                          requestAnimationFrame(() => {
                            composerRef.current?.focus();
                          });
                        }}
                        title="Edit queued message"
                        className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-cyan-300"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (editingQueuedItemId === qItem.id) {
                            setEditingQueuedItemId(null);
                            setDraft("");
                          }
                          void updateQueuedPrompt(
                            activeSession.id,
                            "remove",
                            qItem.id,
                          );
                        }}
                        title="Remove from queue"
                        className="rounded p-1 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {editingQueuedItemId && (
            <div className="mb-1.5 flex items-center justify-between rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200">
              <span>Editing queued message — press Save to move it back into the queue</span>
              <button
                type="button"
                onClick={() => {
                  setEditingQueuedItemId(null);
                  setDraft("");
                }}
                className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                Cancel
              </button>
            </div>
          )}

          <div
            onDragOver={(e) => {
              if (Array.from(e.dataTransfer.types).includes("Files")) {
                e.preventDefault();
              }
            }}
            onDrop={(e) => {
              const files = Array.from(e.dataTransfer.files ?? []).filter((f) =>
                f.type.startsWith("image/"),
              );
              if (files.length > 0) {
                e.preventDefault();
                addImageFiles(files);
              }
            }}
            className="rounded-xl border bg-[#090b10] p-2.5 focus-within:border-cyan-500/60"
          >
            {attachedImages.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachedImages.map((img) => (
                  <div
                    key={img.id}
                    className="group relative overflow-hidden rounded-lg border border-slate-700/80 bg-[#0d1117]"
                    title={img.name}
                  >
                    <img
                      src={img.dataUrl}
                      alt={img.name}
                      className="h-16 w-16 object-cover"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setAttachedImages((prev) =>
                          prev.filter((x) => x.id !== img.id),
                        )
                      }
                      title="Remove image"
                      className="absolute right-1 top-1 rounded-full bg-black/75 p-0.5 text-slate-200 opacity-0 transition hover:bg-rose-600 hover:text-white group-hover:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <textarea
              ref={composerRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                // Any manual edit locks in existing text so live dictation never overwrites user edits
                interimRangeRef.current = null;
                setDraft(e.target.value);
                cursorRef.current = {
                  start: e.target.selectionStart ?? e.target.value.length,
                  end: e.target.selectionEnd ?? e.target.value.length,
                };
              }}
              onSelect={() => {
                if (programmaticSelectionRef.current) {
                  programmaticSelectionRef.current = false;
                  return;
                }
                interimRangeRef.current = null;
                syncCursorFromTextarea();
              }}
              onClick={() => {
                interimRangeRef.current = null;
                syncCursorFromTextarea();
              }}
              onKeyUp={syncCursorFromTextarea}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                activeSession?.status === "running"
                  ? "Queue a follow-up message..."
                  : "Ask anything..."
              }
              className="max-h-40 w-full resize-none overflow-y-auto bg-transparent text-sm leading-6 text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <ComposerModelOverridePicker
                  value={selectedModelId}
                  catalog={modelCatalog}
                  autoModelLabel={autoModelLabel}
                  onChange={setSelectedModelId}
                />

                <PermissionModePicker
                  value={permissionMode}
                  onChange={(nextMode) => {
                    setPermissionMode(nextMode);
                    savePermissionMode(nextMode);
                    if (activeSessionId) {
                      void setSessionPermissionMode(activeSessionId, nextMode);
                    }
                  }}
                />
              </div>

              <div className="flex items-center gap-2">
                {audioHint && (
                  <span className="max-w-xs truncate text-[11px] text-amber-300" title={audioHint}>
                    {audioHint}
                  </span>
                )}
                <input
                  ref={audioInputRef}
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void transcribeBlob(file);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  disabled={transcribing}
                  title="Transcribe audio file"
                  className="rounded-md border bg-[#131922] p-1.5 text-slate-300 hover:border-cyan-500 hover:text-white disabled:opacity-40"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void toggleRecording()}
                  disabled={transcribing}
                  title={recording ? "Stop recording & transcribe" : "Dictate with microphone"}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs transition ${
                    recording
                      ? "border-rose-500 bg-rose-500/20 text-rose-300 animate-pulse"
                      : "bg-[#131922] text-slate-300 hover:border-cyan-500 hover:text-white"
                  }`}
                >
                  {recording ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  {transcribing ? "Transcribing..." : recording ? "Stop" : ""}
                </button>
                {editingQueuedItemId ? (
                  <button
                    type="submit"
                    disabled={!draft.trim() && attachedImages.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-md bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:opacity-40"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Save
                  </button>
                ) : activeSession?.status === "running" ||
                  activeSession?.status === "waiting_input" ? (
                  <div className="flex items-center gap-1.5">
                    {(draft.trim() || attachedImages.length > 0) && (
                      <button
                        type="submit"
                        title="Queue follow-up message"
                        className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-500/15 px-2.5 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/25"
                      >
                        <Send className="h-3 w-3" />
                        Queue
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void abortSession(activeSession.id)}
                      title="Stop AI execution"
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-white shadow-sm transition hover:bg-rose-500"
                    >
                      <Square className="h-3.5 w-3.5 fill-current" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="submit"
                    disabled={!draft.trim() && attachedImages.length === 0}
                    title="Send message"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 translate-x-[1px] fill-current" />
                  </button>
                )}
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Rewind / Revert Confirmation Modal */}
      {rewindTarget && activeSessionId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !rewinding) setRewindTarget(null);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-700/80 bg-[#0d1117] shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <div className="flex items-center gap-2">
                <RotateCcw className="h-4 w-4 text-amber-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  Rewind Conversation
                </h2>
              </div>
              <button
                type="button"
                disabled={rewinding}
                onClick={() => setRewindTarget(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4 text-xs text-slate-300">
              <p className="leading-relaxed">
                Rewind this conversation back to this message? Your current
                conversation timeline will be preserved as a{" "}
                <span className="italic text-slate-400">
                  grayed-out reverted branch
                </span>{" "}
                under this chat so you can still access it anytime.
              </p>

              {rewindTarget.text && (
                <div className="line-clamp-3 rounded-lg border border-slate-800 bg-[#090b10] p-2.5 text-[11px] text-slate-400">
                  {rewindTarget.text}
                </div>
              )}

              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-slate-800 bg-[#090b10] p-3 hover:border-slate-700">
                <input
                  type="checkbox"
                  checked={rewindRevertFiles}
                  onChange={(e) => setRewindRevertFiles(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600 bg-slate-900 text-amber-500 focus:ring-amber-500"
                />
                <span>
                  <span className="block font-medium text-slate-200">
                    Also revert file changes since this point
                  </span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    Restores tracked files and removes new untracked files using
                    the automatic git checkpoint captured at this message.
                  </span>
                </span>
              </label>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-800 px-4 py-2.5">
              <button
                type="button"
                disabled={rewinding}
                onClick={() => setRewindTarget(null)}
                className="rounded-md border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={rewinding}
                onClick={async () => {
                  setRewinding(true);
                  await rewindSession(activeSessionId, rewindTarget.seq, {
                    includeTarget: rewindTarget.role === "assistant",
                    revertFiles: rewindRevertFiles,
                  });
                  setRewinding(false);
                  setRewindTarget(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-amber-500 disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {rewinding ? "Rewinding..." : "Rewind"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
