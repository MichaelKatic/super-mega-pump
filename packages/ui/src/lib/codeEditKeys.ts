import type React from "react";
import {
  deleteLines,
  detectIndentUnit,
  duplicateLines,
  insertLine,
  moveLines,
  onBackspace,
  onEnter,
  onTab,
  onTypeChar,
  smartHome,
  toggleComment,
  type Edit,
} from "./codeEdit.js";

/**
 * Applies an edit to a textarea through the browser's editing pipeline so the native undo
 * stack keeps working (a plain `value = ...` assignment would wipe it), then restores the
 * selection. React's onChange fires from the resulting input event.
 */
export function applyEdit(ta: HTMLTextAreaElement, edit: Edit): void {
  if (edit.text !== "" || edit.to > edit.from) {
    ta.focus();
    ta.setSelectionRange(edit.from, edit.to);
    const ok =
      edit.text === ""
        ? document.execCommand("delete")
        : document.execCommand("insertText", false, edit.text);
    if (!ok) {
      ta.setRangeText(edit.text, edit.from, edit.to, "end");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  ta.setSelectionRange(edit.selStart, edit.selEnd);
}

/** File extension (lowercase, no dot) used to pick language-specific behavior. */
export function langOfPath(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? "";
  return base.includes(".") ? base.split(".").pop()!.toLowerCase() : "";
}

/**
 * Code-editor key handling for a plain textarea: auto-indent, block indent, auto-closing
 * pairs, comment toggle and line operations. Returns true when the key was handled.
 */
export function handleCodeKey(e: React.KeyboardEvent<HTMLTextAreaElement>, lang: string): boolean {
  if (e.nativeEvent.isComposing) return false;
  const ta = e.currentTarget;
  if (ta.readOnly) return false;
  const mod = e.ctrlKey || e.metaKey;
  const state = { value: ta.value, start: ta.selectionStart, end: ta.selectionEnd };
  const unit = detectIndentUnit(state.value);
  const key = e.key;

  let edit: Edit | null = null;
  if (key === "Tab" && !mod && !e.altKey) {
    edit = onTab(state, e.shiftKey, unit);
  } else if (key === "Enter" && !e.altKey) {
    edit = mod ? insertLine(state, e.shiftKey, lang, unit) : onEnter(state, lang, unit);
  } else if (key === "Backspace" && !mod && !e.altKey && !e.shiftKey) {
    edit = onBackspace(state, unit);
  } else if (key === "/" && mod && !e.altKey) {
    edit = toggleComment(state, lang);
    if (!edit) return false;
  } else if ((key === "ArrowUp" || key === "ArrowDown") && e.altKey && !mod) {
    const dir = key === "ArrowUp" ? -1 : 1;
    edit = e.shiftKey ? duplicateLines(state, dir) : moveLines(state, dir);
  } else if (key.toLowerCase() === "k" && mod && e.shiftKey) {
    edit = deleteLines(state);
  } else if (key === "Home" && !mod && !e.shiftKey && !e.altKey) {
    edit = smartHome(state);
  } else if (key.length === 1 && !mod && !e.altKey) {
    edit = onTypeChar(state, key, lang, unit);
  }

  if (!edit) {
    // Tab must never leave the editor, even when there is nothing to do.
    if (key === "Tab" && !mod && !e.altKey) e.preventDefault();
    return key === "Tab";
  }
  e.preventDefault();
  applyEdit(ta, edit);
  return true;
}
