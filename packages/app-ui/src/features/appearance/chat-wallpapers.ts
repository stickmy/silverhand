import type { MessageStreamWallpaper } from "@silverhand/client";
import cosmosTileUrl from "@/assets/wallpapers/cosmos.svg?url";
import dailyTileUrl from "@/assets/wallpapers/daily.svg?url";
import geoTileUrl from "@/assets/wallpapers/geo.svg?url";
import petsTileUrl from "@/assets/wallpapers/pets.svg?url";
import studioTileUrl from "@/assets/wallpapers/studio.svg?url";
import travelTileUrl from "@/assets/wallpapers/travel.svg?url";
import type { ChatWallpaperBackdrop, ChatWallpaperPresetId, ChatWallpaperSettings } from "./types";

export interface ChatWallpaperPresetSpec {
  id: ChatWallpaperPresetId;
  tileUrl: string;
  /** Multi-stop CSS soft gradient backdrop for light themes. */
  washLight: string;
  washLightInk: string;
  /** Multi-stop CSS soft gradient backdrop for dark themes. */
  washDark: string;
  washDarkInk: string;
  /** Diagonal linear gradient stops for native iOS `CAGradientLayer` (light). */
  nativeLightGradient: readonly [string, string, string];
  /** Diagonal linear gradient stops for native iOS `CAGradientLayer` (dark). */
  nativeDarkGradient: readonly [string, string, string];
  /** Subtle ambient top-left radial glow for native iOS dark wash mode. */
  nativeDarkGlow: string;
}

export const CHAT_WALLPAPER_PRESETS: Readonly<
  Record<ChatWallpaperPresetId, ChatWallpaperPresetSpec>
> = {
  pets: {
    id: "pets",
    tileUrl: petsTileUrl,
    washLight:
      "radial-gradient(circle at 18% 18%, #e4eee2 0%, transparent 56%), radial-gradient(circle at 86% 24%, #dcebe3 0%, transparent 54%), radial-gradient(circle at 74% 86%, #edf0df 0%, transparent 60%), linear-gradient(145deg, #eaf1e8 0%, #dfeae2 52%, #eef2e5 100%)",
    washLightInk: "#355a45",
    washDark:
      "radial-gradient(circle at 20% 20%, rgba(74, 148, 108, 0.22) 0%, transparent 58%), radial-gradient(circle at 84% 78%, rgba(92, 165, 134, 0.16) 0%, transparent 58%), #141a18",
    washDarkInk: "#8ad4ab",
    nativeLightGradient: ["#eaf1e8", "#dfeae2", "#eef2e5"],
    nativeDarkGradient: ["#16211c", "#141a18", "#15201d"],
    nativeDarkGlow: "rgba(74, 148, 108, 0.22)",
  },
  daily: {
    id: "daily",
    tileUrl: dailyTileUrl,
    washLight:
      "radial-gradient(circle at 20% 16%, #f5ece0 0%, transparent 58%), radial-gradient(circle at 84% 26%, #f0e3d6 0%, transparent 55%), radial-gradient(circle at 66% 88%, #f8efe4 0%, transparent 62%), linear-gradient(145deg, #f6f0e8 0%, #efe6db 50%, #f7f1e9 100%)",
    washLightInk: "#6d4c33",
    washDark:
      "radial-gradient(circle at 22% 20%, rgba(196, 140, 92, 0.18) 0%, transparent 58%), radial-gradient(circle at 80% 80%, rgba(168, 114, 78, 0.15) 0%, transparent 56%), #1b1715",
    washDarkInk: "#e0b692",
    nativeLightGradient: ["#f6f0e8", "#efe6db", "#f7f1e9"],
    nativeDarkGradient: ["#231c18", "#1b1715", "#201916"],
    nativeDarkGlow: "rgba(196, 140, 92, 0.18)",
  },
  cosmos: {
    id: "cosmos",
    tileUrl: cosmosTileUrl,
    washLight:
      "radial-gradient(circle at 18% 20%, #e7ecfb 0%, transparent 56%), radial-gradient(circle at 82% 22%, #ece7f9 0%, transparent 54%), radial-gradient(circle at 60% 86%, #e4effa 0%, transparent 58%), linear-gradient(145deg, #eceffa 0%, #e7e7f6 52%, #eef2fb 100%)",
    washLightInk: "#3e4884",
    washDark:
      "radial-gradient(circle at 22% 18%, rgba(112, 128, 240, 0.24) 0%, transparent 55%), radial-gradient(circle at 82% 76%, rgba(158, 118, 232, 0.20) 0%, transparent 56%), #131522",
    washDarkInk: "#a5b4fc",
    nativeLightGradient: ["#eceffa", "#e7e7f6", "#eef2fb"],
    nativeDarkGradient: ["#181b30", "#131522", "#1a172c"],
    nativeDarkGlow: "rgba(112, 128, 240, 0.24)",
  },
  studio: {
    id: "studio",
    tileUrl: studioTileUrl,
    washLight:
      "radial-gradient(circle at 18% 18%, #e8eff8 0%, transparent 56%), radial-gradient(circle at 84% 26%, #e6edf5 0%, transparent 54%), radial-gradient(circle at 70% 84%, #edf1f8 0%, transparent 60%), linear-gradient(145deg, #eef2f7 0%, #e5ecf4 52%, #f1f4f9 100%)",
    washLightInk: "#344b6d",
    washDark:
      "radial-gradient(circle at 18% 22%, rgba(96, 146, 224, 0.19) 0%, transparent 56%), radial-gradient(circle at 84% 78%, rgba(86, 178, 188, 0.14) 0%, transparent 56%), #151921",
    washDarkInk: "#8ab8f6",
    nativeLightGradient: ["#eef2f7", "#e5ecf4", "#f1f4f9"],
    nativeDarkGradient: ["#18202c", "#151921", "#161f26"],
    nativeDarkGlow: "rgba(96, 146, 224, 0.19)",
  },
  travel: {
    id: "travel",
    tileUrl: travelTileUrl,
    washLight:
      "radial-gradient(circle at 16% 18%, #e3f1f6 0%, transparent 56%), radial-gradient(circle at 84% 22%, #e6f2ec 0%, transparent 54%), radial-gradient(circle at 72% 88%, #f3efe4 0%, transparent 60%), linear-gradient(145deg, #e7f2f6 0%, #e9f3ee 52%, #f2f1e9 100%)",
    washLightInk: "#2d5d6a",
    washDark:
      "radial-gradient(circle at 20% 20%, rgba(66, 158, 184, 0.21) 0%, transparent 56%), radial-gradient(circle at 82% 80%, rgba(88, 168, 150, 0.15) 0%, transparent 56%), #131b1f",
    washDarkInk: "#84cedb",
    nativeLightGradient: ["#e7f2f6", "#e9f3ee", "#f2f1e9"],
    nativeDarkGradient: ["#152229", "#131b1f", "#152221"],
    nativeDarkGlow: "rgba(66, 158, 184, 0.21)",
  },
  geo: {
    id: "geo",
    tileUrl: geoTileUrl,
    washLight:
      "radial-gradient(circle at 20% 20%, #f4f2ec 0%, transparent 56%), radial-gradient(circle at 84% 78%, #ebe8e0 0%, transparent 56%), linear-gradient(145deg, #f5f3ee 0%, #edeae3 100%)",
    washLightInk: "#544f46",
    washDark:
      "radial-gradient(circle at 22% 20%, rgba(190, 184, 174, 0.10) 0%, transparent 56%), #191a1d",
    washDarkInk: "#bdbbb5",
    nativeLightGradient: ["#f5f3ee", "#f1eee8", "#edeae3"],
    nativeDarkGradient: ["#1e1f22", "#191a1d", "#1b1c1f"],
    nativeDarkGlow: "rgba(190, 184, 174, 0.10)",
  },
};

export const DESKTOP_WALLPAPER_TILE_SIZE = 420;
export const COMPACT_WALLPAPER_TILE_SIZE = 340;
export const WALLPAPER_SVG_VIEWBOX_SIZE = 480;

export interface ScreenshotWallpaper {
  preset: ChatWallpaperPresetId;
  backdropBackground: string;
  patternOpacity: number;
  tileSizePx: number;
  /** Tinted inner SVG markup of the 480x480 tile, safe to embed inside an
   *  inline `<pattern>` during static image export without external fetches. */
  tileInnerSvg: string;
}

const rawTileInnerCache = new Map<ChatWallpaperPresetId, string>();

// Lazy `?raw` loaders code-split each tile out of the startup bundle while
// working uniformly across `file://` (packaged Electron), `capacitor://` (iOS),
// and `http(s)://` (Web) without `fetch()` scheme restrictions.
const WALLPAPER_RAW_LOADERS: Readonly<
  Record<ChatWallpaperPresetId, () => Promise<{ default: string }>>
> = {
  pets: () => import("@/assets/wallpapers/pets.svg?raw"),
  daily: () => import("@/assets/wallpapers/daily.svg?raw"),
  cosmos: () => import("@/assets/wallpapers/cosmos.svg?raw"),
  studio: () => import("@/assets/wallpapers/studio.svg?raw"),
  travel: () => import("@/assets/wallpapers/travel.svg?raw"),
  geo: () => import("@/assets/wallpapers/geo.svg?raw"),
};

/** Extracts the child markup inside `<svg ...>...</svg>` from a tile SVG file. */
export function extractSvgInnerMarkup(rawSvg: string): string {
  const openEnd = rawSvg.indexOf(">");
  const closeStart = rawSvg.lastIndexOf("</svg>");
  if (openEnd === -1 || closeStart === -1 || closeStart <= openEnd) {
    return "";
  }
  return rawSvg.slice(openEnd + 1, closeStart).trim();
}

async function loadWallpaperTileInnerSvg(preset: ChatWallpaperPresetId): Promise<string | null> {
  const cached = rawTileInnerCache.get(preset);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const mod = await WALLPAPER_RAW_LOADERS[preset]();
    const inner = extractSvgInnerMarkup(mod.default);
    if (!inner) {
      return null;
    }
    rawTileInnerCache.set(preset, inner);
    return inner;
  } catch {
    return null;
  }
}

/** Resolves a self-contained, inline-SVG wallpaper payload for `MessageScreenshotView`
 *  so `html-to-image` captures the exact active chat background across Electron
 *  and iOS WebKit without external `mask-image` URL failures. Never rejects. */
export async function prepareScreenshotWallpaper(
  wallpaper: ChatWallpaperSettings | undefined,
  options: { dark: boolean; themePatternInk: string; tileSizePx: number },
): Promise<ScreenshotWallpaper | null> {
  if (!wallpaper) {
    return null;
  }
  const inner = await loadWallpaperTileInnerSvg(wallpaper.preset);
  if (!inner) {
    return null;
  }
  const paint = resolveWebWallpaperPaint(wallpaper, {
    dark: options.dark,
    tileSizePx: options.tileSizePx,
  });
  const concreteInk = wallpaper.backdrop === "wash" ? paint.patternColor : options.themePatternInk;
  const tintedInner = inner.replaceAll("#000000", concreteInk);

  return {
    preset: wallpaper.preset,
    backdropBackground: paint.backdropBackground,
    patternOpacity: paint.patternOpacity,
    tileSizePx: paint.tileSizePx,
    tileInnerSvg: tintedInner,
  };
}

/** Optical opacity calibration so soft-wash and dark themes hit sweet-spot
 *  message legibility automatically at the same slider value. */
export function effectiveWallpaperOpacity(
  intensity: number,
  backdrop: ChatWallpaperBackdrop,
  dark: boolean,
): number {
  const factor = backdrop === "wash" ? (dark ? 1.25 : 1.15) : dark ? 0.85 : 0.72;
  return Math.min(0.32, Math.max(0.02, Number(((intensity / 100) * factor).toFixed(4))));
}

export interface WebWallpaperPaint {
  backdropBackground: string;
  tileUrl: string;
  patternColor: string;
  patternOpacity: number;
  tileSizePx: number;
}

export function resolveWebWallpaperPaint(
  wallpaper: ChatWallpaperSettings,
  options: { dark: boolean; tileSizePx?: number },
): WebWallpaperPaint {
  const spec = CHAT_WALLPAPER_PRESETS[wallpaper.preset];
  const useWash = wallpaper.backdrop === "wash";
  const dark = options.dark;

  return {
    backdropBackground: useWash ? (dark ? spec.washDark : spec.washLight) : "var(--pane-bg)",
    tileUrl: spec.tileUrl,
    patternColor: useWash ? (dark ? spec.washDarkInk : spec.washLightInk) : "var(--text-primary)",
    patternOpacity: effectiveWallpaperOpacity(wallpaper.intensity, wallpaper.backdrop, dark),
    tileSizePx: options.tileSizePx ?? DESKTOP_WALLPAPER_TILE_SIZE,
  };
}

export function resolveNativeStreamWallpaper(
  wallpaper: ChatWallpaperSettings | undefined,
  options: { dark: boolean; themePatternInk: string; tileSize?: number },
): MessageStreamWallpaper | undefined {
  if (!wallpaper) {
    return undefined;
  }
  const spec = CHAT_WALLPAPER_PRESETS[wallpaper.preset];
  const useWash = wallpaper.backdrop === "wash";
  const dark = options.dark;

  return {
    preset: spec.id,
    tileSize: options.tileSize ?? COMPACT_WALLPAPER_TILE_SIZE,
    patternColor: useWash ? (dark ? spec.washDarkInk : spec.washLightInk) : options.themePatternInk,
    patternOpacity: effectiveWallpaperOpacity(wallpaper.intensity, wallpaper.backdrop, dark),
    ...(useWash
      ? {
          gradientColors: [...(dark ? spec.nativeDarkGradient : spec.nativeLightGradient)],
          ...(dark ? { glowColor: spec.nativeDarkGlow } : {}),
        }
      : {}),
  };
}
