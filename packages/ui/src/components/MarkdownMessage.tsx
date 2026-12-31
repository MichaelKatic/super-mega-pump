import React, { memo, useContext, useEffect, useMemo, useState } from "react";
import { imageRefFromSrc, markdownImageId } from "../lib/chatImages.js";
import { resolveImageSrc } from "../lib/imageSource.js";
import { useImageViewerStore } from "../store/useImageViewerStore.js";
import { Check, Copy } from "lucide-react";
import { HighlightedCode } from "./HighlightedCode.js";
import { FileBaseDirContext, FileRef, baseDirOf, fileUrlToPath, filePathOf, linkifyFiles } from "./FileRef.js";

const ImageIdPrefixContext = React.createContext<string>("");

const MarkdownImage: React.FC<{ alt: string; src: string }> = memo(({ alt, src }) => {
  const prefix = useContext(ImageIdPrefixContext);
  const ref = useMemo(() => imageRefFromSrc(src), [src]);
  const [resolved, setResolved] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void resolveImageSrc(ref).then((s) => {
      if (!cancelled) setResolved(s);
    });
    return () => {
      cancelled = true;
    };
  }, [ref]);
  if (!resolved) {
    return <span className="font-mono text-[11px] text-slate-400">[image: {alt || src}]</span>;
  }
  return (
    <img
      src={resolved}
      alt={alt}
      onClick={() => useImageViewerStore.getState().openChat(markdownImageId(prefix, src))}
      className="my-1 block max-h-64 max-w-full cursor-zoom-in rounded-lg border border-slate-700/80 object-contain"
    />
  );
});

const CodeBlock: React.FC<{ lang: string; code: string }> = memo(({ lang, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-slate-800/90 bg-[#090b10]">
      <div className="flex items-center justify-between border-b border-slate-800/80 bg-[#0d1117] px-3 py-1 text-[10px] text-slate-400">
        <span className="font-mono uppercase tracking-wider">{lang || "code"}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed smp-syn-plain">
        <HighlightedCode code={code} lang={lang} />
      </pre>
    </div>
  );
});

const INLINE_TOKEN_SOURCE =
  // `_` emphasis only counts at word edges, so file names like style1_dippen_clue.jpg stay intact.
  "(!\\[[^\\]\\n]*\\]\\([^)\\s]+\\)|`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|(?<![A-Za-z0-9_])__[^_\\n]+?__(?![A-Za-z0-9_])|~~[^~\\n]+?~~|\\*[^*\\n]+?\\*|(?<![A-Za-z0-9_])_[^_\\n]+?_(?![A-Za-z0-9_])|\\[[^\\]\\n]+\\]\\((?:https?:\\/\\/|mailto:|file:\\/\\/\\/)[^)\\s]+\\))";

function renderInline(
  text: string,
  keyPrefix: string,
  depth = 0,
): React.ReactNode[] {
  if (depth > 6) return [text];
  // IMPORTANT: Create a fresh RegExp per call — a shared /g RegExp's lastIndex
  // gets reset by recursive calls, causing an infinite loop and V8 OOM!
  const re = new RegExp(INLINE_TOKEN_SOURCE, "g");
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let tokIdx = 0;

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(...linkifyFiles(text.slice(lastIdx, match.index), `${keyPrefix}-p${tokIdx}`));
    }
    const token = match[0];
    const key = `${keyPrefix}-${tokIdx++}`;

    if (token.startsWith("![")) {
      const close = token.indexOf("](");
      const alt = token.slice(2, close);
      const src = token.slice(close + 2, -1);
      nodes.push(<MarkdownImage key={key} alt={alt} src={src} />);
    } else if (token.startsWith("`") && token.endsWith("`") && filePathOf(token.slice(1, -1))) {
      nodes.push(
        <FileRef key={key} path={filePathOf(token.slice(1, -1))!} display={token.slice(1, -1)} code />,
      );
    } else if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[0.85em] text-cyan-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith("**") && token.endsWith("**")) ||
      (token.startsWith("__") && token.endsWith("__"))
    ) {
      nodes.push(
        <strong key={key} className="font-semibold text-slate-50">
          {renderInline(token.slice(2, -2), `${key}-b`, depth + 1)}
        </strong>,
      );
    } else if (token.startsWith("~~") && token.endsWith("~~")) {
      nodes.push(
        <del key={key} className="text-slate-400 line-through">
          {renderInline(token.slice(2, -2), `${key}-s`, depth + 1)}
        </del>,
      );
    } else if (
      (token.startsWith("*") && token.endsWith("*")) ||
      (token.startsWith("_") && token.endsWith("_"))
    ) {
      nodes.push(
        <em key={key} className="italic text-slate-200">
          {renderInline(token.slice(1, -1), `${key}-i`, depth + 1)}
        </em>,
      );
    } else if (token.startsWith("[")) {
      const splitIdx = token.indexOf("](");
      if (splitIdx > 0) {
        const label = token.slice(1, splitIdx);
        const href = token.slice(splitIdx + 2, -1);
        if (href.startsWith("file:///")) {
          // A local file: clickable inside the project (click = show in explorer, double-click = open).
          nodes.push(<FileRef key={key} path={fileUrlToPath(href)} display={label} />);
          lastIdx = match.index + token.length;
          continue;
        }
        nodes.push(
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noreferrer noopener"
            className="text-cyan-400 underline decoration-cyan-500/40 underline-offset-2 hover:text-cyan-300"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }

    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(...linkifyFiles(text.slice(lastIdx), `${keyPrefix}-pe`));
  }
  return nodes;
}

/** Wraps `question` inside plain-text nodes so it stands out in the message. */
function emphasizeQuestion(
  nodes: React.ReactNode[],
  question: string | undefined,
  keyPrefix: string,
): React.ReactNode[] {
  if (!question) return nodes;
  return nodes.flatMap((node, i): React.ReactNode[] => {
    if (typeof node !== "string") return [node];
    const at = node.indexOf(question);
    if (at < 0) return [node];
    return [
      node.slice(0, at),
      <span key={`${keyPrefix}-q${i}`} className="smp-question">
        {question}
      </span>,
      node.slice(at + question.length),
    ];
  });
}

type BlockNode =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "hr" }
  | { kind: "blockquote"; lines: string[] }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] }
  | { kind: "table"; headers: string[]; rows: string[][] }
  | { kind: "paragraph"; lines: string[] };

function isTableSeparator(line: string): boolean {
  return /^\s*\|?(\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

function parseMarkdownBlocks(raw: string): BlockNode[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_+-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Heading
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({
        kind: "heading",
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push({ kind: "hr" });
      i++;
      continue;
    }

    // Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1]!)
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes("|") && lines[i]!.trim()) {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      blocks.push({ kind: "table", headers, rows });
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        qLines.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({ kind: "blockquote", lines: qLines });
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+[.)]\s+/, ""));
        i++;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    // Paragraph: collect contiguous normal lines
    const pLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^\s*```/.test(lines[i]!) &&
      !/^\s*#{1,4}\s+/.test(lines[i]!) &&
      !/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(lines[i]!) &&
      !/^\s*>\s?/.test(lines[i]!) &&
      !/^\s*[-*•]\s+/.test(lines[i]!) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]!)
    ) {
      if (
        lines[i]!.includes("|") &&
        i + 1 < lines.length &&
        isTableSeparator(lines[i + 1]!)
      ) {
        break;
      }
      pLines.push(lines[i]!);
      i++;
    }
    blocks.push({ kind: "paragraph", lines: pLines });
  }

  return blocks;
}

export const MarkdownMessage: React.FC<{
  text: string;
  className?: string;
  /** A sentence in the text to visually emphasize (e.g. the question being asked). */
  emphasizeText?: string;
  /** Unique id of the message, used to link inline images to the viewer. */
  imageIdPrefix?: string;
}> = memo(({ text, className = "", emphasizeText, imageIdPrefix = "" }) => {
  const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
  const baseDir = useMemo(() => baseDirOf(text), [text]);

  return (
    <FileBaseDirContext.Provider value={baseDir}>
    <ImageIdPrefixContext.Provider value={imageIdPrefix}>
    <div className={`space-y-2 text-sm leading-relaxed text-slate-200 ${className}`}>
      {blocks.map((block, idx) => {
        const key = `b-${idx}`;
        switch (block.kind) {
          case "code":
            return <CodeBlock key={key} lang={block.lang} code={block.code} />;

          case "heading": {
            const cls =
              block.level === 1
                ? "text-base font-bold text-slate-50 pt-1"
                : block.level === 2
                  ? "text-[15px] font-semibold text-slate-50 pt-1"
                  : "text-sm font-semibold text-slate-100 pt-0.5";
            return (
              <div key={key} className={cls}>
                {renderInline(block.text, key)}
              </div>
            );
          }

          case "hr":
            return <hr key={key} className="my-2 border-slate-800" />;

          case "blockquote":
            return (
              <blockquote
                key={key}
                className="border-l-2 border-cyan-500/50 pl-3 text-slate-300"
              >
                {block.lines.map((l, li) => (
                  <p key={`${key}-${li}`}>{renderInline(l, `${key}-${li}`)}</p>
                ))}
              </blockquote>
            );

          case "ul":
            return (
              <ul key={key} className="list-disc space-y-1 pl-5 marker:text-slate-500">
                {block.items.map((item, li) => (
                  <li key={`${key}-${li}`}>{renderInline(item, `${key}-${li}`)}</li>
                ))}
              </ul>
            );

          case "ol":
            return (
              <ol key={key} className="list-decimal space-y-1 pl-5 marker:text-slate-500">
                {block.items.map((item, li) => (
                  <li key={`${key}-${li}`}>{renderInline(item, `${key}-${li}`)}</li>
                ))}
              </ol>
            );

          case "table":
            return (
              <div
                key={key}
                className="my-2 overflow-x-auto rounded-lg border border-slate-800/90"
              >
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-[#0d1117] text-slate-300">
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th
                          key={`${key}-h-${hi}`}
                          className="border-b border-slate-800 px-3 py-1.5 font-semibold"
                        >
                          {renderInline(h, `${key}-h-${hi}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 bg-[#090b10]/50">
                    {block.rows.map((row, ri) => (
                      <tr key={`${key}-r-${ri}`}>
                        {row.map((cell, ci) => (
                          <td
                            key={`${key}-r-${ri}-c-${ci}`}
                            className="px-3 py-1.5 text-slate-200"
                          >
                            {renderInline(cell, `${key}-r-${ri}-c-${ci}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );

          case "paragraph":
            return (
              <p key={key} className="whitespace-pre-wrap">
                {block.lines.map((l, li) => (
                  <React.Fragment key={`${key}-${li}`}>
                    {li > 0 && <br />}
                    {emphasizeQuestion(
                      renderInline(l, `${key}-${li}`),
                      emphasizeText,
                      `${key}-${li}`,
                    )}
                  </React.Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
    </ImageIdPrefixContext.Provider>
    </FileBaseDirContext.Provider>
  );
});
