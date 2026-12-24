import { describe, expect, it } from "vitest";
import { messageStreamTrackClass } from "./use-message-layout-mode";

describe("messageStreamTrackClass", () => {
  it("stretches full-width in all-left mode", () => {
    expect(messageStreamTrackClass("all-left")).toBe("w-full");
  });

  it("centers on the 1440px rail in user-right mode", () => {
    expect(messageStreamTrackClass("user-right")).toBe("mx-auto w-full max-w-360");
  });
});
