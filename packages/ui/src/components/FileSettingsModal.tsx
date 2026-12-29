import React, { memo } from "react";
import { ExternalLink, FileText, FolderOpen, FolderTree, X } from "lucide-react";
import {
  useFilePrefsStore,
  type FileOpenMode,
  type FolderOpenMode,
} from "../store/useFilePrefsStore.js";
import { useModalLayer } from "../hooks/useModalLayer.js";

interface Option<T extends string> {
  mode: T;
  title: string;
  description: string;
  icon: React.ReactNode;
}

const FILE_OPTIONS: Array<Option<FileOpenMode>> = [
  {
    mode: "tab",
    title: "Open as Tab in Super Mega Pump",
    description:
      "Single-click previews the file in a tab; double-click pins it.",
    icon: <FileText className="h-4 w-4 text-cyan-400" />,
  },
  {
    mode: "system",
    title: "Open with Default Program",
    description:
      "Opens files with the program your computer uses for that file type.",
    icon: <ExternalLink className="h-4 w-4 text-emerald-400" />,
  },
];

const FOLDER_OPTIONS: Array<Option<FolderOpenMode>> = [
  {
    mode: "expand",
    title: "Expand in Explorer",
    description: "Clicking a folder expands or collapses it in the tree.",
    icon: <FolderTree className="h-4 w-4 text-cyan-400" />,
  },
  {
    mode: "system",
    title: "Open in File Manager",
    description:
      "Opens the folder in your system file manager (click the arrow to expand it in the tree).",
    icon: <FolderOpen className="h-4 w-4 text-amber-400" />,
  },
];

function OptionList<T extends string>({
  options,
  value,
  onChange,
}: {
  options: Array<Option<T>>;
  value: T;
  onChange: (mode: T) => void;
}) {
  return (
    <div className="space-y-2">
      {options.map((opt) => {
        const selected = value === opt.mode;
        return (
          <button
            key={opt.mode}
            type="button"
            onClick={() => onChange(opt.mode)}
            className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left transition ${
              selected
                ? "border-cyan-500/60 bg-cyan-500/10 text-slate-100"
                : "border-slate-800 bg-[#090b10] text-slate-300 hover:border-slate-700 hover:bg-slate-900/60"
            }`}
          >
            <span className="mt-0.5 shrink-0">{opt.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-xs font-semibold">
                <span>{opt.title}</span>
                {selected && (
                  <span className="rounded bg-cyan-500/20 px-1.5 py-0.5 text-[10px] font-medium text-cyan-300">
                    Default
                  </span>
                )}
              </span>
              <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">
                {opt.description}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export const FileSettingsModal: React.FC = memo(() => {
  const defaultFileAction = useFilePrefsStore((s) => s.defaultFileAction);
  const defaultFolderAction = useFilePrefsStore((s) => s.defaultFolderAction);
  const setDefaultFileAction = useFilePrefsStore((s) => s.setDefaultFileAction);
  const setDefaultFolderAction = useFilePrefsStore((s) => s.setDefaultFolderAction);
  const setFileSettingsOpen = useFilePrefsStore((s) => s.setFileSettingsOpen);

  const backdrop = useModalLayer(true, () => setFileSettingsOpen(false));

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      {...backdrop}
    >
      <div className="max-h-full w-full max-w-md overflow-y-auto rounded-xl border border-slate-700/80 bg-[#0d1117] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-slate-100">Explorer Settings</h2>
          </div>
          <button
            type="button"
            onClick={() => setFileSettingsOpen(false)}
            className="rounded p-1 text-slate-400 transition hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-4">
          <p className="text-xs text-slate-400">
            Choose what clicking does in the file explorer. You can always
            right-click a file or folder to pick a different option.
          </p>
          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Files
            </h3>
            <OptionList
              options={FILE_OPTIONS}
              value={defaultFileAction}
              onChange={setDefaultFileAction}
            />
          </div>
          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Folders
            </h3>
            <OptionList
              options={FOLDER_OPTIONS}
              value={defaultFolderAction}
              onChange={setDefaultFolderAction}
            />
          </div>
        </div>

        <div className="flex justify-end border-t border-slate-800 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setFileSettingsOpen(false)}
            className="rounded-md bg-cyan-600 px-3.5 py-1.5 text-xs font-medium text-white transition hover:bg-cyan-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
});
