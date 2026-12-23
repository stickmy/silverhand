import { describe, expect, it } from "vitest";
import { applyAppearanceOverrides, APPEARANCE_TOKENS } from "./apply";
import {
  effectiveWallpaperOpacity,
  resolveNativeStreamWallpaper,
  resolveWebWallpaperPaint,
} from "./chat-wallpapers";
import { parseAppearance, parseAppearanceJson } from "./parse";
import {
  CHAT_WALLPAPER_INTENSITY_MAX,
  CHAT_WALLPAPER_INTENSITY_MIN,
  DEFAULT_CHAT_WALLPAPER_BACKDROP,
  DEFAULT_CHAT_WALLPAPER_INTENSITY,
  LEGACY_THEME_IDS,
  THEME_IDS,
} from "./types";

class StyleStub {
  values = new Map<string, string>();
  removed: string[] = [];

  setProperty(property: string, value: string | null): void {
    if (value !== null) this.values.set(property, value);
  }

  removeProperty(property: string): string {
    this.removed.push(property);
    const prev = this.values.get(property) ?? "";
    this.values.delete(property);
    return prev;
  }
}

describe("parseAppearance", () => {
  it("keeps the legacy theme-only shape", () => {
    expect(parseAppearance({ theme: "poster" })).toEqual({
      theme: "poster",
    });
  });

  it("falls back to the current default theme when input is missing or bad", () => {
    expect(parseAppearance(null)).toEqual({ theme: "studio-light" });
    expect(parseAppearanceJson("{bad json")).toEqual({ theme: "studio-light" });
    expect(parseAppearance({ theme: "unknown" })).toEqual({
      theme: "studio-light",
    });
  });

  it("normalizes shared font size and trims font families", () => {
    expect(
      parseAppearance({
        theme: "poster",
        fontSize: 100,
        prose: { fontFamily: "  Georgia, serif  " },
        code: { fontFamily: "   " },
      }),
    ).toEqual({
      theme: "poster",
      // Clamped to FONT_SIZE_MAX.
      fontSize: 22,
      prose: { fontFamily: "Georgia, serif" },
      // code's fontFamily was empty after trim, so the slot drops.
    });
  });

  it("drops non-number sizes instead of coercing strings", () => {
    expect(
      parseAppearance({
        theme: "studio-light",
        fontSize: "16",
      }),
    ).toEqual({ theme: "studio-light" });
  });

  // Renamed-theme compatibility (#task:1656). A user who had picked the
  // old id still carries it in localStorage; without the alias step the
  // unknown id would fail the enum and reset them to the default theme —
  // a silently lost preference, which no type check can catch. Every
  // entry in LEGACY_THEME_IDS must land on a live id, and the rest of
  // the settings blob must survive the rewrite.
  it("maps every legacy theme id onto a current one", () => {
    for (const [legacy, current] of Object.entries(LEGACY_THEME_IDS)) {
      expect(THEME_IDS).toContain(current);
      expect(parseAppearance({ theme: legacy, fontSize: 16 })).toEqual({
        theme: current,
        fontSize: 16,
      });
      expect(parseAppearanceJson(JSON.stringify({ theme: legacy }))).toEqual({
        theme: current,
      });
    }
  });
});

describe("applyAppearanceOverrides", () => {
  it("writes the shared font size into a single appearance token", () => {
    const style = new StyleStub();
    applyAppearanceOverrides(style, {
      theme: "studio-light",
      fontSize: 16,
      prose: { fontFamily: "Georgia, serif" },
      code: { fontFamily: "Menlo, monospace" },
    });

    expect(style.values).toEqual(
      new Map([
        [APPEARANCE_TOKENS.PROSE_FONT, "Georgia, serif"],
        [APPEARANCE_TOKENS.CODE_FONT, "Menlo, monospace"],
        [APPEARANCE_TOKENS.MARKDOWN_FONT_SIZE, "16px"],
      ]),
    );
  });

  it("removes markdown override tokens when settings reset", () => {
    const style = new StyleStub();
    applyAppearanceOverrides(style, { theme: "poster" });

    expect(style.removed).toEqual([
      APPEARANCE_TOKENS.PROSE_FONT,
      APPEARANCE_TOKENS.CODE_FONT,
      APPEARANCE_TOKENS.MARKDOWN_FONT_SIZE,
    ]);
  });
});

describe("chat wallpaper settings", () => {
  it("parses valid wallpaper settings and clamps intensity", () => {
    expect(
      parseAppearance({
        theme: "studio-light",
        wallpaper: { preset: "pets", backdrop: "wash", intensity: 99 },
      }),
    ).toEqual({
      theme: "studio-light",
      wallpaper: { preset: "pets", backdrop: "wash", intensity: CHAT_WALLPAPER_INTENSITY_MAX },
    });

    expect(
      parseAppearance({
        theme: "slack-dark",
        wallpaper: { preset: "geo", backdrop: "theme", intensity: 1 },
      }),
    ).toEqual({
      theme: "slack-dark",
      wallpaper: { preset: "geo", backdrop: "theme", intensity: CHAT_WALLPAPER_INTENSITY_MIN },
    });
  });

  it("fills defaults for missing backdrop/intensity and drops unknown presets", () => {
    expect(
      parseAppearance({
        theme: "studio-light",
        wallpaper: { preset: "cosmos" },
      }),
    ).toEqual({
      theme: "studio-light",
      wallpaper: {
        preset: "cosmos",
        backdrop: DEFAULT_CHAT_WALLPAPER_BACKDROP,
        intensity: DEFAULT_CHAT_WALLPAPER_INTENSITY,
      },
    });

    expect(
      parseAppearance({
        theme: "studio-light",
        wallpaper: { preset: "not-a-preset", backdrop: "wash", intensity: 11 },
      }),
    ).toEqual({ theme: "studio-light" });
  });

  it("resolves calibrated Web and native iOS wallpaper paint", () => {
    const washLight = resolveWebWallpaperPaint(
      { preset: "pets", backdrop: "wash", intensity: 11 },
      { dark: false },
    );
    expect(washLight.backdropBackground).toContain("linear-gradient");
    expect(washLight.patternColor).toBe("#355a45");
    expect(washLight.patternOpacity).toBe(effectiveWallpaperOpacity(11, "wash", false));

    const themeDark = resolveNativeStreamWallpaper(
      { preset: "geo", backdrop: "theme", intensity: 10 },
      { dark: true, themePatternInk: "#e2e3e3" },
    );
    expect(themeDark).toEqual({
      preset: "geo",
      tileSize: 340,
      patternColor: "#e2e3e3",
      patternOpacity: effectiveWallpaperOpacity(10, "theme", true),
    });

    const washDark = resolveNativeStreamWallpaper(
      { preset: "cosmos", backdrop: "wash", intensity: 11 },
      { dark: true, themePatternInk: "#e2e3e3" },
    );
    expect(washDark?.gradientColors).toHaveLength(3);
    expect(washDark?.glowColor).toBeTruthy();
  });
});
