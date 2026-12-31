import React, { memo, useEffect, useMemo, useRef } from "react";
import { ChevronDown, ChevronUp, CaseSensitive, Replace, X } from "lucide-react";
import { findMatches, type Edit } from "../lib/codeEdit.js";

export interface FindState {
  open: boolean;
  showReplace: boolean;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  /** Index into the match list of the match that is current. */
  current: number;
}

export const INITIAL_FIND: FindState = {
  open: false,
  showReplace: false,
  query: "",
  replacement: "",
  caseSensitive: false,
  current: 0,
};

export function useMatches(value: string, f: FindState): number[] {
  return useMemo(
    () => (f.open ? findMatches(value, f.query, f.caseSensitive) : []),
    [value, f.open, f.query, f.caseSensitive],
  );
}

/** Invisible copy of the text that paints match backgrounds behind the highlighted code. */
export const FindMarks: React.FC<{
  value: string;
  matches: number[];
  length: number;
  current: number;
  lineHeightPx: number;
}> = memo(({ value, matches, length, current, lineHeightPx }) => {
  const parts = useMemo(() => {
    const out: React.ReactNode[] = [];
    let last = 0;
    matches.forEach((m, i) => {
      out.push(value.slice(last, m));
      out.push(
        <mark key={i} className={i === current ? "smp-find-current" : "smp-find-match"}>
          {value.slice(m, m + length)}
        </mark>,
      );
      last = m + length;
    });
    out.push(value.slice(last));
    return out;
  }, [value, matches, length, current]);
  return (
    <pre
      aria-hidden
      className="pointer-events-none absolute inset-0 m-0 overflow-hidden whitespace-pre px-4 py-3 font-mono text-[12px] text-transparent"
      style={{ lineHeight: `${lineHeightPx}px`, tabSize: 4 }}
    >
      {parts}
    </pre>
  );
});

const INPUT =
  "min-w-0 flex-1 rounded border border-slate-700 bg-[#090b10] px-2 py-0.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500/60";
const BTN = "rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white disabled:opacity-40";

export const CodeFindBar: React.FC<{
  value: string;
  find: FindState;
  matches: number[];
  setFind: (patch: Partial<FindState>) => void;
  /** Move the editor to a match (select + scroll). */
  onJump: (pos: number, length: number) => void;
  onReplace: (edit: Edit) => void;
  onClose: () => void;
}> = ({ value, find, matches, setFind, onJump, onReplace, onClose }) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const count = matches.length;
  const len = find.query.length;

  useEffect(() => {
    if (find.open) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [find.open]);

  if (!find.open) return null;

  const go = (delta: number) => {
    if (count === 0) return;
    const next = (find.current + delta + count) % count;
    setFind({ current: next });
    onJump(matches[next]!, len);
  };
  const replaceCurrent = () => {
    const pos = matches[Math.min(find.current, count - 1)];
    if (pos === undefined) return;
    onReplace({ from: pos, to: pos + len, text: find.replacement, selStart: pos + find.replacement.length, selEnd: pos + find.replacement.length });
    inputRef.current?.focus();
  };
  const replaceAll = () => {
    if (count === 0) return;
    let out = "";
    let last = 0;
    for (const m of matches) {
      out += value.slice(last, m) + find.replacement;
      last = m + len;
    }
    out += value.slice(last);
    onReplace({ from: 0, to: value.length, text: out, selStart: 0, selEnd: 0 });
  };

  return (
    <div className="absolute right-4 top-2 z-20 flex w-80 flex-col gap-1 rounded-lg border border-slate-700/90 bg-[#0d1117] p-1.5 shadow-2xl">
      <div className="flex items-center gap-1">
        <button
          type="button"
          title="Toggle replace"
          onClick={() => setFind({ showReplace: !find.showReplace })}
          className={BTN}
        >
          <Replace className="h-3.5 w-3.5" />
        </button>
        <input
          ref={inputRef}
          value={find.query}
          placeholder="Find"
          spellCheck={false}
          onChange={(e) => {
            setFind({ query: e.target.value, current: 0 });
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === "Enter") {
              e.preventDefault();
              go(e.shiftKey ? -1 : 1);
            }
          }}
          className={INPUT}
        />
        <span className="w-14 shrink-0 text-center text-[10px] text-slate-500">
          {find.query ? (count ? `${Math.min(find.current, count - 1) + 1}/${count}` : "none") : ""}
        </span>
        <button
          type="button"
          title="Match case"
          onClick={() => setFind({ caseSensitive: !find.caseSensitive, current: 0 })}
          className={`${BTN} ${find.caseSensitive ? "bg-cyan-500/20 text-cyan-200" : ""}`}
        >
          <CaseSensitive className="h-3.5 w-3.5" />
        </button>
        <button type="button" title="Previous (Shift+Enter)" onClick={() => go(-1)} disabled={!count} className={BTN}>
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button type="button" title="Next (Enter)" onClick={() => go(1)} disabled={!count} className={BTN}>
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
        <button type="button" title="Close (Esc)" onClick={onClose} className={BTN}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {find.showReplace && (
        <div className="flex items-center gap-1 pl-6">
          <input
            value={find.replacement}
            placeholder="Replace"
            spellCheck={false}
            onChange={(e) => setFind({ replacement: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              } else if (e.key === "Enter") {
                e.preventDefault();
                replaceCurrent();
              }
            }}
            className={INPUT}
          />
          <button type="button" onClick={replaceCurrent} disabled={!count} className={`${BTN} px-1.5 text-[10px]`}>
            Replace
          </button>
          <button type="button" onClick={replaceAll} disabled={!count} className={`${BTN} px-1.5 text-[10px]`}>
            All
          </button>
        </div>
      )}
    </div>
  );
};
