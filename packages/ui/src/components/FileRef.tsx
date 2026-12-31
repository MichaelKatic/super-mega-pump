import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, ExternalLink, FileText, FolderOpen, PanelLeft } from "lucide-react";
import { usePumpStore } from "../store/usePumpStore.js";
import { openProjectPathExternally } from "../store/useFilePrefsStore.js";

/** Extensions treated as file references (kept narrow so versions and domains are not linked). */
const FILE_EXTENSIONS =
  "tsx?|jsx?|mjs|cjs|json|jsonc|md|mdx|html?|css|scss|py|cs|csproj|sln|ps1|psm1|sh|bat|cmd|lua|luau|rbxl|rbxm|go|rs|java|kt|cpp|c|h|hpp|yml|yaml|toml|xml|sql|txt|log|env|lock|png|jpe?g|gif|webp|svg|wav|mp3|ogg|ini|cfg|gradle|swift";
const PATH_SOURCE =
  "(?:[A-Za-z]:[\\\\/])?(?:[\\w.@-]+[\\\\/])*[\\w.@-]+\\.(?:" + FILE_EXTENSIONS + ")";
const LINE_SUFFIX = "(?::\\d+(?::\\d+)?)?";

/** A whole string that is exactly one file path (optionally with :line[:col]). */
const PATH_FULL = new RegExp("^(" + PATH_SOURCE + ")" + LINE_SUFFIX + "$", "i");
/** A file path inside prose, not part of a URL or a longer word. */
const PATH_IN_TEXT =
  "(?<![\\w/\\\\.:@-])(" + PATH_SOURCE + ")" + LINE_SUFFIX + "(?![\\w/\\\\@-])";

/** The file path inside a backticked token, or null when it is not a file reference. */
export function filePathOf(text: string): string | null {
  return PATH_FULL.exec(text)?.[1] ?? null;
}

/** "file:///C:/dir/a%20b.txt" -> "C:/dir/a b.txt" (and "file:///home/x" -> "/home/x"). */
export function fileUrlToPath(url: string): string {
  let p = url.replace(/^file:\/\/\/?/i, "");
  try {
    p = decodeURIComponent(p);
  } catch {
    // keep the raw text
  }
  return /^[A-Za-z]:/.test(p) ? p : "/" + p;
}

/** Project-relative path (forward slashes), or null when the reference points outside the project. */
export function toProjectRelative(raw: string, rootPath: string | undefined): string | null {
  let p = raw.replace(/\\/g, "/").replace(/^\.\//, "");
  if (/^[A-Za-z]:\//.test(p)) {
    const root = (rootPath ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (!root || !p.toLowerCase().startsWith(root.toLowerCase() + "/")) return null;
    p = p.slice(root.length + 1);
  }
  return p.startsWith("..") || p.startsWith("/") ? null : p;
}

/** Folder a message names (e.g. "built it in `C:\proj\site\`"); bare file names in it resolve there. */
export const FileBaseDirContext = React.createContext<string | null>(null);

/** The first backticked absolute folder path (ending in a slash) in a message, or null. */
export function baseDirOf(text: string): string | null {
  return /`([A-Za-z]:[\\/][^`\n]*[\\/])`/.exec(text)?.[1] ?? null;
}

/** Resolves a bare file name against the message's folder; paths with folders are left alone. */
export function resolveAgainstBaseDir(path: string, baseDir: string | null): string {
  return baseDir && !/[\\/]/.test(path) ? baseDir + path : path;
}

const MENU_ITEM =
  "flex w-full items-center gap-2 px-3 py-1.5 text-left transition hover:bg-slate-800 hover:text-white";

/** Right-click menu for a file path in chat: the same actions as the explorer's file menu. */
const FilePathMenu: React.FC<{
  x: number;
  y: number;
  projectId: string;
  rel: string;
  rootPath: string | undefined;
  onClose: () => void;
}> = ({ x, y, projectId, rel, rootPath, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onClose);
    window.addEventListener("blur", onClose);
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onClose, { passive: true });
    return () => {
      window.removeEventListener("mousedown", onClose);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onClose);
    };
  }, [onClose]);

  const absolute = (): string => {
    const root = rootPath ?? "";
    const sep = root.includes("\\") ? "\\" : "/";
    return `${root.replace(/[\\/]+$/, "")}${sep}${rel.replaceAll("/", sep)}`;
  };
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const st = usePumpStore.getState();

  return createPortal(
    <div
      onMouseDown={(e) => e.stopPropagation()}
      style={{ left: Math.min(x, window.innerWidth - 240), top: Math.min(y, window.innerHeight - 320) }}
      className="fixed z-[200] w-56 rounded-lg border border-slate-700/90 bg-[#0d1117] py-1 text-xs text-slate-200 shadow-2xl"
    >
      <button type="button" className={MENU_ITEM} onClick={run(() => void st.openFileTab(projectId, rel, { pin: true }))}>
        <FileText className="h-3.5 w-3.5 text-cyan-400" />
        <span>Open in SMP Tab</span>
      </button>
      <button type="button" className={MENU_ITEM} onClick={run(() => st.revealInExplorer(rel))}>
        <PanelLeft className="h-3.5 w-3.5 text-sky-400" />
        <span>Show in Explorer panel</span>
      </button>
      <button type="button" className={MENU_ITEM} onClick={run(() => void openProjectPathExternally(projectId, rel, "open"))}>
        <ExternalLink className="h-3.5 w-3.5 text-emerald-400" />
        <span>Open with Default Program</span>
      </button>
      <button type="button" className={MENU_ITEM} onClick={run(() => void openProjectPathExternally(projectId, rel, "openWith"))}>
        <ExternalLink className="h-3.5 w-3.5 text-violet-400" />
        <span>Open With…</span>
      </button>
      <button type="button" className={MENU_ITEM} onClick={run(() => void openProjectPathExternally(projectId, rel, "reveal"))}>
        <FolderOpen className="h-3.5 w-3.5 text-amber-400" />
        <span>Show in File Manager</span>
      </button>
      <div className="my-1 border-t border-slate-800" />
      <button type="button" className={MENU_ITEM} onClick={run(() => copy(absolute()))}>
        <Copy className="h-3.5 w-3.5 text-slate-400" />
        <span>Copy Path</span>
      </button>
      <button type="button" className={MENU_ITEM} onClick={run(() => copy(rel))}>
        <Copy className="h-3.5 w-3.5 text-slate-400" />
        <span>Copy Relative Path</span>
      </button>
    </div>,
    document.body,
  );
};

/** A file mentioned in chat: click focuses it in the explorer, double-click opens it. */
export const FileRef: React.FC<{ path: string; display: string; code?: boolean }> = ({
  path,
  display,
  code,
}) => {
  const activeProjectId = usePumpStore((s) => s.activeProjectId);
  const rootPath = usePumpStore((s) => s.projects.find((p) => p.id === s.activeProjectId)?.rootPath);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const baseDir = React.useContext(FileBaseDirContext);
  // A bare name the message places in a folder opens that folder's file, not the project-root one.
  const rel = toProjectRelative(resolveAgainstBaseDir(path, baseDir), rootPath);
  const codeCls = "rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[0.85em] text-cyan-200";

  if (!rel || !activeProjectId) {
    return code ? <code className={codeCls}>{display}</code> : <>{display}</>;
  }
  return (
    <>
    <span
      role="link"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (timer.current) clearTimeout(timer.current);
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      tabIndex={0}
      title={`${rel}\nClick: show in explorer · Double-click: open`}
      onClick={(e) => {
        e.stopPropagation();
        // Wait briefly so a double-click does not also run the single-click action.
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => usePumpStore.getState().revealInExplorer(rel), 220);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (timer.current) clearTimeout(timer.current);
        void usePumpStore.getState().openFileTab(activeProjectId, rel, { pin: true });
      }}
      className={`cursor-pointer underline decoration-cyan-500/50 decoration-dotted underline-offset-2 hover:decoration-cyan-300 hover:text-cyan-100 ${
        code ? codeCls : "text-cyan-300"
      }`}
    >
      {display}
    </span>
    {menu && (
      <FilePathMenu
        x={menu.x}
        y={menu.y}
        projectId={activeProjectId}
        rel={rel}
        rootPath={rootPath}
        onClose={() => setMenu(null)}
      />
    )}
    </>
  );
};

/** Splits plain text so file paths become clickable references. */
export function linkifyFiles(text: string, keyPrefix: string): React.ReactNode[] {
  const re = new RegExp(PATH_IN_TEXT, "gi");
  const out: React.ReactNode[] = [];
  let last = 0;
  let found = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(<FileRef key={`${keyPrefix}-f${found++}`} path={m[1]!} display={m[0]} />);
    last = m.index + m[0].length;
  }
  if (found === 0) return [text];
  if (last < text.length) out.push(text.slice(last));
  return out;
}
