import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Placeholder from "@tiptap/extension-placeholder";
import { computeAutoCorrection } from "../lib/autoCorrect.js";
import { docToMarkdown, markdownToHtml } from "../lib/composerMarkdownDoc.js";
import type { MarkdownFormat } from "../lib/composerMarkdown.js";

export interface RichComposerHandle {
  focus: () => void;
  /** The editable DOM element (for paste routing / containment checks). */
  dom: () => HTMLElement | null;
  /** Insert text at the caret (replacing the selection). */
  insertText: (text: string) => void;
  /**
   * Dictation: replace the previous interim slice (if any) with `text` and
   * remember the new slice. Pass final=true to commit it.
   */
  dictate: (text: string, final: boolean) => void;
  /** Forget any interim dictation slice (the user edited or moved the caret). */
  lockDictation: () => void;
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
}

export const RichComposer = forwardRef<RichComposerHandle, Props>(
  ({ value, onChange, placeholder, autoCorrect, onKeyDown, onPaste }, ref) => {
    const lastEmitted = useRef(value);
    const interim = useRef<{ from: number; to: number } | null>(null);
    const propsRef = useRef({ onChange, onKeyDown, onPaste, autoCorrect, placeholder });
    propsRef.current = { onChange, onKeyDown, onPaste, autoCorrect, placeholder };
    const programmatic = useRef(false);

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
      ],
      content: markdownToHtml(value),
      editorProps: {
        attributes: {
          class: "smp-composer-editor",
          spellcheck: "true",
        },
        handleKeyDown: (view, event) => {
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
          mousedown: () => {
            interim.current = null;
            return false;
          },
        },
      },
      onUpdate: ({ editor: ed }) => {
        if (!programmatic.current) interim.current = null;
        const md = docToMarkdown(ed.getJSON());
        lastEmitted.current = md;
        propsRef.current.onChange(md);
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

    // External draft changes (clear after send, restore, edit) -> editor
    useEffect(() => {
      if (!editor || value === lastEmitted.current) return;
      lastEmitted.current = value;
      interim.current = null;
      programmatic.current = true;
      editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
      programmatic.current = false;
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
        lockDictation: () => {
          interim.current = null;
        },
        dictate: (text, final) => {
          const ed = editorRef.current;
          if (!ed) return;
          const range = interim.current ?? {
            from: ed.state.selection.from,
            to: ed.state.selection.to,
          };
          const before = ed.state.doc.textBetween(
            Math.max(0, range.from - 1),
            range.from,
          );
          const lead = text && before && !/\s/.test(before) ? " " : "";
          const out = text ? lead + text : "";
          programmatic.current = true;
          ed.chain()
            .insertContentAt({ from: range.from, to: range.to }, out || "")
            .run();
          programmatic.current = false;
          const end = range.from + out.length;
          interim.current = final || !out ? null : { from: range.from, to: end };
          if (final) ed.commands.setTextSelection(end);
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
      [],
    );

    return (
      <EditorContent editor={editor} className="smp-composer max-h-40 overflow-y-auto" />
    );
  },
);
