/**
 * Dictation: "hello period how are you question mark" -> "hello. how are you?"
 *
 * Whisper writes spoken punctuation names out literally (and often adds its own punctuation
 * around them). A name is treated as a command only when it reads like one: not after words that
 * make it a noun ("the time period", "a question mark icon") and not when the sentence
 * carries on as if it were a noun ("period of time").
 */

interface Command {
  /** Lowercase words of the spoken name. */
  words: string[];
  mark: string;
  /** Words right before it that make it a noun, not a command. */
  nounBefore: Set<string>;
  /** Words right after it that make it a noun. */
  nounAfter: Set<string>;
}

const set = (s: string) => new Set(s.split(/\s+/));
const ARTICLES = "a an the this that that's these those my your our his her its their another each every any no some one";

const COMMANDS: Command[] = [
  {
    words: ["period"],
    mark: ".",
    nounBefore: set(`${ARTICLES} time trial grace probation ice menstrual sentence same short long brief certain given first last whole full over during per of in for third second dry rainy wet`),
    nounAfter: set("of in when during between from is was that which where while for to as and or but the a an"),
  },
  {
    words: ["full", "stop"],
    mark: ".",
    nounBefore: set(`${ARTICLES} a complete dead sudden abrupt`),
    nounAfter: set("sign light of in when is was that"),
  },
  {
    words: ["comma"],
    mark: ",",
    nounBefore: set(`${ARTICLES} oxford serial`),
    nounAfter: set("splice separated is was that key button"),
  },
  {
    words: ["question", "mark"],
    mark: "?",
    nounBefore: set(`${ARTICLES} big red huge giant`),
    nounAfter: set("icon symbol key button is was that on in"),
  },
  {
    words: ["exclamation", "point"],
    mark: "!",
    nounBefore: set(`${ARTICLES}`),
    nounAfter: set("icon symbol key is was that"),
  },
  {
    words: ["exclamation", "mark"],
    mark: "!",
    nounBefore: set(`${ARTICLES}`),
    nounAfter: set("icon symbol key is was that"),
  },
  {
    words: ["semicolon"],
    mark: ";",
    nounBefore: set(`${ARTICLES}`),
    nounAfter: set("is was that key"),
  },
  {
    words: ["colon"],
    mark: ":",
    nounBefore: set(`${ARTICLES} semi`),
    nounAfter: set("is was cancer that"),
  },
];

const stripPunct = (w: string): string => w.toLowerCase().replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");

export function applySpokenPunctuation(text: string): string {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return text;
  const out: string[] = [];
  let capitalizeNext = false;

  for (let i = 0; i < tokens.length; ) {
    const cmd = COMMANDS.find((c) => c.words.every((w, k) => stripPunct(tokens[i + k] ?? "") === w));
    if (cmd) {
      const before = out.length > 0 ? stripPunct(out[out.length - 1]!) : "";
      const nextIdx = i + cmd.words.length;
      const after = nextIdx < tokens.length ? stripPunct(tokens[nextIdx]!) : "";
      const isNoun = before === "" || cmd.nounBefore.has(before) || (after !== "" && cmd.nounAfter.has(after));
      // Whisper's own punctuation on the spoken name ("period.", "comma,") is dropped with it.
      if (!isNoun) {
        // ...and so is punctuation it put on the word before ("hello, period").
        out[out.length - 1] = out[out.length - 1]!.replace(/[.,;:!?]+$/, "") + cmd.mark;
        capitalizeNext = cmd.mark === "." || cmd.mark === "?" || cmd.mark === "!";
        i = nextIdx;
        continue;
      }
    }
    let tok = tokens[i]!;
    if (capitalizeNext) {
      tok = tok.replace(/^([^\p{L}]*)(\p{L})/u, (_m, lead: string, ch: string) => lead + ch.toUpperCase());
      capitalizeNext = false;
    }
    out.push(tok);
    i++;
  }
  return out.join(" ");
}
