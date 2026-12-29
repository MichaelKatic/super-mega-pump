import { describe, expect, it } from "vitest";
import { extractAntigravityUserImages } from "../collector/multiToolCollector.js";

const RAW =
  "<USER_REQUEST>\n\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-24T14:44:46-07:00.\n\n" +
  "The user has uploaded 2 image(s):\n- C:/Users/me/.gemini/antigravity/brain/abc/.user_uploaded/media_1.jpg\n" +
  "- C:/Users/me/.gemini/antigravity/brain/abc/.user_uploaded/notes.txt\n" +
  "You can embed this image in an artifact if you need the USER to review it.\n</ADDITIONAL_METADATA>";

describe("antigravity image-only messages", () => {
  it("lists the uploaded images (and only images) from the metadata block", () => {
    const images = extractAntigravityUserImages(RAW);
    expect(images).toHaveLength(1);
    expect(images[0]!.name).toBe("media_1.jpg");
    expect(images[0]!.mimeType).toBe("image/jpeg");
  });

  it("returns nothing when no images were uploaded", () => {
    expect(extractAntigravityUserImages("<USER_REQUEST>\nhi\n</USER_REQUEST>")).toEqual([]);
  });
});
