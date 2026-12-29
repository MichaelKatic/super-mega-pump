import { describe, expect, it } from "vitest";
import { fileUrlToPath } from "../components/FileRef.js";

describe("file links in markdown", () => {
  it("turns file URLs into plain paths", () => {
    expect(fileUrlToPath("file:///C:/Users/me/Desktop/christmas%20planning/a_b.jpg")).toBe(
      "C:/Users/me/Desktop/christmas planning/a_b.jpg",
    );
    expect(fileUrlToPath("file:///home/me/x.txt")).toBe("/home/me/x.txt");
  });
});
