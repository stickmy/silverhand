import type { CSSProperties } from "react";
import { useAppearance } from "./use-appearance";
import {
  COMPACT_WALLPAPER_TILE_SIZE,
  DESKTOP_WALLPAPER_TILE_SIZE,
  resolveWebWallpaperPaint,
} from "./chat-wallpapers";
import type { ChatWallpaperSettings } from "./types";
import { useCompactLayout } from "@/navigation/layout";
import { getOptionalPlatform } from "@/platform";

const DARK_THEMES = new Set(["slack-dark"]);

export function isDarkAppearanceTheme(theme: string): boolean {
  return DARK_THEMES.has(theme);
}

/** Pure presentational wallpaper surface (backdrop + seamless masked SVG tile).
 *  Reused by both the live conversation canvas and Settings preview cards. */
export function ChatWallpaperSurface({
  wallpaper,
  dark,
  tileSizePx,
}: {
  wallpaper: ChatWallpaperSettings;
  dark: boolean;
  tileSizePx: number;
}): JSX.Element {
  const paint = resolveWebWallpaperPaint(wallpaper, { dark, tileSizePx });
  const maskUrl = `url("${paint.tileUrl}")`;
  const maskSize = `${paint.tileSizePx}px ${paint.tileSizePx}px`;

  const patternStyle: CSSProperties = {
    backgroundColor: paint.patternColor,
    opacity: paint.patternOpacity,
    maskImage: maskUrl,
    WebkitMaskImage: maskUrl,
    maskRepeat: "repeat",
    WebkitMaskRepeat: "repeat",
    maskSize,
    WebkitMaskSize: maskSize,
  };

  return (
    <div
      aria-hidden="true"
      data-chat-wallpaper={wallpaper.preset}
      data-chat-wallpaper-backdrop={wallpaper.backdrop}
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
    >
      <div className="absolute inset-0" style={{ background: paint.backdropBackground }} />
      <div className="absolute inset-0" style={patternStyle} />
    </div>
  );
}

/** Live conversation wallpaper backdrop wired to the user's Appearance store.
 *  Renders nothing when wallpaper is set to None or when the native iOS
 *  message stream draws the wallpaper natively. */
export function ChatWallpaperLayer(): JSX.Element | null {
  const { appearance } = useAppearance();
  const compact = useCompactLayout();
  if (!appearance.wallpaper || getOptionalPlatform()?.messageStream) {
    return null;
  }

  return (
    <ChatWallpaperSurface
      wallpaper={appearance.wallpaper}
      dark={isDarkAppearanceTheme(appearance.theme)}
      tileSizePx={compact ? COMPACT_WALLPAPER_TILE_SIZE : DESKTOP_WALLPAPER_TILE_SIZE}
    />
  );
}
