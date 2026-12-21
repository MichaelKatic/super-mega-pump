import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownMessage } from "../components/MarkdownMessage.js";

describe("MarkdownMessage", () => {
  it("renders bold, italic, code, lists, and nested formatting without hanging", () => {
    const sample = [
      "I've written the script.",
      "",
      "- **Walmart items:** wax warmer, **nested *italic* bold**, and `inline code`",
      "- **Gift cards:** one Olive Garden $25 card and ~~old~~ [link](https://example.com)",
      "",
      "```ts",
      "const x = 42;",
      "```",
    ].join("\n");

    const t0 = performance.now();
    const html = renderToStaticMarkup(React.createElement(MarkdownMessage, { text: sample }));
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(100);
    expect(html).toContain("<strong");
    expect(html).toContain("Walmart items:");
    expect(html).toContain("<em");
    expect(html).toContain("inline code");
    // Code is syntax highlighted into spans, so compare the plain text content
    expect(html.replace(/<[^>]+>/g, "")).toContain("const x = 42;");
    expect(html).toContain("smp-syn-kw");
  });
});
