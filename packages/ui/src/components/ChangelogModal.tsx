import React, { memo } from "react";
import { History, X } from "lucide-react";
import changelog from "../../../../changelog.json";
import { SMP_VERSION } from "@pump/shared";
import { useModalLayer } from "../hooks/useModalLayer.js";

interface ChangeEntry {
  type: string;
  component: string;
  text: string;
}

const TYPE_STYLES: Record<string, string> = {
  feature: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  improvement: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
  bug: "border-rose-500/30 bg-rose-500/10 text-rose-300",
  docs: "border-violet-500/30 bg-violet-500/10 text-violet-300",
  maintenance: "border-slate-500/30 bg-slate-500/10 text-slate-300",
};

const typeLabels = new Map(changelog.types.map((t) => [t.id, t.label]));
const componentLabels = new Map(
  changelog.components.map((c) => [c.id, c.label]),
);

export const ChangelogModal: React.FC<{ onClose: () => void }> = memo(
  ({ onClose }) => {
    const backdrop = useModalLayer(true, onClose);
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
        {...backdrop}
      >
        <div className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-xl border border-slate-700/80 bg-[#0d1117] shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-violet-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                What&apos;s New
              </h2>
              <span className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] text-violet-300">
                v{SMP_VERSION}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="space-y-5 overflow-y-auto p-4">
            {changelog.versions.map((v) => (
              <section key={v.version}>
                <div className="flex flex-wrap items-baseline gap-2">
                  <h3 className="font-mono text-sm font-semibold text-slate-100">
                    v{v.version}
                  </h3>
                  <span className="text-xs text-slate-500">{v.date}</span>
                </div>
                <p className="mt-0.5 text-xs text-slate-400">{v.title}</p>
                <ul className="mt-2 space-y-1.5">
                  {(v.changes as ChangeEntry[]).map((c, i) => (
                    <li key={i} className="flex items-start gap-2 text-xs">
                      <span
                        className={`mt-0.5 shrink-0 rounded border px-1.5 py-px text-[10px] font-medium ${TYPE_STYLES[c.type] ?? TYPE_STYLES.maintenance}`}
                      >
                        {typeLabels.get(c.type) ?? c.type}
                      </span>
                      <span className="text-slate-300">
                        <span className="text-slate-500">
                          {componentLabels.get(c.component) ?? c.component}:{" "}
                        </span>
                        {c.text}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </div>
      </div>
    );
  },
);
