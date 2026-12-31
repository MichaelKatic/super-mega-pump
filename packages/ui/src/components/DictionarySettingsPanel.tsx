import React, { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";

interface DictionaryBridge {
  dictionaryList?: () => Promise<string[]>;
  dictionaryAdd?: (word: string) => Promise<{ ok: boolean }>;
  dictionaryRemove?: (word: string) => Promise<{ ok: boolean }>;
}

function bridge(): DictionaryBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { pumpDesktop?: DictionaryBridge }).pumpDesktop;
}

/** View, add and remove words in the custom spellcheck dictionary. */
export const DictionarySettingsPanel: React.FC = memo(() => {
  const b = bridge();
  const available = Boolean(b?.dictionaryList);
  const [words, setWords] = useState<string[]>([]);
  const [loading, setLoading] = useState(available);
  const [filter, setFilter] = useState("");
  const [newWord, setNewWord] = useState("");

  const refresh = useCallback(async () => {
    const list = await bridge()?.dictionaryList?.();
    setWords(list ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (available) void refresh();
  }, [available, refresh]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? words.filter((w) => w.toLowerCase().includes(q)) : words;
  }, [words, filter]);

  const remove = async (word: string) => {
    setWords((ws) => ws.filter((w) => w !== word));
    await bridge()?.dictionaryRemove?.(word);
    void refresh();
  };

  const add = async () => {
    const w = newWord.trim();
    if (!w || /\s/.test(w)) return;
    setNewWord("");
    await bridge()?.dictionaryAdd?.(w);
    void refresh();
  };

  if (!available) {
    return (
      <p className="text-[11px] text-amber-300">
        The custom dictionary is only available in the desktop app.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-[11px] text-slate-400">
        Words you added with “Add to dictionary” are never marked as misspelled.
        Remove a word to have it checked again.
      </p>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <input
          value={newWord}
          onChange={(e) => setNewWord(e.target.value)}
          placeholder="Add a word…"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-md border border-slate-700 bg-[#090b10] px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={!newWord.trim() || /\s/.test(newWord.trim())}
          className="inline-flex items-center gap-1 rounded-md bg-cyan-600/20 px-3 py-1.5 text-xs font-medium text-cyan-300 ring-1 ring-cyan-500/40 transition hover:bg-cyan-600/30 disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" />
          Add
        </button>
      </form>

      <div className="rounded-xl border border-slate-800 bg-[#090b10]">
        <div className="flex items-center gap-2 border-b border-slate-800 px-3 py-2">
          <Search className="h-3.5 w-3.5 text-slate-500" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter words"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 focus:outline-none"
          />
          <span className="text-[10px] text-slate-500">
            {words.length} {words.length === 1 ? "word" : "words"}
          </span>
        </div>
        {loading ? (
          <p className="px-3 py-4 text-[11px] text-slate-500">Loading…</p>
        ) : shown.length === 0 ? (
          <p className="px-3 py-4 text-[11px] text-slate-500">
            {words.length === 0 ? "Your dictionary is empty." : "No matching words."}
          </p>
        ) : (
          <ul className="max-h-72 divide-y divide-slate-800/70 overflow-y-auto">
            {shown.map((w) => (
              <li
                key={w}
                className="group flex items-center justify-between px-3 py-1.5"
              >
                <span className="truncate font-mono text-xs text-slate-200">{w}</span>
                <button
                  type="button"
                  onClick={() => void remove(w)}
                  title={`Remove “${w}” from the dictionary`}
                  className="rounded p-1 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
});
