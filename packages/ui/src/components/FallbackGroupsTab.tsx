import React, { useCallback, useEffect, useState } from "react";
import { GripVertical, Plus, RotateCcw, Trash2, X } from "lucide-react";
import type { ModelFallbackGroup } from "@pump/shared";
import { usePumpStore } from "../store/usePumpStore.js";
import { ProviderBrandIcon } from "./OriginIcon.js";

const TIER_STYLE: Record<string, string> = {
  frontier: "text-fuchsia-300",
  balanced: "text-cyan-300",
  fast: "text-amber-300",
  local: "text-emerald-300",
};

/**
 * Ordered fallback lists. When the model SMP wants is out of usage (or its CLI is missing),
 * the next model in its group is used. A group can mix providers, or hold several models of
 * one provider: hitting only Fable's limit still leaves Opus and Sonnet usable.
 */
export const FallbackGroupsTab: React.FC = () => {
  const transport = usePumpStore((s) => s.transport);
  const catalog = usePumpStore((s) => s.modelCatalog);
  const [groups, setGroups] = useState<ModelFallbackGroup[] | null>(null);
  const [drag, setDrag] = useState<{ group: string; from: number; over: number } | null>(null);

  useEffect(() => {
    if (!transport) return;
    void transport
      .call("models.listFallbackGroups", {})
      .then(setGroups)
      .catch(() => setGroups([]));
  }, [transport]);

  const persist = useCallback(
    (next: ModelFallbackGroup[] | null) => {
      if (!transport) return;
      if (next) setGroups(next);
      void transport
        .call("models.saveFallbackGroups", { groups: next })
        .then(setGroups)
        .catch(() => {});
    },
    [transport],
  );

  if (!groups) return <div className="p-4 text-xs text-slate-500">Loading…</div>;

  const byId = new Map(catalog.map((m) => [m.id, m]));
  const patch = (id: string, fn: (g: ModelFallbackGroup) => ModelFallbackGroup) =>
    persist(groups.map((g) => (g.id === id ? fn(g) : g)));

  return (
    <div className="flex-1 space-y-3 overflow-y-auto p-4">
      <p className="text-[11px] text-slate-400">
        When SMP picks a model that has hit its usage limit, it automatically switches to the next
        model in its group. Models of the same provider can be fallbacks for each other: maxing out
        Claude Fable alone still leaves Opus and Sonnet available. Models you pick by hand are never
        swapped.
      </p>

      {groups.map((g) => {
        const addable = catalog.filter((m) => !g.modelIds.includes(m.id));
        return (
          <div key={g.id} className="rounded-lg border bg-[#090b10] p-3">
            <div className="flex items-center gap-2">
              <input
                value={g.label}
                onChange={(e) => patch(g.id, (x) => ({ ...x, label: e.target.value }))}
                className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-slate-100 hover:border-slate-700 focus:border-cyan-500 focus:outline-none"
              />
              <button
                type="button"
                title="Delete group"
                onClick={() => persist(groups.filter((x) => x.id !== g.id))}
                className="rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            {g.description && (
              <div className="px-1 text-[11px] text-slate-500">{g.description}</div>
            )}

            <ol className="mt-2 space-y-1">
              {g.modelIds.map((id, i) => {
                const m = byId.get(id);
                return (
                  <li
                    key={id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      setDrag({ group: g.id, from: i, over: i });
                    }}
                    onDragOver={(e) => {
                      if (!drag || drag.group !== g.id) return;
                      e.preventDefault();
                      if (drag.over !== i) setDrag({ ...drag, over: i });
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!drag || drag.group !== g.id || drag.from === i) return setDrag(null);
                      const from = drag.from;
                      patch(g.id, (x) => {
                        const ids = [...x.modelIds];
                        const [moved] = ids.splice(from, 1);
                        ids.splice(i, 0, moved!);
                        return { ...x, modelIds: ids };
                      });
                      setDrag(null);
                    }}
                    onDragEnd={() => setDrag(null)}
                    className={`flex cursor-grab items-center gap-2 rounded-md border bg-[#0d1117] px-2 py-1 text-[11px] active:cursor-grabbing ${
                      drag?.group === g.id && drag.from === i ? "opacity-40" : ""
                    } ${
                      drag?.group === g.id && drag.over === i && drag.from !== i
                        ? drag.from < i
                          ? "border-b-cyan-400"
                          : "border-t-cyan-400"
                        : ""
                    }`}
                  >
                    <GripVertical className="h-3 w-3 shrink-0 text-slate-600" />
                    <span className="w-4 text-center font-mono text-slate-500">{i + 1}</span>
                    {m && <ProviderBrandIcon provider={m.provider} size="xs" />}
                    <span className="min-w-0 flex-1 truncate text-slate-100">
                      {m?.displayName ?? id}
                    </span>
                    {m && (
                      <span className={`text-[10px] uppercase ${TIER_STYLE[m.tier] ?? ""}`}>
                        {m.tier}
                      </span>
                    )}
                    <button
                      type="button"
                      title="Remove from group"
                      onClick={() =>
                        patch(g.id, (x) => ({
                          ...x,
                          modelIds: x.modelIds.filter((mid) => mid !== id),
                        }))
                      }
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </li>
                );
              })}
            </ol>

            {addable.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) patch(g.id, (x) => ({ ...x, modelIds: [...x.modelIds, id] }));
                }}
                className="mt-2 rounded-md border bg-[#0d1117] px-2 py-1 text-[11px] text-slate-300"
              >
                <option value="">Add a fallback model…</option>
                {addable.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.providerLabel} · {m.displayName}
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() =>
            persist([
              ...groups,
              {
                id: `fb:custom_${Date.now().toString(36)}`,
                label: "New fallback group",
                description: "",
                modelIds: [],
                sortOrder: groups.length + 1,
              },
            ])
          }
          className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500"
        >
          <Plus className="h-3.5 w-3.5" />
          Add group
        </button>
        <button
          type="button"
          onClick={() => persist(null)}
          className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset to defaults
        </button>
      </div>
    </div>
  );
};
