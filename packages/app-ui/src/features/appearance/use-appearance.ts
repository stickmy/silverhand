import { useEffect, useSyncExternalStore } from "react";
import { applyAppearanceOverrides } from "@/features/appearance/apply";
import { parseAppearanceJson } from "@/features/appearance/parse";
import {
  CHAT_WALLPAPER_INTENSITY_MAX,
  CHAT_WALLPAPER_INTENSITY_MIN,
  DEFAULT_APPEARANCE,
  DEFAULT_CHAT_WALLPAPER_INTENSITY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  type AppearanceSettings,
  type ChatWallpaperSettings,
  type MarkdownTextSettings,
  type ThemeId,
} from "@/features/appearance/types";

const STORAGE_KEY = "silverhand:appearance";

function read(): AppearanceSettings {
  if (typeof localStorage === "undefined") return DEFAULT_APPEARANCE;
  return parseAppearanceJson(localStorage.getItem(STORAGE_KEY));
}

function applyTheme(theme: ThemeId): void {
  document.documentElement.dataset["theme"] = theme;
}

/** Strip empty / undefined slots so persisted JSON stays minimal and
 *  `prose: undefined` doesn't round-trip into `prose: {}`. */
function pruneOverrides(appearance: AppearanceSettings): AppearanceSettings {
  const next: AppearanceSettings = { theme: appearance.theme };
  if (appearance.wallpaper) next.wallpaper = appearance.wallpaper;
  if (typeof appearance.fontSize === "number") next.fontSize = appearance.fontSize;
  if (hasOverride(appearance.prose)) next.prose = appearance.prose;
  if (hasOverride(appearance.code)) next.code = appearance.code;
  return next;
}

function clampWallpaperIntensity(n: number): number {
  if (!Number.isFinite(n)) return DEFAULT_CHAT_WALLPAPER_INTENSITY;
  return Math.min(
    CHAT_WALLPAPER_INTENSITY_MAX,
    Math.max(CHAT_WALLPAPER_INTENSITY_MIN, Math.round(n)),
  );
}

function hasOverride(slot: MarkdownTextSettings | undefined): slot is MarkdownTextSettings {
  if (!slot) return false;
  return Boolean(slot.fontFamily);
}

/** Clamp + round a font-size before persisting so renderer state and
 *  storage stay within the documented range without depending on the
 *  parser to fix it on the next read. */
function clampSize(n: number | undefined): number | undefined {
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(n)));
}

export interface UseAppearance {
  appearance: AppearanceSettings;
  setTheme: (theme: ThemeId) => void;
  /** Set or clear the seamless chat background wallpaper. Pass `undefined`
   *  for plain theme background. */
  setWallpaper: (wallpaper: ChatWallpaperSettings | undefined) => void;
  /** Set or clear the font family for `prose` or `code`. Pass
   *  `undefined` to clear; the slot is pruned when its only field
   *  goes empty. */
  setMarkdownFont: (slot: "prose" | "code", value: string | undefined) => void;
  /** Set or clear the *shared* markdown font size. Pass `undefined`
   *  to fall back to the theme default. */
  setMarkdownFontSize: (value: number | undefined) => void;
  /** Wipe overrides — falls back to theme defaults. With no args,
   *  clears font size and both font families; with a slot, clears
   *  just that slot's font family. */
  resetMarkdownText: (slot?: "prose" | "code") => void;
  /** Reset just the shared font size to the theme default. */
  resetMarkdownFontSize: () => void;
}

// One store for every caller: the shell reads the theme for native chrome
// while Settings writes it, so a per-hook state would leave the shell stale.
let current: AppearanceSettings | undefined;
const listeners = new Set<() => void>();

function snapshot(): AppearanceSettings {
  current ??= read();
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setAppearance(update: (prev: AppearanceSettings) => AppearanceSettings): void {
  const next = update(snapshot());
  current = next;
  applyTheme(next.theme);
  applyAppearanceOverrides(document.documentElement.style, next);
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pruneOverrides(next)));
  }
  for (const listener of listeners) {
    listener();
  }
}

export function useAppearance(): UseAppearance {
  const appearance = useSyncExternalStore(subscribe, snapshot, snapshot);

  useEffect(() => {
    const stored = snapshot();
    applyTheme(stored.theme);
    applyAppearanceOverrides(document.documentElement.style, stored);
  }, []);

  return {
    appearance,
    setTheme: (theme) => setAppearance((prev) => ({ ...prev, theme })),
    setWallpaper: (wallpaper) =>
      setAppearance((prev) => {
        const next: AppearanceSettings = { ...prev };
        if (wallpaper) {
          next.wallpaper = {
            preset: wallpaper.preset,
            backdrop: wallpaper.backdrop,
            intensity: clampWallpaperIntensity(wallpaper.intensity),
          };
        } else {
          delete next.wallpaper;
        }
        return next;
      }),
    setMarkdownFont: (slot, value) =>
      setAppearance((prev) => {
        const trimmed = typeof value === "string" ? value.trim() : "";
        const nextSlot: MarkdownTextSettings = {};
        if (trimmed) nextSlot.fontFamily = trimmed;
        const next: AppearanceSettings = { ...prev };
        if (hasOverride(nextSlot)) next[slot] = nextSlot;
        else delete next[slot];
        return next;
      }),
    setMarkdownFontSize: (value) =>
      setAppearance((prev) => {
        const clamped = clampSize(value);
        const next: AppearanceSettings = { ...prev };
        if (typeof clamped === "number") next.fontSize = clamped;
        else delete next.fontSize;
        return next;
      }),
    resetMarkdownText: (slot) =>
      setAppearance((prev) => {
        if (slot) {
          const next: AppearanceSettings = { ...prev };
          delete next[slot];
          return next;
        }
        // Full wipe of markdown text overrides only; preserve theme & wallpaper.
        const next: AppearanceSettings = { theme: prev.theme };
        if (prev.wallpaper) next.wallpaper = prev.wallpaper;
        return next;
      }),
    resetMarkdownFontSize: () =>
      setAppearance((prev) => {
        const next: AppearanceSettings = { ...prev };
        delete next.fontSize;
        return next;
      }),
  };
}
