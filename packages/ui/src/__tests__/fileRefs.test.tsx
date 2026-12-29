import { describe, expect, it } from "vitest";
import { filePathOf, linkifyFiles, toProjectRelative } from "../components/FileRef.js";

const refs = (text: string) =>
  linkifyFiles(text, "k")
    .filter((n) => typeof n !== "string")
    .map((n) => (n as { props: { display: string } }).props.display);

describe("file references", () => {
  it("finds paths in prose but not versions, domains or URLs", () => {
    expect(refs("open demos/ascii-animations/index.html directly, and src/a.ts:42.")).toEqual([
      "demos/ascii-animations/index.html",
      "src/a.ts:42",
    ]);
    expect(refs("version v0.1.0, see example.com and https://x.dev/app/main.js e.g. now")).toEqual([]);
    expect(refs("edited C:\\proj\\src\\main.ts today")).toEqual(["C:\\proj\\src\\main.ts"]);
  });

  it("recognises backticked paths and maps them to the project", () => {
    expect(filePathOf("packages/ui/src/store.ts")).toBe("packages/ui/src/store.ts");
    expect(filePathOf("npm run build")).toBeNull();
    expect(toProjectRelative("./src/a.ts", "C:\\proj")).toBe("src/a.ts");
    expect(toProjectRelative("C:\\proj\\src\\a.ts", "C:\\proj")).toBe("src/a.ts");
    expect(toProjectRelative("C:\\other\\a.ts", "C:\\proj")).toBeNull();
    expect(toProjectRelative("../a.ts", "C:\\proj")).toBeNull();
  });
});
