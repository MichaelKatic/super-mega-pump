import { describe, expect, it } from "vitest";
import { extractDecisionPrompt } from "../components/DecisionPromptCard.js";

describe("extractDecisionPrompt", () => {
  it("extracts numbered options and detects the recommended choice", () => {
    const sample = [
      "I can try other ways to clean up the names and images for the receipt rows:",
      "",
      '1. **Search by name:** I\'d guess a fuller name for each item from the receipt abbreviation, for example "HW DIECAST" as Hot Wheels cars.',
      "2. **Search by barcode:** I'd look up the barcode numbers printed on the receipt in a free product database.",
      "3. **Look them up yourself:** you could check Walmart's site or app for the few unclear ones and tell me the names.",
      "",
      "I'd go with option 1, and I'd ask you about any abbreviation I can't work out. Want me to start there?",
    ].join("\n");

    const decision = extractDecisionPrompt(sample);
    expect(decision).not.toBeNull();
    expect(decision?.kind).toBe("options");
    expect(decision?.options).toHaveLength(3);
    expect(decision?.options[0]?.label).toBe("Search by name");
    expect(decision?.options[0]?.recommended).toBe(true);
    expect(decision?.options[1]?.label).toBe("Search by barcode");
    expect(decision?.options[1]?.recommended).toBe(false);
    expect(decision?.options[2]?.label).toBe("Look them up yourself");
  });

  it("extracts yes/no confirmation prompts", () => {
    const sample =
      "I've written the script.\n\nWant me to run the script that adds these 43 gifts to your plan file, and then delete the script?";
    const decision = extractDecisionPrompt(sample);
    expect(decision?.kind).toBe("confirm");
    expect(decision?.options).toHaveLength(2);
  });

  it("summarizes what a vague 'do that?' question refers to", () => {
    const sample =
      "Partly. There is a benchmark harness, but it is not in the test suite.\n\nI can add a vitest test that runs a few short fixtures through `transcriber.ts` and checks the text against a WER threshold. It would skip itself if the model isn't installed. Want me to do that?";
    const decision = extractDecisionPrompt(sample);
    expect(decision?.kind).toBe("confirm");
    expect(decision?.context).toMatch(/^I can add a vitest test/);
    expect(decision?.context).not.toMatch(/Want me/);
  });

  it("uses the concrete action from the question when it has one", () => {
    const decision = extractDecisionPrompt(
      "Done.\n\nWant me to delete the temporary migration script and rerun the build?",
    );
    expect(decision?.context).toBe("Delete the temporary migration script and rerun the build");
  });

  it("ignores non-decision numbered summaries", () => {
    const sample = [
      "All done! Here is what I updated:",
      "1. **index.html:** Removed the duplicate heading.",
      "2. **style.css:** Added independent scrolling to the budget panel.",
    ].join("\n");
    expect(extractDecisionPrompt(sample)).toBeNull();
  });
});
