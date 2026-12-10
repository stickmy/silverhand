import { describe, expect, it } from "vitest";
import { isTiff } from "./tiff";

describe("isTiff", () => {
  it("matches both TIFF spellings, ignoring case and parameters", () => {
    expect(["image/tiff", "image/TIF", "image/tiff; charset=binary"].map(isTiff)).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("leaves browser-native formats alone", () => {
    expect(["image/png", "image/jpeg", "application/octet-stream"].some(isTiff)).toBe(false);
  });
});
