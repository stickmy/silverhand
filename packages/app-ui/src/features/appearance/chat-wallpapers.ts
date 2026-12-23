import type { MessageStreamWallpaper } from "@silverhand/client";
import cosmosTileUrl from "@/assets/wallpapers/cosmos.svg?url";
import dailyTileUrl from "@/assets/wallpapers/daily.svg?url";
import geoTileUrl from "@/assets/wallpapers/geo.svg?url";
import petsTileUrl from "@/assets/wallpapers/pets.svg?url";
import studioTileUrl from "@/assets/wallpapers/studio.svg?url";
import travelTileUrl from "@/assets/wallpapers/travel.svg?url";
import type { ChatWallpaperPresetId, ChatWallpaperSettings } from "./types";

export interface ChatWallpaperPresetSpec {
  id: ChatWallpaperPresetId;
  tileUrl: string;
}

export const CHAT_WALLPAPER_PRESETS: Readonly<
  Record<ChatWallpaperPresetId, ChatWallpaperPresetSpec>
> = {
  pets: { id: "pets", tileUrl: petsTileUrl },
  daily: { id: "daily", tileUrl: dailyTileUrl },
  cosmos: { id: "cosmos", tileUrl: cosmosTileUrl },
  studio: { id: "studio", tileUrl: studioTileUrl },
  travel: { id: "travel", tileUrl: travelTileUrl },
  geo: { id: "geo", tileUrl: geoTileUrl },
};

export const DESKTOP_WALLPAPER_TILE_SIZE = 420;
export const COMPACT_WALLPAPER_TILE_SIZE = 340;
export const WALLPAPER_SVG_VIEWBOX_SIZE = 480;

export interface ScreenshotWallpaper {
  preset: ChatWallpaperPresetId;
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

/** Optical opacity calibration so light and dark theme surfaces keep crisp
 *  message legibility at the same slider value. */
export function effectiveWallpaperOpacity(intensity: number, dark: boolean): number {
  const factor = dark ? 0.85 : 0.72;
  return Math.min(0.28, Math.max(0.02, Number(((intensity / 100) * factor).toFixed(4))));
}

export interface WebWallpaperPaint {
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
  return {
    tileUrl: spec.tileUrl,
    patternColor: "var(--text-primary)",
    patternOpacity: effectiveWallpaperOpacity(wallpaper.intensity, options.dark),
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
  return {
    preset: spec.id,
    tileSize: options.tileSize ?? COMPACT_WALLPAPER_TILE_SIZE,
    patternColor: options.themePatternInk,
    patternOpacity: effectiveWallpaperOpacity(wallpaper.intensity, options.dark),
  };
}

/** Resolves a self-contained, inline-SVG wallpaper payload for `MessageScreenshotView`
 *  so `html-to-image` captures the exact active chat pattern across Electron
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
  return {
    preset: wallpaper.preset,
    patternOpacity: paint.patternOpacity,
    tileSizePx: paint.tileSizePx,
    tileInnerSvg: inner.replaceAll("#000000", options.themePatternInk),
  };
}
