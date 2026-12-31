import { Extension } from "@tiptap/react";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/**
 * Extra cursors for the composer. The editor's real selection stays the "main" cursor; these
 * are additional carets/ranges created with the middle mouse button (click = one caret, drag =
 * a column of carets/ranges over the dragged lines). Typing, Backspace, Delete and the arrow
 * keys then act on every cursor at once; Escape leaves multi-cursor mode.
 */
export interface CursorRange {
  from: number;
  to: number;
}

interface MultiState {
  ranges: CursorRange[];
  /** Live preview while a middle-button drag is in progress. */
  drag: CursorRange[];
}

type Meta = { set?: CursorRange[]; drag?: CursorRange[] };

export const multiCursorKey = new PluginKey<MultiState>("smpMultiCursor");

const EMPTY: MultiState = { ranges: [], drag: [] };

export function multiCursorRanges(state: EditorState): CursorRange[] {
  return multiCursorKey.getState(state)?.ranges ?? [];
}

/** Sorts, merges duplicates/overlaps and drops anything overlapping `main`. */
export function normalizeRanges(ranges: CursorRange[], main?: CursorRange): CursorRange[] {
  const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
  const out: CursorRange[] = [];
  for (const r of sorted) {
    const prev = out[out.length - 1];
    if (prev && r.from <= prev.to) {
      prev.to = Math.max(prev.to, r.to);
      continue;
    }
    out.push({ ...r });
  }
  if (!main) return out;
  return out.filter((r) => r.to < main.from || r.from > main.to);
}

function mapRanges(ranges: CursorRange[], tr: Transaction): CursorRange[] {
  return ranges.map((r) => {
    const from = tr.mapping.map(r.from, 1);
    return { from, to: Math.max(from, tr.mapping.map(r.to, -1)) };
  });
}

/** Runs `edit` over main + extra ranges (last to first) and keeps every cursor in sync. */
function applyToAll(
  view: EditorView,
  edit: (tr: Transaction, r: CursorRange) => void,
): boolean {
  const { state } = view;
  const extras = multiCursorRanges(state);
  if (extras.length === 0) return false;
  const main = { from: state.selection.from, to: state.selection.to };
  const all = [{ ...main, main: true }, ...extras.map((r) => ({ ...r, main: false }))].sort(
    (a, b) => b.from - a.from,
  );
  const tr = state.tr;
  // Highest position first, so edits never shift the not-yet-edited (lower) cursors.
  for (const item of all) edit(tr, item);
  // Original positions mapped through every step: a replaced range collapses after its new text.
  const mapped = all.map((item) => ({ pos: tr.mapping.map(item.from, 1), main: item.main }));
  const mainPos = mapped.find((m) => m.main)!.pos;
  const extrasOut = mapped.filter((m) => !m.main).map((m) => ({ from: m.pos, to: m.pos }));
  tr.setSelection(TextSelection.create(tr.doc, mainPos));
  tr.setMeta(multiCursorKey, { set: extrasOut } satisfies Meta);
  view.dispatch(tr.scrollIntoView());
  return true;
}

function typeAll(view: EditorView, text: string): boolean {
  return applyToAll(view, (tr, r) => {
    tr.insertText(text, r.from, r.to);
  });
}

function deleteAll(view: EditorView, dir: -1 | 1): boolean {
  return applyToAll(view, (tr, r) => {
    if (r.from !== r.to) {
      tr.delete(r.from, r.to);
      return;
    }
    const $p = tr.doc.resolve(r.from);
    if (dir < 0 && $p.parentOffset > 0) tr.delete(r.from - 1, r.from);
    else if (dir > 0 && $p.parentOffset < $p.parent.content.size) tr.delete(r.from, r.from + 1);
  });
}

function lineHeightOf(view: EditorView): number {
  const lh = parseFloat(getComputedStyle(view.dom).lineHeight);
  return Number.isFinite(lh) && lh > 4 ? lh : 20;
}

function moveAll(view: EditorView, key: string): boolean {
  const { state } = view;
  const extras = multiCursorRanges(state);
  if (extras.length === 0) return false;
  const step = (pos: number, collapsed: boolean, range: CursorRange): number => {
    if (key === "ArrowLeft") {
      if (!collapsed) return range.from;
      const $p = state.doc.resolve(pos);
      return $p.parentOffset > 0 ? pos - 1 : pos;
    }
    if (key === "ArrowRight") {
      if (!collapsed) return range.to;
      const $p = state.doc.resolve(pos);
      return $p.parentOffset < $p.parent.content.size ? pos + 1 : pos;
    }
    const c = view.coordsAtPos(pos);
    const dy = (key === "ArrowUp" ? -1 : 1) * lineHeightOf(view);
    const hit = view.posAtCoords({ left: c.left, top: (c.top + c.bottom) / 2 + dy });
    return hit && hit.inside >= 0 ? hit.pos : pos;
  };
  const main = { from: state.selection.from, to: state.selection.to };
  const mainPos = step(
    key === "ArrowLeft" ? main.from : key === "ArrowRight" ? main.to : state.selection.head,
    main.from === main.to,
    main,
  );
  const moved = extras.map((r) => {
    const p = step(key === "ArrowLeft" ? r.from : key === "ArrowRight" ? r.to : r.to, r.from === r.to, r);
    return { from: p, to: p };
  });
  const tr = state.tr.setSelection(TextSelection.create(state.doc, mainPos));
  tr.setMeta(multiCursorKey, { set: normalizeRanges(moved, { from: mainPos, to: mainPos }) } satisfies Meta);
  view.dispatch(tr.scrollIntoView());
  return true;
}

/** Keyboard handling; returns true when the key was consumed. Call before other key handlers. */
export function multiCursorKeyDown(view: EditorView, event: KeyboardEvent): boolean {
  const extras = multiCursorRanges(view.state);
  if (extras.length === 0) return false;
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
  let handled = false;
  if (event.key === "Escape") {
    view.dispatch(view.state.tr.setMeta(multiCursorKey, { set: [] } satisfies Meta));
    handled = true;
  } else if (plain && !event.shiftKey && event.key === "Backspace") handled = deleteAll(view, -1);
  else if (plain && !event.shiftKey && event.key === "Delete") handled = deleteAll(view, 1);
  else if (plain && !event.shiftKey && event.key.startsWith("Arrow")) handled = moveAll(view, event.key);
  else if (["Home", "End", "PageUp", "PageDown"].includes(event.key)) {
    view.dispatch(view.state.tr.setMeta(multiCursorKey, { set: [] } satisfies Meta));
  }
  if (handled) {
    event.preventDefault();
    event.stopPropagation();
  }
  return handled;
}

function overlapsAny(ranges: CursorRange[], pos: number): CursorRange | undefined {
  return ranges.find((r) => pos >= r.from && pos <= r.to);
}

/** Cursors for every line between the two points: a caret per line, or a range for a wide drag. */
function columnRanges(view: EditorView, a: { x: number; y: number }, b: { x: number; y: number }): CursorRange[] {
  const step = lineHeightOf(view);
  const top = Math.min(a.y, b.y);
  const bottom = Math.max(a.y, b.y);
  const out: CursorRange[] = [];
  for (let y = top; ; y += step) {
    const yy = Math.min(y, bottom);
    const p1 = view.posAtCoords({ left: a.x, top: yy });
    const p2 = view.posAtCoords({ left: b.x, top: yy });
    if (p1 && p2 && p1.inside >= 0 && p2.inside >= 0) {
      out.push({ from: Math.min(p1.pos, p2.pos), to: Math.max(p1.pos, p2.pos) });
    }
    if (yy >= bottom) break;
  }
  return out;
}

export const MultiCursorExtension = Extension.create({
  name: "smpMultiCursor",
  addProseMirrorPlugins() {
    return [
      new Plugin<MultiState>({
        key: multiCursorKey,
        state: {
          init: () => EMPTY,
          apply(tr, value) {
            const meta = tr.getMeta(multiCursorKey) as Meta | undefined;
            let ranges = value.ranges;
            let drag = value.drag;
            if (tr.docChanged) {
              ranges = mapRanges(ranges, tr);
              drag = mapRanges(drag, tr);
            }
            if (meta?.set) {
              ranges = meta.set;
              drag = [];
            }
            if (meta?.drag) drag = meta.drag;
            if (ranges === value.ranges && drag === value.drag) return value;
            return { ranges, drag };
          },
        },
        props: {
          decorations(state) {
            const s = multiCursorKey.getState(state);
            if (!s || (s.ranges.length === 0 && s.drag.length === 0)) return null;
            const decos: Decoration[] = [];
            for (const r of [...s.ranges, ...s.drag]) {
              if (r.from === r.to) {
                decos.push(
                  Decoration.widget(
                    r.from,
                    () => {
                      const el = document.createElement("span");
                      el.className = "smp-multi-caret";
                      return el;
                    },
                    { side: 1, key: `mc-${r.from}` },
                  ),
                );
              } else {
                decos.push(Decoration.inline(r.from, r.to, { class: "smp-multi-range" }));
              }
            }
            return DecorationSet.create(state.doc, decos);
          },
          handleTextInput(view, _from, _to, text) {
            return typeAll(view, text);
          },
          handleDOMEvents: {
            mousedown(view, event) {
              const e = event as MouseEvent;
              if (e.button !== 1) {
                // Any other click returns to a single cursor.
                if (multiCursorRanges(view.state).length > 0) {
                  view.dispatch(view.state.tr.setMeta(multiCursorKey, { set: [] } satisfies Meta));
                }
                return false;
              }
              e.preventDefault(); // no middle-click autoscroll / paste
              const start = { x: e.clientX, y: e.clientY };
              let moved = false;
              const onMove = (m: MouseEvent) => {
                if (!moved && Math.hypot(m.clientX - start.x, m.clientY - start.y) < 4) return;
                moved = true;
                const drag = columnRanges(view, start, { x: m.clientX, y: m.clientY });
                view.dispatch(view.state.tr.setMeta(multiCursorKey, { drag } satisfies Meta));
              };
              const onUp = (u: MouseEvent) => {
                window.removeEventListener("mousemove", onMove);
                window.removeEventListener("mouseup", onUp);
                const s = multiCursorKey.getState(view.state) ?? EMPTY;
                const main = { from: view.state.selection.from, to: view.state.selection.to };
                let next: CursorRange[];
                if (moved) {
                  next = normalizeRanges([...s.ranges, ...columnRanges(view, start, { x: u.clientX, y: u.clientY })], main);
                } else {
                  const hit = view.posAtCoords({ left: start.x, top: start.y });
                  if (!hit) return;
                  const existing = overlapsAny(s.ranges, hit.pos);
                  next = existing
                    ? s.ranges.filter((r) => r !== existing)
                    : normalizeRanges([...s.ranges, { from: hit.pos, to: hit.pos }], main);
                }
                view.dispatch(view.state.tr.setMeta(multiCursorKey, { set: next } satisfies Meta));
                view.focus();
              };
              window.addEventListener("mousemove", onMove);
              window.addEventListener("mouseup", onUp);
              return true;
            },
          },
        },
      }),
    ];
  },
});
