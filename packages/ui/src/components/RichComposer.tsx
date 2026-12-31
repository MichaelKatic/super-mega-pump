import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import {
  EditorContent,
  Extension,
  useEditor,
  InputRule,
  wrappingInputRule,
  type Editor,
} from "@tiptap/react";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { MultiCursorExtension, multiCursorKeyDown } from "../lib/multiCursor.js";
import { computeAutoCorrection } from "../lib/autoCorrect.js";
import {
  buildCells,
  paintCells,
  type PlaceholderAnim,
  type PlaceholderCell,
} from "../lib/placeholderAnim.js";
import {
  colorizeText,
  wipeDurationMs,
  type SegmentPhase,
} from "../lib/dictationColor.js";
import { mergeEdits } from "../lib/dictationMerge.js";
import {
  currentLook,
  pickAnimation,
  usePlaceholderPrefsStore,
} from "../store/usePlaceholderPrefsStore.js";
import { docToMarkdown, markdownToHtml } from "../lib/composerMarkdownDoc.js";
import type { MarkdownFormat } from "../lib/composerMarkdown.js";
import {
  commonPrefixLength,
  placeholderTextForState,
  SCRAMBLE_INTERVAL_MS,
  type DictationPlaceholderState,
} from "../lib/dictationFx.js";

/* ───────────────────── placeholder animation widget ───────────────────── */

interface DictationPlaceholderPluginState {
  pos: number | null;
  text: string;
  /** Per-character art (color + motion); absent for the plain "....." text. */
  cells?: PlaceholderCell[] | null;
  /** Bumped every frame so ProseMirror re-renders the widget instead of reusing its DOM. */
  frame?: number;
}

const dictationPlaceholderKey = new PluginKey<DictationPlaceholderPluginState>(
  "dictationPlaceholder",
);

/**
 * Typing "1. " starts a numbered list even after leading spaces (" 1. "), matching how
 * " > " and " * " already start a quote and a bullet list.
 */
const IndentedOrderedListRule = Extension.create({
  name: "indentedOrderedListRule",
  addInputRules() {
    return [
      wrappingInputRule({
        find: /^\s+(\d+)\.\s$/,
        type: this.editor.schema.nodes.orderedList!,
        getAttributes: (match) => ({ start: +match[1]! }),
        joinPredicate: (match, node) => node.childCount + node.attrs.start === +match[1]!,
      }),
      // After a Shift+Enter line break ("text<br>1. "): split the paragraph there and start the
      // list/quote on the new line, leaving the text above it alone.
      new InputRule({
        find: /\n[ \t]*(\d+\.|[-+*]|>)[ \t]$/,
        handler: ({ range, match, chain }) => {
          const marker = match[1]!;
          const c = chain().deleteRange(range).splitBlock();
          if (marker === ">") c.toggleBlockquote();
          else if (/^\d/.test(marker)) {
            c.toggleOrderedList();
            const start = parseInt(marker, 10);
            if (start !== 1) c.updateAttributes("orderedList", { start });
          } else c.toggleBulletList();
          c.run();
        },
      }),
    ];
  },
});

const DictationPlaceholderExtension = Extension.create({
  name: "dictationPlaceholder",
  addProseMirrorPlugins() {
    return [
      new Plugin<DictationPlaceholderPluginState>({
        key: dictationPlaceholderKey,
        state: {
          init: () => ({ pos: null, text: "" }),
          apply(tr, prev) {
            const meta = tr.getMeta(dictationPlaceholderKey) as
              | DictationPlaceholderPluginState
              | undefined;
            if (meta !== undefined) {
              if (meta.pos === null || !meta.text) {
                return { pos: null, text: "", cells: null, frame: 0 };
              }
              return {
                pos: Math.max(0, Math.min(meta.pos, tr.doc.content.size)),
                text: meta.text,
                cells: meta.cells ?? null,
                frame: meta.frame ?? 0,
              };
            }
            if (prev.pos !== null && tr.docChanged) {
              const mapped = tr.mapping.map(prev.pos, 1);
              return {
                pos: Math.max(0, Math.min(mapped, tr.doc.content.size)),
                text: prev.text,
                cells: prev.cells ?? null,
                frame: prev.frame ?? 0,
              };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            const pluginState = dictationPlaceholderKey.getState(state);
            if (!pluginState || pluginState.pos === null || !pluginState.text) {
              return DecorationSet.empty;
            }
            const { pos, text, cells, frame } = pluginState;
            const before = state.doc.textBetween(Math.max(0, pos - 1), pos);
            const needsLead = Boolean(before) && !/\s/.test(before);
            const display = needsLead ? ` ${text}` : text;
            const widget = Decoration.widget(
              pos,
              () => {
                const span = document.createElement("span");
                span.className = "smp-dictation-placeholder";
                span.setAttribute("aria-hidden", "true");
                span.setAttribute("contenteditable", "false");
                if (cells) {
                  if (needsLead) span.style.marginLeft = "1ch";
                  paintCells(span, cells);
                } else {
                  span.textContent = display;
                }
                return span;
              },
              { side: 1, key: `dictation-placeholder:${display}:${frame ?? 0}` },
            );
            return DecorationSet.create(state.doc, [widget]);
          },
        },
      }),
    ];
  },
});

/* ───────────────────────── dictated segments ───────────────────────── */

/**
 * A stretch of dictated text that the transcriber owns and keeps updating. Its range is tracked
 * through every edit, so the user can type, delete or paste inside it and later transcripts are
 * merged with those edits instead of overwriting them.
 */
interface DictSeg {
  id: number;
  /** Segments of one stream follow each other; a new stream starts when the user moves the caret. */
  stream: number;
  from: number;
  to: number;
  /** What dictation last wrote here (the user's edits are the difference from this). */
  base: string;
  phase: SegmentPhase;
  wipeAt: number | null;
  /** Column of the segment's first character within its stream, for the gradient. */
  column: number;
}

interface SegPluginState {
  segs: DictSeg[];
}

const dictationSegsKey = new PluginKey<SegPluginState>("dictationSegs");

const DictationSegmentsExtension = Extension.create<{
  getDecorations: (state: EditorState, segs: DictSeg[]) => DecorationSet | null;
}>({
  name: "dictationSegments",
  addOptions() {
    return { getDecorations: () => null };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin<SegPluginState>({
        key: dictationSegsKey,
        state: {
          init: () => ({ segs: [] }),
          apply(tr, prev) {
            const meta = tr.getMeta(dictationSegsKey) as SegPluginState | undefined;
            if (meta !== undefined) return meta;
            if (prev.segs.length > 0 && tr.docChanged) {
              return {
                segs: prev.segs.map((s) => {
                  const from = tr.mapping.map(s.from, 1);
                  return { ...s, from, to: Math.max(from, tr.mapping.map(s.to, 1)) };
                }),
              };
            }
            return prev;
          },
        },
        props: {
          decorations: (state) =>
            opts.getDecorations(state, dictationSegsKey.getState(state)?.segs ?? []),
        },
      }),
    ];
  },
});

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface RichComposerHandle {
  focus: () => void;
  /** The editable DOM element (for paste routing / containment checks). */
  dom: () => HTMLElement | null;
  /** Insert text at the caret (replacing the selection). */
  insertText: (text: string) => void;
  /** Append `text` as a blockquote at the end of the draft, with the caret on a new line below it. */
  insertQuote: (text: string) => void;
  /**
   * Start a segment of dictated text. With `afterId` it continues right after that segment;
   * without, it starts at the caret (a new stream). Returns its id.
   */
  createSegment: (afterId: number | null) => number;
  /**
   * Set a segment's transcript. Words the user has since added stay, words they removed stay
   * removed. Returns false when the segment no longer exists (text was sent or cleared).
   */
  setSegmentText: (id: number, text: string) => boolean;
  /** The segment's text is final: wipe its gradient back to the normal text color. */
  lockSegment: (id: number) => void;
  /** Show or hide the dictation activity animation after the newest dictated text. */
  dictationPlaceholder: (
    state: DictationPlaceholderState,
    length?: number,
    amp?: number,
  ) => void;
  /** Recording started: pick this take's animation. */
  beginDictation: () => void;
  /** Recording ended. */
  endDictation: () => void;
  /** Current markdown when dictated text is still being updated, else null. */
  flushDictation: () => string | null;
  moveCaretToEnd: () => void;
  applyFormat: (format: MarkdownFormat) => void;
}

interface Props {
  /** Markdown source of the draft. */
  value: string;
  onChange: (markdown: string) => void;
  placeholder: string;
  autoCorrect: boolean;
  onKeyDown: (event: KeyboardEvent) => void;
  onPaste: (event: ClipboardEvent) => void;
  /**
   * While recording, the user moved the caret away from the dictated text (or the box was
   * cleared). Audio from this moment on belongs at the new position.
   */
  onDictationDetach?: () => void;
  /** Which formats are on at the caret (or selection); fires only when that changes. */
  onActiveFormatsChange?: (active: Partial<Record<MarkdownFormat, boolean>>) => void;
}

export const RichComposer = forwardRef<RichComposerHandle, Props>(
  ({ value, onChange, placeholder, autoCorrect, onKeyDown, onPaste, onDictationDetach, onActiveFormatsChange }, ref) => {
    const lastEmitted = useRef(value);
    const propsRef = useRef({ onChange, onKeyDown, onPaste, autoCorrect, placeholder, onDictationDetach, onActiveFormatsChange });
    propsRef.current = { onChange, onKeyDown, onPaste, autoCorrect, placeholder, onDictationDetach, onActiveFormatsChange };
    const lastFormatsRef = useRef("");
    const programmatic = useRef(false);
    const placeholderStateRef = useRef<DictationPlaceholderState>("none");
    const scrambleTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const placeholderLengthRef = useRef<number | undefined>(undefined);
    const placeholderAmpRef = useRef(0.8);
    const placeholderAnimRef = useRef<PlaceholderAnim | null>(null);
    const placeholderFrameRef = useRef(0);
    const placeholderClockRef = useRef({ t: 0, last: 0 });
    const artLenRef = useRef(0);
    const artShrinkTickRef = useRef(0);
    // Dictated segments
    const segIdRef = useRef(0);
    const streamRef = useRef(0);
    const activeStreamRef = useRef<number | null>(null);
    const recordingRef = useRef(false);
    const detachSentRef = useRef(false);
    const colorLoopRef = useRef<number | null>(null);
    // Dictation keeps the box scrolled to the newest text unless the user scrolled up.
    const stickToBottomRef = useRef(true);
    const scrollQueuedRef = useRef(false);

    function emitDraft(ed: Editor): void {
      const md = docToMarkdown(ed.getJSON());
      if (md === lastEmitted.current) return;
      lastEmitted.current = md;
      propsRef.current.onChange(md);
    }

    function scrollerOf(ed: Editor | null): HTMLElement | null {
      return (ed?.view.dom.closest(".smp-composer") as HTMLElement | null) ?? null;
    }

    function keepAtBottom(): void {
      if (!stickToBottomRef.current || scrollQueuedRef.current) return;
      scrollQueuedRef.current = true;
      requestAnimationFrame(() => {
        scrollQueuedRef.current = false;
        const el = scrollerOf(editorRef.current);
        if (el && stickToBottomRef.current) el.scrollTop = el.scrollHeight;
      });
    }

    function getSegs(ed: Editor): DictSeg[] {
      return dictationSegsKey.getState(ed.state)?.segs ?? [];
    }

    function setSegsMeta(ed: Editor, segs: DictSeg[]): void {
      ed.view.dispatch(
        ed.state.tr.setMeta(dictationSegsKey, { segs }).setMeta("addToHistory", false),
      );
    }

    /** The newest segment of the stream that new dictation continues. */
    function activeTail(ed: Editor): DictSeg | null {
      const stream = activeStreamRef.current;
      if (stream === null) return null;
      const mine = getSegs(ed).filter((s) => s.stream === stream);
      return mine[mine.length - 1] ?? null;
    }

    function stopScrambleTimer(): void {
      if (scrambleTimerRef.current !== null) {
        clearInterval(scrambleTimerRef.current);
        scrambleTimerRef.current = null;
      }
    }

    /* ─────────────── segment lifecycle ─────────────── */

    function ensureColorLoop(): void {
      if (colorLoopRef.current !== null) return;
      let last = 0;
      const frame = (now: number) => {
        colorLoopRef.current = null;
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) return;
        const segs = getSegs(ed);
        const provisional = segs.some((s) => s.phase !== "locked");
        if (!provisional && !recordingRef.current) {
          if (segs.length > 0) setSegsMeta(ed, []);
          return;
        }
        if (now - last >= 33) {
          last = now;
          const t = performance.now();
          let changed = false;
          const next = segs.map((s) => {
            if (s.phase === "wiping" && s.wipeAt !== null && t - s.wipeAt >= wipeDurationMs(s.to - s.from)) {
              changed = true;
              return { ...s, phase: "locked" as SegmentPhase };
            }
            return s;
          });
          // Finished segments are only kept while something may still continue after them.
          const tails = new Map<number, number>();
          for (const s of next) tails.set(s.stream, s.id);
          const kept = next.filter((s) => s.phase !== "locked" || tails.get(s.stream) === s.id);
          if (kept.length !== next.length) changed = true;
          if (provisional) {
            // A transaction (even without changes) re-evaluates the color decorations.
            ed.view.dispatch(
              ed.state.tr
                .setMeta(dictationSegsKey, { segs: changed ? kept : segs })
                .setMeta("addToHistory", false),
            );
          } else if (changed) {
            setSegsMeta(ed, kept);
          }
        }
        colorLoopRef.current = requestAnimationFrame(frame);
      };
      colorLoopRef.current = requestAnimationFrame(frame);
    }

    const colorDecorationsRef = useRef<(state: EditorState, segs: DictSeg[]) => DecorationSet | null>(
      () => null,
    );
    colorDecorationsRef.current = (state, segs) => {
      if (segs.length === 0) return null;
      const prefs = usePlaceholderPrefsStore.getState();
      if (prefs.mode !== "animated") return null;
      const look = currentLook();
      const t = placeholderClockRef.current.t;
      const now = performance.now();
      const decos: Decoration[] = [];
      for (const s of segs) {
        if (s.phase === "locked" || s.to <= s.from) continue;
        const text = state.doc.textBetween(s.from, s.to);
        for (const r of colorizeText({
          text,
          phase: s.phase,
          wipeAt: s.wipeAt,
          baseColumn: s.column,
          look,
          t,
          now,
        })) {
          decos.push(Decoration.inline(s.from + r.start, s.from + r.end, { style: `color:${r.color}` }));
        }
      }
      return decos.length > 0 ? DecorationSet.create(state.doc, decos) : null;
    };

    function createSegment(afterId: number | null): number {
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return -1;
      const segs = getSegs(ed);
      const prev = afterId !== null ? segs.find((s) => s.id === afterId) : undefined;
      const pos = prev ? prev.to : ed.state.selection.to;
      const stream = prev ? prev.stream : ++streamRef.current;
      const column = prev ? prev.column + (prev.to - prev.from) + 1 : 0;
      const id = ++segIdRef.current;
      setSegsMeta(ed, [
        ...segs,
        { id, stream, from: pos, to: pos, base: "", phase: "live", wipeAt: null, column },
      ]);
      activeStreamRef.current = stream;
      detachSentRef.current = false;
      ensureColorLoop();
      return id;
    }

    function setSegmentText(id: number, text: string): boolean {
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return false;
      const segs = getSegs(ed);
      const seg = segs.find((s) => s.id === id);
      if (!seg) return false;
      const clean = text.trim();
      const current = ed.state.doc.textBetween(seg.from, seg.to);
      const merged = mergeEdits(seg.base, current, clean);

      if (merged === current) {
        if (seg.base !== clean) setSegsMeta(ed, segs.map((s) => (s.id === id ? { ...s, base: clean } : s)));
        return true;
      }

      const tr = ed.state.tr.setMeta("addToHistory", false);
      let from = seg.from;
      if (current === "") {
        // First words of a segment: separate from whatever precedes them.
        const before = ed.state.doc.textBetween(Math.max(0, seg.from - 1), seg.from);
        const lead = before && !/\s/.test(before) ? " " : "";
        tr.insertText(lead + merged, seg.from, seg.to);
        from = seg.from + lead.length;
      } else {
        // Replace only the part that changed so the caret and the user's other edits stay put.
        const p = commonPrefixLength(current, merged);
        const curRest = current.slice(p);
        const mergedRest = merged.slice(p);
        let s = 0;
        const limit = Math.min(curRest.length, mergedRest.length);
        while (
          s < limit &&
          curRest.charCodeAt(curRest.length - 1 - s) === mergedRest.charCodeAt(mergedRest.length - 1 - s)
        ) {
          s++;
        }
        tr.insertText(
          mergedRest.slice(0, mergedRest.length - s),
          seg.from + p,
          seg.to - s,
        );
      }
      const to = from + merged.length;
      const mapped = segs.map((s) => {
        if (s.id === id) return { ...s, from, to, base: clean };
        const f = tr.mapping.map(s.from, 1);
        return { ...s, from: f, to: Math.max(f, tr.mapping.map(s.to, 1)) };
      });
      tr.setMeta(dictationSegsKey, { segs: mapped });
      programmatic.current = true;
      try {
        ed.view.dispatch(tr);
      } finally {
        programmatic.current = false;
      }
      emitDraft(ed);
      keepAtBottom();
      return true;
    }

    function lockSegment(id: number): void {
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed) return;
      const segs = getSegs(ed);
      const seg = segs.find((s) => s.id === id);
      if (!seg || seg.phase !== "live") return;
      const empty = seg.to <= seg.from;
      setSegsMeta(
        ed,
        segs.map((s) =>
          s.id === id
            ? { ...s, phase: empty ? "locked" : "wiping", wipeAt: empty ? null : performance.now() }
            : s,
        ),
      );
      ensureColorLoop();
    }

    function resetDictation(ed: Editor | null): void {
      if (!ed || ed.isDestroyed) return;
      if (getSegs(ed).length > 0) setSegsMeta(ed, []);
      activeStreamRef.current = null;
      if (recordingRef.current && !detachSentRef.current) {
        detachSentRef.current = true;
        propsRef.current.onDictationDetach?.();
      }
    }

    /* ─────────────── placeholder animation ─────────────── */

    function setPlaceholderWidget(
      ed: Editor,
      pos: number | null,
      text: string,
      cells?: PlaceholderCell[],
    ): void {
      if (ed.isDestroyed) return;
      const cur = dictationPlaceholderKey.getState(ed.state);
      if (!cells && cur && cur.pos === pos && cur.text === text && !cur.cells) return;
      keepAtBottom();
      const tr = ed.state.tr
        .setMeta(dictationPlaceholderKey, {
          pos,
          text,
          cells: cells ?? null,
          frame: ++placeholderFrameRef.current,
        })
        .setMeta("addToHistory", false);
      ed.view.dispatch(tr);
    }

    function renderPlaceholder(ed: Editor): void {
      stopScrambleTimer();
      const state = placeholderStateRef.current;
      if (state === "none") {
        setPlaceholderWidget(ed, null, "");
        return;
      }
      const reduced = prefersReducedMotion();
      const update = () => {
        const current = editorRef.current;
        if (!current || current.isDestroyed) {
          stopScrambleTimer();
          return;
        }
        const curState = placeholderStateRef.current;
        if (curState === "none") {
          stopScrambleTimer();
          setPlaceholderWidget(current, null, "");
          return;
        }
        // "No animation": only the dictated words appear, never a placeholder.
        if (usePlaceholderPrefsStore.getState().mode === "none") {
          setPlaceholderWidget(current, null, "");
          return;
        }
        // The animation sits after the newest dictated text, in the same gradient columns.
        const tail = activeTail(current);
        const pos = tail ? tail.to : current.state.selection.to;
        const typed = tail ? tail.column + (tail.to - tail.from) : 0;
        if (curState === "speaking" && !reduced) {
          if (!placeholderAnimRef.current) placeholderAnimRef.current = pickAnimation();
          const anim = placeholderAnimRef.current;
          if (anim) {
            // Length follows the audio still waiting to be transcribed. It grows quickly and
            // shrinks slowly so the end of the line does not jitter as results come back.
            const wanted = Math.max(4, placeholderLengthRef.current ?? 8);
            if (artLenRef.current === 0) artLenRef.current = wanted;
            else if (wanted > artLenRef.current) artLenRef.current = Math.min(wanted, artLenRef.current + 2);
            else if (wanted < artLenRef.current && ++artShrinkTickRef.current % 4 === 0) artLenRef.current -= 1;
            // Voice-reactive: the clock runs faster and the art rises with the microphone level.
            const prefs = usePlaceholderPrefsStore.getState();
            const nowMs = performance.now();
            const clock = placeholderClockRef.current;
            const dt = clock.last ? Math.min(0.1, (nowMs - clock.last) / 1000) : 0;
            clock.last = nowMs;
            const level = Math.max(0.05, Math.min(1, placeholderAmpRef.current));
            clock.t += dt * (prefs.voiceReactive ? 0.25 + 2.2 * level : 1);
            const cells = buildCells(anim, currentLook(), {
              t: clock.t,
              n: typed + artLenRef.current,
              amp: prefs.voiceReactive ? level : 0.85,
              from: typed,
            });
            setPlaceholderWidget(current, pos, cells.map((c) => c.ch).join(""), cells);
            return;
          }
        }
        const text = placeholderTextForState(curState === "speaking" ? "paused" : curState, {
          reducedMotion: reduced,
        });
        setPlaceholderWidget(current, pos, text);
      };
      update();
      if (state === "speaking" && !reduced) {
        scrambleTimerRef.current = setInterval(update, Math.min(SCRAMBLE_INTERVAL_MS, 40));
      }
    }

    /* ─────────────── editor ─────────────── */

    const editor = useEditor({
      extensions: [
        StarterKit.configure({
          heading: false,
          horizontalRule: false,
          strike: false,
          link: false,
          underline: false,
        }),
        Placeholder.configure({ placeholder: () => propsRef.current.placeholder }),
        IndentedOrderedListRule,
        MultiCursorExtension,
        DictationPlaceholderExtension,
        DictationSegmentsExtension.configure({
          getDecorations: (state, segs) => colorDecorationsRef.current(state, segs),
        }),
      ],
      content: markdownToHtml(value),
      editorProps: {
        attributes: {
          class: "smp-composer-editor",
          spellcheck: "true",
        },
        handleKeyDown: (view, event) => {
          if (multiCursorKeyDown(view, event)) return true;
          if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) {
            // In a list: Tab indents the selected items, Shift+Tab outdents them (and at the
            // base level removes the bullet/number). Never let Tab move focus out of a list.
            const ed = editorRef.current;
            if (ed?.isActive("listItem")) {
              if (event.shiftKey) ed.commands.liftListItem("listItem");
              else ed.commands.sinkListItem("listItem");
              return true;
            }
          }
          if (
            event.key === "Enter" &&
            event.shiftKey &&
            !event.ctrlKey &&
            !event.altKey
          ) {
            // Shift+Enter: continue a list item, otherwise a plain line break
            const ed = editorRef.current;
            if (ed?.isActive("bulletList") || ed?.isActive("orderedList")) {
              const handled = ed.commands.first(({ commands }) => [
                () => commands.splitListItem("listItem"),
                () => commands.liftListItem("listItem"),
              ]);
              if (handled) return true;
            }
            return false; // default Shift+Enter = hard break
          }
          propsRef.current.onKeyDown(event);
          return event.defaultPrevented;
        },
        handlePaste: (_view, event) => {
          propsRef.current.onPaste(event);
          return event.defaultPrevented;
        },
        handleTextInput: (_view, _from, _to, text) => {
          if (propsRef.current.autoCorrect && text.length === 1) {
            window.setTimeout(() => runAutoCorrect(text), 0);
          }
          return false;
        },
        handleDOMEvents: {
          contextmenu: (_view, event) => {
            const target = event.target as HTMLElement | null;
            if (!target?.closest?.(".smp-dictation-placeholder")) return false;
            event.preventDefault();
            usePlaceholderPrefsStore.getState().openMenu(event.clientX, event.clientY);
            return true;
          },
        },
      },
      onTransaction: ({ editor: ed }) => {
        const cb = propsRef.current.onActiveFormatsChange;
        if (!cb) return;
        const active: Partial<Record<MarkdownFormat, boolean>> = {
          bold: ed.isActive("bold"),
          italic: ed.isActive("italic"),
          code: ed.isActive("code"),
          quote: ed.isActive("blockquote"),
          bullet: ed.isActive("bulletList"),
          numbered: ed.isActive("orderedList"),
        };
        const key = JSON.stringify(active);
        if (key === lastFormatsRef.current) return;
        lastFormatsRef.current = key;
        cb(active);
      },
      onUpdate: ({ editor: ed }) => {
        const md = docToMarkdown(ed.getJSON());
        lastEmitted.current = md;
        propsRef.current.onChange(md);
      },
      onSelectionUpdate: ({ editor: ed }) => {
        // While recording, moving the caret out of the dictated text re-targets later audio.
        if (programmatic.current || !recordingRef.current || detachSentRef.current) return;
        const stream = activeStreamRef.current;
        if (stream === null) return;
        const mine = getSegs(ed).filter((s) => s.stream === stream);
        if (mine.length === 0) return;
        const regionFrom = Math.min(...mine.map((s) => s.from));
        const regionTo = Math.max(...mine.map((s) => s.to));
        const { from, to } = ed.state.selection;
        if (from < regionFrom || to > regionTo) {
          detachSentRef.current = true;
          propsRef.current.onDictationDetach?.();
        }
      },
    });

    const editorRef = useRef<Editor | null>(null);
    editorRef.current = editor;

    function runAutoCorrect(typed: string): void {
      const ed = editorRef.current;
      if (!ed) return;
      const { from, empty, $from } = ed.state.selection;
      if (!empty) return;
      const parentStart = from - $from.parentOffset;
      const blockText = ed.state.doc.textBetween(
        parentStart,
        from - 1,
        "\n",
        "\n",
      );
      const hit = computeAutoCorrection(blockText, typed);
      if (!hit) return;
      const absStart = parentStart + hit.start;
      const absEnd = parentStart + hit.end;
      // Only valid if no non-text nodes shifted offsets
      if (ed.state.doc.textBetween(absStart, absEnd) !== blockText.slice(hit.start, hit.end)) {
        return;
      }
      programmatic.current = true;
      ed.chain()
        .insertContentAt({ from: absStart, to: absEnd }, hit.fix)
        .setTextSelection(from + (hit.fix.length - (hit.end - hit.start)))
        .run();
      programmatic.current = false;
    }

    // Track whether the user has scrolled away from the bottom of the box.
    useEffect(() => {
      const el = scrollerOf(editor);
      if (!el) return;
      const onScroll = () => {
        stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
      };
      el.addEventListener("scroll", onScroll, { passive: true });
      return () => el.removeEventListener("scroll", onScroll);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editor]);

    // Stop any running animation timers on unmount
    useEffect(() => {
      return () => {
        stopScrambleTimer();
        if (colorLoopRef.current !== null) cancelAnimationFrame(colorLoopRef.current);
        recordingRef.current = false;
        placeholderStateRef.current = "none";
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // External draft changes (clear after send, restore, edit) -> editor
    useEffect(() => {
      if (!editor || value === lastEmitted.current) return;
      lastEmitted.current = value;
      programmatic.current = true;
      editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
      programmatic.current = false;
      resetDictation(editor);
      editor.commands.focus("end", { scrollIntoView: false });
    }, [value, editor]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => editorRef.current?.commands.focus(),
        dom: () => editorRef.current?.view.dom ?? null,
        moveCaretToEnd: () => {
          editorRef.current?.commands.focus("end");
        },
        insertText: (text) => {
          editorRef.current?.chain().focus().insertContent(text).run();
        },
        insertQuote: (text) => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          const lines = text
            .replace(/\r\n?/g, "\n")
            .replace(/^\n+|\n+$/g, "")
            .split("\n");
          if (lines.every((l) => !l.trim())) return;
          const paragraphs = lines.map((line) =>
            line.trim()
              ? { type: "paragraph", content: [{ type: "text", text: line }] }
              : { type: "paragraph" },
          );
          const docEmpty = ed.state.doc.textContent.trim().length === 0;
          const chain = ed.chain().focus("end");
          if (docEmpty) chain.clearContent();
          chain
            .insertContent([{ type: "blockquote", content: paragraphs }, { type: "paragraph" }])
            .focus("end")
            .run();
        },
        flushDictation: () => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return null;
          const active = recordingRef.current || getSegs(ed).some((s) => s.phase !== "locked");
          return active ? docToMarkdown(ed.getJSON()) : null;
        },
        beginDictation: () => {
          recordingRef.current = true;
          detachSentRef.current = false;
          activeStreamRef.current = null;
          stickToBottomRef.current = true;
          // A different random animation for every recording.
          placeholderAnimRef.current = pickAnimation();
          artLenRef.current = 0;
          placeholderClockRef.current = { t: 0, last: 0 };
          ensureColorLoop();
        },
        endDictation: () => {
          recordingRef.current = false;
          ensureColorLoop();
        },
        createSegment,
        setSegmentText,
        lockSegment,
        dictationPlaceholder: (state, length, amp) => {
          placeholderLengthRef.current = length;
          if (amp !== undefined) placeholderAmpRef.current = amp;
          if (placeholderStateRef.current === state) return;
          placeholderStateRef.current = state;
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          renderPlaceholder(ed);
        },
        applyFormat: (format) => {
          const chain = editorRef.current?.chain().focus();
          if (!chain) return;
          switch (format) {
            case "bold":
              chain.toggleBold().run();
              break;
            case "italic":
              chain.toggleItalic().run();
              break;
            case "code":
              chain.toggleCode().run();
              break;
            case "quote":
              chain.toggleBlockquote().run();
              break;
            case "bullet":
              chain.toggleBulletList().run();
              break;
            case "numbered":
              chain.toggleOrderedList().run();
              break;
          }
        },
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );

    return (
      <EditorContent editor={editor} className="smp-composer max-h-40 overflow-y-auto" />
    );
  },
);
