import { z } from "zod";
import {
  CHAT_WALLPAPER_BACKDROPS,
  CHAT_WALLPAPER_INTENSITY_MAX,
  CHAT_WALLPAPER_INTENSITY_MIN,
  CHAT_WALLPAPER_PRESET_IDS,
  DEFAULT_APPEARANCE,
  DEFAULT_CHAT_WALLPAPER_BACKDROP,
  DEFAULT_CHAT_WALLPAPER_INTENSITY,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  LEGACY_THEME_IDS,
  THEME_IDS,
  type AppearanceSettings,
  type ChatWallpaperSettings,
} from "./types";

const WallpaperIntensitySchema = z
  .number()
  .finite()
  .transform((n) =>
    Math.min(CHAT_WALLPAPER_INTENSITY_MAX, Math.max(CHAT_WALLPAPER_INTENSITY_MIN, Math.round(n))),
  )
  .catch(DEFAULT_CHAT_WALLPAPER_INTENSITY);

const ChatWallpaperSchema = z
  .object({
    preset: z.enum(CHAT_WALLPAPER_PRESET_IDS),
    backdrop: z.enum(CHAT_WALLPAPER_BACKDROPS).catch(DEFAULT_CHAT_WALLPAPER_BACKDROP),
    intensity: WallpaperIntensitySchema,
  })
  .strip()
  .transform((raw): ChatWallpaperSettings => ({
    preset: raw.preset,
    backdrop: raw.backdrop,
    intensity: raw.intensity,
  }));

/** Internal: font-size schema. Out-of-range values are clamped (not
 *  rejected) so a user editing localStorage by hand or a stale value
 *  from a future build that widened the range still survives. NaN /
 *  non-finite / non-number → drop. */
const FontSizeSchema = z
  .number()
  .finite()
  .transform((n) => Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(n))));

/** Trim whitespace; drop if empty after trim. */
const FontFamilySchema = z
  .string()
  .transform((s) => s.trim())
  .refine((s) => s.length > 0, { message: "empty" });

/** Per-slot input shape — only font family. Font size is shared and
 *  lives at the appearance level. */
const MarkdownTextInputSchema = z
  .object({
    fontFamily: FontFamilySchema.optional().catch(undefined),
  })
  .strip();

/** Theme id, with the renamed-theme compatibility step in front of the
 *  enum: a stored legacy id (see {@link LEGACY_THEME_IDS}) resolves to its
 *  successor instead of failing the enum and falling back to the default
 *  theme, which would silently throw away the user's choice. Anything
 *  else unknown still degrades to the default. */
const ThemeIdSchema = z
  .preprocess(
    (value) => (typeof value === "string" ? (LEGACY_THEME_IDS[value] ?? value) : value),
    z.enum(THEME_IDS),
  )
  .catch(DEFAULT_APPEARANCE.theme);

const AppearanceSchema = z
  .object({
    theme: ThemeIdSchema.optional().catch(DEFAULT_APPEARANCE.theme),
    wallpaper: ChatWallpaperSchema.optional().catch(undefined),
    fontSize: FontSizeSchema.optional().catch(undefined),
    prose: MarkdownTextInputSchema.optional().catch(undefined),
    code: MarkdownTextInputSchema.optional().catch(undefined),
  })
  .passthrough()
  .transform((raw): AppearanceSettings => {
    const out: AppearanceSettings = {
      theme: raw.theme ?? DEFAULT_APPEARANCE.theme,
    };
    if (raw.wallpaper) out.wallpaper = raw.wallpaper;
    if (typeof raw.fontSize === "number") out.fontSize = raw.fontSize;
    if (raw.prose?.fontFamily) out.prose = { fontFamily: raw.prose.fontFamily };
    if (raw.code?.fontFamily) out.code = { fontFamily: raw.code.fontFamily };
    return out;
  });

/** Parse appearance settings from any (untrusted) source — typically a
 *  JSON.parse'd string out of localStorage. Bad inputs degrade
 *  gracefully to `DEFAULT_APPEARANCE`; partial inputs keep what
 *  parsed and drop the rest. Never throws. */
export function parseAppearance(raw: unknown): AppearanceSettings {
  if (raw === null || typeof raw !== "object") return DEFAULT_APPEARANCE;
  const parsed = AppearanceSchema.safeParse(raw);
  if (!parsed.success) return DEFAULT_APPEARANCE;
  return parsed.data;
}

/** Parse a JSON string read from localStorage. Empty / malformed JSON
 *  → default. Same forgiving semantics as `parseAppearance`. */
export function parseAppearanceJson(raw: string | null): AppearanceSettings {
  if (!raw) return DEFAULT_APPEARANCE;
  try {
    return parseAppearance(JSON.parse(raw));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}
