import { describe, expect, it } from "vitest";
import { isMaintainer, isSmpUpstream, parseGithubSlug } from "../git/smpPolicy.js";

describe("smpPolicy", () => {
  it("parses github remote urls", () => {
    expect(parseGithubSlug("https://github.com/MichaelKatic/super-mega-pump.git")).toBe("MichaelKatic/super-mega-pump");
    expect(parseGithubSlug("git@github.com:MichaelKatic/super-mega-pump.git")).toBe("MichaelKatic/super-mega-pump");
    expect(parseGithubSlug("https://example.com/x/y")).toBeNull();
  });
  it("detects the upstream repo case-insensitively", () => {
    expect(isSmpUpstream("michaelkatic/Super-Mega-Pump")).toBe(true);
    expect(isSmpUpstream("someone/super-mega-pump")).toBe(false);
    expect(isSmpUpstream(null)).toBe(false);
  });
  it("only treats listed logins as maintainers", () => {
    expect(isMaintainer("MichaelKatic", {})).toBe(true);
    expect(isMaintainer("stranger", {})).toBe(false);
    expect(isMaintainer(null, {})).toBe(false);
    expect(isMaintainer("friend", { PUMP_MAINTAINERS: "friend" })).toBe(true);
  });
});
