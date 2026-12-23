import { describe, expect, it } from "vitest";
import { syncWallpaperCatalog } from "../scripts/sync-wallpapers.mjs";

describe("iOS native SVG wallpaper catalog", () => {
  it("stays in exact parity with packages/app-ui/src/assets/wallpapers", () => {
    const result = syncWallpaperCatalog({ check: true });
    expect(result.count).toBe(6);
    expect(result.drift).toEqual([]);
  });
});
