/**
 * Structured "reply" quotes. A quote travels inside the sent message as a
 * <smp-quote> block (readable by the AI) and is rendered as a quote box in the
 * chat, separate from ordinary markdown ">" quoting.
 */
export interface MessageQuote {
  role: "user" | "assistant";
  /** Event seq of the quoted message, used to scroll back to it. */
  seq: number | null;
  text: string;
}

const MAX_QUOTE_CHARS = 1500;
const BLOCK_RE =
  /^\s*<smp-quote role="(user|assistant)" seq="(\d*)">\n([\s\S]*?)\n<\/smp-quote>\s*/;

export function encodeQuotes(quotes: MessageQuote[]): string {
  return quotes
    .map((q) => {
      const trimmed = q.text.trim();
      const clipped =
        trimmed.length > MAX_QUOTE_CHARS
          ? `${trimmed.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
          : trimmed;
      const safe = clipped.replace(/<\/smp-quote/g, "<\\/smp-quote");
      return `<smp-quote role="${q.role}" seq="${q.seq ?? ""}">\n${safe}\n</smp-quote>\n\n`;
    })
    .join("");
}

export function parseQuotes(text: string): { quotes: MessageQuote[]; body: string } {
  if (!text.includes("<smp-quote")) return { quotes: [], body: text };
  const quotes: MessageQuote[] = [];
  let rest = text;
  for (;;) {
    const m = BLOCK_RE.exec(rest);
    if (!m) break;
    quotes.push({
      role: m[1] as "user" | "assistant",
      seq: m[2] ? Number(m[2]) : null,
      text: m[3]!.replace(/<\\\/smp-quote/g, "</smp-quote"),
    });
    rest = rest.slice(m[0].length);
  }
  return { quotes, body: rest };
}

/** Smoothly scroll to a chat message by event seq and flash it. */
export function scrollToMessage(seq: number | null): boolean {
  if (seq === null) return false;
  const el = document.querySelector<HTMLElement>(`[data-msg-seq="${seq}"]`);
  if (!el) return false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("smp-msg-flash");
  void el.offsetWidth;
  el.classList.add("smp-msg-flash");
  window.setTimeout(() => el.classList.remove("smp-msg-flash"), 1800);
  return true;
}
