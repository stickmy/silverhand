import { describe, expect, it } from "vitest";
import { syncGlyphCatalog } from "../scripts/sync-glyphs.mjs";

describe("iOS native SVG glyph catalog", () => {
  it("stays in exact parity with packages/app-ui/src/icons", async () => {
    const result = await syncGlyphCatalog({ check: true });
    expect(result.count).toBeGreaterThan(100);
    expect(result.drift).toEqual([]);
  });
});
