import { describe, expect, it } from "vitest";
import { tokenize } from "../lib/syntaxHighlight.js";

describe("lua highlighting", () => {
  it("colours keywords, comments, long strings and long comments", () => {
    const code = `-- hi\nlocal x = "a" .. [[long\nstr]]\n--[==[ block\n]==]\nfunction f() return nil end`;
    const t = tokenize(code, "lua");
    const of = (type: string) => t.filter((x) => x.type === type).map((x) => x.text);
    expect(of("com")).toEqual(["-- hi", "--[==[ block\n]==]"]);
    expect(of("str")).toEqual(['"a"', "[[long\nstr]]"]);
    expect(of("kw")).toEqual(expect.arrayContaining(["local", "function", "return", "nil", "end"]));
    expect(tokenize("x", "luau")[0]!.type).toBe("plain");
  });
});
