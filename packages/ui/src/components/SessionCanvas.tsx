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
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  ExternalLink,
  History,
  FileCheck2,
  Flame,
  GitBranch,
  Loader2,
  Bold,
  Code,
  Italic,
  List,
  ListOrdered,
  Mic,
  MicOff,
  Quote,
  Paperclip,
  Pencil,
  Reply,
  Play,
  ChevronsUp,
  Merge,
  RotateCcw,
  ShieldAlert,
  Settings,
  Sparkles,
  Square,
  User,
  Wrench,
  X,
  XCircle,
  Zap,
} from "lucide-react";
import type {
  BackgroundProcessMessageRef,
  ChatImageAttachment,
  ChatReferencePayload,
  JournalEvent,
  ModelCatalogEntry,
  OriginTool,
  ModelRoutingInfo,
  ProviderId,
} from "@pump/shared";
import {
  EMPTY_IMAGES,
  useChatImageDraftsStore,
  type AttachedImageDraft,
} from "../store/useChatImageDraftsStore.js";
import { collectChatImages } from "../lib/chatImages.js";
import { BackgroundTaskNotices } from "./BackgroundTaskNotices.js";
import {
  computePrependScrollDelta,
  isPrependTransition,
  shouldAutoScrollToBottom,
  type ScrollAnchorCandidate,
} from "../lib/timelineScroll.js";
import { useImageViewerStore } from "../store/useImageViewerStore.js";
import { useChatPrefsStore } from "../store/useChatPrefsStore.js";
import {
  useModelSelectionStore,
  type ModelSelectionScope,
} from "../store/useModelSelectionStore.js";
import type { MarkdownFormat } from "../lib/composerMarkdown.js";
import { RichComposer, type RichComposerHandle } from "./RichComposer.js";
import {
  encodeQuotes,
  parseQuotes,
  scrollToMessage,
  type MessageQuote,
} from "../lib/messageQuotes.js";
import { useChatDraftsStore } from "../store/useChatDraftsStore.js";
import { usePumpStore } from "../store/usePumpStore.js";
import {
  DecisionPromptCard,
  extractDecisionPrompt,
} from "./DecisionPromptCard.js";
import { startPcmRecorder, type PcmRecorder } from "../lib/pcmRecorder.js";
import { resolveImageSrc } from "../lib/imageSource.js";
import { resolveLiveActivityDisplay } from "../lib/liveActivity.js";
import {
  collapseRepeats,
  joinTranscript,
  mergeOverlap,
  SEGMENT_HARD_SECONDS,
  SEGMENT_OVERLAP_SECONDS,
  SEGMENT_SOFT_SECONDS,
} from "../lib/dictationSegments.js";
import { usePlaceholderPrefsStore } from "../store/usePlaceholderPrefsStore.js";
import { noteScroll } from "../store/useNavHistoryStore.js";
import { useNavRestore } from "../lib/useNavRestore.js";
import {
  createSpeechDetectorState,
  scrambleLengthForPendingSeconds,
  stepSpeechDetector,
  type DictationPlaceholderState,
  type SpeechDetectorSnapshot,
} from "../lib/dictationFx.js";
import {
  blobToWav16k,
  bytesToBase64,
  encodeWav,
  WHISPER_SAMPLE_RATE,
} from "../lib/wav.js";
import { resolveModelDisplayLabel } from "../lib/modelLabels.js";
import {
  groupConsecutiveTools,
  type WorkGroupDisplayItem,
  type WorkGroupEntry,
  type WorkGroupToolItem,
} from "../lib/workGroups.js";
import { MarkdownMessage } from "./MarkdownMessage.js";
import { OriginIcon, ProviderBrandIcon } from "./OriginIcon.js";
import { HeaderProjectBadge } from "./HeaderProjectBadge.js";
import { useSyncedIconAnimation } from "../lib/iconAnimationSync.js";
import { ModelSelectionRow } from "./ModelSelectionRow.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

const EMPTY_EVENTS: JournalEvent[] = [];
const INITIAL_VISIBLE_MESSAGES = 60;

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

const MARKDOWN_TOOLS: Array<{
  format: MarkdownFormat;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { format: "bold", label: "Bold", Icon: Bold },
  { format: "italic", label: "Italic", Icon: Italic },
  { format: "code", label: "Code", Icon: Code },
  { format: "quote", label: "Quote", Icon: Quote },
  { format: "bullet", label: "Bulleted list", Icon: List },
  { format: "numbered", label: "Numbered list", Icon: ListOrdered },
];

const COLLAPSED_USER_LINES = 20;

/** Reply quote shown above a message; click to jump back to the original. */
const QuoteBox: React.FC<{ quote: MessageQuote; onRemove?: () => void }> = memo(
  ({ quote, onRemove }) => {
    const label = quote.role === "assistant" ? "AI" : "You";
    const jumpable = quote.seq !== null;
    return (
      <div className="relative">
        <button
          type="button"
          disabled={!jumpable && !onRemove}
          onClick={() => scrollToMessage(quote.seq)}
          title={jumpable ? "Jump to the original message" : undefined}
          className={`flex w-full items-start gap-2 rounded-lg border border-slate-600/50 border-l-[3px] border-l-cyan-400 bg-black/30 px-2.5 py-1.5 text-left transition ${
            jumpable ? "cursor-pointer hover:bg-black/45" : "cursor-default"
          }`}
        >
          <Reply className="mt-0.5 h-3 w-3 shrink-0 text-cyan-300" />
          <span className="min-w-0 flex-1">
            <span className="block text-[10px] font-semibold uppercase tracking-wide text-cyan-300">
              {label}
            </span>
            <span className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-slate-300">
              {quote.text}
            </span>
          </span>
        </button>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            title="Remove quote"
            aria-label="Remove quote"
            className="absolute right-1 top-1 rounded p-0.5 text-slate-500 hover:bg-slate-700/70 hover:text-white"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>
    );
  },
);

/** User message body, rendered as markdown (lists, quotes, code, bold, ...). */
const UserTextBody: React.FC<{ text: string }> = memo(({ text }) => (
  <MarkdownMessage
    text={text}
    className="space-y-1.5 text-sm text-slate-100"
  />
));

/** User message text that collapses to its first 20 lines with a toggle. */
const CollapsibleUserText: React.FC<{ text: string }> = memo(({ text: rawText }) => {
  const { quotes, body: text } = useMemo(() => parseQuotes(rawText), [rawText]);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (expanded) return;
      setOverflowing(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, expanded]);

  return (
    <div>
      {quotes.length > 0 && (
        <div className="mb-2 space-y-1.5">
          {quotes.map((q, i) => (
            <QuoteBox key={i} quote={q} />
          ))}
        </div>
      )}
      <div className="relative">
        <div
          ref={ref}
          className="whitespace-pre-wrap break-words leading-relaxed"
          style={
            expanded
              ? undefined
              : {
                  maxHeight: `calc(${COLLAPSED_USER_LINES} * 1.625em)`,
                  overflow: "hidden",
                  ...(overflowing
                    ? {
                        maskImage:
                          "linear-gradient(to bottom, #000 80%, transparent)",
                        WebkitMaskImage:
                          "linear-gradient(to bottom, #000 80%, transparent)",
                      }
                    : {}),
                }
          }
        >
          <UserTextBody text={text} />
        </div>
      </div>
      {(overflowing || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300 hover:text-cyan-200"
        >
          {expanded ? "Show less" : "Show full message"}
        </button>
      )}
    </div>
  );
});

/** Full-size images by saved path, filled in while a selection covers them (see the copy handler). */
const originalImageCache = new Map<string, string>();

interface DictSegment {
  /** Segment id in the message box. */
  id: number;
  /** First and (once closed) last sample of the audio this segment covers. */
  start: number;
  end: number | null;
  /** Latest transcript text (overlap with the previous segment already removed). */
  text: string;
  /** The segment before this one in the same run of dictation. */
  prevId: number | null;
}

interface DictationRun {
  segs: DictSegment[];
  /** Resolves when every queued clean-up pass has finished. */
  refine: Promise<void>;
}

const MIC_MASK = `url("data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>',
)}")`;

/** Mic icon that jumps and color-blasts like a project icon while a chat is working. */
const WorkingMicIcon: React.FC = () => {
  const syncRef = useSyncedIconAnimation(true);
  return (
    <span ref={syncRef} className="inline-flex shrink-0 items-center justify-center">
      <span className="smp-working-icon-jump relative inline-flex h-3.5 w-3.5 items-center justify-center">
        <Mic className="h-3.5 w-3.5 text-slate-600" />
        <span
          aria-hidden
          className="smp-working-icon-wipe pointer-events-none absolute inset-0"
          style={{
            WebkitMaskImage: MIC_MASK,
            maskImage: MIC_MASK,
            WebkitMaskSize: "contain",
            maskSize: "contain",
            WebkitMaskRepeat: "no-repeat",
            maskRepeat: "no-repeat",
            WebkitMaskPosition: "center",
            maskPosition: "center",
          }}
        />
      </span>
    </span>
  );
};

const COMPOSER_FOCUS_KEY = "smp:composer-focused";

const MessageImagePreview: React.FC<{ img: MessageImageView; viewerId?: string }> = memo(({ img, viewerId }) => {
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
      className={`self-start overflow-hidden rounded-lg border border-cyan-500/30 bg-[#090b10] ${
        viewerId ? "cursor-zoom-in" : ""
      }`}
      title={img.savedPath || img.name}
      onClick={
        viewerId
          ? () => useImageViewerStore.getState().openChat(viewerId)
          : undefined
      }
    >
      {resolvedSrc && !failed ? (
        <img
          src={resolvedSrc}
          alt={img.name}
          data-smp-message-image=""
          data-smp-saved-path={img.savedPath ?? ""}
          draggable={false}
          onError={() => setFailed(true)}
          className="block max-h-48 max-w-[260px] select-text object-contain"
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

type ToolDisplayItem = WorkGroupToolItem;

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
      backgroundProcess?: BackgroundProcessMessageRef;
    }
  | ToolDisplayItem
  | WorkGroupDisplayItem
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
  | { kind: "error"; key: string; message: string }
  | ({ kind: "chat_ref"; key: string } & ChatReferencePayload);

export function buildDisplayItems(events: JournalEvent[]): DisplayItem[] {
  const items: DisplayItem[] = [];
  let streamingText = "";
  let streamingThinking = "";
  let streamingModel: string | undefined;
  let streamingProvider: string | undefined;
  let turnModel: string | undefined;
  let turnProvider: string | undefined;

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
        turnModel = undefined;
        turnProvider = undefined;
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

      case "session_started":
        if (typeof p.model === "string" && p.model) turnModel = p.model;
        if (typeof p.provider === "string" && p.provider) turnProvider = p.provider;
        break;

      case "text_delta":
        streamingText += String(p.text ?? "");
        if (typeof p.model === "string" && p.model) {
          streamingModel = p.model;
          turnModel = p.model;
        }
        if (typeof p.provider === "string" && p.provider) {
          streamingProvider = p.provider;
          turnProvider = p.provider;
        }
        break;

      case "thinking_delta":
        streamingThinking += String(p.text ?? "");
        break;

      case "assistant_message": {
        // Prefer full assistant message block over duplicate deltas
        streamingText = "";
        const rawBg = p.backgroundProcess;
        const backgroundProcess: BackgroundProcessMessageRef | undefined =
          rawBg &&
          typeof rawBg === "object" &&
          typeof (rawBg as Record<string, unknown>).processId === "string" &&
          typeof (rawBg as Record<string, unknown>).commandLine === "string"
            ? (rawBg as BackgroundProcessMessageRef)
            : undefined;
        const resolvedModel =
          (typeof p.model === "string" && p.model) ||
          streamingModel ||
          turnModel ||
          undefined;
        const resolvedProvider =
          (typeof p.provider === "string" && p.provider) ||
          streamingProvider ||
          turnProvider ||
          undefined;
        if (resolvedModel) turnModel = resolvedModel;
        if (resolvedProvider) turnProvider = resolvedProvider;
        items.push({
          kind: "assistant",
          key: `ev-${ev.seq}`,
          seq: ev.seq,
          text: String(p.text ?? ""),
          thinking: streamingThinking || undefined,
          model: resolvedModel,
          provider: resolvedProvider,
          backgroundProcess,
        });
        streamingThinking = "";
        streamingModel = undefined;
        streamingProvider = undefined;
        break;
      }

      case "tool_call": {
        flushStream(`t-${ev.seq}`);
        const callModel =
          (typeof p.model === "string" && p.model) || turnModel || undefined;
        const callProvider =
          (typeof p.provider === "string" && p.provider) || turnProvider || undefined;
        if (callModel) turnModel = callModel;
        if (callProvider) turnProvider = callProvider;
        items.push({
          kind: "tool",
          key: `ev-${ev.seq}`,
          toolName: String(p.toolName ?? "tool"),
          input: p.input ?? {},
          startedAt: ev.createdAt,
          model: callModel,
          provider: callProvider,
        });
        break;
      }

      case "tool_result": {
        const lastTool = [...items].reverse().find((x) => x.kind === "tool");
        if (lastTool && lastTool.kind === "tool" && lastTool.result === undefined) {
          lastTool.result = String(p.content ?? "");
          lastTool.isError = Boolean(p.isError);
          lastTool.finishedAt = ev.createdAt;
        }
        break;
      }

      case "question_prompt": {
        flushStream(`q-${ev.seq}`);
        const questionText = String(p.question ?? "Input needed:");
        const questionOptions = Array.isArray(p.options)
          ? (p.options as Array<{ label: string; description?: string }>)
          : [];
        const promptId = String(p.promptId ?? ev.seq);
        // Claude reports an AskUserQuestion twice: once as the assistant's tool call
        // and once as the permission request that can actually be answered. Show a
        // single card, tied to the later (answerable) id.
        const optionsKey = JSON.stringify(questionOptions);
        const recent = items.slice(-4);
        const dup = recent.find(
          (x) =>
            x.kind === "question" &&
            !x.resolution &&
            x.question === questionText &&
            JSON.stringify(x.options) === optionsKey,
        );
        if (dup && dup.kind === "question") {
          dup.promptId = promptId;
          break;
        }
        items.push({
          kind: "question",
          key: `ev-${ev.seq}`,
          promptId,
          question: questionText,
          options: questionOptions,
        });
        break;
      }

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

      case "chat_reference": {
        if (typeof p.sessionId !== "string" || !p.sessionId) break;
        flushStream(`c-${ev.seq}`);
        items.push({
          kind: "chat_ref",
          key: `ev-${ev.seq}`,
          sessionId: p.sessionId,
          title: String(p.title ?? "Untitled chat"),
          projectId: String(p.projectId ?? ""),
          projectName: String(p.projectName ?? ""),
          sameProject: p.sameProject !== false,
          ...(typeof p.externalUrl === "string" && p.externalUrl.startsWith("https://")
            ? { externalUrl: p.externalUrl }
            : {}),
        });
        break;
      }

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

/** Image files a Nano Banana tool call produced (smp_generate_image / smp_generate_images). */
function generatedImageFiles(item: Extract<DisplayItem, { kind: "tool" }>): string[] {
  if (!/smp_generate_images?$/.test(item.toolName) || !item.result || item.isError) return [];
  try {
    const start = item.result.indexOf("{");
    if (start < 0) return [];
    const parsed = JSON.parse(item.result.slice(start)) as {
      file?: unknown;
      status?: unknown;
      results?: Array<{ file?: unknown; status?: unknown }>;
    };
    const entries = parsed.results ?? [parsed];
    return entries
      .filter((r) => (r.status === "ok" || r.status === "exists") && typeof r.file === "string")
      .map((r) => r.file as string);
  } catch {
    return [];
  }
}

/** Generated images always render in the chat; the tool card alone would only show a path. */
const ToolCard: React.FC<{
  item: Extract<DisplayItem, { kind: "tool" }>;
}> = memo(({ item }) => {
  const files = useMemo(() => generatedImageFiles(item), [item]);
  return (
    <>
      <ToolCardInner item={item} />
      {files.length > 0 && (
        <div className="my-1 flex flex-wrap gap-2">
          {files.map((file) => (
            <MessageImagePreview
              key={file}
              img={{ name: file.split(/[\\/]/).pop() ?? "image", savedPath: file }}
            />
          ))}
        </div>
      )}
    </>
  );
});

const ToolCardInner: React.FC<{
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
  scope: ModelSelectionScope;
  onScopeChange: (scope: ModelSelectionScope) => void;
}> = memo(({ value, catalog, autoModelLabel, onChange, scope, onScopeChange }) => {
  const [open, setOpen] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [expandedProvider, setExpandedProvider] = useState<ProviderId | null>(
    "claude",
  );
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open && !showSettings) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setShowSettings(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, showSettings]);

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
          setShowSettings(false);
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
          {/* Auto (default model routing) + settings cog */}
          <div className="mb-1 flex items-stretch gap-1">
            <button
              type="button"
              onClick={() => {
                onChange("auto");
                setOpen(false);
              }}
              className={`flex min-w-0 flex-1 items-center justify-between rounded px-2 py-1.5 text-left text-xs transition ${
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
            <button
              type="button"
              title="Model selection settings"
              onClick={() => {
                setOpen(false);
                setShowSettings(true);
              }}
              className="rounded px-2 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>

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

      {showSettings && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowSettings(false);
          }}
        >
          <div className="w-full max-w-sm rounded-xl border border-slate-700/90 bg-[#0d1117] shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                <Settings className="h-4 w-4 text-cyan-400" />
                Model selection settings
              </h2>
              <button
                type="button"
                title="Close"
                onClick={() => setShowSettings(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-3">
              <div className="px-1 pb-1.5 text-[10px] uppercase tracking-wide text-slate-500">
                Apply model selection to
              </div>
              {(
                [
                  ["all", "All chats", "One model choice is used everywhere."],
                  ["chat", "Per chat", "Each chat remembers its own model."],
                ] as const
              ).map(([id, label, hint]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onScopeChange(id)}
                  className={`mb-1 flex w-full items-center justify-between rounded px-3 py-2 text-left transition ${
                    scope === id
                      ? "bg-cyan-500/20 text-cyan-200"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <span>
                    <span className="block text-xs font-medium">{label}</span>
                    <span className="block text-[10px] text-slate-500">{hint}</span>
                  </span>
                  {scope === id && <Check className="h-4 w-4" />}
                </button>
              ))}
            </div>
          </div>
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
  entries: WorkGroupEntry[];
  isWorking: boolean;
  sessionOrigin?: OriginTool;
  sessionProvider?: ProviderId;
  activeModel?: string | null;
  modelCatalog?: ModelCatalogEntry[];
}> = memo(({ entries, isWorking, sessionOrigin, sessionProvider, activeModel, modelCatalog }) => {
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isWorking) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isWorking]);

  const tools = useMemo(
    () => entries.filter((e): e is ToolDisplayItem => e.kind === "tool"),
    [entries],
  );
  const noteCount = useMemo(
    () =>
      entries.filter((e) => e.kind === "note" && e.text.trim().length > 0)
        .length,
    [entries],
  );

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
  const latestWithModel = [...entries]
    .reverse()
    .find((e) => Boolean(e.model || e.provider));
  const groupModel = latestWithModel?.model ?? activeModel ?? undefined;
  const groupProvider = latestWithModel?.provider ?? sessionProvider;
  const modelLabel = resolveModelDisplayLabel(
    groupModel,
    groupProvider,
    sessionOrigin,
    modelCatalog,
  );

  return (
    <div
      className="py-0.5 text-[13px]"
      data-tool-model={modelLabel}
      data-agent-notes={noteCount}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="group inline-flex max-w-full items-center gap-2 text-left text-slate-400 transition hover:text-slate-200"
      >
        <ProviderBrandIcon
          origin={sessionOrigin}
          provider={groupProvider}
          model={groupModel}
          size="xs"
          framed
          working={isWorking}
          title={`Model: ${modelLabel}`}
        />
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
        {noteCount > 0 && (
          <span
            title={`Includes ${noteCount} mid-turn ${noteCount === 1 ? "note" : "notes"} from the agent`}
            className="shrink-0 rounded-full bg-cyan-500/10 px-1.5 py-0.5 text-[11px] font-medium text-cyan-300/90 ring-1 ring-cyan-500/20"
          >
            {noteCount} {noteCount === 1 ? "agent note" : "agent notes"}
          </span>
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
        <div className="mt-2.5 space-y-2 pl-7">
          {entries.map((entry) =>
            entry.kind === "tool" ? (
              <ToolCard key={entry.key} item={entry} />
            ) : (
              <div
                key={entry.key}
                className="rounded-md border-l-2 border-cyan-500/40 bg-slate-900/60 px-3 py-2 text-xs text-slate-300"
              >
                {entry.thinking && (
                  <details
                    className={`text-sm text-slate-500 ${entry.text.trim() ? "mb-1.5" : ""}`}
                  >
                    <summary className="cursor-pointer select-none hover:text-slate-300">
                      Thinking
                    </summary>
                    <div className="mt-1 whitespace-pre-wrap leading-relaxed">
                      {entry.thinking}
                    </div>
                  </details>
                )}
                {entry.text.trim() && (
                  <MarkdownMessage text={entry.text} imageIdPrefix={entry.key} />
                )}
              </div>
            ),
          )}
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
  candidates?: ProviderId[];
  routing?: ModelRoutingInfo;
}> = memo(({ origin, provider, label, model, startedAt, candidates, routing }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const plans = usePumpStore((st) => st.installedPlans);
  const installedProviders = useMemo(
    () => plans.filter((p) => p.installed).map((p) => p.provider),
    [plans],
  );

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const elapsed =
    startedAt !== undefined
      ? formatDurationShort(Math.max(0, nowMs - startedAt))
      : "";

  if (/^(Selecting the best tool|Equipping )/.test(label)) {
    return (
      <ModelSelectionRow
        label={label}
        model={model}
        startedAt={startedAt ?? nowMs}
        candidates={candidates ?? installedProviders}
        routing={routing}
        elapsed={elapsed}
      />
    );
  }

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

const BackgroundStartedMessageCard: React.FC<{
  bgRef: BackgroundProcessMessageRef;
}> = memo(({ bgRef }) => {
  const liveProc = usePumpStore((s) =>
    s.processes.find((p) => p.id === bgRef.processId),
  );
  const focusBackgroundProcess = usePumpStore((s) => s.focusBackgroundProcess);
  const statusLabel = liveProc
    ? liveProc.status === "running"
      ? "running"
      : liveProc.status === "exited"
        ? "finished"
        : `${liveProc.status} (exit ${liveProc.exitCode ?? "?"})`
    : "closed";

  return (
    <button
      type="button"
      onClick={() => focusBackgroundProcess(bgRef)}
      title={
        liveProc
          ? `Click to focus in Background processes: ${bgRef.commandLine}`
          : `Click to view temporarily in Background processes: ${bgRef.commandLine}`
      }
      className="flex w-full max-w-2xl items-center gap-2.5 rounded-lg border border-amber-500/25 bg-[#0d1117] px-3 py-2 text-left text-xs transition hover:border-amber-400/50 hover:bg-slate-900/90"
    >
      {liveProc?.status === "running" ? (
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-400" />
      ) : liveProc?.status === "exited" ? (
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
      ) : liveProc ? (
        <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
      ) : (
        <Activity className="h-3.5 w-3.5 shrink-0 text-slate-400" />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200">
          <span>Background process started</span>
          <span className="text-[10px] font-normal text-slate-500">· {statusLabel}</span>
        </div>
        <code className="mt-0.5 block truncate font-mono text-[11px] text-slate-400">
          {bgRef.commandLine}
        </code>
      </div>
      <span className="shrink-0 text-[10px] font-medium text-amber-300/90">
        View in Background
      </span>
    </button>
  );
});

/** "Using context from chat …": shown when the AI read another chat for context. */
const ChatReferenceCard: React.FC<{
  item: Extract<DisplayItem, { kind: "chat_ref" }>;
}> = memo(({ item }) => {
  const openChat = async () => {
    const st = usePumpStore.getState();
    if (item.projectId && st.activeProjectId !== item.projectId) {
      await st.selectProject(item.projectId);
    }
    await usePumpStore.getState().selectSession(item.sessionId);
  };
  const where = item.sameProject
    ? "from this project"
    : item.projectName
      ? `from project ${item.projectName}`
      : "from another project";
  return (
    <div
      className="chat-ref-card flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/[0.07] px-3 py-2 text-xs text-slate-300"
      data-chat-ref={item.sessionId}
    >
      <History className="h-4 w-4 shrink-0 text-cyan-300" />
      <span className="min-w-0 flex-1">
        Using context from chat{" "}
        <button
          type="button"
          onClick={() => void openChat()}
          title="Open this chat"
          className="font-semibold text-cyan-200 underline decoration-cyan-400/50 underline-offset-2 hover:text-white"
        >
          {item.title}
        </button>{" "}
        <span className="text-slate-500">{where} (chat history)</span>
      </span>
      {item.externalUrl && (
        <a
          href={item.externalUrl}
          target="_blank"
          rel="noreferrer"
          title="Open on chatgpt.com"
          className="inline-flex shrink-0 items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
        >
          ChatGPT <ExternalLink className="h-3 w-3" />
        </a>
      )}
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
  activeModel?: string | null;
  modelCatalog?: ModelCatalogEntry[];
  respondInput: (promptId: string, response: string, approved?: boolean) => Promise<void>;
  onQuickReply?: (text: string) => void;
  onStartSideChat?: (
    seq: number | null,
    role: "user" | "assistant",
    text: string,
  ) => void;
  onRequestRewind?: (seq: number, role: "user" | "assistant", text: string) => void;
  onQuoteReply?: (quote: MessageQuote) => void;
  onEditUserMessage?: (seq: number, text: string) => void;
}> = memo(({
  item,
  isLastItem,
  isLatestUserMessage,
  sessionRunning,
  sessionOrigin,
  sessionProvider,
  activeModel,
  modelCatalog,
  respondInput,
  onQuickReply,
  onStartSideChat,
  onRequestRewind,
  onQuoteReply,
  onEditUserMessage,
}) => {
  const [customAnswer, setCustomAnswer] = useState("");

  if (item.kind === "user") {
    return (
      <div className="group flex flex-col items-end gap-1" data-msg-seq={item.seq}>
        <div className="flex max-w-2xl items-start gap-2.5 rounded-xl bg-cyan-600/20 px-4 py-2.5 text-sm text-slate-100 ring-1 ring-cyan-500/30">
          <div className="min-w-0 flex-1 space-y-2">
            {item.images && item.images.length > 0 && (
              <div className="flex flex-wrap items-start gap-2">
                {item.images.map((img, idx) => (
                  <MessageImagePreview
                    key={`${img.savedPath || img.name}-${idx}`}
                    img={img}
                    viewerId={`${item.key}:u${idx}`}
                  />
                ))}
              </div>
            )}
            {item.text && <CollapsibleUserText text={item.text} />}
          </div>
          <User className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
        </div>
        {(onRequestRewind || onEditUserMessage || onStartSideChat || onQuoteReply) && (
          <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
            {onQuoteReply && item.text.trim() && (
              <button
                type="button"
                onClick={() =>
                  onQuoteReply({
                    role: "user",
                    seq: item.seq ?? null,
                    text: item.text,
                  })
                }
                title="Reply: quote this message in your next message"
                className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-cyan-300"
              >
                <Reply className="h-3.5 w-3.5" />
              </button>
            )}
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
            {onEditUserMessage && typeof item.seq === "number" && (
              <button
                type="button"
                onClick={() => onEditUserMessage(item.seq!, item.text)}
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
    const fallbackModelLabel = resolveModelDisplayLabel(
      item.model ?? activeModel,
      item.provider ?? sessionProvider,
      sessionOrigin,
      modelCatalog,
    );
    return (
      <div className="group flex items-start gap-3" data-msg-seq={item.seq}>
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
            <details className="rounded-md border bg-[#0d1117] px-3 py-1.5 text-sm text-slate-400">
              <summary className="cursor-pointer select-none font-medium text-slate-300">
                Thinking
              </summary>
              <div className="mt-1.5 whitespace-pre-wrap leading-relaxed">
                {item.thinking}
              </div>
            </details>
          )}
          {item.backgroundProcess ? (
            <BackgroundStartedMessageCard bgRef={item.backgroundProcess} />
          ) : (() => {
            const decision =
              isLastItem && !sessionRunning && onQuickReply
                ? extractDecisionPrompt(item.text)
                : null;
            return (
              <>
                <MarkdownMessage
                  text={item.text}
                  imageIdPrefix={item.key}
                  emphasizeText={decision?.question}
                />
                {decision && onQuickReply && (
                  <DecisionPromptCard decision={decision} onSelect={onQuickReply} />
                )}
              </>
            );
          })()}
          {(onRequestRewind || onStartSideChat || onQuoteReply) && item.text.trim() && (
            <div className="flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
              {onQuoteReply && item.text.trim() && (
                <button
                  type="button"
                  onClick={() =>
                  onQuoteReply({
                    role: "assistant",
                    seq: item.seq ?? null,
                    text: item.text,
                  })
                }
                  title="Reply: quote this message in your next message"
                  className="rounded p-1 text-slate-500 transition hover:bg-slate-800/80 hover:text-cyan-300"
                >
                  <Reply className="h-3.5 w-3.5" />
                </button>
              )}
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
    const hasPendingTool = item.entries.some(
      (e) => e.kind === "tool" && e.result === undefined,
    );
    const isWorking =
      Boolean(sessionRunning) && (Boolean(isLastItem) || hasPendingTool);
    return (
      <ToolGroupCard
        entries={item.entries}
        isWorking={isWorking}
        sessionOrigin={sessionOrigin}
        sessionProvider={sessionProvider}
        activeModel={activeModel}
        modelCatalog={modelCatalog}
      />
    );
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

  if (item.kind === "chat_ref") {
    return <ChatReferenceCard item={item} />;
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
  const lastSessionModel = usePumpStore((s) =>
    s.activeSessionId ? s.lastModelBySession[s.activeSessionId] : undefined,
  );

  const draftKey = activeSessionId
    ? `session:${activeSessionId}`
    : activeProjectId
      ? `project:${activeProjectId}`
      : "global";
  const draft = useChatDraftsStore((s) => s.drafts[draftKey] ?? "");
  const autoCorrectSpelling = useChatPrefsStore((s) => s.autoCorrectSpelling);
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
  const attachedImages = useChatImageDraftsStore(
    (s) => s.images[draftKey] ?? EMPTY_IMAGES,
  );
  const setStoredImages = useChatImageDraftsStore((s) => s.setImages);
  const setAttachedImages = useCallback(
    (
      value:
        | AttachedImageDraft[]
        | ((prev: AttachedImageDraft[]) => AttachedImageDraft[]),
    ) => setStoredImages(draftKey, value),
    [draftKey, setStoredImages],
  );
  const modelScope = useModelSelectionStore((s) => s.scope);
  const selectedModelId = useModelSelectionStore((s) =>
    s.scope === "all" ? s.globalModelId : (s.perChat[draftKey] ?? "auto"),
  );
  const selectModel = useModelSelectionStore((s) => s.select);
  const setModelScope = useModelSelectionStore((s) => s.setScope);
  const setSelectedModelId = useCallback(
    (id: string) => selectModel(draftKey, id),
    [draftKey, selectModel],
  );
  const [permissionMode, setPermissionMode] = useState<PermissionModeValue>(
    () => loadSavedPermissionMode(),
  );
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [audioHint, setAudioHint] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingMessageSeq, setEditingMessageSeq] = useState<number | null>(
    null,
  );
  // Composer contents saved while a past message is being edited
  const stashedComposerRef = useRef<{
    draft: string;
    images: typeof attachedImages;
  } | null>(null);
  // Queued messages show as one line until expanded.
  const [expandedQueuedIds, setExpandedQueuedIds] = useState<Set<string>>(() => new Set());
  const toggleQueuedExpanded = (id: string) =>
    setExpandedQueuedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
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
  const rewindBackdrop = useModalLayer(
    !!rewindTarget && !!activeSessionId,
    () => {
      if (!rewinding) setRewindTarget(null);
    },
  );
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE_MESSAGES);
  const composerRef = useRef<RichComposerHandle | null>(null);
  const [activeFormats, setActiveFormats] = useState<
    Partial<Record<MarkdownFormat, boolean>>
  >({});
  const recordingActiveRef = useRef(false);
  const pcmRecorderRef = useRef<PcmRecorder | null>(null);
  const liveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const speechDetectorRef = useRef<SpeechDetectorSnapshot>(
    createSpeechDetectorState(),
  );
  const dictationPlaceholderRef = useRef<DictationPlaceholderState>("none");
  // Speech that has not come back from transcription yet: the spinner keeps going until it has.
  const liveBusyRef = useRef(false);
  const pendingVoiceStartRef = useRef<number | null>(null);
  const finalizingRef = useRef(false);
  const voiceLevelRef = useRef(0);
  // Dictation is split into segments (overlapping slices of the recording). Each is anchored in
  // the message box; its transcript is kept up to date there and finally cleaned up by the AI.
  const segmentRef = useRef<DictationRun>({ segs: [], refine: Promise.resolve() });
  const dictationApiRef = useRef({ detach: () => {} });
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledSessionRef = useRef<string | null>(null);
  const committedTimelineRef = useRef<{
    sessionId: string | null;
    headKeys: string[];
    tailKey: string | null;
  }>({ sessionId: null, headKeys: [], tailKey: null });
  const pendingAnchorRef = useRef<{
    anchors: ScrollAnchorCandidate[];
    fallbackScrollHeight: number;
  } | null>(null);
  const lastScrollTopRef = useRef<number>(0);
  /** First message row in view and its offset from the timeline top (see the resize anchor). */
  const viewAnchorRef = useRef<{ key: string; offsetTop: number } | null>(null);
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

  // Reset message window when switching conversations
  useEffect(() => {
    setVisibleCount(INITIAL_VISIBLE_MESSAGES);
    setEditingTitle(false);
    pendingAnchorRef.current = null;
  }, [activeSessionId]);

  // The window never hides the most recent user message, however long the reply
  // after it is (many tool/assistant items), so users needn't "Load older" to see it.
  const lastUserIdx = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i]!.kind === "user") return i;
    }
    return -1;
  }, [items]);
  const hiddenCount = Math.max(
    0,
    Math.min(
      items.length - visibleCount,
      lastUserIdx >= 0 ? lastUserIdx : items.length,
    ),
  );
  const visibleItems = useMemo(
    () => (hiddenCount > 0 ? items.slice(hiddenCount) : items),
    [items, hiddenCount],
  );
  const visibleKeys = useMemo(
    () => visibleItems.map((i) => i.key),
    [visibleItems],
  );

  // Capture live DOM anchor positions RIGHT BEFORE React commits prepended older
  // messages so any scrolling the user did during an async fetch is preserved,
  // and tool-group key merges fall back cleanly to the next visible message.
  const prevCommitted = committedTimelineRef.current;
  if (
    prevCommitted.sessionId === activeSessionId &&
    timelineRef.current &&
    isPrependTransition(prevCommitted.headKeys, visibleKeys)
  ) {
    const el = timelineRef.current;
    const containerTop = el.getBoundingClientRect().top;
    const nodes = el.querySelectorAll<HTMLElement>("[data-msg-key]");
    const anchors: ScrollAnchorCandidate[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > containerTop) {
        const key = node.dataset.msgKey;
        if (key) {
          anchors.push({ key, offsetTop: rect.top - containerTop });
          if (anchors.length >= 3) break;
        }
      }
    }
    pendingAnchorRef.current = {
      anchors,
      fallbackScrollHeight: el.scrollHeight,
    };
  }

  // Keep the image viewer's "whole chat" list in sync with this conversation
  useEffect(() => {
    useImageViewerStore.getState().setChatImages(collectChatImages(items));
  }, [items]);

  // Synchronously preserve viewport anchor when older messages prepend above the
  // user (before paint), and handle bottom-pinning only on session open or new
  // tail messages (never on prepends).
  useLayoutEffect(() => {
    const el = timelineRef.current;
    const prev = committedTimelineRef.current;
    const nextHeadKeys = visibleKeys.slice(0, 4);
    const nextTailKey =
      visibleKeys.length > 0 ? visibleKeys[visibleKeys.length - 1]! : null;
    const pending = pendingAnchorRef.current;
    pendingAnchorRef.current = null;

    let handledPrepend = false;
    if (el && pending && prev.sessionId === activeSessionId) {
      const containerTop = el.getBoundingClientRect().top;
      const escapeAttr = (value: string) =>
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(value)
          : value.replace(/["\\]/g, "\\$&");
      const measureOffsetTop = (key: string): number | null => {
        const node = el.querySelector<HTMLElement>(
          `[data-msg-key="${escapeAttr(key)}"]`,
        );
        if (!node) return null;
        return node.getBoundingClientRect().top - containerTop;
      };
      const delta =
        computePrependScrollDelta(pending.anchors, measureOffsetTop) ??
        el.scrollHeight - pending.fallbackScrollHeight;
      if (delta !== 0) {
        el.scrollTop += delta;
      }
      lastScrollTopRef.current = el.scrollTop;
      handledPrepend = true;
    }

    if (el && activeSessionId && visibleItems.length > 0) {
      const isNewSession = lastScrolledSessionRef.current !== activeSessionId;
      const distanceFromBottom =
        el.scrollHeight - el.scrollTop - el.clientHeight;
      if (
        shouldAutoScrollToBottom({
          isNewSession,
          wasPrepend: handledPrepend,
          prevTailKey: prev.sessionId === activeSessionId ? prev.tailKey : null,
          nextTailKey,
          distanceFromBottom,
        })
      ) {
        if (isNewSession) {
          lastScrolledSessionRef.current = activeSessionId;
        }
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        if (isNewSession) {
          requestAnimationFrame(() => {
            if (
              timelineRef.current &&
              lastScrolledSessionRef.current === activeSessionId
            ) {
              timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
              lastScrollTopRef.current = timelineRef.current.scrollTop;
            }
          });
        }
      }
    }

    committedTimelineRef.current = {
      sessionId: activeSessionId,
      headKeys: nextHeadKeys,
      tailKey: nextTailKey,
    };
    captureViewAnchor();
  }, [activeSessionId, visibleKeys, visibleItems.length]);

  // Remember which message row is at the top of the view. Rows can grow after they are
  // laid out (message images and markdown images load asynchronously and have no
  // reserved size), and with native overflow-anchor off that growth above the view
  // pushed the conversation down: the "little jump" after loading older messages.
  const captureViewAnchor = useCallback(() => {
    const el = timelineRef.current;
    if (!el) return;
    const containerTop = el.getBoundingClientRect().top;
    const nodes = el.querySelectorAll<HTMLElement>("[data-msg-key]");
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > containerTop && node.dataset.msgKey) {
        viewAnchorRef.current = {
          key: node.dataset.msgKey,
          offsetTop: rect.top - containerTop,
        };
        return;
      }
    }
    viewAnchorRef.current = null;
  }, []);

  // Keep that row where it was when any message row changes height, so late-loading
  // content above the view never moves what the user is reading.
  useLayoutEffect(() => {
    const el = timelineRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const anchor = viewAnchorRef.current;
      if (!anchor) return;
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(anchor.key)
          : anchor.key.replace(/["\\]/g, "\\$&");
      const node = el.querySelector<HTMLElement>(`[data-msg-key="${escaped}"]`);
      if (!node) return;
      const offsetTop = node.getBoundingClientRect().top - el.getBoundingClientRect().top;
      const delta = offsetTop - anchor.offsetTop;
      if (Math.abs(delta) >= 0.5) {
        el.scrollTop += delta;
        lastScrollTopRef.current = el.scrollTop;
      }
      captureViewAnchor();
    });
    el.querySelectorAll<HTMLElement>("[data-msg-key]").forEach((n) => ro.observe(n));
    return () => ro.disconnect();
  }, [activeSessionId, visibleKeys, captureViewAnchor]);

  const triggerLoadOlder = useCallback(() => {
    if (hiddenCount > 0) {
      setVisibleCount((c) => c + 60);
      return;
    }
    if (activeSessionId && hasMoreBefore && !loadingOlder) {
      setVisibleCount((c) => c + 120);
      void loadOlderEvents(activeSessionId, 120);
    }
  }, [activeSessionId, hasMoreBefore, hiddenCount, loadOlderEvents, loadingOlder]);

  const handleTimelineScroll = useCallback(() => {
    const el = timelineRef.current;
    if (!el) return;
    const curTop = el.scrollTop;
    const scrolledUp = curTop < lastScrollTopRef.current;
    lastScrollTopRef.current = curTop;
    captureViewAnchor();
    if (activeSessionId) {
      noteScroll(`chat:${activeSessionId}`, curTop, activeSession?.title ?? "Chat");
    }
    if (
      scrolledUp &&
      curTop < 180 &&
      (hiddenCount > 0 || (hasMoreBefore && !loadingOlder))
    ) {
      triggerLoadOlder();
    }
  }, [hasMoreBefore, hiddenCount, loadingOlder, triggerLoadOlder, captureViewAnchor]);

  useNavRestore(activeSessionId ? `chat:${activeSessionId}` : null, (req) => {
    const el = timelineRef.current;
    if (el && req.scrollTop !== undefined) {
      el.scrollTop = req.scrollTop;
      lastScrollTopRef.current = req.scrollTop;
    }
  });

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
  }, [setAttachedImages]);

  // Keep extending a text selection while the mouse button is held, even when the pointer
  // leaves the chat (over the sidebar, another panel or outside the window), by clamping the
  // pointer into the chat and extending to the nearest text position.
  const chatRootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let dragging = false;
    const caretAt = (x: number, y: number): { node: Node; offset: number } | null => {
      const doc = document as Document & {
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
        caretRangeFromPoint?: (x: number, y: number) => Range | null;
      };
      const pos = doc.caretPositionFromPoint?.(x, y);
      if (pos) return { node: pos.offsetNode, offset: pos.offset };
      const range = doc.caretRangeFromPoint?.(x, y);
      return range ? { node: range.startContainer, offset: range.startOffset } : null;
    };
    // The browser's own drag handling runs after our listener and snaps the selection back to
    // where it last could reach, so the extension is re-applied every frame while the pointer
    // is outside the chat.
    let outsideAt: { x: number; y: number } | null = null;
    let raf: number | null = null;
    const applyOutside = () => {
      raf = null;
      const root = chatRootRef.current;
      if (!dragging || !root || !outsideAt) return;
      const sel = window.getSelection();
      if (sel && sel.anchorNode && root.contains(sel.anchorNode)) {
        const rect = root.getBoundingClientRect();
        const x = Math.min(Math.max(outsideAt.x, rect.left + 2), rect.right - 2);
        const y = Math.min(Math.max(outsideAt.y, rect.top + 2), rect.bottom - 2);
        const caret = caretAt(x, y);
        if (caret) sel.extend(caret.node, caret.offset);
      }
      raf = requestAnimationFrame(applyOutside);
    };
    const stop = () => {
      dragging = false;
      outsideAt = null;
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
    };
    const onDown = (e: MouseEvent) => {
      const root = chatRootRef.current;
      dragging = e.button === 0 && !!root && root.contains(e.target as Node);
      outsideAt = null;
    };
    const onMove = (e: MouseEvent) => {
      const root = chatRootRef.current;
      if (!dragging || !root) return;
      if (!(e.buttons & 1)) {
        stop();
        return;
      }
      const rect = root.getBoundingClientRect();
      const outside =
        e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
      if (!outside) {
        outsideAt = null; // inside the chat the browser extends the selection itself
        return;
      }
      outsideAt = { x: e.clientX, y: e.clientY };
      if (raf === null) raf = requestAnimationFrame(applyOutside);
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("mouseup", stop, true);
    window.addEventListener("mousemove", onMove, true);
    return () => {
      stop();
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mouseup", stop, true);
      window.removeEventListener("mousemove", onMove, true);
    };
  }, []);

  // Remember whether the message box had focus so a restart/reload can put it back.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const inComposer = Boolean(
        (e.target as HTMLElement | null)?.closest?.(".smp-composer-editor"),
      );
      try {
        localStorage.setItem(COMPOSER_FOCUS_KEY, inComposer ? "1" : "0");
      } catch {
        // storage unavailable
      }
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  const restoredComposerFocusRef = useRef(false);
  useEffect(() => {
    if (restoredComposerFocusRef.current || !activeSessionId) return;
    restoredComposerFocusRef.current = true;
    let wasFocused = false;
    try {
      wasFocused = localStorage.getItem(COMPOSER_FOCUS_KEY) === "1";
    } catch {
      // storage unavailable
    }
    if (!wasFocused) return;
    const focusComposer = () => {
      if (!composerRef.current?.dom()?.contains(document.activeElement)) {
        composerRef.current?.focus();
      }
    };
    const t1 = setTimeout(focusComposer, 350);
    const t2 = setTimeout(focusComposer, 1500); // after the startup splash / late layout
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [activeSessionId]);

  // Copying a selection that includes message image attachments stashes those
  // images on the clipboard so pasting into the composer restores them too.
  useEffect(() => {
    const selectedMessageImages = (sel: Selection) =>
      Array.from(
        document.querySelectorAll<HTMLImageElement>("img[data-smp-message-image]"),
      ).filter((img) => sel.containsNode(img, true));

    // Chat previews are often thumbnails. Load the saved originals as soon as they are
    // selected so the (synchronous) copy event can put the full-size image on the clipboard.
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      for (const img of selectedMessageImages(sel)) {
        const savedPath = img.dataset.smpSavedPath;
        if (!savedPath || originalImageCache.has(savedPath)) continue;
        void resolveImageSrc({ path: savedPath }).then((url) => {
          if (url) originalImageCache.set(savedPath, url);
        });
      }
    };
    document.addEventListener("selectionchange", onSelectionChange);

    const onCopy = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA)$/.test(target.tagName)) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return;
      const imgs = selectedMessageImages(sel).filter((img) => {
        const original = originalImageCache.get(img.dataset.smpSavedPath ?? "");
        return Boolean(original) || img.src.startsWith("data:");
      });
      if (imgs.length === 0 || !e.clipboardData) return;
      const wrapper = document.createElement("div");
      wrapper.appendChild(sel.getRangeAt(0).cloneContents());
      e.clipboardData.setData("text/plain", sel.toString());
      e.clipboardData.setData("text/html", wrapper.innerHTML);
      e.clipboardData.setData(
        "application/x-smp-images",
        JSON.stringify(imgs.map((img) => ({
          name: img.alt || "image",
          dataUrl: originalImageCache.get(img.dataset.smpSavedPath ?? "") ?? img.src,
        }))),
      );
      e.preventDefault();
    };
    document.addEventListener("copy", onCopy);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("copy", onCopy);
    };
  }, []);

  const handlePaste = useCallback(
    (e: Pick<ClipboardEvent, "clipboardData" | "preventDefault">): void => {
      const smpImages = e.clipboardData?.getData("application/x-smp-images");
      if (smpImages) {
        try {
          const list = JSON.parse(smpImages) as Array<{ name: string; dataUrl: string }>;
          void Promise.all(
            list.map(async (it) => {
              const blob = await (await fetch(it.dataUrl)).blob();
              return new File([blob], it.name || "image.png", {
                type: blob.type || "image/png",
              });
            }),
          ).then((files) => addImageFiles(files));
          // Plain text (if any) still pastes normally; only block the paste
          // when there is nothing else to insert.
          if (!e.clipboardData?.getData("text/plain")) e.preventDefault();
          return;
        } catch {
          // fall through to the normal paste handling
        }
      }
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
    setEditingMessageSeq(null);
    stashedComposerRef.current = null;
  }, [activeSessionId]);

  // Pasting while focus is somewhere else in the chat (a message, a button, the
  // empty background) sends the content to the message box instead of dropping it.
  useEffect(() => {
    const onDocPaste = (e: ClipboardEvent) => {
      const composer = composerRef.current;
      if (!composer || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)
      ) {
        return;
      }
      // Only when the paste happens inside this chat view
      if (target && !composer.dom()?.closest("form")?.parentElement?.contains(target)) return;
      const data = e.clipboardData;
      if (!data) return;
      const images = Array.from(data.files ?? []).filter((f) =>
        f.type.startsWith("image/"),
      );
      const text = data.getData("text/plain");
      if (images.length === 0 && !text) return;
      e.preventDefault();
      composer.focus();
      if (images.length > 0) addImageFiles(images);
      if (text) composer.insertText(text);
    };
    document.addEventListener("paste", onDocPaste);
    return () => document.removeEventListener("paste", onDocPaste);
  }, [addImageFiles]);

  // "Quote in chat" from the desktop right-click menu: quote the selected transcript
  // text into this chat's message box (only the chat view that holds the selection).
  useEffect(() => {
    const bridge = (
      window as unknown as {
        pumpDesktop?: {
          onQuoteSelection?: (listener: (p: { text: string }) => void) => () => void;
        };
      }
    ).pumpDesktop;
    if (!bridge?.onQuoteSelection) return;
    return bridge.onQuoteSelection(({ text }) => {
      const composer = composerRef.current;
      const view = composer?.dom()?.closest("form")?.parentElement;
      const anchor = window.getSelection()?.anchorNode ?? null;
      if (!composer || !view || !anchor || !view.contains(anchor)) return;
      composer.insertQuote(text);
      window.getSelection()?.removeAllRanges();
    });
  }, []);

  const restoreStashedComposer = () => {
    const stash = stashedComposerRef.current;
    stashedComposerRef.current = null;
    setDraft(stash?.draft ?? "");
    setAttachedImages(stash?.images ?? []);
  };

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

  // Hold the queued-follow-ups panel back for a moment so a fast double-Enter
  // (queue, then send now) never flashes it. Hides immediately once empty.
  const hasQueued = queuedItems.length > 0;
  const [queuePanelVisible, setQueuePanelVisible] = useState(false);
  useEffect(() => {
    if (!hasQueued) {
      setQueuePanelVisible(false);
      return;
    }
    const timer = setTimeout(() => setQueuePanelVisible(true), 250);
    return () => clearTimeout(timer);
  }, [hasQueued, activeSession?.id]);

  const [pendingQuotes, setPendingQuotes] = useState<MessageQuote[]>([]);
  // Quotes belong to the composer of the session they were made in
  useEffect(() => {
    setPendingQuotes([]);
  }, [activeSessionId]);

  /** Attach a message to the next send as a quote box. */
  const handleQuoteReply = useCallback((quote: MessageQuote) => {
    setPendingQuotes((prev) =>
      prev.some((q) => q.seq !== null && q.seq === quote.seq)
        ? prev
        : [...prev, quote],
    );
    requestAnimationFrame(() => composerRef.current?.focus());
  }, []);

  /** Load a sent message back into the composer for editing (quotes become chips). */
  const loadDraftWithQuotes = (text: string) => {
    const { quotes, body } = parseQuotes(text);
    setPendingQuotes(quotes);
    setDraft(body);
  };

  const handleSend = async (e?: React.FormEvent) => {
    e?.preventDefault();
    // A typing animation may still be running; `draft` only catches up when it ends.
    const typed = (composerRef.current?.flushDictation() ?? draft).trim();
    const text = typed ? `${encodeQuotes(pendingQuotes)}${typed}` : "";

    // If editing a queued follow-up message, save it (and any attached images) back into its queue slot
    if (editingQueuedItemId && activeSession) {
      const targetId = editingQueuedItemId;
      // The turn may have finished while you were editing, which sends the queued
      // message on its own. Then there is no slot left to save into.
      const stillQueued = (
        usePumpStore.getState().sessions.find((x) => x.id === activeSession.id)
          ?.queuedPrompts ?? []
      ).some((i) => i.id === targetId);
      setEditingQueuedItemId(null);
      if (stillQueued) {
        const editedImages: ChatImageAttachment[] = attachedImages.map((img) => ({
          name: img.name,
          mimeType: img.mimeType,
          base64: img.base64,
          thumbnailDataUrl: img.thumbnailDataUrl || img.dataUrl,
          ...(img.savedPath ? { savedPath: img.savedPath } : {}),
        }));
        setPendingQuotes([]);
        setDraft("");
        setAttachedImages([]);
        if (text || editedImages.length > 0) {
          await updateQueuedPrompt(activeSession.id, "edit", targetId, text, editedImages);
        } else {
          await updateQueuedPrompt(activeSession.id, "remove", targetId);
        }
        return;
      }
      // Fall through: send your edited text as a normal message instead of losing it.
    }

    // If editing an earlier chat message, rewind to it and resend the edit
    if (editingMessageSeq !== null && activeSession) {
      if (!text) return;
      const seq = editingMessageSeq;
      setEditingMessageSeq(null);
      setPendingQuotes([]);
      restoreStashedComposer();
      await rewindSession(activeSession.id, seq, {
        includeTarget: false,
        revertFiles: false,
        editedPrompt: text,
      });
      return;
    }

    const imagesToSend: ChatImageAttachment[] = attachedImages.map((img) => ({
      name: img.name,
      mimeType: img.mimeType,
      base64: img.base64,
      thumbnailDataUrl: img.thumbnailDataUrl || img.dataUrl,
      ...(img.savedPath ? { savedPath: img.savedPath } : {}),
    }));
    if (!text && imagesToSend.length === 0) return;
    setPendingQuotes([]);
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

    if (
      activeSession?.status === "running" ||
      activeSession?.status === "waiting_input"
    ) {
      lastQueuedAtRef.current = Date.now();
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

  // Enter shortcuts for queued follow-ups (see composer onKeyDown)
  const lastQueuedAtRef = useRef(0);
  const lastEmptyEnterAtRef = useRef(0);
  const QUICK_SEND_WINDOW_MS = 3000;
  const DOUBLE_ENTER_WINDOW_MS = 450;

  const mergeAllQueued = async () => {
    if (!activeSession) return;
    if (editingQueuedItemId) {
      setEditingQueuedItemId(null);
      setDraft("");
    }
    await updateQueuedPrompt(activeSession.id, "merge_all", "all");
  };

  /** Merge every queued follow-up into one message and send it right now. */
  const mergeAllAndSend = async () => {
    if (!activeSession) return;
    const sessionId = activeSession.id;
    // Include text typed in the composer as the newest queued message
    if (draft.trim() || attachedImages.length > 0) {
      await handleSend();
    }
    const readQueue = () =>
      usePumpStore.getState().sessions.find((s) => s.id === sessionId)
        ?.queuedPrompts ?? [];
    if (readQueue().length === 0) return;
    // One atomic daemon action: merge everything, then interrupt and send it
    await updateQueuedPrompt(sessionId, "merge_and_send", "all");
    requestAnimationFrame(() => {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    });
  };

  const setDictationPlaceholder = useCallback(
    (next: DictationPlaceholderState, length?: number, amp?: number) => {
      dictationPlaceholderRef.current = next;
      // Always forward: the composer dedupes, and it forgets the placeholder when the
      // user clicks or types mid-recording, so re-asserting it brings it back.
      composerRef.current?.dictationPlaceholder(next, length, amp);
    },
    [],
  );

  /**
   * Spinning characters while anyone is talking or any speech is still being transcribed
   * (longer the more audio is waiting); the static dots only once everything is transcribed.
   */
  const refreshDictationPlaceholder = () => {
    if (!recordingActiveRef.current && !finalizingRef.current) return;
    const det = speechDetectorRef.current;
    const pendingStart = pendingVoiceStartRef.current;
    if (det.state === "idle" && pendingStart === null) return;
    const speakingNow = det.state === "speaking";
    const working =
      speakingNow || liveBusyRef.current || pendingStart !== null || finalizingRef.current;
    if (!working) {
      setDictationPlaceholder("paused");
      return;
    }
    const voiceEnd = speakingNow ? performance.now() : (det.lastVoiceMs ?? performance.now());
    const pendingSeconds =
      pendingStart === null ? 0 : Math.max(0, voiceEnd - pendingStart) / 1000;
    setDictationPlaceholder(
      "speaking",
      scrambleLengthForPendingSeconds(pendingSeconds),
      voiceLevelRef.current,
    );
  };

  // Stop any active speech recognition / recorder on unmount
  useEffect(() => {
    return () => {
      recordingActiveRef.current = false;
      stopLivePreview();
      pcmRecorderRef.current?.stop();
      pcmRecorderRef.current = null;
      setDictationPlaceholder("none");
    };
  }, []);

  /** Show live progress of the one-time speech model download in the hint. */
  // Messages are transient: dismiss after a while unless a download is being tracked.
  useEffect(() => {
    if (!audioHint || audioHint.startsWith("Downloading")) return;
    const t = setTimeout(() => setAudioHint(null), 8000);
    return () => clearTimeout(t);
  }, [audioHint]);

  const watchWhisperDownload = () => {
    const transport = usePumpStore.getState().transport;
    if (!transport) return;
    const tick = async () => {
      try {
        const st = await transport.call("dictation.getStatus", {});
        if (st.download.state === "downloading") {
          setAudioHint(
            `Downloading speech model (one-time): ${st.download.item ?? ""} ${st.download.percent ?? 0}%`,
          );
          setTimeout(() => void tick(), 1000);
        } else if (st.download.state === "error") {
          setAudioHint(`Speech model download failed: ${st.download.error ?? "unknown error"}`);
        } else {
          setAudioHint("Speech model ready. Click the mic and speak.");
        }
      } catch {
        setAudioHint(null);
      }
    };
    setAudioHint("Downloading speech model (one-time)…");
    void tick();
  };

  const buildDictationContext = () => {
    const lastAssistant = [...items].reverse().find((it) => it.kind === "assistant");
    return [
      lastAssistant && "text" in lastAssistant ? lastAssistant.text.slice(-1500) : "",
      draft.slice(-400),
    ]
      .filter(Boolean)
      .join("\n");
  };

  /** Runs a clip through the full model + AI clean-up, with a timeout. */
  const transcribeClip = async (samples: Float32Array) => {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      transcribeAudio(
        bytesToBase64(encodeWav(samples, WHISPER_SAMPLE_RATE)),
        "audio/wav",
        buildDictationContext(),
      ),
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error("Transcription timed out after 90s.")), 90_000);
      }),
    ]).finally(() => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    });
  };

  /** Shows why a clip produced no text. */
  const explainEmpty = (res: { downloading?: boolean; warning?: string }) => {
    if (res.downloading) watchWhisperDownload();
    else if (res.warning) setAudioHint(res.warning);
    else setAudioHint("No speech detected in recording.");
  };

  const transcribeBlob = async (blob: Blob) => {
    if (blob.size < 256) {
      setAudioHint("No audio recorded (recording was empty or too short).");
      return;
    }
    setTranscribing(true);
    setAudioHint(null);
    try {
      const wav = await blobToWav16k(blob);
      const res = await Promise.race([
        transcribeAudio(bytesToBase64(wav), "audio/wav", buildDictationContext()),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Transcription timed out after 90s.")), 90_000),
        ),
      ]);
      if (res.text) {
        const composer = composerRef.current;
        const id = composer?.createSegment(null) ?? -1;
        composer?.setSegmentText(id, res.text);
        composer?.lockSegment(id);
        if (res.cleanupNote) setAudioHint(res.cleanupNote);
      } else {
        explainEmpty(res);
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

  const LIVE_POLL_MS = 80;
  const LIVE_MIN_SECONDS = 0.5;
  /** Don't start another update until this much new audio has arrived. */
  const LIVE_MIN_NEW_SECONDS = 0.25;

  const openSegment = (prev: DictSegment | null, start: number): DictSegment | null => {
    const id = composerRef.current?.createSegment(prev ? prev.id : null) ?? -1;
    if (id < 0) return null;
    const seg: DictSegment = { id, start, end: null, text: "", prevId: prev ? prev.id : null };
    segmentRef.current.segs.push(seg);
    return seg;
  };

  const prevSegmentText = (seg: DictSegment): string =>
    segmentRef.current.segs.find((s) => s.id === seg.prevId)?.text ?? "";

  /**
   * A closed segment is re-transcribed with the full model and the AI clean-up (which uses the
   * conversation as context), one at a time in the background. The result is merged into the
   * message box (keeping any edits the user made meanwhile), then the segment's gradient
   * wipes to the normal text color.
   */
  const refineSegment = (seg: DictSegment, samples: Float32Array) => {
    const run = segmentRef.current;
    run.refine = run.refine.then(async () => {
      try {
        if (samples.length >= WHISPER_SAMPLE_RATE * 0.4) {
          const res = await transcribeClip(samples);
          if (res.text) {
            seg.text = collapseRepeats(mergeOverlap(prevSegmentText(seg), res.text));
          } else if (!res.downloading && !res.warning) {
            seg.text = ""; // the live preview was noise
          }
          composerRef.current?.setSegmentText(seg.id, seg.text);
        }
      } catch {
        // Keep the live wording when the clean-up pass fails.
      } finally {
        composerRef.current?.lockSegment(seg.id);
      }
    });
  };

  const closeSegment = (recorder: PcmRecorder, seg: DictSegment, endSample: number) => {
    seg.end = endSample;
    refineSegment(seg, recorder.slice(seg.start, endSample));
  };

  const openSegmentOf = (): DictSegment | undefined => {
    const segs = segmentRef.current.segs;
    for (let i = segs.length - 1; i >= 0; i--) if (segs[i]!.end === null) return segs[i];
    return undefined;
  };

  // The user moved the caret away from the dictated text. Audio up to this moment finishes
  // where it was; audio after it starts a new stream of text at the new caret.
  dictationApiRef.current.detach = () => {
    const recorder = pcmRecorderRef.current;
    if (!recordingActiveRef.current || !recorder) return;
    const total = recorder.sampleCount();
    const open = openSegmentOf();
    if (open) closeSegment(recorder, open, total);
    openSegment(null, total);
    recorder.release(total);
  };

  const startLivePreview = (recorder: PcmRecorder) => {
    let busy = false;
    let lastTotal = 0;
    // Updates run back to back: the next one starts the moment the last finished (and there is
    // fresh audio), instead of waiting for a fixed timer, so latency is just transcription time.
    const schedule = (ms: number) => {
      if (recordingActiveRef.current) liveTimerRef.current = setTimeout(tick, ms);
    };
    const tick = () => {
      if (!recordingActiveRef.current) return;
      const seg = openSegmentOf();
      if (busy || !seg) return schedule(LIVE_POLL_MS);
      const total = recorder.sampleCount();
      const segSamples = total - seg.start;
      if (
        segSamples < WHISPER_SAMPLE_RATE * LIVE_MIN_SECONDS ||
        total - lastTotal < WHISPER_SAMPLE_RATE * LIVE_MIN_NEW_SECONDS
      ) {
        return schedule(LIVE_POLL_MS);
      }
      lastTotal = total;
      // Only the open segment is re-transcribed, so cost stays flat however long the take is.
      // It closes at a pause once it is long enough, or regardless when it gets too long.
      const speaking = speechDetectorRef.current.state === "speaking";
      const closing =
        segSamples >= WHISPER_SAMPLE_RATE * SEGMENT_HARD_SECONDS ||
        (segSamples >= WHISPER_SAMPLE_RATE * SEGMENT_SOFT_SECONDS && !speaking);
      const samples = recorder.slice(seg.start, total);
      busy = true;
      liveBusyRef.current = true;
      const snapshotAt = performance.now();
      refreshDictationPlaceholder();
      void transcribeAudio(
        bytesToBase64(encodeWav(samples, WHISPER_SAMPLE_RATE)),
        "audio/wav",
        buildDictationContext(),
        true,
      )
        .then((res) => {
          // A closed segment's text now comes from its clean-up pass; ignore late live replies.
          if (!res.text || seg.end !== null) return;
          seg.text = collapseRepeats(mergeOverlap(prevSegmentText(seg), res.text));
          composerRef.current?.setSegmentText(seg.id, seg.text);
        })
        .catch(() => {})
        .finally(() => {
          if (closing && recordingActiveRef.current && seg.end === null) {
            // The next segment re-hears a little of the end of this one so words on the
            // boundary are not cut in half; the overlap is removed when they are joined.
            const nextStart = Math.max(seg.start + 1, total - WHISPER_SAMPLE_RATE * SEGMENT_OVERLAP_SECONDS);
            closeSegment(recorder, seg, total);
            openSegment(seg, nextStart);
            recorder.release(nextStart);
          }
          busy = false;
          liveBusyRef.current = false;
          // Audio up to the snapshot is transcribed; anything spoken after it is still pending.
          const det = speechDetectorRef.current;
          const voiceAfter = det.state === "speaking" || (det.lastVoiceMs ?? 0) > snapshotAt;
          pendingVoiceStartRef.current = voiceAfter ? snapshotAt : null;
          refreshDictationPlaceholder();
          schedule(0);
        });
    };
    schedule(LIVE_POLL_MS);
  };

  const stopLivePreview = () => {
    if (liveTimerRef.current) clearTimeout(liveTimerRef.current);
    liveTimerRef.current = null;
  };

  const startRecording = async () => {
    try {
      speechDetectorRef.current = createSpeechDetectorState();
      segmentRef.current = { segs: [], refine: segmentRef.current.refine };
      liveBusyRef.current = false;
      pendingVoiceStartRef.current = null;
      finalizingRef.current = false;
      composerRef.current?.beginDictation();
      setDictationPlaceholder("none");
      const recorder = await startPcmRecorder({
        onLevel: (rms) => {
          if (!recordingActiveRef.current) return;
          const next = stepSpeechDetector(
            speechDetectorRef.current,
            rms,
            performance.now(),
          );
          speechDetectorRef.current = next;
          voiceLevelRef.current = voiceLevelRef.current * 0.7 + Math.min(1, rms * 14) * 0.3;
          if (next.state === "speaking" && pendingVoiceStartRef.current === null) {
            pendingVoiceStartRef.current = performance.now();
          }
          refreshDictationPlaceholder();
        },
      });
      pcmRecorderRef.current = recorder;
      recordingActiveRef.current = true;
      openSegment(null, 0); // anchored at the caret
      setRecording(true);
      startLivePreview(recorder);
    } catch (err: unknown) {
      recordingActiveRef.current = false;
      setRecording(false);
      setDictationPlaceholder("none");
      composerRef.current?.endDictation();
      setAudioHint(
        err instanceof Error
          ? `Microphone error: ${err.message}`
          : "Could not access microphone",
      );
    }
  };

  const finishRecording = () => {
    stopLivePreview();
    const recorder = pcmRecorderRef.current;
    pcmRecorderRef.current = null;
    if (!recorder) {
      setDictationPlaceholder("none");
      composerRef.current?.endDictation();
      return;
    }
    recorder.stop();
    voiceLevelRef.current = 0.5; // keep the animation lively while the last audio is transcribed
    const run = segmentRef.current;
    const open = openSegmentOf();
    if (open) closeSegment(recorder, open, recorder.sampleCount());
    // Keep spinning until the clean-up passes (this segment and any still queued) are done.
    finalizingRef.current = true;
    {
      const det = speechDetectorRef.current;
      const start = pendingVoiceStartRef.current;
      const seconds =
        start === null ? 0 : Math.max(0, (det.lastVoiceMs ?? performance.now()) - start) / 1000;
      setDictationPlaceholder("speaking", scrambleLengthForPendingSeconds(seconds));
    }
    setTranscribing(true);
    setAudioHint(null);
    void run.refine
      .catch(() => {})
      .finally(() => {
        finalizingRef.current = false;
        pendingVoiceStartRef.current = null;
        setDictationPlaceholder("none");
        composerRef.current?.endDictation();
        setTranscribing(false);
      });
  };

  const toggleRecording = async () => {
    if (recording) {
      recordingActiveRef.current = false;
      setRecording(false);
      finishRecording();
      return;
    }

    setAudioHint(null);

    // Record locally; the daemon transcribes with free local Whisper (live preview + final).
    await startRecording();
  };

  return (
    <div
      ref={chatRootRef}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[#090b10]"
    >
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
          {activeProject && parentSession && (
            <div className="flex items-center gap-2 truncate text-[11px] text-slate-500">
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
        {activeProject && <HeaderProjectBadge project={activeProject} />}
      </header>

      {/* Conversation Timeline */}
      <div
        ref={timelineRef}
        onScroll={handleTimelineScroll}
        style={{ overflowAnchor: "none" }}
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

        {activeProject &&
          !loadingEvents &&
          items.length === 0 &&
          activeSession?.externalSessionId?.startsWith("chatgpt:") && (
            <div className="mx-auto mt-14 max-w-lg rounded-xl border border-dashed bg-[#0d1117]/60 p-6 text-center">
              <Bot className="mx-auto mb-2 h-7 w-7 text-cyan-400" />
              <p className="text-xs text-slate-300">
                This ChatGPT conversation was found through the Codex app on this computer, which
                stores only its title. The messages are on chatgpt.com.
              </p>
              <p className="mt-2 text-[11px] text-slate-400">
                <a
                  href={`https://chatgpt.com/c/${activeSession.externalSessionId.slice("chatgpt:".length)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-cyan-300 hover:text-cyan-200"
                >
                  Open in ChatGPT <ExternalLink className="h-3 w-3" />
                </a>
                <span className="mx-1.5">·</span>
                To bring the full text into SMP, import your ChatGPT data export in Settings → Import.
              </p>
            </div>
          )}

        {activeProject &&
          !loadingEvents &&
          items.length === 0 &&
          !activeSession?.externalSessionId?.startsWith("chatgpt:") && (
          <div className="mx-auto mt-14 max-w-lg rounded-xl border border-dashed bg-[#0d1117]/60 p-6 text-center">
            <Bot className="mx-auto mb-2 h-7 w-7 text-cyan-400" />
            <p className="text-xs text-slate-300">
              Ready in <strong>{activeProject.name}</strong>. Send a prompt below to start coding.
            </p>
          </div>
        )}

        {(loadingOlder || hiddenCount > 0 || hasMoreBefore) && (
          <div className="flex h-8 items-center justify-center gap-2 text-[11px] text-slate-400">
            {loadingOlder ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                <span>Loading older messages…</span>
              </>
            ) : (
              <button
                type="button"
                onClick={triggerLoadOlder}
                className="rounded-md border border-slate-700/80 bg-[#0d1117] px-3 py-1 text-[11px] font-medium text-cyan-300 transition hover:border-cyan-500/60 hover:bg-slate-800/80"
              >
                {hiddenCount > 0
                  ? `Load older messages (${hiddenCount}${hasMoreBefore ? "+" : ""} hidden)`
                  : "Load older messages"}
              </button>
            )}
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
          const liveDisplay = resolveLiveActivityDisplay({
            sessionStatus: activeSession?.status,
            sessionProvider: activeSession?.provider,
            sessionUpdatedAt: activeSession?.updatedAt,
            liveActivity,
            lastSessionModel,
            selectedModelId,
            modelCatalog,
            events,
            visibleItems,
          });
          const sessionFallbackModel = liveDisplay.model;
          return (
            <>
              {visibleItems.map((item, idx) => (
                <div key={item.key} data-msg-key={item.key}>
                  <MessageItemRow
                    item={item}
                    isLastItem={idx === visibleItems.length - 1}
                    isLatestUserMessage={idx === latestUserIdx}
                    sessionRunning={activeSession?.status === "running"}
                    sessionOrigin={activeSession?.originTool}
                    sessionProvider={activeSession?.provider}
                    activeModel={sessionFallbackModel}
                    modelCatalog={modelCatalog}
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
                    onQuoteReply={handleQuoteReply}
                    onRequestRewind={
                      activeSessionId
                        ? (seq, role, text) => {
                            setRewindRevertFiles(true);
                            setRewindTarget({ seq, role, text });
                          }
                        : undefined
                    }
                    onEditUserMessage={
                      activeSessionId
                        ? (seq, text) => {
                            // Editing the latest message while the AI is still working on it
                            // cancels that run: the edit replaces it anyway.
                            const latestUser = [...items]
                              .reverse()
                              .find((it) => it.kind === "user");
                            if (
                              latestUser?.kind === "user" &&
                              latestUser.seq === seq &&
                              (activeSession?.status === "running" ||
                                activeSession?.status === "waiting_input")
                            ) {
                              void abortSession(activeSessionId);
                            }
                            setEditingQueuedItemId(null);
                            if (editingMessageSeq === null) {
                              stashedComposerRef.current = {
                                draft,
                                images: attachedImages,
                              };
                            }
                            setEditingMessageSeq(seq);
                            setAttachedImages([]);
                            loadDraftWithQuotes(text);
                            requestAnimationFrame(() => {
                              composerRef.current?.moveCaretToEnd();
                            });
                          }
                        : undefined
                    }
                  />
                </div>
              ))}
              {liveDisplay.show && (
                <LiveAiActivityRow
                  origin={activeSession?.originTool}
                  provider={liveDisplay.provider}
                  label={liveDisplay.label}
                  model={liveDisplay.model}
                  startedAt={liveDisplay.startedAt}
                  candidates={liveDisplay.candidates}
                  routing={liveDisplay.routing}
                />
              )}
            </>
          );
        })()}
        <div ref={endRef} />
      </div>

      {/* Prompt Composer */}
      {activeProject && (
        <form
          onSubmit={(e) => void handleSend(e)}
          className="shrink-0 border-t bg-[#0d1117] p-3"
        >
          {activeSession && (
            <BackgroundTaskNotices
              sessionId={activeSession.id}
              permissionMode={permissionMode}
            />
          )}
          {queuedItems.length > 0 && queuePanelVisible && activeSession && (
            <div className="mb-2 space-y-1.5">
              <div className="flex items-center justify-between px-1 text-[10px] font-medium uppercase tracking-wider text-slate-400">
                <span>Queued follow-ups ({queuedItems.length})</span>
                <span className="flex items-center gap-2 normal-case tracking-normal text-slate-500">
                  {queuedItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void mergeAllQueued()}
                      title="Combine all queued follow-ups into one message"
                      className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200 hover:bg-cyan-500/20"
                    >
                      <Merge className="h-3 w-3" />
                      Merge all
                    </button>
                  )}
                  {queuedItems.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void mergeAllAndSend()}
                      title="Merge and send now · Enter ×2"
                      className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                    >
                      <Play className="h-3 w-3 fill-current" />
                      Merge all &amp; send
                    </button>
                  )}
                  Sends automatically when current turn finishes
                </span>
              </div>
              {queuedItems.map((qItem, qIdx) => {
                const isBeingEdited = editingQueuedItemId === qItem.id;
                const expanded = isBeingEdited || expandedQueuedIds.has(qItem.id);
                const attachmentCount = qItem.images?.length ?? 0;
                const bodyText = qItem.text ? parseQuotes(qItem.text).body || "(quoted reply)" : "";
                const firstLine = bodyText.split(/\r?\n/).find((l) => l.trim()) ?? "";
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
                      {!expanded ? (
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          {attachmentCount > 0 && (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-200">
                              <Paperclip className="h-2.5 w-2.5" />
                              {attachmentCount} attachment{attachmentCount === 1 ? "" : "s"}
                            </span>
                          )}
                          <span className="min-w-0 flex-1 truncate">{firstLine}</span>
                        </div>
                      ) : (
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
                                    onClick={() =>
                                      useImageViewerStore.getState().open(
                                        (qItem.images ?? []).map((q, qi) => ({
                                          id: `${qItem.id}:${qi}`,
                                          name: q.name,
                                          dataUrl: q.dataUrl,
                                          path: q.savedPath,
                                          caption: "Queued",
                                        })),
                                        imgIdx,
                                      )
                                    }
                                    className="block h-10 w-10 cursor-zoom-in object-cover"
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
                            {parseQuotes(qItem.text).body || "(quoted reply)"}
                          </span>
                        )}
                      </div>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => toggleQueuedExpanded(qItem.id)}
                        disabled={isBeingEdited}
                        title={expanded ? "Collapse" : "Expand to see the whole message"}
                        aria-expanded={expanded}
                        className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-slate-200 disabled:opacity-40"
                      >
                        {expanded ? (
                          <ChevronDown className="h-3 w-3" />
                        ) : (
                          <ChevronRight className="h-3 w-3" />
                        )}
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
                        <Play className="h-3 w-3 fill-current" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingQueuedItemId(qItem.id);
                          loadDraftWithQuotes(qItem.text);
                          setAttachedImages(
                            (qItem.images ?? []).map((img, idx) => ({
                              id: `qimg-${qItem.id}-${idx}`,
                              name: img.name,
                              mimeType: img.mimeType,
                              dataUrl: img.dataUrl,
                              thumbnailDataUrl: img.dataUrl,
                              base64: "",
                              savedPath: img.savedPath,
                            })),
                          );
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
                            setAttachedImages([]);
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

          {editingMessageSeq !== null && (
            <div className="mb-1.5 flex items-center justify-between rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200">
              <span>
                Editing message — sending replaces this message and everything after it
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingMessageSeq(null);
                  restoreStashedComposer();
                }}
                className="rounded px-1.5 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                Cancel
              </button>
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
                  setAttachedImages([]);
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
            {pendingQuotes.length > 0 && (
              <div className="mb-2 space-y-1.5">
                {pendingQuotes.map((q, i) => (
                  <QuoteBox
                    key={`${q.seq ?? "x"}-${i}`}
                    quote={q}
                    onRemove={() =>
                      setPendingQuotes((prev) => prev.filter((_, j) => j !== i))
                    }
                  />
                ))}
              </div>
            )}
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
                      onClick={() =>
                        useImageViewerStore.getState().open(
                          attachedImages.map((a) => ({
                            id: a.id,
                            name: a.name,
                            dataUrl: a.dataUrl,
                            caption: "Attached",
                          })),
                          attachedImages.findIndex((a) => a.id === img.id),
                        )
                      }
                      className="h-16 w-16 cursor-zoom-in object-cover"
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
            <RichComposer
              ref={composerRef}
              onDictationDetach={() => dictationApiRef.current.detach()}
              onActiveFormatsChange={setActiveFormats}
              value={draft}
              onChange={setDraft}
              autoCorrect={autoCorrectSpelling}
              onPaste={handlePaste}
              placeholder={
                activeSession?.status === "running"
                  ? "Queue a follow-up message..."
                  : "Ask anything..."
              }
              onKeyDown={(e) => {
                if (e.key === "Enter" && e.ctrlKey && queuedItems.length > 0) {
                  // Ctrl+Enter with queued follow-ups: merge them all and send now
                  e.preventDefault();
                  void mergeAllAndSend();
                  return;
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  const composerEmpty =
                    !draft.trim() &&
                    attachedImages.length === 0 &&
                    editingQueuedItemId === null &&
                    editingMessageSeq === null;
                  if (composerEmpty && activeSession && queuedItems.length > 0) {
                    const now = Date.now();
                    if (now - lastQueuedAtRef.current < QUICK_SEND_WINDOW_MS) {
                      // Just queued a message: Enter again interrupts and sends it
                      // together with everything else that is queued
                      lastQueuedAtRef.current = 0;
                      lastEmptyEnterAtRef.current = 0;
                      void mergeAllAndSend();
                      return;
                    }
                    if (now - lastEmptyEnterAtRef.current < DOUBLE_ENTER_WINDOW_MS) {
                      // Queued for a while: double Enter merges everything and sends
                      lastEmptyEnterAtRef.current = 0;
                      void mergeAllAndSend();
                      return;
                    }
                    lastEmptyEnterAtRef.current = now;
                    return;
                  }
                  void handleSend();
                }
              }}
            />
            {audioHint && (
              <button
                type="button"
                onClick={() => setAudioHint(null)}
                title="Click to dismiss"
                className="mt-1.5 block max-w-full text-left text-[11px] leading-snug text-amber-300 hover:text-amber-200"
              >
                {audioHint}
              </button>
            )}
            <div className="mt-2 grid grid-cols-[1fr_auto_1fr] items-center gap-2 border-t pt-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
                <ComposerModelOverridePicker
                  value={selectedModelId}
                  catalog={modelCatalog}
                  autoModelLabel={autoModelLabel}
                  onChange={setSelectedModelId}
                  scope={modelScope}
                  onScopeChange={setModelScope}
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

              <div className="flex items-center justify-center gap-0.5">
                {MARKDOWN_TOOLS.map(({ format, label, Icon }) => (
                  <button
                    key={format}
                    type="button"
                    tabIndex={-1}
                    title={label}
                    aria-label={label}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => {
                      composerRef.current?.applyFormat(format);
                    }}
                    aria-pressed={Boolean(activeFormats[format])}
                    className={`rounded p-1 transition hover:bg-slate-800/70 ${
                      activeFormats[format]
                        ? "text-cyan-300 hover:text-cyan-200"
                        : "text-slate-600 hover:text-slate-300"
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-end gap-2">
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
                  onContextMenu={(e) => {
                    e.preventDefault();
                    usePlaceholderPrefsStore.getState().openMenu(e.clientX, e.clientY);
                  }}
                  disabled={transcribing}
                  title={recording ? "Stop recording & transcribe" : "Dictate with microphone"}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs transition ${
                    recording
                      ? "border-rose-500 bg-rose-500/20 text-rose-300 animate-pulse"
                      : "bg-[#131922] text-slate-300 hover:border-cyan-500 hover:text-white"
                  }`}
                >
                  {transcribing ? (
                    <WorkingMicIcon />
                  ) : recording ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                </button>
                {editingMessageSeq !== null ? (
                  <button
                    type="submit"
                    disabled={!draft.trim()}
                    title="Send edited message"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-40"
                  >
                    <ChevronsUp className="h-4 w-4" />
                  </button>
                ) : editingQueuedItemId ? (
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
                        aria-label="Queue follow-up message"
                        style={{ backgroundColor: "#6b7280", color: "#ffffff" }}
                        className="flex h-8 w-8 items-center justify-center rounded-full shadow-sm transition hover:brightness-110"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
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
          {...rewindBackdrop}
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
