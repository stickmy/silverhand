import { describe, expect, it } from "vitest";
import { draftRecipients } from "./composer-notify";

const roster = (handle: string) => (handle === "alice" ? ("agent" as const) : null);

describe("draftRecipients", () => {
  it("lists resolved shorthand and canonical references once", () => {
    expect(draftRecipients("@alice hi <silverhand://human/shiki> @alice", roster)).toEqual([
      "alice",
      "shiki",
    ]);
  });

  it("ignores unknown handles and plain text", () => {
    expect(draftRecipients("@nobody hello", roster)).toEqual([]);
    expect(draftRecipients("hello", roster)).toEqual([]);
  });
});
