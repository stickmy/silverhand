import { t } from "@/lib/i18n";
/** Quick-fill suggestions for the SettingsPage font inputs. Clicking
 *  one fills the input verbatim — these are not validated against the
 *  user's installed fonts, the browser falls back gracefully. */

export interface FontPreset {
  /** Display label in the chip. */
  label: string;
  /** Value pasted into the font-family input. Empty string = "use
   *  theme default" (clears the override). */
  value: string;
}

export const proseFontPresets = (): ReadonlyArray<FontPreset> => [
  { label: t("settings.appearance.fontThemeDefault"), value: "" },
  {
    label: t("settings.appearance.fontSystem"),
    value: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  },
  { label: "Inter", value: 'Inter, -apple-system, "PingFang SC", sans-serif' },
  {
    label: "SF Rounded",
    value: 'ui-rounded, "SF Pro Rounded", -apple-system, "PingFang SC", sans-serif',
  },
];

export const codeFontPresets = (): ReadonlyArray<FontPreset> => [
  { label: t("settings.appearance.fontThemeDefault"), value: "" },
  { label: "Menlo", value: "Menlo, Consolas, monospace" },
  { label: "SF Mono", value: '"SF Mono", "SFMono-Regular", Menlo, monospace' },
  { label: "JetBrains Mono", value: '"JetBrains Mono", Menlo, monospace' },
  { label: "Fira Code", value: '"Fira Code", Menlo, monospace' },
];
