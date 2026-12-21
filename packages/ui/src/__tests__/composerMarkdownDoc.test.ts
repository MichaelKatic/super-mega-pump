import { describe, expect, it } from "vitest";
import { docToMarkdown, markdownToHtml } from "../lib/composerMarkdownDoc.js";

const doc = (...content: unknown[]) => ({ type: "doc", content }) as never;
const p = (text: string, marks: string[] = []) => ({
  type: "paragraph",
  content: [{ type: "text", text, marks: marks.map((type) => ({ type })) }],
});

describe("composer markdown doc conversion", () => {
  it("serializes lists, quotes, and marks", () => {
    const md = docToMarkdown(
      doc(
        { type: "bulletList", content: [{ type: "listItem", content: [p("a")] }, { type: "listItem", content: [p("b")] }] },
        { type: "orderedList", attrs: { start: 1 }, content: [{ type: "listItem", content: [p("x")] }, { type: "listItem", content: [p("y")] }] },
        { type: "blockquote", content: [p("quoted")] },
        p("bold", ["bold"]),
      ),
    );
    expect(md).toBe("- a\n- b\n\n1. x\n2. y\n\n> quoted\n\n**bold**");
  });

  it("parses markdown into list and quote HTML", () => {
    const html = markdownToHtml("- a\n- b\n\n1. x\n2. y\n\n> hi\n\nplain **bold**");
    expect(html).toContain("<ul><li><p>a</p></li><li><p>b</p></li></ul>");
    expect(html).toContain('<ol start="1"><li><p>x</p></li><li><p>y</p></li></ol>');
    expect(html).toContain("<blockquote><p>hi</p></blockquote>");
    expect(html).toContain("<strong>bold</strong>");
  });
});
