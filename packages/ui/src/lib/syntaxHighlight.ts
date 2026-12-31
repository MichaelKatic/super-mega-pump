export type SyntaxTokenType =
  | "kw"
  | "str"
  | "com"
  | "num"
  | "fn"
  | "typ"
  | "prop"
  | "op"
  | "var"
  | "tag"
  | "attr"
  | "plain";

export interface SyntaxToken {
  type: SyntaxTokenType;
  text: string;
}

interface Rule {
  type: SyntaxTokenType;
  re: RegExp;
}

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

interface LangDef {
  label: string;
  rules: Rule[];
  keywords?: Set<string>;
  types?: Set<string>;
}

const NUM = /(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/y;
const IDENT = /[A-Za-z_$][\w$]*/y;
const OP = /[-+*/%=<>!&|^~?:;,.(){}[\]@]+/y;

function r(type: SyntaxTokenType, re: RegExp): Rule {
  return { type, re: new RegExp(re.source, re.flags.includes("y") ? re.flags : re.flags + "y") };
}

const cStyleComments = [
  r("com", /\/\/[^\n]*/),
  r("com", /\/\*[\s\S]*?(?:\*\/|$)/),
];

const LANGS: Record<string, LangDef> = {
  typescript: {
    label: "TypeScript",
    keywords: words(
      "const let var function return if else for while do switch case break continue new class extends implements interface type enum import export from as default async await try catch finally throw typeof instanceof in of void delete yield static public private protected readonly abstract declare namespace keyof satisfies this super null undefined true false",
    ),
    types: words("string number boolean any unknown never object void bigint symbol Promise Array Record Map Set Partial Readonly"),
    rules: [
      ...cStyleComments,
      r("str", /`(?:\\[\s\S]|[^`\\])*(?:`|$)/),
      r("str", /"(?:\\.|[^"\\\n])*(?:"|$)/),
      r("str", /'(?:\\.|[^'\\\n])*(?:'|$)/),
    ],
  },
  javascript: {
    label: "JavaScript",
    keywords: words(
      "const let var function return if else for while do switch case break continue new class extends import export from as default async await try catch finally throw typeof instanceof in of void delete yield static this super null undefined true false",
    ),
    rules: [
      ...cStyleComments,
      r("str", /`(?:\\[\s\S]|[^`\\])*(?:`|$)/),
      r("str", /"(?:\\.|[^"\\\n])*(?:"|$)/),
      r("str", /'(?:\\.|[^'\\\n])*(?:'|$)/),
    ],
  },
  python: {
    label: "Python",
    keywords: words(
      "def class return if elif else for while in not and or is import from as with try except finally raise pass break continue lambda yield async await global nonlocal None True False self",
    ),
    rules: [
      r("com", /#[^\n]*/),
      r("str", /(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/),
      r("str", /[fFrRbB]?"(?:\\.|[^"\\\n])*(?:"|$)/),
      r("str", /[fFrRbB]?'(?:\\.|[^'\\\n])*(?:'|$)/),
      r("attr", /@[A-Za-z_][\w.]*/),
    ],
  },
  json: {
    label: "JSON",
    keywords: words("true false null"),
    rules: [
      r("prop", /"(?:\\.|[^"\\\n])*"(?=\s*:)/),
      r("str", /"(?:\\.|[^"\\\n])*(?:"|$)/),
    ],
  },
  css: {
    label: "CSS",
    rules: [
      r("com", /\/\*[\s\S]*?(?:\*\/|$)/),
      r("str", /"(?:\\.|[^"\\\n])*(?:"|$)/),
      r("str", /'(?:\\.|[^'\\\n])*(?:'|$)/),
      r("kw", /@[\w-]+/),
      r("num", /#[\da-fA-F]{3,8}\b/),
      r("num", /-?\d*\.?\d+(?:px|rem|em|%|vh|vw|s|ms|deg)?/),
      r("var", /--[\w-]+/),
      r("prop", /[\w-]+(?=\s*:(?!:))/),
      r("typ", /[.#][A-Za-z_][\w-]*/),
      r("fn", /[\w-]+(?=\()/),
    ],
  },
  html: {
    label: "HTML",
    rules: [
      r("com", /<!--[\s\S]*?(?:-->|$)/),
      r("tag", /<\/?[A-Za-z][\w:-]*/),
      r("tag", /\/?>/),
      r("str", /"[^"]*"/),
      r("str", /'[^']*'/),
      r("attr", /[A-Za-z_:@][\w:.-]*(?==)/),
    ],
  },
  bash: {
    label: "Bash",
    keywords: words("if then else elif fi for while do done case esac function in return export local echo cd exit set unset source"),
    rules: [
      r("com", /#[^\n]*/),
      r("str", /"(?:\\.|[^"\\])*(?:"|$)/),
      r("str", /'[^']*(?:'|$)/),
      r("var", /\$(?:\{[^}]*\}|[A-Za-z_]\w*|\d)/),
      r("prop", /(?<=\s)--?[A-Za-z][\w-]*/),
    ],
  },
  rust: {
    label: "Rust",
    keywords: words(
      "fn let mut const static struct enum impl trait pub use mod crate self Self super match if else for while loop in return break continue as ref move async await unsafe where type dyn true false",
    ),
    types: words("i8 i16 i32 i64 u8 u16 u32 u64 usize isize f32 f64 bool str String Vec Option Result Box"),
    rules: [
      ...cStyleComments,
      r("str", /"(?:\\.|[^"\\])*(?:"|$)/),
      r("str", /'(?:\\.|[^'\\\n])'/),
      r("attr", /#!?\[[^\]]*\]/),
      r("fn", /[a-z_]\w*!(?=\()/),
    ],
  },
  go: {
    label: "Go",
    keywords: words(
      "func package import var const type struct interface map chan go defer return if else for range switch case default break continue select fallthrough nil true false",
    ),
    types: words("string int int8 int16 int32 int64 uint uint8 uint16 uint32 uint64 float32 float64 bool byte rune error any"),
    rules: [
      ...cStyleComments,
      r("str", /`[^`]*(?:`|$)/),
      r("str", /"(?:\\.|[^"\\\n])*(?:"|$)/),
      r("str", /'(?:\\.|[^'\\\n])+'/),
    ],
  },
  sql: {
    label: "SQL",
    keywords: words(
      "select from where and or not insert into values update set delete create table alter drop index join left right inner outer on group by order having limit offset as distinct null is in like between primary key foreign references default union all case when then else end",
    ),
    types: words("int integer text varchar boolean timestamp date real float bigint serial"),
    rules: [
      r("com", /--[^\n]*/),
      r("com", /\/\*[\s\S]*?(?:\*\/|$)/),
      r("str", /'(?:''|[^'])*(?:'|$)/),
    ],
  },
  lua: {
    label: "Lua",
    keywords: words(
      "and break do else elseif end false for function goto if in local nil not or repeat return then true until while continue export type self",
    ),
    types: words("string table math os io coroutine debug utf8 task"),
    rules: [
      r("com", /--\[(=*)\[[\s\S]*?(?:\]\1\]|$)/),
      r("com", /--[^\n]*/),
      r("str", /\[(=*)\[[\s\S]*?(?:\]\1\]|$)/),
      r("str", /"(?:\\[\s\S]|[^"\\\n])*(?:"|$)/),
      r("str", /'(?:\\[\s\S]|[^'\\\n])*(?:'|$)/),
      r("str", /`(?:\\[\s\S]|[^`\\])*(?:`|$)/),
      r("attr", /@[A-Za-z_]\w*/),
    ],
  },
  csharp: {
    label: "C#",
    keywords: words(
      "using namespace class struct interface enum public private protected internal static readonly const new return if else for foreach while do switch case break continue try catch finally throw async await var void this base null true false override virtual abstract sealed partial get set in out ref is as",
    ),
    types: words("string int long bool double float decimal object char byte Task List Dictionary IEnumerable"),
    rules: [
      ...cStyleComments,
      r("str", /@?"(?:\\.|[^"\\\n])*(?:"|$)/),
      r("str", /'(?:\\.|[^'\\\n])+'/),
      r("attr", /\[[A-Z]\w*(?:\([^)]*\))?\]/),
    ],
  },
};

export const SYNTAX_LANGUAGES = Object.entries(LANGS).map(([id, def]) => ({
  id,
  label: def.label,
}));

const ALIASES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  py: "python",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  rs: "rust",
  golang: "go",
  cs: "csharp",
  luau: "lua",
  "c#": "csharp",
  htm: "html",
  xml: "html",
  svg: "html",
  jsonc: "json",
  scss: "css",
  yaml: "bash",
  yml: "bash",
};

export function resolveLanguage(lang: string): string | null {
  const key = lang.trim().toLowerCase();
  if (LANGS[key]) return key;
  return ALIASES[key] ?? null;
}

const MAX_HIGHLIGHT_CHARS = 60_000;

export function tokenize(code: string, lang: string): SyntaxToken[] {
  const id = resolveLanguage(lang);
  if (!id || code.length > MAX_HIGHLIGHT_CHARS) {
    return [{ type: "plain", text: code }];
  }
  const def = LANGS[id]!;
  const out: SyntaxToken[] = [];
  const push = (type: SyntaxTokenType, text: string) => {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  };

  let i = 0;
  const n = code.length;
  outer: while (i < n) {
    const ch = code[i]!;
    if (/\s/.test(ch)) {
      let j = i + 1;
      while (j < n && /\s/.test(code[j]!)) j++;
      push("plain", code.slice(i, j));
      i = j;
      continue;
    }
    for (const rule of def.rules) {
      rule.re.lastIndex = i;
      const m = rule.re.exec(code);
      if (m && m[0].length > 0) {
        push(rule.type, m[0]);
        i += m[0].length;
        continue outer;
      }
    }
    NUM.lastIndex = i;
    const num = NUM.exec(code);
    if (num && num[0].length > 0) {
      push("num", num[0]);
      i += num[0].length;
      continue;
    }
    IDENT.lastIndex = i;
    const id2 = IDENT.exec(code);
    if (id2) {
      const word = id2[0];
      let type: SyntaxTokenType = "plain";
      if (def.keywords?.has(word) || def.keywords?.has(word.toLowerCase()) && id === "sql") {
        type = "kw";
      } else if (def.types?.has(word) || (/^[A-Z][\w]*$/.test(word) && word.length > 1 && !/^[A-Z0-9_]+$/.test(word))) {
        type = "typ";
      } else if (/^\s*\(/.test(code.slice(i + word.length, i + word.length + 4))) {
        type = "fn";
      } else if (i > 0 && code[i - 1] === "." && id !== "css") {
        type = "prop";
      }
      push(type, word);
      i += word.length;
      continue;
    }
    OP.lastIndex = i;
    const op = OP.exec(code);
    if (op && op[0].length > 0) {
      push("op", op[0]);
      i += op[0].length;
      continue;
    }
    push("plain", ch);
    i++;
  }
  return out;
}

export const SAMPLE_CODE: Record<string, string> = {
  typescript: `import { useState } from "react";

interface Props {
  title: string;
  count?: number;
}

/** Counter that doubles on demand */
export async function Counter({ title, count = 0 }: Props) {
  const [value, setValue] = useState<number>(count);
  const label = \`\${title}: \${value}\`;
  if (value > 10) throw new Error("Too high!");
  await fetch("/api/log", { method: "POST" });
  return value * 2; // done
}`,
  javascript: `const express = require("express");
const app = express();

// Return all users
app.get("/users/:id", async (req, res) => {
  const user = await db.find({ id: Number(req.params.id) });
  if (!user) return res.status(404).json({ error: "Not found" });
  res.json(user);
});

app.listen(3000, () => console.log("Listening on 3000"));`,
  python: `import asyncio
from dataclasses import dataclass

@dataclass
class Job:
    name: str
    retries: int = 3

async def run(job: Job) -> bool:
    """Run a job with retries."""
    for attempt in range(job.retries):
        print(f"{job.name}: attempt {attempt + 1}")  # log
        if await asyncio.sleep(0.5) is None:
            return True
    return False`,
  json: `{
  "name": "super-mega-pump",
  "version": "0.1.0",
  "private": true,
  "scripts": { "build": "vite build", "test": "vitest run" },
  "dependencies": { "react": "^19.0.0" },
  "workspaces": null,
  "stable": false
}`,
  css: `/* Card styles */
@media (min-width: 768px) {
  .card:hover > .title {
    color: #22d3ee;
    margin: 0 1.5rem;
    transition: color 0.2s ease-in-out;
    background: var(--smp-surface);
  }
}`,
  html: `<!-- Hero section -->
<section class="hero" id="top">
  <h1 data-state="ready">Super Mega Pump</h1>
  <a href="/docs" target="_blank">Read the docs</a>
  <button disabled onclick="start()">Go</button>
</section>`,
  bash: `#!/usr/bin/env bash
# Build and deploy
set -e
NAME="smp"
for pkg in core ui shared; do
  echo "Building $pkg..."
  pnpm --filter "@pump/$pkg" build
done
if [ -f "./dist/$NAME.exe" ]; then cd dist && ls -la; fi`,
  rust: `use std::collections::HashMap;

#[derive(Debug, Clone)]
struct Pump { id: u32, name: String }

impl Pump {
    pub fn new(id: u32, name: &str) -> Self {
        Self { id, name: name.to_string() } // build it
    }
}

fn main() {
    let mut pumps: HashMap<u32, Pump> = HashMap::new();
    pumps.insert(1, Pump::new(1, "Mega"));
    println!("{:?}", pumps.get(&1));
}`,
  go: `package main

import "fmt"

type Pump struct {
	ID   int
	Name string
}

// Describe prints the pump
func (p *Pump) Describe() string {
	return fmt.Sprintf("%d: %s", p.ID, p.Name)
}

func main() {
	p := &Pump{ID: 1, Name: "Super"}
	fmt.Println(p.Describe())
}`,
  sql: `-- Top projects by activity
SELECT p.name, COUNT(m.id) AS messages
FROM projects p
LEFT JOIN messages m ON m.project_id = p.id
WHERE p.archived = 0 AND m.created_at > '2026-01-01'
GROUP BY p.name
ORDER BY messages DESC
LIMIT 10;`,
  csharp: `using System.Collections.Generic;

namespace Pump.Core;

[Serializable]
public class Session
{
    public string Id { get; set; } = "";
    private readonly List<string> _messages = new();

    public async Task<int> SendAsync(string text)
    {
        _messages.Add(text); // queue
        await Task.Delay(100);
        return _messages.Count;
    }
}`,
  lua: `-- Pump controller
local Pump = {}
Pump.__index = Pump

--[[ Creates a pump
     with a name ]]
function Pump.new(name, rate)
  local self = setmetatable({}, Pump)
  self.name = name
  self.rate = rate or 1.5
  return self
end

function Pump:run(times)
  for i = 1, times do
    if i % 2 == 0 then print("tick " .. i) end
  end
end
`,
};
