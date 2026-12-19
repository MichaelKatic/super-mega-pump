import React from "react";
import {
  File,
  FileCode2,
  FileCog,
  FileImage,
  FileJson2,
  FileTerminal,
  FileText,
} from "lucide-react";

export const FileTypeIcon: React.FC<{
  filename: string;
  className?: string;
}> = ({ filename, className = "h-3.5 w-3.5 shrink-0" }) => {
  const lower = filename.toLowerCase();
  const ext = lower.includes(".") ? lower.split(".").pop() ?? "" : "";

  if (ext === "ts" || ext === "tsx") {
    return <FileCode2 className={`${className} text-sky-400`} />;
  }
  if (ext === "js" || ext === "jsx" || ext === "mjs" || ext === "cjs") {
    return <FileCode2 className={`${className} text-amber-400`} />;
  }
  if (ext === "json" || ext === "jsonc" || ext === "yaml" || ext === "yml" || ext === "toml") {
    return <FileJson2 className={`${className} text-yellow-300`} />;
  }
  if (ext === "css" || ext === "scss" || ext === "less" || ext === "html") {
    return <FileCode2 className={`${className} text-pink-400`} />;
  }
  if (ext === "md" || ext === "mdx" || ext === "txt") {
    return <FileText className={`${className} text-cyan-300`} />;
  }
  if (
    ext === "png" ||
    ext === "jpg" ||
    ext === "jpeg" ||
    ext === "gif" ||
    ext === "webp" ||
    ext === "svg" ||
    ext === "ico"
  ) {
    return <FileImage className={`${className} text-violet-400`} />;
  }
  if (ext === "sh" || ext === "bash" || ext === "ps1" || ext === "bat" || ext === "cmd") {
    return <FileTerminal className={`${className} text-emerald-400`} />;
  }
  if (
    ext === "py" ||
    ext === "rs" ||
    ext === "go" ||
    ext === "java" ||
    ext === "c" ||
    ext === "cpp" ||
    ext === "h" ||
    ext === "cs" ||
    ext === "sql"
  ) {
    return <FileCode2 className={`${className} text-emerald-400`} />;
  }
  if (lower.startsWith(".") || ext === "env" || ext === "config") {
    return <FileCog className={`${className} text-slate-400`} />;
  }
  return <File className={`${className} text-slate-400`} />;
};
