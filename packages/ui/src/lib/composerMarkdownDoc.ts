/**
 * Markdown <-> TipTap document conversion for the chat composer.
 * Covers only what the composer can produce: paragraphs, hard breaks, bold,
 * italic, inline code, bullet/numbered lists, blockquotes and code blocks.
 */

interface PMNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string }>;
  content?: PMNode[];
}

function inline(nodes: PMNode[] | undefined): string {
  return (nodes ?? [])
    .map((n) => {
      if (n.type === "hardBreak") return "\n";
      let t = n.text ?? "";
      const marks = new Set((n.marks ?? []).map((m) => m.type));
      if (marks.has("code")) t = `\`${t}\``;
      if (marks.has("bold")) t = `**${t}**`;
      if (marks.has("italic")) t = `*${t}*`;
      return t;
    })
    .join("");
}

function block(node: PMNode): string {
  switch (node.type) {
    case "paragraph":
      return inline(node.content);
    case "bulletList":
    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((li, i) => {
          const marker = node.type === "bulletList" ? "- " : `${start + i}. `;
          const body = (li.content ?? []).map(block).join("\n");
          return body
            .split("\n")
            .map((line, j) => (j === 0 ? marker + line : " ".repeat(marker.length) + line))
            .join("\n");
        })
        .join("\n");
    }
    case "blockquote":
      return (node.content ?? [])
        .map(block)
        .join("\n\n")
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n");
    case "codeBlock": {
      const lang = String(node.attrs?.language ?? "");
      const code = (node.content ?? []).map((n) => n.text ?? "").join("");
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    default:
      return inline(node.content);
  }
}

export function docToMarkdown(doc: PMNode): string {
  return (doc.content ?? [])
    .map(block)
    .join("\n\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inlineHtml(raw: string): string {
  return esc(raw)
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*(\S(?:[^*\n]*\S)?)\*(?!\*)/g, "$1<em>$2</em>");
}

function paragraphHtml(lines: string[]): string {
  return `<p>${lines.map(inlineHtml).join("<br>")}</p>`;
}

export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = /^\s*```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^\s*>/.test(line)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        q.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      }
      const paras: string[][] = [[]];
      for (const l of q) {
        if (!l.trim()) paras.push([]);
        else paras[paras.length - 1]!.push(l);
      }
      out.push(
        `<blockquote>${paras
          .filter((p) => p.length)
          .map(paragraphHtml)
          .join("")}</blockquote>`,
      );
      continue;
    }
    const ul = /^\s*[-*•]\s+/;
    const ol = /^\s*\d+[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line);
      const re = ordered ? ol : ul;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i]!)) {
        items.push(lines[i++]!.replace(re, ""));
      }
      const start = ordered ? Number(/^\s*(\d+)/.exec(line)![1]) : 1;
      out.push(
        `<${ordered ? `ol start="${start}"` : "ul"}>${items
          .map((t) => `<li><p>${inlineHtml(t)}</p></li>`)
          .join("")}</${ordered ? "ol" : "ul"}>`,
      );
      continue;
    }
    const p: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^\s*```/.test(lines[i]!) &&
      !/^\s*>/.test(lines[i]!) &&
      !/^\s*[-*•]\s+/.test(lines[i]!) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]!)
    ) {
      p.push(lines[i++]!);
    }
    out.push(paragraphHtml(p));
  }
  return out.join("") || "<p></p>";
}
